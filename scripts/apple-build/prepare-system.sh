#!/usr/bin/env bash
# Builds the pinned iDroid kernel and stages macOS, Xcode, Node and XcodeGen under /bench.
set -euo pipefail
IDROID_COMMIT=3dab29335d2776e1a44a693fe1d9b11b10350d41
ACTION_COMMIT=06cedbf79494d5093870bc0a1c5e0f9b0b9dceef
XCODE_SHA256=c04a30720cd197c880d288b67346fccc023b634e8106d0053c4f115c22db745d
METAL_SHA256=d3fcf4389ee0edd6821f0884a521d584800cf27ec87fbd7c8c39c7f52e9a3576
NODE_VERSION=v24.24.0
XCODEGEN_VERSION=2.49.1
XCODEGEN_SHA256=85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b
work=/bench
root=$work/root
mkdir -p "$work/dl" "$work/action"

checkout() {
  git init -q "$3"
  git -C "$3" fetch -q --depth 1 "https://github.com/$1.git" "$2"
  git -C "$3" checkout -q FETCH_HEAD
}
checkout owngoal-dev/xcodebuild-linux-action-arm64 "$ACTION_COMMIT" "$work/action"
checkout tiann/iDroid "$IDROID_COMMIT" "$work/iDroid"
scripts=$work/action/scripts
chmod +x "$scripts"/*

# Apple's CDN rejects suffix ranges, so ask for the length first.
python3 - "$scripts/fetch-macos-firmware.py" <<'P'
import sys
path = sys.argv[1]
text = open(path).read()
old = "    tail = http_range(url, 0, tail=65536)\n"
new = '''    head = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "iDroid-CI/1.0"})
    with urllib.request.urlopen(head, timeout=60) as r:
        total = int(r.headers["Content-Length"])
    tail = http_range(url, total - 65536, total - 1)
'''
assert text.count(old) == 1
open(path, "w").write(text.replace(old, new))
P

assets=https://github.com/owngoal-dev/xcodebuild-linux-action-arm64/releases/download/toolchain-xcode-27.3
"$scripts/setup-idroid-macos.sh" "$work"
curl -fsSL --retry 3 "$assets/xcode-27.3-metal.tar.zst" -o "$work/dl/metal.tar.zst"
echo "$METAL_SHA256  $work/dl/metal.tar.zst" | sha256sum -c
zstd -dc "$work/dl/metal.tar.zst" | tar -xf - -C "$root"
rm "$work/dl/metal.tar.zst"
curl -fsSL --retry 3 "$assets/xcode-27.3-trimmed.tar.zst" -o "$work/dl/xcode.tar.zst"
TOOLCHAIN_MODE=url TOOLCHAIN_URL="file://$work/dl/xcode.tar.zst" TOOLCHAIN_SHA256="$XCODE_SHA256" \
  "$scripts/fetch-toolchain.sh" "$root" "$work/build-ikernel/ikernel"
rm -r "$work/dl"

# The audio daemons spin without hardware and take CPU from the build.
python3 - "$root" <<'P'
import os, plistlib, sys
root = sys.argv[1]
path = root + "/System/Library/xpc/launchd.plist"
with open(path, "rb") as f:
    data = plistlib.load(f)
for key in [k for k in data["LaunchDaemons"] if "coreaudiod" in k or "audiomxd" in k]:
    del data["LaunchDaemons"][key]
    if os.path.exists(root + key):
        os.remove(root + key)
os.chmod(path, 0o644)
with open(path, "wb") as f:
    plistlib.dump(data, f, fmt=plistlib.FMT_BINARY)
os.chmod(path, 0o444)
P

mkdir -p "$root/opt/tools/node"
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-darwin-arm64.tar.gz" \
  | tar -xz --strip-components=1 -C "$root/opt/tools/node"
curl -fsSL "https://github.com/yonaskolb/XcodeGen/releases/download/$XCODEGEN_VERSION/xcodegen.zip" -o /tmp/xcodegen.zip
echo "$XCODEGEN_SHA256  /tmp/xcodegen.zip" | sha256sum -c
unzip -q /tmp/xcodegen.zip -d "$root/opt/tools"
rm /tmp/xcodegen.zip
printf '[safe]\n\tdirectory = *\n' > "$root/var/root/.gitconfig"
rm -rf "$root/work"/*
