# Linux VM runner prerequisites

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

`build-linux-image.sh <x64|arm64> <committed-runtime.tar> <output.qcow2>` builds
a standalone, sparse 40 GiB qcow2 image. Run it on Linux on the same CPU
architecture as the image. The builder requires an accessible `/dev/kvm`,
`qemu-img`, `virt-customize`, `virt-inspector`, `virt-resize`,
`libguestfs-test-tool`, Python 3, `curl`, and `sha256sum`. It validates the
libguestfs appliance before downloading anything and forces libguestfs KVM;
missing KVM or appliance support is an error. It never installs tools on the
host or executes the guest runtime there.

Pass a tar created from a committed GitEdge revision with `git archive`. The
archive must contain only the broker runtime files accepted by the builder,
including the root and signing package manifests/lockfiles, `scripts/runner-*`,
`scripts/actions-runner.mjs`, `scripts/runner-vm` source, `scripts/signing`
source, and the scheduling contract. The builder rejects path traversal, links,
state/credential paths, and files outside that runtime allowlist. Do not put
registration tokens, broker state, credentials, SSH material, or local
`node_modules` in the archive.
The allowlist includes the runtime's public `developer-id-g2.cer` trust anchor;
private signing keys and certificates are rejected.

For a commit that contains the shared guest helper, an example source archive is:

```sh
git archive --format=tar --prefix=gitedge/ "$COMMIT" \
  package.json pnpm-lock.yaml scripts/actions-runner.mjs 'scripts/runner-*.mjs' \
  ':(glob)scripts/runner-vm/*.mjs' ':(glob)scripts/runner-vm/*.py' \
  ':(glob)scripts/runner-vm/*.ps1' scripts/signing \
  packages/contracts/runner-scheduling.mjs src/worker/common/readText.ts \
  > runtime.tar
scripts/runner-vm/build-linux-image.sh x64 runtime.tar /var/lib/gitedge/images/linux-x64.qcow2
```

The inputs are pinned and checked against their publishers' SHA-256 lists:

- Ubuntu Server 24.04 cloud image release `20261017`, amd64 or arm64, from the
  [immutable Ubuntu release directory](https://cloud-images.ubuntu.com/releases/releases/noble/release-20261017/)
  and its [SHA256SUMS](https://cloud-images.ubuntu.com/releases/releases/noble/release-20261017/SHA256SUMS).
- Node.js `24.20.0` Linux x64/arm64 tarballs from the
  [official release checksums](https://nodejs.org/download/release/v24.20.0/SHASUMS256.txt).
- GitHub Actions runner `2.338.2` Linux x64/arm64 tarballs from the
  [official runner release](https://github.com/actions/runner/releases/tag/v2.338.2).

The image includes Git, Git LFS, sudo, Python 3, Ubuntu's Rust/Cargo/rustfmt/
Clippy packages, Node.js 24, the project-pinned pnpm version, production
dependencies for both runtime packages, the verified Actions runner, and
QEMU guest agent. It creates `/opt/gitedge-job` for job files. The runner is
not configured or registered in the image. Build-time archives and package
caches, cloud-init metadata state, SSH server/host keys, machine ID and random
seed are cleared before publication. The root password is locked; QEMU guest
agent still executes guest operations as root.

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
not forwarded. Direct outbound network access is required.

The builder uses libguestfs `virt-inspector` to locate the Ubuntu root
partition, `virt-resize --expand` to grow it into the 40 GiB disk, then
`virt-customize --upload` and `--run` to install the verified runtime inside
the guest. See the [virt-customize manual](https://libguestfs.org/virt-customize.1.html),
[virt-inspector manual](https://libguestfs.org/virt-inspector.1.html),
[virt-resize manual](https://libguestfs.org/virt-resize.1.html), and
[libguestfs KVM backend settings](https://libguestfs.org/guestfs.3.html).
