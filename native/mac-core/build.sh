#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="$DIR/bin"
MODULE_CACHE_DIR="$DIR/.build/module-cache"
mkdir -p "$OUT_DIR" "$MODULE_CACHE_DIR"

CLANG_MODULE_CACHE_PATH="$MODULE_CACHE_DIR" \
  swift build -c release --package-path "$DIR"

TMP_BIN="$OUT_DIR/.koff-pointer-daemon.tmp.$$"
cp "$DIR/.build/release/KoffPointerDaemon" "$TMP_BIN"
chmod +x "$TMP_BIN"
codesign --force --sign - "$TMP_BIN" >/dev/null 2>&1 || true
mv -f "$TMP_BIN" "$OUT_DIR/koff-pointer-daemon"
echo "Built $OUT_DIR/koff-pointer-daemon"
