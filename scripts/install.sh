#!/usr/bin/env bash
set -euo pipefail

REPO_SLUG="${KOFF_POINTER_REPO_SLUG:-kimjaewoo2233/koff-pointer}"
REPO_URL="${KOFF_POINTER_REPO_URL:-https://github.com/${REPO_SLUG}.git}"
INSTALL_DIR="${KOFF_POINTER_HOME:-$HOME/.koff-pointer}"
REQUESTED_VERSION="${KOFF_POINTER_VERSION:-}"
NO_SETUP=0
FROM_SOURCE=0

for arg in "$@"; do
  case "$arg" in
    --no-setup) NO_SETUP=1 ;;
    --from-source) FROM_SOURCE=1 ;;
    --help|-h)
      echo "Usage: install.sh [--no-setup] [--from-source]"
      echo "Environment: KOFF_POINTER_HOME (default: ~/.koff-pointer), KOFF_POINTER_VERSION (e.g. v0.6.0), KOFF_POINTER_REPO_SLUG"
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

require_cmd node "Install Node.js 20+: https://nodejs.org"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 20 )); then
  echo "Error: Node.js 20+ is required (found v$(node -p 'process.versions.node'))." >&2
  exit 1
fi

install_from_binary_release() {
  command -v curl >/dev/null 2>&1 || return 1
  command -v tar >/dev/null 2>&1 || return 1
  command -v shasum >/dev/null 2>&1 || return 1

  local raw_arch norm_arch api_url meta_json tag ver asset_name
  raw_arch="$(uname -m)"
  if [[ "$raw_arch" == "arm64" || "$raw_arch" == "aarch64" ]]; then
    norm_arch="arm64"
  elif [[ "$raw_arch" == "x86_64" ]]; then
    norm_arch="x64"
  else
    return 1
  fi

  local api_base="${KOFF_POINTER_RELEASE_API_URL:-https://api.github.com}"
  if [[ -n "$REQUESTED_VERSION" ]]; then
    local clean_req="${REQUESTED_VERSION#v}"
    api_url="${api_base}/repos/${REPO_SLUG}/releases/tags/v${clean_req}"
  else
    api_url="${api_base}/repos/${REPO_SLUG}/releases/latest"
  fi

  meta_json="$(curl -fsSL -H 'Accept: application/vnd.github+json' -H 'User-Agent: koff-pointer-installer' "$api_url" 2>/dev/null || true)"
  [[ -n "$meta_json" ]] || return 1

  tag="$(printf '%s' "$meta_json" | node -e 'const fs=require("fs"); try { const d=JSON.parse(fs.readFileSync(0,"utf8")); if (d && d.tag_name) console.log(d.tag_name); } catch {}')"
  [[ -n "$tag" ]] || return 1
  ver="${tag#v}"
  asset_name="koff-pointer-v${ver}-darwin-${norm_arch}.tar.gz"

  local asset_url sums_url
  asset_url="$(printf '%s' "$meta_json" | node -e 'const fs=require("fs"); const n=process.argv[1]; try { const d=JSON.parse(fs.readFileSync(0,"utf8")); const a=(d.assets||[]).find(x=>x.name===n); if (a) console.log(a.browser_download_url); } catch {}' "$asset_name")"
  sums_url="$(printf '%s' "$meta_json" | node -e 'const fs=require("fs"); try { const d=JSON.parse(fs.readFileSync(0,"utf8")); const a=(d.assets||[]).find(x=>x.name==="SHA256SUMS.txt"); if (a) console.log(a.browser_download_url); } catch {}')"
  [[ -n "$asset_url" && -n "$sums_url" ]] || return 1

  local tmp_dir staging_dir backup_dir expected_sha actual_sha
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' RETURN

  echo "[koff-pointer] Downloading prebuilt release ${tag} (${asset_name})..."
  curl -fsSL -H 'User-Agent: koff-pointer-installer' "$sums_url" -o "$tmp_dir/SHA256SUMS.txt"
  curl -fsSL -H 'User-Agent: koff-pointer-installer' "$asset_url" -o "$tmp_dir/$asset_name"

  expected_sha="$(grep -E "[[:space:]]\*?${asset_name}$" "$tmp_dir/SHA256SUMS.txt" | awk '{print tolower($1)}' | head -n 1)"
  if [[ -z "$expected_sha" ]]; then
    echo "Error: SHA-256 entry for ${asset_name} missing in SHA256SUMS.txt." >&2
    exit 1
  fi
  actual_sha="$(shasum -a 256 "$tmp_dir/$asset_name" | awk '{print tolower($1)}')"
  if [[ "$expected_sha" != "$actual_sha" ]]; then
    echo "Error: SHA-256 checksum mismatch for ${asset_name} (expected ${expected_sha}, got ${actual_sha})." >&2
    exit 1
  fi
  echo "[koff-pointer] SHA-256 verified."

  mkdir -p "$(dirname "$INSTALL_DIR")"
  staging_dir="$(dirname "$INSTALL_DIR")/.koff-pointer-staging-$$"
  backup_dir="$(dirname "$INSTALL_DIR")/.koff-pointer-backup-$$"
  rm -rf "$staging_dir"
  mkdir -p "$staging_dir"
  tar -xzf "$tmp_dir/$asset_name" -C "$staging_dir"

  if [[ -f "$INSTALL_DIR/packages/cli/dist/cli.js" ]]; then
    node "$INSTALL_DIR/packages/cli/dist/cli.js" daemon stop >/dev/null 2>&1 || true
  fi

  if [[ -e "$INSTALL_DIR" ]]; then
    rm -rf "$backup_dir"
    mv "$INSTALL_DIR" "$backup_dir"
  fi
  if mv "$staging_dir" "$INSTALL_DIR"; then
    rm -rf "$backup_dir"
  else
    [[ -e "$backup_dir" ]] && mv "$backup_dir" "$INSTALL_DIR"
    rm -rf "$staging_dir"
    exit 1
  fi

  TARGET_DIR="$INSTALL_DIR"
  return 0
}

# 1) Try prebuilt GitHub Release binary first when not inside a local git checkout
IN_LOCAL_REPO=0
if [[ -f "./package.json" && -d "./native/mac-core" ]]; then
  IN_LOCAL_REPO=1
fi

INSTALLED_BINARY=0
if (( IN_LOCAL_REPO == 0 && FROM_SOURCE == 0 )); then
  if install_from_binary_release; then
    INSTALLED_BINARY=1
  else
    echo "[koff-pointer] No prebuilt release archive found for this version/arch; falling back to source build."
  fi
fi

# 2) Source clone / build fallback (or explicit --from-source / in-repo invocation)
if (( INSTALLED_BINARY == 0 )); then
  require_cmd git "Install Xcode Command Line Tools: xcode-select --install"
  require_cmd swift "Install Xcode Command Line Tools: xcode-select --install"

  if ! command -v pnpm >/dev/null 2>&1; then
    if command -v corepack >/dev/null 2>&1; then
      echo "[koff-pointer] Enabling pnpm via corepack..."
      corepack enable pnpm || true
    fi
  fi
  require_cmd pnpm "Install pnpm 10+: npm install -g pnpm@10"

  if (( IN_LOCAL_REPO == 1 )); then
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
fi

cd "$TARGET_DIR"
if (( NO_SETUP == 0 )); then
  echo "[koff-pointer] Auto-configuring detected AI agents (MCP + SKILL.md + CLI shim)..."
  node packages/cli/dist/cli.js setup --apply
fi

echo "[koff-pointer] Stopping any stale background daemon..."
node packages/cli/dist/cli.js daemon stop || true

echo "[koff-pointer] Running doctor check..."
node packages/cli/dist/cli.js doctor || true

if [[ -t 1 ]]; then
  AX_OK="$(node packages/cli/dist/cli.js status 2>/dev/null | node -e 'try { const s = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(s.accessibilityGranted ? "1" : "0"); } catch { console.log("0"); }' || echo "0")"
  if [[ "$AX_OK" != "1" ]]; then
    echo ""
    echo "[koff-pointer] Opening macOS Accessibility settings (toggle 'KoffPointer' ON — 1 switch only)..."
    node packages/cli/dist/cli.js permissions --no-wait || true
  fi
fi

echo ""
echo "[koff-pointer] Done! Restart Claude Code / Codex / Antigravity / Cursor / Claude Desktop to load the MCP tools."
echo "[koff-pointer] Future updates: koff-pointer update (or 'koff-pointer upgrade' / 'pnpm self-update')"
