#!/usr/bin/env python3
import base64
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
import uuid
import xml.etree.ElementTree as ElementTree
import xml.sax.saxutils

import libvirt
import libvirt_qemu


MAX_REQUEST_BYTES = 16 * 1024 * 1024
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_OUTPUT_BYTES = 64 * 1024
QGA_TIMEOUT_SECONDS = 8
CREATE_TIMEOUT_SECONDS = 120
EXEC_TIMEOUT_SECONDS = 30


class VmFailure(Exception):
    pass


class LinuxVm:
    def __init__(self):
        self.connection = None
        self.domain = None
        self.name = None
        self.identifier = None
        self.overlay = None
        self.overlay_owned = False
        self.nvram = None
        self.nvram_owned = False
        self.directory = None
        self.guest_root = None
        self.guest_node = None
        self.qemu_user = None
        self.directory_acl_applied = False
        self.disposed = False
        self.processes = set()

    def check_running(self):
        if STOP_REQUESTED:
            raise VmFailure("aborted")
        if self.disposed or self.domain is None:
            raise VmFailure("disposed")

    @staticmethod
    def _normalized_guest_path(value):
        if not isinstance(value, str) or not value.startswith("/") or "\0" in value:
            raise VmFailure("invalid_path")
        components = value.split("/")
        if any(part == ".." for part in components):
            raise VmFailure("invalid_path")
        normalized = os.path.normpath(value)
        return normalized

    def _guest_path(self, value):
        normalized = self._normalized_guest_path(value)
        if (
            normalized != self.guest_root
            and self.guest_root != "/"
            and not normalized.startswith(self.guest_root + "/")
        ):
            raise VmFailure("path_outside_root")
        return normalized

    def _agent(self, command, timeout=QGA_TIMEOUT_SECONDS):
        self.check_running()
        raw = libvirt_qemu.qemuAgentCommand(
            self.domain, json.dumps(command, separators=(",", ":")), timeout, 0
        )
        if not raw:
            raise VmFailure("guest_agent_unavailable")
        response = json.loads(raw)
        if "error" in response:
            raise VmFailure("guest_agent_command_failed")
        if "return" not in response:
            raise VmFailure("guest_agent_invalid_response")
        return response["return"]

    @staticmethod
    def _set_acl(path, permission):
        subprocess.run(
            ["setfacl", "-m", permission, path],
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )

    @staticmethod
    def _machine_marker(config):
        keys = (
            "baseImage",
            "arch",
            "acceleration",
            "cpus",
            "memoryMiB",
            "networkName",
            "qemuUser",
            "guestRoot",
            "guestNode",
            "firmware",
        )
        return {key: config[key] for key in keys if key in config}

    def _run_identity(self, config, require_private):
        if not isinstance(config, dict):
            raise VmFailure("invalid_config")
        raw_id = config.get("id")
        try:
            identifier = str(uuid.UUID(raw_id))
        except (ValueError, TypeError, AttributeError):
            raise VmFailure("invalid_job_id") from None
        if raw_id != identifier:
            raise VmFailure("invalid_job_id")
        self.identifier = identifier
        self.name = "ge-" + identifier
        self.directory = config.get("directory")
        vm_root = config.get("vmRoot")
        if (
            not isinstance(vm_root, str)
            or not os.path.isabs(vm_root)
            or not isinstance(self.directory, str)
            or not os.path.isabs(self.directory)
            or os.path.abspath(self.directory)
            != os.path.join(os.path.abspath(vm_root), "runs", identifier)
            or os.path.realpath(self.directory) != os.path.abspath(self.directory)
        ):
            raise VmFailure("invalid_run_directory")
        info = os.stat(self.directory, follow_symlinks=False)
        if (
            not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.geteuid()
            or (require_private and info.st_mode & 0o077)
        ):
            raise VmFailure("run_directory_not_private")
        self.guest_root = self._normalized_guest_path(config.get("guestRoot"))
        self.guest_node = self._normalized_guest_path(config.get("guestNode"))
        self.qemu_user = config.get("qemuUser")
        if not isinstance(self.qemu_user, str) or not re.fullmatch(
            r"[a-z_][a-z0-9_-]{0,31}", self.qemu_user
        ):
            raise VmFailure("invalid_qemu_user")
        return config

    def _expected_owner(self, config):
        return {
            "version": 1,
            "driver": "linux",
            "id": self.identifier,
            "name": self.name,
            "machine": self._machine_marker(config),
        }

    def _read_owner(self, config, *, missing_ok=False):
        owner_path = os.path.join(self.directory, "owner.json")
        try:
            details = os.stat(owner_path, follow_symlinks=False)
        except FileNotFoundError:
            if missing_ok:
                return False
            raise VmFailure("owner_marker_missing") from None
        if (
            not stat.S_ISREG(details.st_mode)
            or details.st_uid != os.geteuid()
            or details.st_mode & 0o077
            or details.st_size > 8192
        ):
            raise VmFailure("owner_marker_invalid")
        try:
            descriptor = os.open(
                owner_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
            )
            with os.fdopen(descriptor, "r", encoding="utf-8") as marker_file:
                raw = marker_file.read(8193)
            if len(raw.encode("utf-8")) > 8192:
                raise VmFailure("owner_marker_invalid")
            marker = json.loads(raw)
        except VmFailure:
            raise
        except Exception:
            raise VmFailure("owner_marker_invalid") from None
        if marker != self._expected_owner(config):
            raise VmFailure("owner_marker_mismatch")
        return True

    @staticmethod
    def _exists_regular(path):
        try:
            info = os.stat(path, follow_symlinks=False)
        except FileNotFoundError:
            return False
        if not stat.S_ISREG(info.st_mode):
            raise VmFailure("owned_file_invalid")
        return True

    @staticmethod
    def _verify_overlay(path, base_image):
        result = subprocess.run(
            ["qemu-img", "info", "--output=json", path],
            check=True,
            capture_output=True,
            text=True,
            timeout=15,
        )
        details = json.loads(result.stdout)
        backing = details.get("full-backing-filename") or details.get("backing-filename")
        if details.get("format") != "qcow2" or not isinstance(backing, str):
            raise VmFailure("overlay_is_not_a_backed_qcow2")
        if not os.path.isabs(backing):
            backing = os.path.join(os.path.dirname(path), backing)
        if os.path.realpath(backing) != os.path.realpath(base_image):
            raise VmFailure("overlay_base_mismatch")

    def _lookup_domain(self):
        try:
            return self.connection.lookupByName(self.name)
        except libvirt.libvirtError as error:
            if error.get_error_code() == libvirt.VIR_ERR_NO_DOMAIN:
                return None
            raise VmFailure("libvirt_domain_lookup_failed") from None

    def _lookup_domain_by_uuid(self):
        try:
            return self.connection.lookupByUUIDString(self.identifier)
        except libvirt.libvirtError as error:
            if error.get_error_code() == libvirt.VIR_ERR_NO_DOMAIN:
                return None
            raise VmFailure("libvirt_domain_lookup_failed") from None

    def _verify_no_other_domain_uses_files(self, overlay, nvram):
        try:
            domains = self.connection.listAllDomains(0)
        except Exception:
            raise VmFailure("libvirt_domain_inventory_failed") from None
        expected_path = os.path.realpath(overlay)
        expected_nvram = os.path.realpath(nvram) if nvram is not None else None
        run_directory = os.path.realpath(self.directory)
        for candidate in domains:
            candidate_name = candidate.name()
            candidate_uuid = candidate.UUIDString().lower()
            owns_domain = candidate_name == self.name and candidate_uuid == self.identifier
            if (candidate_name == self.name or candidate_uuid == self.identifier) and not owns_domain:
                raise VmFailure("domain_identity_collision")
            try:
                definition = ElementTree.fromstring(candidate.XMLDesc(0))
            except Exception:
                raise VmFailure("libvirt_domain_inventory_failed") from None
            for source in definition.findall("./devices/disk//source"):
                source_path = source.get("file")
                if source_path and not owns_domain:
                    canonical_source = os.path.realpath(source_path)
                    try:
                        within_run_directory = (
                            os.path.commonpath([run_directory, canonical_source]) == run_directory
                        )
                    except ValueError:
                        within_run_directory = False
                    if canonical_source == expected_path or within_run_directory:
                        raise VmFailure("overlay_in_use_by_other_domain")
            nvram_node = definition.find("./os/nvram")
            if (
                expected_nvram is not None
                and nvram_node is not None
                and nvram_node.text
                and os.path.realpath(nvram_node.text) == expected_nvram
                and not owns_domain
            ):
                raise VmFailure("nvram_in_use_by_other_domain")
            for source in definition.findall("./devices/filesystem/source"):
                source_path = source.get("dir")
                if source_path and not owns_domain:
                    canonical_source = os.path.realpath(source_path)
                    try:
                        within_run_directory = (
                            os.path.commonpath([run_directory, canonical_source]) == run_directory
                        )
                    except ValueError:
                        within_run_directory = False
                    if within_run_directory:
                        raise VmFailure("run_directory_shared_with_other_domain")

    def _directory_acl_state(self):
        try:
            result = subprocess.run(
                ["getfacl", "-cp", self.directory],
                check=True,
                capture_output=True,
                text=True,
                timeout=10,
            )
        except Exception:
            raise VmFailure("directory_acl_unavailable") from None
        entries = {
            line.strip()
            for line in result.stdout.splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        }
        baseline = {"user::rwx", "group::---", "other::---"}
        qemu_traverse = baseline | {
            f"user:{self.qemu_user}:--x",
            "mask::--x",
        }
        if entries == baseline:
            return False
        if entries == qemu_traverse:
            return True
        raise VmFailure("directory_acl_mismatch")

    def _verify_domain(self, domain, config, overlay, nvram):
        if domain.name() != self.name or domain.UUIDString().lower() != self.identifier:
            raise VmFailure("domain_identity_mismatch")
        if domain.isPersistent() != 0:
            raise VmFailure("domain_is_not_transient")
        expected_type = "kvm" if config.get("acceleration") == "kvm" else "qemu"
        try:
            definition = ElementTree.fromstring(domain.XMLDesc(0))
        except Exception:
            raise VmFailure("domain_definition_invalid") from None
        if (
            definition.get("type") != expected_type
            or definition.findtext("name") != self.name
            or definition.findtext("uuid", "").lower() != self.identifier
        ):
            raise VmFailure("domain_identity_mismatch")
        devices = definition.find("./devices")
        if devices is None or devices.findall("filesystem") or devices.findall("hostdev"):
            raise VmFailure("domain_host_share_detected")
        disks = definition.findall("./devices/disk")
        if len(disks) != 1 or disks[0].get("type") != "file" or disks[0].get("device") != "disk":
            raise VmFailure("domain_disk_layout_mismatch")
        driver = disks[0].find("driver")
        source = disks[0].find("source")
        if (
            driver is None
            or driver.get("type") != "qcow2"
            or source is None
            or not source.get("file")
            or os.path.realpath(source.get("file")) != os.path.realpath(overlay)
        ):
            raise VmFailure("domain_disk_ownership_mismatch")
        interfaces = definition.findall("./devices/interface")
        if len(interfaces) != 1 or interfaces[0].get("type") != "network":
            raise VmFailure("domain_network_mismatch")
        network = interfaces[0].find("source")
        if network is None or network.get("network") != config.get("networkName"):
            raise VmFailure("domain_network_mismatch")
        os_node = definition.find("./os")
        if config.get("arch") == "arm64":
            loader = None if os_node is None else os_node.find("loader")
            nvram_node = None if os_node is None else os_node.find("nvram")
            expected_code = os.path.realpath(config["firmware"]["code"])
            if (
                loader is None
                or loader.get("readonly") != "yes"
                or loader.text is None
                or os.path.realpath(loader.text) != expected_code
                or nvram_node is None
                or not nvram_node.text
                or os.path.realpath(nvram_node.text) != os.path.realpath(nvram)
            ):
                raise VmFailure("domain_firmware_mismatch")
        elif os_node is None or os_node.find("nvram") is not None or os_node.find("loader") is not None:
            raise VmFailure("domain_firmware_mismatch")

    def recover(self, config):
        self._run_identity(config, require_private=False)
        self._read_owner(config, missing_ok=True)
        base = config.get("baseImage")
        if not isinstance(base, str) or not os.path.isabs(base):
            raise VmFailure("invalid_base_image")
        self.overlay = os.path.join(self.directory, self.name + ".qcow2")
        arm64 = config.get("arch") == "arm64"
        self.nvram = os.path.join(self.directory, self.name + ".nvram") if arm64 else None
        owner_path = os.path.join(self.directory, "owner.json")
        owner_exists = os.path.lexists(owner_path)
        overlay_exists = self._exists_regular(self.overlay)
        nvram_exists = self._exists_regular(self.nvram) if self.nvram is not None else False

        self.connection = libvirt.open(config.get("libvirtUri"))
        if self.connection is None:
            raise VmFailure("libvirt_unavailable")
        domain = self._lookup_domain()
        uuid_domain = self._lookup_domain_by_uuid()
        if (domain is None) != (uuid_domain is None):
            raise VmFailure("domain_identity_collision")
        if domain is not None and uuid_domain is not None:
            if (
                domain.name() != uuid_domain.name()
                or domain.UUIDString().lower() != self.identifier
                or uuid_domain.UUIDString().lower() != self.identifier
            ):
                raise VmFailure("domain_identity_collision")
        if not owner_exists:
            acl_applied = self._directory_acl_state()
            if domain is not None or overlay_exists or nvram_exists or acl_applied:
                raise VmFailure("recovery_ownership_marker_missing")
            self.connection.close()
            self.connection = None
            self.disposed = True
            return {"recovered": False}
        self._read_owner(config)
        if domain is not None and not overlay_exists:
            raise VmFailure("domain_overlay_missing")
        self._verify_no_other_domain_uses_files(self.overlay, self.nvram)
        if domain is not None:
            if arm64 and not nvram_exists:
                raise VmFailure("domain_nvram_missing")
            if not arm64 and os.path.lexists(os.path.join(self.directory, self.name + ".nvram")):
                raise VmFailure("unexpected_nvram_file")
            self._verify_domain(domain, config, self.overlay, self.nvram)
            self.domain = domain
            if domain.isActive() == 1:
                domain.destroy()
            if domain.isActive() == 1:
                raise VmFailure("domain_destroy_failed")
            self.domain = None
        elif not arm64 and os.path.lexists(os.path.join(self.directory, self.name + ".nvram")):
            raise VmFailure("unexpected_nvram_file")

        if overlay_exists:
            self._verify_overlay(self.overlay, base)
        self._verify_no_other_domain_uses_files(self.overlay, self.nvram)

        self.overlay_owned = overlay_exists
        self.nvram_owned = nvram_exists
        self.directory_acl_applied = self._directory_acl_state()
        recovered = domain is not None or overlay_exists or nvram_exists
        self._cleanup()
        os.unlink(owner_path)
        return {"recovered": recovered}

    def _exec(self, command, args, timeout=EXEC_TIMEOUT_SECONDS, capture=False, env=None, input_data=None):
        arguments = {"path": command, "arg": args}
        if capture:
            arguments["capture-output"] = True
        if env is not None:
            arguments["env"] = [f"{key}={value}" for key, value in env.items()]
        if input_data is not None:
            arguments["input-data"] = base64.b64encode(input_data).decode("ascii")
        result = self._agent(
            {"execute": "guest-exec", "arguments": arguments}, timeout=timeout
        )
        pid = result.get("pid")
        if not isinstance(pid, int) or pid <= 0:
            raise VmFailure("guest_exec_failed")
        return pid

    def _exec_status(self, pid):
        return self._agent(
            {"execute": "guest-exec-status", "arguments": {"pid": pid}}
        )

    def _wait(self, pid, timeout):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.check_running()
            status_result = self._exec_status(pid)
            if status_result.get("exited") is True:
                return status_result
            time.sleep(0.2)
        raise VmFailure("guest_command_timed_out")

    def create(self, config):
        try:
            self._create(config)
        except Exception:
            self._cleanup()
            raise
        return {"name": self.name, "guestRoot": self.guest_root}

    def _create(self, config):
        self._run_identity(config, require_private=True)
        self._read_owner(config)
        base = config.get("baseImage")
        if not isinstance(base, str) or not os.path.isabs(base):
            raise VmFailure("invalid_base_image")
        if self._directory_acl_state():
            raise VmFailure("directory_acl_preexists")
        self._set_acl(self.directory, f"u:{self.qemu_user}:--x")
        self.directory_acl_applied = True
        if not self._directory_acl_state():
            raise VmFailure("directory_acl_not_applied")
        base = os.path.realpath(base)
        base_info = os.stat(base, follow_symlinks=False)
        if not stat.S_ISREG(base_info.st_mode):
            raise VmFailure("invalid_base_image")
        image_info = subprocess.run(
            ["qemu-img", "info", "--output=json", base],
            check=True,
            capture_output=True,
            text=True,
            timeout=15,
        )
        if json.loads(image_info.stdout).get("format") != "qcow2":
            raise VmFailure("base_image_must_be_qcow2")
        self._set_acl(base, f"u:{self.qemu_user}:r--")
        self.overlay = os.path.join(self.directory, self.name + ".qcow2")
        if os.path.lexists(self.overlay):
            raise VmFailure("overlay_already_exists")
        subprocess.run(
            ["qemu-img", "create", "-f", "qcow2", "-F", "qcow2", "-b", base, self.overlay],
            check=True,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.overlay_owned = True
        overlay_info = os.stat(self.overlay, follow_symlinks=False)
        if not stat.S_ISREG(overlay_info.st_mode):
            raise VmFailure("invalid_overlay")
        os.chmod(self.overlay, 0o600)
        self._set_acl(self.overlay, f"u:{self.qemu_user}:rw-")
        self.connection = libvirt.open(config.get("libvirtUri"))
        if self.connection is None:
            raise VmFailure("libvirt_unavailable")
        network = self.connection.networkLookupByName(config.get("networkName"))
        if network.isActive() != 1:
            raise VmFailure("network_not_active")
        arch = config.get("arch")
        acceleration = config.get("acceleration")
        if arch not in ("x64", "arm64") or acceleration not in ("kvm", "tcg"):
            raise VmFailure("invalid_architecture")
        if arch == "x64" and acceleration != "kvm":
            raise VmFailure("x64_requires_kvm")
        guest_arch, machine = ("x86_64", "q35") if arch == "x64" else ("aarch64", "virt")
        domain_type = "kvm" if acceleration == "kvm" else "qemu"
        os_xml = f"""<os>
    <type arch='{guest_arch}' machine='{machine}'>hvm</type>
    <boot dev='hd'/>
  </os>"""
        if arch == "arm64":
            firmware = config.get("firmware")
            if not isinstance(firmware, dict):
                raise VmFailure("arm64_firmware_required")
            firmware_code = firmware.get("code")
            vars_template = firmware.get("varsTemplate")
            if (
                not isinstance(firmware_code, str)
                or not os.path.isabs(firmware_code)
                or not isinstance(vars_template, str)
                or not os.path.isabs(vars_template)
            ):
                raise VmFailure("invalid_firmware_paths")
            firmware_code = os.path.realpath(firmware_code)
            vars_template = os.path.realpath(vars_template)
            if not stat.S_ISREG(os.stat(firmware_code, follow_symlinks=False).st_mode):
                raise VmFailure("invalid_firmware_code")
            if not stat.S_ISREG(os.stat(vars_template, follow_symlinks=False).st_mode):
                raise VmFailure("invalid_firmware_vars_template")
            self.nvram = os.path.join(self.directory, self.name + ".nvram")
            if os.path.lexists(self.nvram):
                raise VmFailure("nvram_already_exists")
            shutil.copyfile(vars_template, self.nvram)
            self.nvram_owned = True
            os.chmod(self.nvram, 0o600)
            if not stat.S_ISREG(os.stat(self.nvram, follow_symlinks=False).st_mode):
                raise VmFailure("invalid_nvram")
            self._set_acl(self.nvram, f"u:{self.qemu_user}:rw-")
            firmware_code = xml.sax.saxutils.escape(
                firmware_code, {"'": "&apos;", '"': "&quot;"}
            )
            nvram_path = xml.sax.saxutils.escape(self.nvram, {"'": "&apos;", '"': "&quot;"})
            os_xml = f"""<os>
    <type arch='{guest_arch}' machine='{machine}'>hvm</type>
    <loader readonly='yes' type='pflash'>{firmware_code}</loader>
    <nvram>{nvram_path}</nvram>
    <boot dev='hd'/>
  </os>"""
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", config.get("networkName", "")):
            raise VmFailure("invalid_network_name")
        network_name = xml.sax.saxutils.escape(config["networkName"], {"'": "&apos;", '"': "&quot;"})
        disk_path = xml.sax.saxutils.escape(self.overlay, {"'": "&apos;", '"': "&quot;"})
        xml = f"""<domain type='{domain_type}'>
  <name>{self.name}</name>
  <uuid>{self.identifier}</uuid>
  <memory unit='MiB'>{int(config['memoryMiB'])}</memory>
  <currentMemory unit='MiB'>{int(config['memoryMiB'])}</currentMemory>
  <vcpu placement='static'>{int(config['cpus'])}</vcpu>
  {os_xml}
  <features><acpi/></features>
  <devices>
    <disk type='file' device='disk'>
      <driver name='qemu' type='qcow2' cache='none'/>
      <source file='{disk_path}'/>
      <target dev='vda' bus='virtio'/>
    </disk>
    <interface type='network'>
      <source network='{network_name}'/>
      <model type='virtio'/>
    </interface>
    <controller type='virtio-serial' index='0'/>
    <channel type='unix'>
      <source mode='bind'/>
      <target type='virtio' name='org.qemu.guest_agent.0'/>
    </channel>
    <console type='pty'><target type='serial' port='0'/></console>
  </devices>
</domain>"""
        self.domain = self.connection.createXML(xml, 0)
        if self.domain is None:
            raise VmFailure("domain_create_failed")
        deadline = time.monotonic() + CREATE_TIMEOUT_SECONDS
        while time.monotonic() < deadline:
            if STOP_REQUESTED:
                raise VmFailure("aborted")
            try:
                self._agent({"execute": "guest-ping"}, timeout=2)
                return
            except Exception:
                time.sleep(0.5)
        raise VmFailure("guest_agent_start_timed_out")

    def mkdir(self, value):
        target = self._guest_path(value)
        pid = self._exec("/bin/mkdir", ["-p", "--", target])
        result = self._wait(pid, EXEC_TIMEOUT_SECONDS)
        if result.get("exitcode") != 0:
            raise VmFailure("guest_mkdir_failed")

    def write_file(self, value, encoded_content):
        target = self._guest_path(value)
        if not isinstance(encoded_content, str):
            raise VmFailure("invalid_file_content")
        content = base64.b64decode(encoded_content, validate=True)
        if len(content) > MAX_FILE_BYTES:
            raise VmFailure("file_too_large")
        parent = os.path.dirname(target) or "/"
        self.mkdir(parent)
        handle = self._agent(
            {"execute": "guest-file-open", "arguments": {"path": target, "mode": "w"}}
        )
        if not isinstance(handle, int):
            raise VmFailure("guest_file_open_failed")
        try:
            for offset in range(0, len(content), 4 * 1024 * 1024):
                chunk = content[offset : offset + 4 * 1024 * 1024]
                written = self._agent(
                    {
                        "execute": "guest-file-write",
                        "arguments": {
                            "handle": handle,
                            "buf-b64": base64.b64encode(chunk).decode("ascii"),
                        },
                    },
                    timeout=30,
                )
                if written.get("count") != len(chunk):
                    raise VmFailure("guest_file_write_incomplete")
            self._agent({"execute": "guest-file-flush", "arguments": {"handle": handle}})
        finally:
            self._agent({"execute": "guest-file-close", "arguments": {"handle": handle}})

    def read_file(self, value, max_bytes):
        target = self._guest_path(value)
        if not isinstance(max_bytes, int) or max_bytes < 0 or max_bytes > MAX_FILE_BYTES:
            raise VmFailure("invalid_read_limit")
        handle = self._agent({"execute": "guest-file-open", "arguments": {"path": target}})
        if not isinstance(handle, int):
            raise VmFailure("guest_file_open_failed")
        try:
            result = self._agent(
                {
                    "execute": "guest-file-read",
                    "arguments": {"handle": handle, "count": max_bytes + 1},
                },
                timeout=30,
            )
            count = result.get("count")
            if not isinstance(count, int) or count > max_bytes:
                raise VmFailure("guest_file_too_large")
            return result.get("buf-b64", "")
        finally:
            self._agent({"execute": "guest-file-close", "arguments": {"handle": handle}})

    def start(self, request):
        command = request.get("command")
        args = request.get("args")
        cwd = self._guest_path(request.get("cwd"))
        env = request.get("env")
        encoded_input = request.get("input")
        if not isinstance(command, str) or not command.startswith("/") or "\0" in command:
            raise VmFailure("invalid_command")
        if not isinstance(args, list) or any(not isinstance(value, str) or "\0" in value for value in args):
            raise VmFailure("invalid_arguments")
        if not isinstance(env, dict) or any(
            not isinstance(key, str)
            or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key)
            or not isinstance(value, str)
            or "\0" in value
            for key, value in env.items()
        ):
            raise VmFailure("invalid_environment")
        if not isinstance(encoded_input, str):
            raise VmFailure("invalid_input")
        input_bytes = base64.b64decode(encoded_input, validate=True)
        if len(input_bytes) > MAX_FILE_BYTES:
            raise VmFailure("input_too_large")
        payload = json.dumps(
            {
                "op": "exec",
                "command": command,
                "args": args,
                "cwd": cwd,
                "env": env,
                "input": encoded_input,
            },
            separators=(",", ":"),
        ).encode("utf-8")
        if len(payload) > 12 * 1024 * 1024:
            raise VmFailure("command_metadata_too_large")
        pid = self._exec(
            self.guest_node,
            [os.path.join(self.guest_root, "agent.mjs")],
            timeout=QGA_TIMEOUT_SECONDS,
            capture=True,
            input_data=payload,
        )
        self.processes.add(pid)
        return pid

    def exec_status(self, pid):
        if not isinstance(pid, int) or pid not in self.processes:
            raise VmFailure("unknown_process")
        status_result = self._exec_status(pid)
        if status_result.get("exited") is True:
            self.processes.discard(pid)
            stdout = base64.b64decode(status_result.get("out-data", ""), validate=True)
            stderr = base64.b64decode(status_result.get("err-data", ""), validate=True)
            stdout_truncated = status_result.get("out-truncated") is True
            stderr_truncated = status_result.get("err-truncated") is True
            if len(stdout) > MAX_OUTPUT_BYTES:
                stdout = stdout[-MAX_OUTPUT_BYTES:]
                stdout_truncated = True
            if len(stderr) > MAX_OUTPUT_BYTES:
                stderr = stderr[-MAX_OUTPUT_BYTES:]
                stderr_truncated = True
            return {
                "exited": True,
                "exitcode": status_result.get("exitcode", 128),
                "stdout": base64.b64encode(stdout).decode("ascii"),
                "stderr": base64.b64encode(stderr).decode("ascii"),
                "stdoutTruncated": stdout_truncated,
                "stderrTruncated": stderr_truncated,
            }
        return {"exited": False}

    def dispose(self):
        self._cleanup()
        return {"disposed": True}

    def _cleanup(self):
        if self.disposed:
            return
        if self.domain is not None:
            try:
                if self.domain.isActive() == 1:
                    self.domain.destroy()
                if self.domain.isActive() == 1:
                    raise VmFailure("domain_destroy_failed")
            except Exception as error:
                raise VmFailure("domain_destroy_failed") from error
            self.domain = None
        if self.connection is not None:
            try:
                self.connection.close()
            except Exception:
                pass
            self.connection = None
        cleanup_error = None
        if self.overlay_owned and self.overlay is not None and self.directory is not None:
            try:
                canonical_directory = os.path.realpath(self.directory)
                canonical_overlay = os.path.realpath(self.overlay)
                if os.path.dirname(canonical_overlay) != canonical_directory:
                    raise VmFailure("overlay_cleanup_failed")
                os.unlink(canonical_overlay)
                self.overlay_owned = False
            except FileNotFoundError:
                self.overlay_owned = False
            except Exception:
                cleanup_error = VmFailure("overlay_cleanup_failed")
        if self.nvram_owned and self.nvram is not None and self.directory is not None:
            try:
                canonical_directory = os.path.realpath(self.directory)
                canonical_nvram = os.path.realpath(self.nvram)
                if os.path.dirname(canonical_nvram) != canonical_directory:
                    raise VmFailure("nvram_cleanup_failed")
                os.unlink(canonical_nvram)
                self.nvram_owned = False
            except FileNotFoundError:
                self.nvram_owned = False
            except Exception:
                cleanup_error = VmFailure("nvram_cleanup_failed")
        if self.directory_acl_applied and self.directory is not None:
            try:
                if self._directory_acl_state():
                    subprocess.run(
                        ["setfacl", "-x", f"u:{self.qemu_user}", self.directory],
                        check=True,
                        capture_output=True,
                        text=True,
                        timeout=10,
                    )
                if self._directory_acl_state():
                    raise VmFailure("directory_acl_cleanup_failed")
                self.directory_acl_applied = False
            except Exception:
                cleanup_error = VmFailure("directory_acl_cleanup_failed")
        if cleanup_error is not None:
            raise cleanup_error
        self.disposed = True


STOP_REQUESTED = False
vm = LinuxVm()


def request_stop(_signum, _frame):
    global STOP_REQUESTED
    STOP_REQUESTED = True


signal.signal(signal.SIGTERM, request_stop)
signal.signal(signal.SIGINT, request_stop)


def handle(request):
    operation = request.get("op")
    if operation == "create":
        return vm.create(request.get("config"))
    if operation == "recover":
        return vm.recover(request.get("config"))
    if operation == "mkdir":
        vm.mkdir(request.get("path"))
        return {"created": True}
    if operation == "writeFile":
        vm.write_file(request.get("path"), request.get("content"))
        return {"written": True}
    if operation == "readFile":
        return vm.read_file(request.get("path"), request.get("maxBytes"))
    if operation == "start":
        return vm.start(request)
    if operation == "execStatus":
        return vm.exec_status(request.get("pid"))
    if operation == "dispose":
        result = vm.dispose()
        return result
    raise VmFailure("unknown_operation")


def emit(identifier, result=None, error=None):
    response = {"id": identifier, "ok": error is None}
    if error is None:
        response["result"] = result
    else:
        response["error"] = error
    sys.stdout.write(json.dumps(response, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def main():
    created = False
    try:
        while True:
            line = sys.stdin.buffer.readline(MAX_REQUEST_BYTES + 1)
            if not line:
                break
            if len(line) > MAX_REQUEST_BYTES or not line.endswith(b"\n"):
                emit(None, error="request_too_large")
                break
            try:
                request = json.loads(line)
                identifier = request.get("id")
                result = handle(request)
                if request.get("op") == "create":
                    created = True
                emit(identifier, result=result)
                if request.get("op") in ("dispose", "recover"):
                    break
                if STOP_REQUESTED:
                    break
            except VmFailure as error:
                emit(request.get("id") if isinstance(request, dict) else None, error=str(error))
                if not created or STOP_REQUESTED:
                    break
            except Exception:
                emit(request.get("id") if isinstance(request, dict) else None, error="operation_failed")
                if not created or STOP_REQUESTED:
                    break
    finally:
        vm._cleanup()


if __name__ == "__main__":
    main()
