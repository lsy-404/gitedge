#!/bin/bash
# Run on the distribution Mac with an Apple account signed in to Xcode.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

fail() { echo "$*" >&2; exit 1; }
value() { plutil -extract "$2" raw -o - "$1"; }
[[ $# -ge 2 && $# -le 4 ]] || fail "Usage: bash gitedge-ios.sh CONFIG.json APP.ipa [ORIGINAL.xcarchive] [--upload]"
plan=$1
ipa=$2
[[ -f "$plan" && -f "$ipa" ]] || fail "Select the distribution configuration and its signed IPA."
mode=$(value "$plan" mode)
team=$(value "$plan" teamId)
bundle=$(value "$plan" bundleId)
version=$(value "$plan" version)
digest=$(value "$plan" sha256)
[[ $team =~ ^[A-Z0-9]{10}$ && $bundle =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$ &&
   $digest =~ ^[a-f0-9]{64}$ ]] || fail "Invalid GitEdge signing configuration."
destination='export'
case "$mode" in
  development) [[ $# == 2 ]] || fail "Development only requires the signed IPA." ;;
  ad-hoc) method='release-testing' ;;
  app-store) method='app-store-connect' ;;
  testflight-internal|testflight-external) method='app-store-connect'; destination=upload ;;
  *) fail "Unsupported iOS distribution mode." ;;
esac
if [[ $# == 4 ]]; then
  [[ "$destination" == upload && "$4" == --upload ]] || fail "Only TestFlight accepts --upload."
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/gitedge-ios.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
[[ $(shasum -a 256 < "$ipa" | awk '{print $1}') == "$digest" ]] || fail "The IPA does not match the selected signing request."
ditto -x -k "$ipa" "$work"
apps=("$work"/Payload/*.app)
[[ "${#apps[@]}" == 1 && -d "${apps[0]}" ]] || fail "Expected one application."
app="${apps[0]}"
codesign --verify --deep --strict "$app"
codesign --verify --strict -R "=anchor apple generic and certificate leaf[subject.OU] = \"$team\" and identifier \"$bundle\"" "$app"
[[ $(value "$app/Info.plist" CFBundleIdentifier) == "$bundle" &&
   $(value "$app/Info.plist" CFBundleShortVersionString) == "$version" ]] || fail "Unexpected application or version."
build=$(value "$app/Info.plist" CFBundleVersion)
[[ $build =~ ^[0-9]+(\.[0-9]+){0,2}$ ]] || fail "Invalid build number."
echo "Verified $bundle $version ($build) for team $team."
if [[ $mode == development ]]; then
  echo "Development IPA ready: $ipa"
  exit 0
fi

[[ $# -ge 3 && -d "$3" && "$3" == *.xcarchive ]] || fail "Select the original Xcode archive."
source=$3
info="$source/Info.plist"
[[ $(value "$info" ApplicationProperties.CFBundleIdentifier) == "$bundle" &&
   $(value "$info" ApplicationProperties.CFBundleShortVersionString) == "$version" &&
   $(value "$info" ApplicationProperties.CFBundleVersion) == "$build" &&
   $(value "$info" ApplicationProperties.ApplicationPath) == "Applications/$(basename "$app")" ]] ||
  fail "The original archive does not match this IPA."

binary_uuid() { xcrun dwarfdump --uuid "$1" | awk '/\(arm64\)/ {print $2}'; }
for target in "$app" "$app"/PlugIns/*.appex; do
  [[ -d "$target" ]] || continue
  id=$(value "$target/Info.plist" CFBundleIdentifier)
  [[ $id == "$bundle" || $id == "$bundle".* ]] || fail "Unexpected extension identifier."
  codesign --verify --strict -R "=anchor apple generic and certificate leaf[subject.OU] = \"$team\"" "$target"
  executable=$(value "$target/Info.plist" CFBundleExecutable)
  [[ "$executable" != */* ]] || fail "Invalid executable name."
  uuid=$(binary_uuid "$target/$executable")
  symbols="$source/dSYMs/$(basename "$target").dSYM"
  if [[ -d $symbols ]]; then
    reference=$(binary_uuid "$symbols")
  else
    reference=$(binary_uuid "$source/Products/Applications/${target#"$work/Payload/"}/$executable")
  fi
  [[ -n $uuid && $uuid == "$reference" ]] || fail "Mismatched archive for $id."
done

# Preserve the original metadata and symbols, replacing only the product with GitEdge's signed copy.
archive="$work/Distribution.xcarchive"
mkdir -p "$archive/Products/Applications"
for entry in Info.plist Signatures dSYMs BCSymbolMaps SwiftSupport; do
  if [[ -e "$source/$entry" ]]; then ditto "$source/$entry" "$archive/$entry"; fi
done
identity=$(codesign -dvv "$app" 2>&1 | sed -n 's/^Authority=//p' | sed -n '1p')
[[ $identity == "Apple Development:"* ]] || fail "Expected GitEdge development signing."
plutil -replace ApplicationProperties.SigningIdentity -string "$identity" "$archive/Info.plist"
plutil -replace ApplicationProperties.Team -string "$team" "$archive/Info.plist"
mv "$app" "$archive/Products/Applications/"

options="$work/ExportOptions.plist"
plutil -create xml1 "$options"
plutil -insert method -string "$method" "$options"
plutil -insert teamID -string "$team" "$options"
plutil -insert destination -string "$destination" "$options"
plutil -insert signingStyle -string automatic "$options"
plutil -insert manageAppVersionAndBuildNumber -bool NO "$options"
if [[ $mode == testflight-internal ]]; then
  plutil -insert testFlightInternalTestingOnly -bool YES "$options"
fi
if [[ $destination == upload ]]; then
  directory="$HOME/Library/Developer/Xcode/Archives/$(date +%F)"
  mkdir -p "$directory"
  saved="$directory/$bundle $build $mode.xcarchive"
  if [[ ! -e "$saved" ]]; then
    mv "$archive" "$saved"
    archive="$saved"
    echo "Saved to $saved"
  fi
  if [[ $# != 4 ]]; then
    echo "Prepared for $mode. Repeat with --upload to send the build to Apple."
    exit 0
  fi
  export_path="$work/export"
else
  export_path="$PWD/$bundle-$build-$mode"
  [[ ! -e "$export_path" ]] || fail "Output already exists at $export_path."
fi
echo "Starting $mode for $bundle ($build)."
xcodebuild -exportArchive -archivePath "$archive" -exportPath "$export_path" \
  -exportOptionsPlist "$options" -allowProvisioningUpdates
if [[ $destination == export ]]; then
  echo "Exported to $export_path"
else
  echo "Uploaded to Apple. Check processing and testing groups in App Store Connect."
fi
