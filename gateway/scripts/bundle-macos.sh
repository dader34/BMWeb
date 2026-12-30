#!/usr/bin/env bash
# Makes the macOS app, for Apple silicon and Intel in one, and zips it.
#
# - With SIGN_ID and NOTARY_PROFILE set, the app is signed with that
#   Developer ID and notarized by Apple, so it opens without a warning.
#   Without them it is signed ad hoc and macOS blocks its first open.
#
#   scripts/bundle-macos.sh [OUT_DIR]     # default gateway/dist
#
# SIGN_ID is the certificate's name in the keychain ("Developer ID
# Application: NAME (TEAM)"); NOTARY_PROFILE is a profile saved with
# `xcrun notarytool store-credentials`.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$here/dist}"
version="$(sed -n 's/^version = "\(.*\)"/\1/p' "$here/Cargo.toml" | head -1)"
app="$out/BMWeb gateway.app"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$here"
for target in aarch64-apple-darwin x86_64-apple-darwin; do
  cargo build --release --target "$target"
done

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Frameworks"
lipo -create -output "$app/Contents/MacOS/bmweb-gateway" \
  target/aarch64-apple-darwin/release/bmweb-gateway \
  target/x86_64-apple-darwin/release/bmweb-gateway

# loaded into the programming engine, to keep it on the cable
library="$app/Contents/Frameworks/libkeep-on-cable.dylib"
cc -dynamiclib -O2 -Wall -Wextra -Werror -arch arm64 -arch x86_64 -mmacosx-version-min=11.0 \
  -install_name @rpath/libkeep-on-cable.dylib -o "$library" macos/keep-on-cable.c

# the icon file, from the icon the program draws
cargo run --quiet --example icon -- "$work/icon.png"
mkdir "$work/icon.iconset"
for side in 16 32 128 256; do
  sips -z "$side" "$side" "$work/icon.png" --out "$work/icon.iconset/icon_${side}x${side}.png" >/dev/null
  sips -z "$((side * 2))" "$((side * 2))" "$work/icon.png" --out "$work/icon.iconset/icon_${side}x${side}@2x.png" >/dev/null
done
iconutil -c icns "$work/icon.iconset" -o "$app/Contents/Resources/icon.icns"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>BMWeb gateway</string>
  <key>CFBundleDisplayName</key><string>BMWeb gateway</string>
  <key>CFBundleIdentifier</key><string>ink.danner.bmweb.gateway</string>
  <key>CFBundleExecutable</key><string>bmweb-gateway</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSLocalNetworkUsageDescription</key><string>BMWeb gateway finds the car on its Ethernet cable and talks to it.</string>
</dict>
</plist>
PLIST

zip="$out/BMWeb-gateway-macos.zip"
zipped() { rm -f "$zip" && ditto -c -k --keepParent "$app" "$zip"; }
if [ -n "${SIGN_ID:-}" ] && [ -n "${NOTARY_PROFILE:-}" ]; then
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$library"
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$app"
  zipped
  xcrun notarytool submit "$zip" --keychain-profile "$NOTARY_PROFILE" --wait
  # the app carries Apple's ticket, so it opens offline too
  xcrun stapler staple "$app"
else
  codesign --force --sign - "$library"
  codesign --force --sign - "$app"
fi
zipped
echo "app at $app, zip at $zip"
