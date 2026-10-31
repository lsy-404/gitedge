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
