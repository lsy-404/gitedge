# Linux VM runner prerequisites

These instructions cover the standalone libvirt provider. The broker does
not select this provider when scheduling Linux jobs.

Install libvirt with the QEMU system driver, Python 3 with the `libvirt` and
`libvirt_qemu` bindings, `qemu-img`, and the `acl` tools (`setfacl` and
`getfacl`). Configure `qemuUser` to the actual account used by libvirt's QEMU
processes. The broker owns the private `vmRoot`; its parent ACLs must let the
broker and `qemuUser` traverse the path. The provider grants `qemuUser`
traverse-only access to a per-job directory, read/write access to that job's
overlay and NVRAM, and read-only access to the base image. It does not change
ACLs on `vmRoot`, state or credential directories. ACL failures stop VM
creation.

Use an immutable qcow2 base image and a pre-created, active, restricted libvirt
network named by `networkName`. The provider never creates or removes networks.
The guest image must contain Node.js 24, the complete GitEdge runner runtime,
the official platform runner and an enabled QEMU guest agent. It must not
contain runner-registration credentials. Job commands run with root privileges
inside the disposable VM.

x64 requires KVM; it never falls back to emulation. ARM64 requires AAVMF code
and a vars template. Select KVM when available. If ARM64 has no `/dev/kvm`,
select TCG explicitly and verify its performance for the intended jobs.

## Building the base image

`build-linux-image.sh <x64|arm64> <committed-runtime.tar> <output.qcow2>
<kvm|tcg>` builds a standalone, sparse 40 GiB qcow2 image. Run it on Linux on
the same CPU architecture as the image. The builder requires `qemu-img`,
`virt-customize`, `virt-inspector`, `virt-resize`, `libguestfs-test-tool`,
Python 3, `curl`, and `sha256sum`. x64 images require `kvm`; arm64 accepts
explicit `kvm` or `tcg`. KVM requires an accessible `/dev/kvm`; TCG is software
emulation and may be slow. The builder validates the libguestfs appliance with
the selected acceleration before downloading anything and never falls back
between acceleration modes. It never installs tools on the host or executes
the guest runtime there.

Pass a tar created from a committed GitEdge revision with `git archive`. The
archive must contain only the broker runtime files accepted by the builder,
including the [runner kit](../../docs/actions.md#runner-kit-and-launcher) manifest and lockfile, `scripts/runner-*`,
`scripts/actions-runner.mjs`, `scripts/runner-vm` source, `scripts/signing`
source, and the scheduling and signing contracts. The builder rejects path traversal, links,
state/credential paths, and files outside that runtime allowlist. Do not put
registration tokens, broker state, credentials, SSH material, or local
`node_modules` in the archive.
The allowlist includes the runtime's public `developer-id-g2.cer` trust anchor;
private signing keys and certificates are rejected.

Run from the repository root and select the image command for your host.

```sh
git archive --format=tar --prefix=gitedge/ HEAD \
  packages/runner-kit/package.json packages/runner-kit/pnpm-lock.yaml \
  scripts/actions-runner.mjs ':(glob)scripts/runner-*.mjs' \
  scripts/runner-idle-load.py scripts/secure-runner-context.ps1 \
  ':(glob)scripts/runner-vm/*.mjs' ':(glob)scripts/runner-vm/*.py' \
  ':(glob)scripts/runner-vm/*.ps1' scripts/signing \
  packages/contracts/runner-scheduling.mjs packages/contracts/signing-native.mjs \
  > runtime.tar
scripts/runner-vm/build-linux-image.sh x64 runtime.tar /var/lib/gitedge/images/linux-x64.qcow2 kvm
scripts/runner-vm/build-linux-image.sh arm64 runtime.tar /var/lib/gitedge/images/linux-arm64.qcow2 tcg
```

The inputs are pinned and checked against their publishers' SHA-256 lists:

- Ubuntu Server 24.04 cloud image release `20261017`, amd64 or arm64, from the
  [immutable Ubuntu release directory](https://cloud-images.ubuntu.com/releases/releases/noble/release-20261017/)
  and its [SHA256SUMS](https://cloud-images.ubuntu.com/releases/releases/noble/release-20261017/SHA256SUMS).
- Node.js `24.20.0` Linux x64/arm64 tarballs from the
  [official release checksums](https://nodejs.org/download/release/v24.20.0/SHASUMS256.txt).
- GitHub Actions runner `2.338.2` Linux x64/arm64 tarballs from the
  [official runner release](https://github.com/actions/runner/releases/tag/v2.338.2).
- rustup-init `1.29.2` for x86_64/aarch64 Linux from its
  [official archive](https://static.rust-lang.org/rustup/archive/1.29.2/). Its
  official [x86_64 checksum](https://static.rust-lang.org/rustup/archive/1.29.2/x86_64-unknown-linux-gnu/rustup-init.sha256)
  is `5be191e8c70a5007074254cb74d78dbfdd25cd5a61c27de7b8e5410122ec24f4`; the
  [aarch64 checksum](https://static.rust-lang.org/rustup/archive/1.29.2/aarch64-unknown-linux-gnu/rustup-init.sha256)
  is `a9c168dbea81a84671c6b7a5c1795cb0eb699020110d107ddfca427bd797e697`. Rust
  `1.99.1` is installed from the [official Rust release](https://blog.rust-lang.org/2026/10/15/Rust-1.99.1/);
  its [dated channel manifest](https://static.rust-lang.org/dist/2026-10-15/channel-rust-1.99.1.toml)
  lists both architecture-specific musl standard libraries.

The image includes Git, Git LFS, sudo, Python 3, Node.js 24, the project-pinned
pnpm version, Rust 1.99.1 with the default rustup profile and the matching
`x86_64-unknown-linux-musl` or `aarch64-unknown-linux-musl` target, plus
`musl-tools` and production dependencies from the runner kit lockfile. Node/npm/
pnpm/pnpx and Rust tool shims are reachable through `/usr/local/bin` for QGA
commands. The official Actions runner and QEMU guest agent are also included.
It creates `/opt/gitedge-job` for job files. The runner is not configured or
registered in the image. Build-time archives and package caches, including
Cargo registry/git data and rustup downloads, cloud-init metadata state, SSH
server/host keys, machine ID and random seed are cleared before publication.
The installed Rust toolchain remains under `/root/.rustup`; the root password
is locked while QEMU guest agent can still execute guest operations as root.

Keep `vmRoot` separate from broker credentials and state, for example under
`/var/lib/gitedge/runner-vms/<broker-id>`. The broker's `.broker-owner.json`
binds that directory to one broker state; do not place it below a private
credential directory that the libvirt QEMU account must traverse.

The image enables DHCP on `en*` and `eth*` interfaces and removes cloud-init,
including its generated network file. The pre-created restricted libvirt
network must provide DHCP and the required job egress.

The builder needs outbound access for the pinned downloads, Ubuntu package
repositories, npm and the guest's package installation. It leaves the final
image at the requested path with read-only mode; the provider grants libvirt's
QEMU process only the required read access. This script does not create or
register a VM. ARM guest TCG remains an explicit runtime setting when KVM is
unavailable and requires a separate performance check.

The curl, libguestfs, QEMU and Python helpers run with a temporary home and a
minimal environment; host credential variables and the SSH-agent socket are
not forwarded. Direct outbound network access is required. During provisioning
the libguestfs appliance uses its isolated QEMU user network; the builder
temporarily configures that appliance and the guest resolver, then restores the
guest's original resolver before publication. It does not change host network
settings. The user-network DNS and address layout follows the
[QEMU user networking documentation](https://www.qemu.org/docs/master/system/devices/net.html).

The builder uses libguestfs `virt-inspector` to locate the Ubuntu root
partition, `virt-resize --expand --no-expand-content` to size the partition,
then inspects the resized image again and uses `guestfish` to check and expand
the root filesystem. The builder sets the isolated appliance clock from a fresh
host UTC epoch before filesystem checks and before guest provisioning.
`virt-customize --upload` and `--run-command` install the verified runtime
inside the guest. See the [virt-customize manual](https://libguestfs.org/virt-customize.1.html),
[virt-inspector manual](https://libguestfs.org/virt-inspector.1.html),
[virt-resize manual](https://libguestfs.org/virt-resize.1.html), and
[libguestfs backend settings](https://libguestfs.org/guestfs.3.html), including
`force_kvm` and `force_tcg`.
