#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="$DIR/bin"
MODULE_CACHE_DIR="$DIR/.build/module-cache"
mkdir -p "$OUT_DIR" "$MODULE_CACHE_DIR"

CLANG_MODULE_CACHE_PATH="$MODULE_CACHE_DIR" \
  swift build -c release --package-path "$DIR"

VERSION="$(node -p "require('$DIR/../../package.json').version" 2>/dev/null || echo "0.5.4")"
BUNDLE_ID="com.koff-pointer.daemon"
APP_DIR="$OUT_DIR/KoffPointer.app"
TMP_APP="$OUT_DIR/.KoffPointer.app.tmp.$$"
trap 'rm -rf "$TMP_APP"' EXIT

mkdir -p "$TMP_APP/Contents/MacOS"
cp "$DIR/.build/release/KoffPointerDaemon" "$TMP_APP/Contents/MacOS/koff-pointer-daemon"
chmod 0755 "$TMP_APP/Contents/MacOS/koff-pointer-daemon"

cat > "$TMP_APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleName</key>
  <string>KoffPointer</string>
  <key>CFBundleDisplayName</key>
  <string>KoffPointer</string>
  <key>CFBundleExecutable</key>
  <string>koff-pointer-daemon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
EOF

detect_codesign_identity() {
  if [[ -n "${KOFF_POINTER_CODESIGN_IDENTITY:-}" ]]; then
    echo "$KOFF_POINTER_CODESIGN_IDENTITY"
    return 0
  fi
  local identities
  identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"
  for pattern in "KoffPointer Local Signing" "Developer ID Application" "Apple Development"; do
    local found
    found="$(printf '%s\n' "$identities" | grep "$pattern" | head -n 1 | sed -n 's/.*"\(.*\)".*/\1/p' || true)"
    if [[ -n "$found" ]]; then
      echo "$found"
      return 0
    fi
  done
  return 1
}

SIGN_IDENTITY="$(detect_codesign_identity || true)"
if [[ -n "$SIGN_IDENTITY" ]]; then
  if codesign --force --deep --sign "$SIGN_IDENTITY" --identifier "$BUNDLE_ID" "$TMP_APP" >/dev/null 2>&1; then
    echo "Signed KoffPointer.app with identity: $SIGN_IDENTITY"
  else
    codesign --force --deep --sign - --identifier "$BUNDLE_ID" "$TMP_APP" >/dev/null 2>&1 || true
    echo "Signed KoffPointer.app with ad-hoc fallback ($SIGN_IDENTITY unavailable)"
  fi
else
  codesign --force --deep --sign - --identifier "$BUNDLE_ID" "$TMP_APP" >/dev/null 2>&1 || true
fi

rm -rf "$APP_DIR"
mv "$TMP_APP" "$APP_DIR"
trap - EXIT
ln -sfn "KoffPointer.app/Contents/MacOS/koff-pointer-daemon" "$OUT_DIR/koff-pointer-daemon"
echo "Built $APP_DIR (symlink: $OUT_DIR/koff-pointer-daemon)"
