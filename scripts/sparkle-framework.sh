#!/usr/bin/env bash
# Prepares src-tauri/sparkle/ for a build with tauri.sparkle.conf.json: the
# pinned Sparkle.framework, signed, and Sparkle's tools in bin/.
#
# Needs APPLE_SIGNING_IDENTITY (a Developer ID): the hardened runtime loads
# only a framework of the same team. With APPLE_CERTIFICATE and
# APPLE_CERTIFICATE_PASSWORD (CI) the certificate is used from a temporary
# keychain; without them it must be in a keychain of this Mac.
#
# Tauri signs the framework, but not Autoupdate and Updater.app in it, and
# notarization refuses their ad-hoc signature. So it is signed here first.
# See docs/developer/sparkle-migration.md, "Signing trap".
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=2.10.1
SHA256=1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27
DEST=src-tauri/sparkle

: "${APPLE_SIGNING_IDENTITY:?set it to the Developer ID Application identity}"

work=$(mktemp -d)
keychain=""
old_keychains=()
cleanup() {
  if [ -n "$keychain" ]; then
    [ ${#old_keychains[@]} -eq 0 ] ||
      security list-keychains -d user -s "${old_keychains[@]}"
    security delete-keychain "$keychain" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

archive="${SPARKLE_ARCHIVE:-$work/Sparkle.tar.xz}"
if [ ! -f "$archive" ]; then
  curl -fsSL --retry 3 -o "$archive" \
    "https://github.com/sparkle-project/Sparkle/releases/download/$VERSION/Sparkle-$VERSION.tar.xz"
fi
echo "$SHA256  $archive" | shasum -a 256 -c -
mkdir "$work/x"
tar -xf "$archive" -C "$work/x"

framework="$work/x/Sparkle.framework"
# Only sandboxed apps need the XPC services.
rm -rf "$framework/XPCServices" "$framework/Versions/B/XPCServices"

if [ -n "${APPLE_CERTIFICATE:-}" ]; then
  while IFS= read -r line; do
    line="${line#*\"}"
    old_keychains+=("${line%\"*}")
  done < <(security list-keychains -d user)
  keychain="$work/sparkle.keychain-db"
  password=$(uuidgen)
  security create-keychain -p "$password" "$keychain"
  security unlock-keychain -p "$password" "$keychain"
  security set-keychain-settings -lut 3600 "$keychain"
  (umask 077 && printf %s "$APPLE_CERTIFICATE" | base64 --decode >"$work/cert.p12")
  security import "$work/cert.p12" -k "$keychain" -f pkcs12 \
    -P "${APPLE_CERTIFICATE_PASSWORD:-}" -T /usr/bin/codesign >/dev/null
  rm -f "$work/cert.p12"
  security set-key-partition-list -S apple-tool:,apple:,codesign: \
    -s -k "$password" "$keychain" >/dev/null
  # codesign finds an identity only in the search list.
  security list-keychains -d user -s "$keychain" ${old_keychains[@]+"${old_keychains[@]}"}
fi

for part in /Versions/B/Autoupdate /Versions/B/Updater.app ""; do
  codesign -f -o runtime --timestamp -s "$APPLE_SIGNING_IDENTITY" "$framework$part"
  if ! codesign -dv "$framework$part" 2>&1 | grep '^TeamIdentifier=' | grep -vq 'not set'; then
    echo "Sparkle.framework$part has no team signature" >&2
    exit 1
  fi
done
codesign --verify --deep --strict "$framework"

rm -rf "$DEST/Sparkle.framework" "$DEST/bin"
mv "$framework" "$DEST/Sparkle.framework"
mv "$work/x/bin" "$DEST/bin"
echo "Sparkle $VERSION is ready in $DEST"
