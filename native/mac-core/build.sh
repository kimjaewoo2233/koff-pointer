#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="$DIR/bin"
MODULE_CACHE_DIR="$DIR/.build/module-cache"
mkdir -p "$OUT_DIR" "$MODULE_CACHE_DIR"

CLANG_MODULE_CACHE_PATH="$MODULE_CACHE_DIR" \
  swift build -c release --package-path "$DIR"

cp "$DIR/.build/release/KoffPointerDaemon" "$OUT_DIR/koff-pointer-daemon"
chmod +x "$OUT_DIR/koff-pointer-daemon"
echo "Built $OUT_DIR/koff-pointer-daemon"
