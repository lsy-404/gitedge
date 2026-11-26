#!/usr/bin/env bash
set -Eeuo pipefail
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

usage() {
  cat >&2 <<'EOF'
Usage: build-linux-image.sh <x64|arm64> <committed-runtime.tar> <output.qcow2> <kvm|tcg>

Builds a self-contained Ubuntu 24.04 runner image using libguestfs and QEMU.
EOF
}

fail() {
  printf 'build-linux-image: %s\n' "$1" >&2
  exit 1
}

if [[ $# -ne 4 ]]; then
  usage
  exit 2
fi

arch=$1
runtime_archive=$2
output_arg=$3
acceleration=$4
case "$arch" in
  x64)
    ubuntu_arch=amd64
    node_arch=x64
    runner_arch=x64
    ubuntu_sha=04e8f2461a16a44e78a370284471f29616cdd9baf1893df25807b71f985b6c94
    node_sha=2f2c0da162318f0de47665410c7c8c2ed3d36c8f3105de4bbc61176c70a7cbf2
    runner_sha=baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40
    expected_host_arch=x86_64
    rustup_host=x86_64-unknown-linux-gnu
    rust_target=x86_64-unknown-linux-musl
    rustup_sha=5be191e8c70a5007074254cb74d78dbfdd25cd5a61c27de7b8e5410122ec24f4
    ;;
  arm64)
    ubuntu_arch=arm64
    node_arch=arm64
    runner_arch=arm64
    ubuntu_sha=50e24e1fb79e89116e939d90aa7738f7af48c442fa1bc2510131e0b39c50348e
    node_sha=5f4ddab610c1ab2016b3c227cebdbf6d9495161487e4739c7b90090595f465f7
    runner_sha=670adb2f268fe21dcbb58b3db0e0aa9d5b3bddfe2c651481336e561ff86de945
    expected_host_arch=aarch64
    rustup_host=aarch64-unknown-linux-gnu
    rust_target=aarch64-unknown-linux-musl
    rustup_sha=a9c168dbea81a84671c6b7a5c1795cb0eb699020110d107ddfca427bd797e697
    ;;
  *)
    usage
    fail "architecture must be x64 or arm64."
    ;;
esac

case "$arch:$acceleration" in
  x64:kvm|arm64:kvm) backend_setting=force_kvm ;;
  arm64:tcg) backend_setting=force_tcg ;;
  x64:tcg) fail "x64 image builds require KVM." ;;
  *) fail "acceleration must be kvm for x64 or kvm|tcg for arm64." ;;
esac

[[ "$(uname -s)" == Linux ]] || fail "run this builder on Linux; host execution is not a fallback."
[[ "$(uname -m)" == "$expected_host_arch" ]] || fail "the build host architecture must match the requested guest architecture."
if [[ "$acceleration" == kvm ]]; then
  [[ -c /dev/kvm && -r /dev/kvm && -w /dev/kvm ]] || fail "KVM is unavailable to this user at /dev/kvm."
fi
[[ -f "$runtime_archive" && ! -L "$runtime_archive" ]] || fail "the runtime archive must be a regular, non-symlink file."

for command_name in curl sha256sum python3 qemu-img virt-customize virt-inspector virt-resize guestfish libguestfs-test-tool; do
  command -v "$command_name" >/dev/null 2>&1 || fail "required command is missing: $command_name."
done

runtime_archive=$(realpath -- "$runtime_archive")
archive_bytes=$(stat -c %s -- "$runtime_archive")
if [[ ! "$archive_bytes" =~ ^[0-9]+$ ]] || (( archive_bytes > 1073741824 )); then
  fail "runtime archive exceeds the 1 GiB limit."
fi
output_dir=$(dirname -- "$output_arg")
output_name=$(basename -- "$output_arg")
[[ "$output_name" == *.qcow2 ]] || fail "output filename must end in .qcow2."
mkdir -p -- "$output_dir"
output_dir=$(realpath -- "$output_dir")
output_path=$output_dir/$output_name
[[ ! -e "$output_path" && ! -L "$output_path" ]] || fail "output already exists: $output_path."

scratch=$(mktemp -d /tmp/gitedge-linux-image.XXXXXXXXXX)
staging_dir=$(mktemp -d "$output_dir/.$output_name.tmp.XXXXXXXXXX")
staged=$staging_dir/image.qcow2
cleanup() {
  rm -rf -- "$scratch"
  if [[ -n "${staging_dir:-}" ]]; then rm -rf -- "$staging_dir"; fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
chmod 0700 "$scratch"
chmod 0700 "$staging_dir"
mkdir -m 0700 "$scratch/home"
export HOME=$scratch/home
export TMPDIR=$scratch
run_host_tool() {
  env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" LC_ALL=C \
    LIBGUESTFS_BACKEND=direct LIBGUESTFS_BACKEND_SETTINGS="$backend_setting" "$@"
}
if ! run_host_tool libguestfs-test-tool >/dev/null; then
  fail "libguestfs appliance validation failed; install/configure libguestfs and the requested acceleration before building."
fi
cp -- "$runtime_archive" "$scratch/runtime.tar"
chmod 0600 "$scratch/runtime.tar"

pnpm_version=$(run_host_tool python3 - "$scratch/runtime.tar" <<'PY'
import json
import os
import re
import sys
import tarfile

archive_path = sys.argv[1]
max_archive_bytes = 1024 * 1024 * 1024
max_manifest_bytes = 4 * 1024 * 1024
denied_components = {
    ".agents", ".cache", ".claude", ".codex", ".git", ".npmrc", ".ssh",
    ".wrangler", "credentials", "node_modules", "profiles", "secrets",
    "state", "target", "work",
}
allowed_directories = {
    "gitedge",
    "gitedge/scripts",
    "gitedge/scripts/runner-vm",
    "gitedge/scripts/signing",
    "gitedge/scripts/signing/certificates",
    "gitedge/packages",
    "gitedge/packages/contracts",
    "gitedge/src",
    "gitedge/src/worker",
    "gitedge/src/worker/common",
}
allowed_files = {
    "gitedge/package.json",
    "gitedge/pnpm-lock.yaml",
    "gitedge/scripts/actions-runner.mjs",
    "gitedge/packages/contracts/runner-scheduling.mjs",
    "gitedge/src/worker/common/readText.ts",
    "gitedge/scripts/signing/package.json",
    "gitedge/scripts/signing/pnpm-lock.yaml",
    "gitedge/scripts/signing/certificates/developer-id-g2.cer",
}

if os.path.getsize(archive_path) > max_archive_bytes:
    raise SystemExit("runtime archive exceeds the 1 GiB limit")
with tarfile.open(archive_path, mode="r:") as archive:
    members = archive.getmembers()
    if not members:
        raise SystemExit("runtime archive is empty")
    if len(members) > 50000:
        raise SystemExit("runtime archive has too many entries")

    total = 0
    names = set()
    for member in members:
        name = member.name.rstrip("/")
        parts = name.split("/")
        if (
            not name
            or name.startswith("/")
            or "\\" in name
            or any(part in ("", ".", "..") for part in parts)
            or parts[0] != "gitedge"
            or name in names
        ):
            raise SystemExit("runtime archive contains an unsafe or duplicate path")
        names.add(name)
        if member.issym() or member.islnk() or not (member.isdir() or member.isfile()):
            raise SystemExit("runtime archive may contain only regular files and directories")
        allowed = (
            name in allowed_directories
            if member.isdir()
            else name in allowed_files
            or re.fullmatch(r"gitedge/scripts/runner-[^/]+\.mjs", name)
            or (
                name.startswith("gitedge/scripts/runner-vm/")
                and name.rsplit("/", 1)[-1].endswith((".mjs", ".py", ".ps1"))
            )
            or (
                name.startswith("gitedge/scripts/signing/")
                and name.rsplit("/", 1)[-1].endswith((".mjs", ".py", ".ps1"))
            )
        )
        if not allowed:
            raise SystemExit("runtime archive contains files outside the broker runtime allowlist")
        lowered = [part.lower() for part in parts]
        if any(
            part in denied_components
            or part.startswith(".env")
            or part.endswith((".pem", ".p12", ".pfx", ".key"))
            or part in ("id_rsa", "id_ed25519", "known_hosts")
            for part in lowered
        ):
            raise SystemExit("runtime archive contains state or credential material")
        if member.isfile():
            total += member.size
            if total > max_archive_bytes:
                raise SystemExit("runtime archive exceeds the 1 GiB limit")

    required = {
        "gitedge/package.json",
        "gitedge/pnpm-lock.yaml",
        "gitedge/scripts/runner-broker.mjs",
        "gitedge/scripts/actions-runner.mjs",
        "gitedge/scripts/runner-vm/linux.mjs",
        "gitedge/scripts/runner-vm/linux-libvirt.py",
        "gitedge/scripts/runner-vm/guest.mjs",
        "gitedge/scripts/signing/package.json",
        "gitedge/scripts/signing/pnpm-lock.yaml",
    }
    missing = required - names
    if missing:
        raise SystemExit("runtime archive is missing required broker runtime files")

    manifest = archive.extractfile("gitedge/package.json")
    signing_manifest = archive.extractfile("gitedge/scripts/signing/package.json")
    if manifest is None or signing_manifest is None:
        raise SystemExit("runtime package manifests could not be read")
    manifest_bytes = manifest.read(max_manifest_bytes + 1)
    signing_bytes = signing_manifest.read(max_manifest_bytes + 1)
    if len(manifest_bytes) > max_manifest_bytes or len(signing_bytes) > max_manifest_bytes:
        raise SystemExit("runtime package manifest exceeds its size limit")

    try:
        package_manager = json.loads(manifest_bytes)["packageManager"]
        signing_manager = json.loads(signing_bytes)["packageManager"]
    except (KeyError, TypeError, json.JSONDecodeError):
        raise SystemExit("runtime package manifests must declare packageManager")
    if package_manager != signing_manager:
        raise SystemExit("root and signing package manager versions do not match")
    match = re.fullmatch(r"pnpm@(\d+\.\d+\.\d+)(?:\+sha512\.[A-Za-z0-9+/=_-]+)?", package_manager)
    if match is None:
        raise SystemExit("runtime packageManager must pin a pnpm version")
    print(match.group(1))
PY
) || fail "runtime archive validation failed."

ubuntu_file=ubuntu-24.04-server-cloudimg-$ubuntu_arch.img
node_file=node-v24.20.0-linux-$node_arch.tar.xz
runner_file=actions-runner-linux-$runner_arch-2.338.2.tar.gz
rustup_file=rustup-init
ubuntu_url=https://cloud-images.ubuntu.com/releases/releases/noble/release-20261017/$ubuntu_file
node_url=https://nodejs.org/download/release/v24.20.0/$node_file
runner_url=https://github.com/actions/runner/releases/download/v2.338.2/$runner_file
rustup_url=https://static.rust-lang.org/rustup/archive/1.29.2/$rustup_host/$rustup_file

download_verified() {
  local url=$1
  local destination=$2
  local expected=$3
  printf 'Downloading %s\n' "$(basename -- "$destination")"
  run_host_tool curl --disable --fail --location --retry 3 --silent --show-error \
    --output "$destination" "$url"
  local actual
  actual=$(sha256sum -- "$destination")
  actual=${actual%% *}
  [[ "$actual" == "$expected" ]] || fail "official SHA-256 verification failed for $(basename -- "$destination")."
}

download_verified "$ubuntu_url" "$scratch/$ubuntu_file" "$ubuntu_sha"
download_verified "$node_url" "$scratch/$node_file" "$node_sha"
download_verified "$runner_url" "$scratch/$runner_file" "$runner_sha"
download_verified "$rustup_url" "$scratch/$rustup_file" "$rustup_sha"

base_info=$(run_host_tool qemu-img info --output=json "$scratch/$ubuntu_file")
run_host_tool python3 - "$base_info" <<'PY' || fail "Ubuntu download is not a qcow2 image."
import json
import sys

info = json.loads(sys.argv[1])
if info.get("format") != "qcow2":
    raise SystemExit(1)
PY

inspect_root_partition() {
  local image_path=$1
  run_host_tool virt-inspector --no-applications --no-icon \
    --format=qcow2 -a "$image_path" | run_host_tool python3 -c '
import re
import sys
import xml.etree.ElementTree as ET

root = ET.fromstring(sys.stdin.buffer.read())
systems = root.findall("operatingsystem")
if len(systems) != 1:
    raise SystemExit("expected exactly one Ubuntu guest operating system")
system = systems[0]
if system.findtext("distro") != "ubuntu":
    raise SystemExit("base image is not Ubuntu")
expected_arch = "x86_64" if sys.argv[1] == "x64" else "aarch64"
if system.findtext("arch") != expected_arch:
    raise SystemExit("base image architecture does not match the requested architecture")
device = system.findtext("root")
if not device or not re.fullmatch(r"/dev/(?:sd[a-z][0-9]+|vd[a-z][0-9]+|nvme[0-9]+n[0-9]+p[0-9]+)", device):
    raise SystemExit("Ubuntu root filesystem is not on a partition")
filesystem = next((item for item in system.findall("./filesystems/filesystem") if item.get("dev") == device), None)
if filesystem is None or filesystem.findtext("type") != "ext4":
    raise SystemExit("Ubuntu root filesystem must be ext4")
print(device)
' "$arch"
}

root_partition=$(inspect_root_partition "$scratch/$ubuntu_file") || fail "could not identify the Ubuntu root partition in the base image."

provision_script=$scratch/provision.sh
cat > "$provision_script" <<EOF
#!/bin/bash
set -Eeuo pipefail
export DEBIAN_FRONTEND=noninteractive
export HOME=/root
node_arch='$node_arch'
pnpm_version='$pnpm_version'
node_dir="/opt/node-v24.20.0-linux-\$node_arch"
rust_target='$rust_target'

# The libguestfs appliance uses this QEMU user-network layout.
ip link set dev eth0 up
ip address replace 169.254.2.15/16 dev eth0
ip route replace default via 169.254.2.2 dev eth0

resolver_kind=missing
resolver_saved=
if [ -L /etc/resolv.conf ]; then
  resolver_kind=link
  resolver_saved=\$(readlink /etc/resolv.conf)
elif [ -e /etc/resolv.conf ]; then
  resolver_kind=file
  test ! -e /tmp/gitedge-original-resolv.conf
  cp -a /etc/resolv.conf /tmp/gitedge-original-resolv.conf
fi
rm -f /etc/resolv.conf
printf 'nameserver 169.254.2.3\noptions timeout:2 attempts:3\n' > /etc/resolv.conf

apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl git git-lfs sudo xz-utils tar \
  build-essential clang cmake ninja-build pkg-config libssl-dev libffi-dev \
  python3 python3-pip python3-venv python-is-python3 \
  musl-tools qemu-guest-agent

tar -xJf /tmp/node.tar.xz -C /opt
ln -sfn "\$node_dir" /opt/node
[[ -x "\$node_dir/bin/node" ]]
export PATH="/opt/node/bin:\$node_dir/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
for command_name in node npm npx corepack; do
  if [[ -x "/opt/node/bin/\$command_name" ]]; then
    ln -sf "/opt/node/bin/\$command_name" "/usr/local/bin/\$command_name"
  fi
done
[[ "\$(node --version)" == v24.20.0 ]]
npm install --global --prefix "\$node_dir" --no-audit --no-fund "pnpm@\$pnpm_version"
for command_name in pnpm pnpx; do
  [[ -x "\$node_dir/bin/\$command_name" ]]
  ln -sf "\$node_dir/bin/\$command_name" "/usr/local/bin/\$command_name"
done
[[ "\$(pnpm --version)" == "\$pnpm_version" ]]

export CARGO_HOME=/root/.cargo
export RUSTUP_HOME=/root/.rustup
chmod 0700 /tmp/rustup-init
/tmp/rustup-init -y --no-modify-path --profile default --default-toolchain 1.99.1
export PATH="\$CARGO_HOME/bin:\$PATH"
[[ "\$(rustup --version)" == rustup\ 1.29.2* ]]
rustup target add --toolchain 1.99.1 "\$rust_target"
[[ "\$(rustc --version)" == rustc\ 1.99.1* ]]
rustup target list --installed | grep -Fx "\$rust_target" >/dev/null
for command_name in cargo rustc rustup rustfmt clippy-driver cargo-clippy rustdoc; do
  [[ -x "\$CARGO_HOME/bin/\$command_name" ]]
  ln -sf "\$CARGO_HOME/bin/\$command_name" "/usr/local/bin/\$command_name"
done
cat > /root/.cargo/config.toml <<EOF_RUST
[target.\$rust_target]
linker = "musl-gcc"
EOF_RUST

install -d -o root -g root -m 0755 /opt/gitedge-runtime
tar -xf /tmp/runtime.tar -C /opt/gitedge-runtime --strip-components=1 --no-same-owner --no-same-permissions
cd /opt/gitedge-runtime
pnpm install --prod --frozen-lockfile
(cd scripts/signing && pnpm install --prod --frozen-lockfile)

install -d -o root -g root -m 0700 /opt/gitedge-job
install -d -o root -g root -m 0755 /opt/actions-runner
tar -xzf /tmp/actions-runner.tar.gz -C /opt/actions-runner
bash /opt/actions-runner/bin/installdependencies.sh
systemctl --root=/ enable qemu-guest-agent.service
systemctl --root=/ enable systemd-networkd.service
rm -f /etc/netplan/50-cloud-init.yaml
install -d -o root -g root -m 0755 /etc/systemd/network
cat > /etc/systemd/network/10-gitedge-network.network <<'NETWORK'
[Match]
Name=en* eth*

[Network]
DHCP=ipv4
NETWORK

for package_name in cloud-init cloud-initramfs-copymods cloud-initramfs-dyn-netconf openssh-server; do
  status=\$(dpkg-query -W -f='\${db:Status-Status}' "\$package_name" 2>/dev/null || true)
  if [[ "\$status" == installed ]]; then apt-get purge -y "\$package_name"; fi
done
systemctl --root=/ mask ssh.service ssh.socket sshd.service || true
rm -rf /etc/cloud /var/lib/cloud /root/.ssh /home/ubuntu/.ssh
rm -f /etc/ssh/ssh_host_* /opt/actions-runner/.runner /opt/actions-runner/.credentials \
  /opt/actions-runner/.credentials_rsaparams /opt/actions-runner/.service /opt/actions-runner/.env
rm -rf /opt/actions-runner/_diag /opt/actions-runner/_work /opt/actions-runner/_temp
if id ubuntu >/dev/null 2>&1; then passwd -l ubuntu; fi
passwd -l root

truncate -s 0 /etc/machine-id
rm -f /var/lib/dbus/machine-id /var/lib/systemd/random-seed
install -d -o root -g root -m 0755 /var/lib/dbus
ln -s /etc/machine-id /var/lib/dbus/machine-id
apt-get autoremove -y --purge
rm -f /etc/resolv.conf
case "\$resolver_kind" in
  link) ln -s "\$resolver_saved" /etc/resolv.conf ;;
  file) mv /tmp/gitedge-original-resolv.conf /etc/resolv.conf ;;
  missing) ;;
esac
apt-get clean
rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb \
  /root/.cache /root/.npm /root/.local/share/pnpm/store \
  /root/.cargo/registry /root/.cargo/git /root/.rustup/downloads /root/.rustup/tmp \
  /tmp/* /var/tmp/*
EOF
chmod 0600 "$provision_script"

run_host_tool qemu-img create -f qcow2 "$staged" 40G >/dev/null
run_host_tool virt-resize --format qcow2 --unknown-filesystems ignore \
  --expand "$root_partition" --no-expand-content "$scratch/$ubuntu_file" "$staged"
resized_root_partition=$(inspect_root_partition "$staged") || fail "could not identify the Ubuntu root partition in the resized image."
filesystem_epoch=$(date -u +%s)
[[ "$filesystem_epoch" =~ ^[0-9]+$ ]] || fail "could not read the host UTC epoch."
run_host_tool guestfish --rw --format=qcow2 -a "$staged" run : \
  debug sh "date -u -s @$filesystem_epoch" : \
  e2fsck-f "$resized_root_partition" : resize2fs "$resized_root_partition"
provision_epoch=$(date -u +%s)
[[ "$provision_epoch" =~ ^[0-9]+$ ]] || fail "could not read the host UTC epoch."
run_host_tool virt-customize --network --smp 4 --memsize 4096 \
  --format qcow2 -a "$staged" \
  --upload "$scratch/runtime.tar:/tmp/runtime.tar" \
  --upload "$scratch/$node_file:/tmp/node.tar.xz" \
  --upload "$scratch/$runner_file:/tmp/actions-runner.tar.gz" \
  --upload "$scratch/$rustup_file:/tmp/rustup-init" \
  --upload "$provision_script:/tmp/gitedge-provision.sh" \
  --run-command "date -u -s @$provision_epoch" \
  --run-command "/bin/bash /tmp/gitedge-provision.sh" --no-logfile
run_host_tool qemu-img check "$staged"
image_info=$(run_host_tool qemu-img info --output=json "$staged")
run_host_tool python3 - "$image_info" <<'PY' || fail "final runner image did not pass qcow2 size/independence validation."
import json
import sys

info = json.loads(sys.argv[1])
if (
    info.get("format") != "qcow2"
    or info.get("virtual-size") != 40 * 1024**3
    or info.get("backing-filename")
):
    raise SystemExit(1)
PY
chmod 0444 "$staged"
ln -- "$staged" "$output_path" || fail "could not publish the output image without overwriting an existing file."
rm -f -- "$staged"
staged=
printf 'Built immutable Linux runner image: %s\n' "$output_path"
