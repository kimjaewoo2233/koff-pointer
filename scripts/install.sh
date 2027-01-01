#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${KOFF_POINTER_REPO_URL:-https://github.com/kimjaewoo2233/koff-pointer.git}"
INSTALL_DIR="${KOFF_POINTER_HOME:-$HOME/.koff-pointer}"
NO_SETUP=0

for arg in "$@"; do
  case "$arg" in
    --no-setup) NO_SETUP=1 ;;
    --help|-h)
      echo "Usage: install.sh [--no-setup]"
      echo "Environment: KOFF_POINTER_HOME (default: ~/.koff-pointer), KOFF_POINTER_REPO_URL"
      exit 0
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: scripts/install.sh is for macOS. On Windows, run scripts/install.ps1." >&2
  exit 1
fi

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: '$1' is required. $2" >&2
    exit 1
  fi
}

require_cmd git "Install Xcode Command Line Tools: xcode-select --install"
require_cmd node "Install Node.js 20+: https://nodejs.org"
require_cmd swift "Install Xcode Command Line Tools: xcode-select --install"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 20 )); then
  echo "Error: Node.js 20+ is required (found v$(node -p 'process.versions.node'))." >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  if command -v corepack >/dev/null 2>&1; then
    echo "[koff-pointer] Enabling pnpm via corepack..."
    corepack enable pnpm || true
  fi
fi
require_cmd pnpm "Install pnpm 10+: npm install -g pnpm@10"

# Use current repo if invoked inside an existing koff-pointer clone
if [[ -f "./package.json" && -d "./native/mac-core" ]]; then
  TARGET_DIR="$(pwd)"
  echo "[koff-pointer] Installing in existing repository: $TARGET_DIR"
  if [[ -d "$TARGET_DIR/.git" ]]; then
    CUR_BRANCH="$(git -C "$TARGET_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")"
    DIRTY="$(git -C "$TARGET_DIR" status --porcelain --untracked-files=no 2>/dev/null || echo "")"
    if [[ "$CUR_BRANCH" == "main" && -z "$DIRTY" ]]; then
      echo "[koff-pointer] Updating clean main checkout..."
      git -C "$TARGET_DIR" pull --ff-only
    else
      echo "[koff-pointer] Local edits or non-main branch detected; building current checkout without git pull."
    fi
  fi
else
  TARGET_DIR="$INSTALL_DIR"
  if [[ -d "$TARGET_DIR/.git" ]]; then
    echo "[koff-pointer] Updating existing clone at $TARGET_DIR..."
    git -C "$TARGET_DIR" pull --ff-only
  else
    echo "[koff-pointer] Cloning $REPO_URL -> $TARGET_DIR..."
    mkdir -p "$(dirname "$TARGET_DIR")"
    git clone "$REPO_URL" "$TARGET_DIR"
  fi
fi

cd "$TARGET_DIR"
echo "[koff-pointer] Installing workspace dependencies..."
pnpm install --frozen-lockfile

echo "[koff-pointer] Building native macOS Swift daemon (120Hz overlay)..."
pnpm build:native

echo "[koff-pointer] Building core, CLI, MCP server, and Pointer Studio..."
pnpm build

if (( NO_SETUP == 0 )); then
  echo "[koff-pointer] Auto-configuring detected AI agents (MCP + SKILL.md)..."
  node packages/cli/dist/cli.js setup --apply
fi

echo "[koff-pointer] Stopping any stale background daemon..."
node packages/cli/dist/cli.js daemon stop || true

echo "[koff-pointer] Running doctor check..."
node packages/cli/dist/cli.js doctor || true

echo ""
echo "[koff-pointer] Done! Restart Claude Code / Codex / Antigravity / Cursor / Claude Desktop to load the MCP tools."
echo "[koff-pointer] Future updates: koff-pointer update (or 'pnpm self-update' in $TARGET_DIR)"
