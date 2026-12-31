#!/usr/bin/env bash
# Usage: sudo bash scripts/apple-build/install.sh [--prepare-system]. Installs the Apple build service on an ARM64 Linux host.
set -euo pipefail
((EUID == 0)) || { echo 'Run as root.' >&2; exit 1; }
[[ "$(uname -sm)" == 'Linux aarch64' ]] || { echo 'ARM64 Linux is required.' >&2; exit 1; }
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
state=/var/lib/apple-build
install -d -m 0711 "$state"
podman build -t localhost/apple-build:current .
if [[ "${1:-}" == --prepare-system ]]; then
  rm -rf "$state/system.new"
  install -d -m 0755 -o 1700000000 -g 1700000000 "$state/system.new"
  podman run --rm --uidmap 0:1700000000:65536 --gidmap 0:1700000000:65536 --pids-limit 4000 \
    -v "$state/system.new:/bench" -v "$PWD/prepare-system.sh:/prepare-system.sh:ro" \
    --entrypoint bash localhost/apple-build:current /prepare-system.sh
  mksquashfs "$state/system.new" "$state/system.squashfs.new" -comp zstd -Xcompression-level 9 -b 128K -no-progress -noappend
  rm -rf "$state/system.new"
  mv "$state/system.squashfs.new" "$state/system.squashfs"
fi
install -m 0755 apple-build-server /usr/local/libexec/apple-build-server
install -m 0755 apple-build /usr/local/bin/apple-build
install -d -m 0755 /usr/local/lib/apple-build
unsquashfs -cat "$state/system.squashfs" action/scripts/prepare-swiftpm-offline.py > /usr/local/lib/apple-build/prepare-swiftpm.py
chmod 0644 /usr/local/lib/apple-build/prepare-swiftpm.py
install -m 0644 apple-build.socket apple-build@.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now apple-build.socket
