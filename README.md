<p align="center">
  <img src="./apps/studio/public/koff-pointer-icon.png" alt="koff-pointer icon" width="88" />
</p>

<h1 align="center">koff-pointer</h1>

<p align="center">
  Open-source <strong>cross-platform (macOS &amp; Windows)</strong> desktop agent runtime with <strong>120Hz human-like virtual cursors</strong>, <strong>customizable multi-session skins</strong>, <strong>on-device Vision OCR fallback</strong>, and <strong>~20× fewer tokens on complex multi-app workflows</strong> (up to <strong>99.8%</strong> incremental diff reduction).
</p>

<p align="center">
  <strong>English</strong> | <a href="./README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://glama.ai/mcp/servers/kimjaewoo2233/koff-pointer"><img src="https://glama.ai/mcp/servers/kimjaewoo2233/koff-pointer/badges/score.svg" alt="Glama MCP Score" /></a>
  <a href="https://github.com/kimjaewoo2233/koff-pointer/actions/workflows/ci.yml"><img src="https://github.com/kimjaewoo2233/koff-pointer/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
</p>

<p align="center">
  <img src="./docs/assets/koff-hero-showcase.svg" alt="koff-pointer 120Hz virtual cursor &amp; -95.1% token benchmark showcase" width="100%" />
</p>

---

## Why `koff-pointer`?

Headless desktop agents click invisibly, steal your physical cursor, and dump raw Accessibility trees into LLM context windows. **`koff-pointer` solves all three**:

- **Visible 120Hz Virtual Cursors & Spotlight Highlights**: Renders per-display click-through overlays (`.screenSaver` level, `ignoresMouseEvents = true`) driven by Fitts's Law, 5th-order Minimum-Jerk easing, asymmetric Cubic Bézier sweeps, overshoot, damped micro-tremor, and `0.42s` target spotlight frames.
- **Physical Mouse Untouched**: Executes semantic actions via macOS `AXUIElement` (`kAXPressAction`/`kAXFocusedAttribute`) and Windows `UIAutomation` (`InvokePattern`/`TogglePattern`/`SetFocus`) directly, falling back to save/restore `CGEvent` / `SendInput` only when required.
- **Multi-Session Skins & Window-Scoped Locks**: Run distinct virtual cursors (8 curated presets via `resolveSkinPreset`) across multiple displays simultaneously with TTL-based `app` or `app#windowId` locks, an `NSCondition` wait queue (`waitMs`), and automatic Human-Takeover yield.
- **On-Device Vision OCR Hybrid**: For Canvas/Metal apps (e.g., Blender) with sparse AX trees, opt-in `ScreenCaptureKit` + Apple `Vision` OCR emits `@v1..@vN` (`ocr_text`) refs strictly in memory with zero disk writes.
- **4-Layer Token Optimization (v2)**: Prune invalid/duplicate nodes into a compact DSL with non-destructive `lnk` folding, transmit FNV-1a incremental diffs automatically (`mode: "auto"`), retrieve Korean/English intent Top-K targets, and execute 11-action atomic batches in a single round-trip.
- **SafetyGuard & Zero-Dependency Native Cores**: Protects password managers by default, redacts password fields, writes optional redacted JSONL audit logs, and compiles with **zero external native dependencies** — SwiftPM on macOS (`AppKit`, `CoreGraphics`, `QuartzCore`, `ApplicationServices`, `Foundation`, `Vision`, `ScreenCaptureKit`, `Carbon`) and `.NET 8` on Windows (`WinForms`, `WPF`, `UIAutomation`, zero NuGet packages). Ships with an MCP server (`@koff-pointer/mcp`) with zero MCP SDK dependency.

---

## Live Token-Reduction Benchmark

> **Baseline note**: The 3-app and micro-benchmark tables below were measured on `koff-pointer v0.4.0` (macOS `arm64`). In `v0.5.1`, the same 4-layer Optimizer v2 pipeline is preserved with **`mode: "auto"` as the new default** and 6-tuple (`sessionId`, `appName`, `windowId`, `interactiveOnly`, `maxDepth`, `ocrFallback`) baseline isolation.

### 1. 4-Layer Micro-Benchmark (`Calculator` / `계산기`)

Measured on macOS (`Calculator` / `계산기`, 25 interactive elements, query `"7"`):

| Strategy | Tokens | Saved | Reduction | Output Preview |
| --- | ---: | ---: | ---: | --- |
| Raw AX JSON | `1,892` | `0` | `0%` | Full verbose JSON array |
| Layer 1: Compact DSL | `252` | `1,640` | **`86.7%`** | `@e5 btn "7" [-752,1382]` (`1` pruned) |
| Layer 2: Diff (1 edit) | `16` | `1,877` | **`99.2%`** | `~ @e1 btn "삭제" ="01" [-752,1328]` |
| Layer 2: Diff (unchanged) | `3` | `1,889` | **`99.8%`** | `=unchanged` |
| Layer 3: Top-K (`"7"`) | `56` | `1,836` | **`97.0%`** | `@e5 btn "7"` ranked `#1` (`score: 26.5`) |
| Layer 4: Atomic Batch | `3` steps / `1` turn | `2` turns | **`3×` fewer turns** | `move -> wait -> move` (`712ms`) |

> Notes: `Diff (1 edit)` mutates the first element (`1,893` raw tok → `16` tok, saving `1,877`). Layer 4 `batch` is measured separately with `node packages/cli/dist/cli.js batch`, not `benchmark`.

Reproduce layers 1–3 anytime against any running macOS app:

```bash
node packages/cli/dist/cli.js benchmark Calculator --query "7"
```

### 2. End-to-End Complex Workflow vs. `agent-desktop` (`v1.4.1`)

Live 3-app, multi-session macOS test (same `estimateTokens` metric, 3 displays):
- **Stage A (`Google Chrome`)**: GitHub Trending TypeScript deep DOM (`depth 16`) → `"Date range"` lookup → scroll diff → **`Leonxlnx/cinetic`** drill-down & back (`wait_for`: `81ms`)
- **Stage B (`Calculator`)**: Concurrent dual-session lock + contention check → **13-step single-batch `(128 × 45) + 360 = 6,120`** → `=unchanged` re-checks
- **Stage C (`Blender 5.2.2 LTS`)**: Metal 3D UI — pure AX vs. on-device Vision OCR (**`80` `@vN` targets**) + `@v8 "Modeling"` tab click

| Workload | `agent-desktop` Default | `agent-desktop` Tuned (`-i --compact` + `find`) | `koff-pointer v0.4.0` | Reduction (vs. Tuned) |
| --- | ---: | ---: | ---: | ---: |
| MCP schemas + guide (`tools/list`) | `18,001` (`75` tools) | `18,001` (`75` tools) | **`3,538`** (`2,181` schemas, `6` tools) | **`-80.3%`** |
| Chrome deep DOM (4 checkpoints) | `251,577` | `148,992` | **`6,518`** (`2,276 → 57 → 1,408 → 2,777`) | **`-95.6%`** |
| Calculator 13-step batch (3 checks) | `7,930` | `7,572` | **`258`** (`252 → 3 → 3`) | **`-96.6%`** |
| Blender Metal 3D UI (AX vs. OCR) | `383` *(7 window nodes)* | `304` *(4 window nodes)* | **`927`** *(**`80` OCR `@vN`**; Top-K `62`)* | **Blind → Operable** |
| **Total observation (8 checkpoints)** | **`259,890`** | **`156,868`** | **`7,703`** | **`-95.1%` (`20.4×` leaner)** |
| **Grand total (incl. 1× schemas)** | **`277,891`** | **`174,869`** | **`11,241`** | **`-93.6%` (`15.6×` leaner)** |

> Fairness note: On deep Chromium DOMs, `agent-desktop` returns unbounded trees (`552–1,228` nodes), whereas `koff-pointer` combines a viewport-prioritized `260`-element cap with Compact DSL and FNV-1a incremental `diff`. On `Calculator` (zero truncation), pure DSL + `diff` still saves **`90.0%–99.9%`**, and Chrome scans ran **`~2.3×` faster** (`242–287ms` vs. `552–690ms`). See [docs/BENCHMARK.md](./docs/BENCHMARK.md) for full methodology and per-checkpoint latency.

---

## Architecture

```text
[AI Agents: Claude / Cursor / Antigravity]      [Pointer Studio Web UI]
       │  CLI (`doctor`, `0600` cache) or MCP          │  HTTP (/api/*)
       ▼                                               ▼
  packages/cli · packages/mcp               apps/studio/server.mjs
       └────────────────────────┬──────────────────────┘
                                ▼
                  @koff-pointer/core (TypeScript)
      Skins (8) · Kinematics · Optimizer v2 (auto/fold) · IPC Client
                                │
             AF_UNIX (`/tmp/koff-pointer.sock`, 0600)
          or Windows Named Pipe (`\\.\pipe\koff-pointer-<user>`, SID ACL)
                                ▼
       ┌────────────────────────────────────────────────┐
       │ macOS:   native/mac-core (Swift, 0 deps)       │
       │ Windows: native/win-core (.NET 8, 0 NuGet)     │
       └────────────────────────────────────────────────┘
     ├─ UnixSocketServer / NamedPipeServer (1MiB cap · timeouts)
     ├─ OverlayCompositor   (per-display / UpdateLayeredWindow)
     ├─ MotionPhysics       (Fitts · Minimum-Jerk · Cubic Bézier)
     ├─ CursorRenderer      (arrow · glass · ring · dot · custom-svg)
     ├─ SessionCoordinator  (app#windowId locks · HumanTakeoverMonitor)
     ├─ SafetyGuard         (deny list · password redaction · audit log)
     ├─ RefStore            (per-session/app @eN AX/UIA + @vN OCR refs)
     ├─ VisionOcrBridge     (macOS ScreenCaptureKit + Vision OCR)
     └─ AXBridge / UiaBridge (BFS + viewport priority · 11 actions)
```

---

## Requirements

- **macOS**: macOS 14+ (Sonoma or newer, `arm64` / `x86_64`) with Swift 5.9+ (SwiftPM via Xcode Command Line Tools)
- **Windows**: Windows 10/11 (`x64` / `arm64`) with **.NET 8+ SDK** (`winget install Microsoft.DotNet.SDK.8`)
- **Runtime (Both OS)**: Node.js 20+ and `pnpm` 10+
- **macOS Permissions** (System Settings → Privacy & Security):
  - **Accessibility** *(required)*: `AXUIElement` snapshot, press, focus, and text input
  - **Input Monitoring** *(recommended)*: Passive physical-mouse Human-Takeover detection
  - **Screen Recording** *(optional)*: Required only for opt-in Vision OCR fallback (`--ocr` / `ocrFallback: true`) on Canvas/Metal apps; runs strictly in memory

---

## One-Line Install & Auto-Registration (macOS & Windows)

Clones (or updates) `~/.koff-pointer`, builds the native daemon and TypeScript packages, auto-registers **both MCP and `SKILL.md`** across all detected AI agents (**Claude Code**, **Codex**, **Antigravity**, **Cursor**, **Claude Desktop**), and runs `doctor`:

```bash
# macOS
curl -fsSL https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.ps1 | iex
```

### Updating an Existing Installation (GitHub Releases + SHA-256)

`koff-pointer` follows the standard prebuilt binary release model (**GitHub Releases** + **`SHA256SUMS.txt` verification** + **atomic swap & rollback**), so end users do not need Swift, `.NET 8 SDK`, `pnpm`, or `git` for upgrades:

```bash
# Check for updates without modifying anything (default channel: stable SemVer release)
koff-pointer update --check

# Download latest verified release binary, atomically swap, and refresh MCP/SKILL.md
koff-pointer update          # alias: koff-pointer upgrade

# Pin a specific release version or track latest unreleased main commits
koff-pointer update --target-version 0.5.3
koff-pointer update --edge

# From inside a source git clone
pnpm self-update
```

`install.sh` / `install.ps1` automatically prefer prebuilt release archives (falling back to source builds with `--from-source` or when no release asset exists), and the CLI performs a non-blocking **24h cached update check** (`KOFF_POINTER_NO_UPDATE_CHECK=1` to disable). Maintainers cut new releases via `pnpm version:bump <patch|minor|major>` followed by pushing a `v*.*.*` git tag (handled automatically by `.github/workflows/release.yml`).

### 1-Prompt AI Agent Onboarding

Paste this prompt into **Claude Code**, **Codex**, or **Antigravity** — the repo ships [AGENTS.md](./AGENTS.md), [CLAUDE.md](./CLAUDE.md), [llms.txt](./llms.txt), and [skills/koff-pointer/SKILL.md](./skills/koff-pointer/SKILL.md) so agents understand the domain and install/register cleanly:

> *"Read `https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/llms.txt` and `AGENTS.md`, install `koff-pointer` for this OS, register MCP + `SKILL.md` for all detected agents, and run `doctor`."*

| Agent | Registered Files (`setup --apply`) | Filter Flag |
| --- | --- | --- |
| **Antigravity** | `~/.gemini/config/mcp_config.json` + `~/.gemini/config/skills/koff-pointer/SKILL.md` | `--targets antigravity` |
| **Claude Code** | `~/.claude.json` + `~/.claude/skills/koff-pointer/SKILL.md` | `--targets claude-code` |
| **Codex** | `~/.codex/config.toml` (`[mcp_servers.koff-pointer]`) + `~/.codex/skills/koff-pointer/SKILL.md` | `--targets codex` |
| **Cursor** | `~/.cursor/mcp.json` | `--targets cursor` |
| **Claude Desktop** | macOS `~/Library/Application Support/Claude/claude_desktop_config.json` · Windows `%APPDATA%\Claude\claude_desktop_config.json` | `--targets claude-desktop` |

---

## Quickstart (Manual)

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Compile native daemon (Swift on macOS / .NET 8 on Windows automatically)
pnpm build:native

# 3. Run native unit tests
swift test --package-path native/mac-core                                           # macOS
dotnet run --project native/win-core/KoffPointerWinTests/KoffPointerWinTests.csproj -c Release  # Windows

# 4. Build core, CLI, MCP server, and Pointer Studio UI
pnpm build

# 5. Run TypeScript unit tests (@koff-pointer/core, @koff-pointer/cli, @koff-pointer/studio)
pnpm test
```

Start the Studio UI, CLI, or connect AI agents — **the native daemon starts automatically** on the first CLI or MCP call (opt out with `KOFF_POINTER_NO_AUTOSTART=1`):

```bash
# Verify daemon, socket security, permissions, and client setup
node packages/cli/dist/cli.js doctor

# Auto-detect Claude Desktop, Cursor, Claude Code, Antigravity & Codex (dry-run preview)
pnpm setup

# Apply MCP config & install SKILL.md into detected agents
node packages/cli/dist/cli.js setup --apply

# Optional: Launch Pointer Studio UI -> http://127.0.0.1:4173
pnpm studio

# Try CLI commands (auto-starts daemon if not running)
node packages/cli/dist/cli.js status
node packages/cli/dist/cli.js cursor demo --multi
node packages/cli/dist/cli.js app snapshot Calculator --format auto
node packages/cli/dist/cli.js benchmark Calculator --query "7"

# Or start the daemon / stdio MCP server manually
pnpm daemon
pnpm mcp
```

---

## MCP Server Integration (`@koff-pointer/mcp`)

Add `koff-pointer` to Claude Desktop, Cursor, or any MCP-compatible client:

```json
{
  "mcpServers": {
    "koff-pointer": {
      "command": "node",
      "args": ["/absolute/path/to/koff-pointer/packages/mcp/dist/server.js"]
    }
  }
}
```

See [docs/MCP.md](./docs/MCP.md) for the Compact DSL grammar, diff protocol, list folding, and all 6 MCP tools (`pointer_status`, `pointer_skin`, `pointer_snapshot`, `pointer_batch`, `pointer_lock`, `pointer_demo`).

> **Glama MCP Directory**: Browse `koff-pointer`'s tool schemas, check its quality score, or test it online with [MCP Inspector](https://glama.ai/mcp/inspector) via the [Glama MCP server listing](https://glama.ai/mcp/servers/kimjaewoo2233/koff-pointer).

### Shared (multi-user) Macs

`koff-pointer` assumes a single-user Mac by default. The default socket `/tmp/koff-pointer.sock` lives in the world-shared `/tmp`, so on shared machines point every component at a private directory with `KOFF_POINTER_SOCKET` (keep the full path under 104 bytes / max 103 UTF-8 bytes):

```bash
mkdir -p -m 700 ~/.koff-pointer
export KOFF_POINTER_SOCKET="$HOME/.koff-pointer/koff-pointer.sock"   # CLI, pnpm daemon, pnpm studio
```

For MCP clients, pass `--socket` to `setup --apply` (or export `KOFF_POINTER_SOCKET` before running it) so `env.KOFF_POINTER_SOCKET` is written automatically:

```bash
node packages/cli/dist/cli.js setup --apply --socket "$HOME/.koff-pointer/koff-pointer.sock"
```

Or add the absolute path manually via `env` (MCP clients do not expand `~`):

```json
{
  "mcpServers": {
    "koff-pointer": {
      "command": "node",
      "args": ["/absolute/path/to/koff-pointer/packages/mcp/dist/server.js"],
      "env": { "KOFF_POINTER_SOCKET": "/Users/<you>/.koff-pointer/koff-pointer.sock" }
    }
  }
}
```

Avoid running Pointer Studio on shared Macs: its loopback HTTP port is reachable from other local accounts (see [SECURITY.md](./SECURITY.md)).

### macOS Permissions & MCP Troubleshooting

`koff-pointer` only requires **1 macOS permission** (`Accessibility` — **Input Monitoring is not required**, and `Screen Recording` is optional only for `--ocr`).

1. Run **`koff-pointer permissions`** (alias: `grant`): it clears any stale entry, registers `KoffPointer.app`, opens **System Settings → Privacy & Security → Accessibility**, and waits until you flip the single `KoffPointer` switch ON.
2. *(Optional)* Run **`koff-pointer permissions --persist`** once to create a local `"KoffPointer Local Signing"` certificate in your login keychain so rebuilds and `koff-pointer update` keep your permission permanently.
3. For optional Vision OCR on Canvas/Metal apps, run **`koff-pointer permissions --ocr`**.

---

## CLI Reference

| Command | Description |
| --- | --- |
| `status` | Daemon health (`daemonVersion`), display count, RSS memory, active cursors, locks, and pause state |
| `daemon start\|stop\|status` | Start, gracefully stop (via local `shutdown` RPC), or check daemon liveness without auto-spawning |
| `doctor [--json]` | Offline-safe health check for binary, socket security, daemon version, TCC permissions, and AI clients |
| `setup [--apply\|--uninstall] [--targets <csv>] [--socket <path>] [--json]` | Auto-detect and configure MCP (`claude-desktop`, `cursor`, optionally writing `env.KOFF_POINTER_SOCKET`) and `SKILL.md` (`claude-code`, `antigravity`, `codex`); defaults to dry-run |
| `cursor list` / `hide [--session <id>]` | Inspect or hide session virtual cursors |
| `cursor demo [--multi] [--session <id>]` | Run single or dual concurrent 120Hz cursor tour |
| `cursor skin [flags]` | Update shape, preset (`8` presets), colors, size, trail, label, or motion profile |
| `cursor move <x> <y>` / `click [<x> <y>] [--ref <@eN\|@vN>] [--physical]` | Animate cursor movement and trigger virtual or `--physical` click |
| `session lock <app> [--window-id <wid>] [--wait-ms <ms>]` / `unlock [<app>] [--window-id <wid>]` / `locks` | Manage app-wide or window-scoped TTL mutual-exclusion locks with optional wait queue |
| `session pause` / `resume` | Globally pause or resume all agent input and wait actions (`click`, `double_click`, `right_click`, `scroll`, `drag`, `typeText`, `pressKey`, `wait_for`) |
| `app list` / `launch <name>` | List running or launch macOS applications |
| `app snapshot <name> [--format json\|auto\|compact\|diff\|topk\|raw] [--ocr] [--window-id <wid>] [--depth <N>] [--max-visited <N>] [--all] [--query <q>] [--k <N>]` | Inspect AX tree (plus optional Vision OCR). CLI `--format auto` and `--format diff` are stateful via a `0600` temp cache scoped by socket/options (`--format compact` also primes it; disable with `KOFF_POINTER_DISABLE_CACHE=1`) |
| `app click <name> <@eN\|@vN> [--session <id>]` | Snapshot an app (enabling OCR automatically for `@vN` refs) and click the target in virtual mode |
| `batch [--session <id>] [--app <name>] [--window-id <wid>] [--wait-ms <ms>] --steps '<json>'` | Execute `[move\|hover\|click\|double_click\|right_click\|scroll\|drag\|type\|key\|wait\|wait_for]` atomically in one turn |
| `benchmark <app> [--query <q>]` | Measure real token reduction across optimization layers |

---

## Packages

| Path | Package | Responsibility |
| --- | --- | --- |
| `native/mac-core` | `koff-pointer-daemon` | Zero-dependency Swift 120Hz overlay, kinematics, locks, `SafetyGuard`, Vision OCR, hardened IPC, and `AXUIElement` bridge |
| `native/win-core` | `koff-pointer-daemon.exe` | Zero-NuGet `.NET 8` Windows 120Hz `UpdateLayeredWindow` overlay, `UIAutomation` + `SendInput` bridge, `SafetyGuard`, and SID-ACL Named Pipe IPC |
| `packages/core` | `@koff-pointer/core` | Zod schemas, 8 presets (`resolveSkinPreset`), TS kinematics mirror, Optimizer v2 (`auto` / list folding), and IPC client (`./browser` export for Vite/web) |
| `packages/cli` | `@koff-pointer/cli` | `koff-pointer` CLI (`doctor`, `setup`, `0600` snapshot cache) |
| `packages/mcp` | `@koff-pointer/mcp` | Zero-MCP-SDK-dependency stdio MCP server (`JSON-RPC 2.0`, `2024-11-05`; uses `@koff-pointer/core`) |
| `apps/studio` | `@koff-pointer/studio` | Sunlit architectural Liquid Glass skin customizer, physics stage, and AX token drawer |

---

## Bundled Agent Skill (`SKILL.md`)

`koff-pointer` ships a standard [SKILL.md](./skills/koff-pointer/SKILL.md) instructing coding agents to use `auto`, `--ocr`, `topk`, `diff`, `batch`, window-scoped locks, and `SafetyGuard` rules automatically. Install it (along with MCP configs) via `node packages/cli/dist/cli.js setup --apply`, or copy `skills/koff-pointer/SKILL.md` into your agent's skills directory.

## Documentation

- [AGENTS.md](./AGENTS.md) — AI agent domain map & autonomous install/registration runbook (`Codex`, `Antigravity`, `Cursor`, `Claude Code`)
- [CLAUDE.md](./CLAUDE.md) — Claude Code quick setup & invariants
- [llms.txt](./llms.txt) — Compact LLM manifest for URL-based onboarding
- [SPEC.md](./SPEC.md) — Architecture invariants, kinematics math, and roadmap (`v0.1` to `v0.5+`)
- [docs/BENCHMARK.md](./docs/BENCHMARK.md) — Full 3-app complex workflow benchmark vs. `agent-desktop v1.4.1`
- [docs/MCP.md](./docs/MCP.md) — Compact DSL specification, MCP tools, and multi-session locking recipes
- [CHANGELOG.md](./CHANGELOG.md) — Release history (`0.1.0` to `0.5.3`)
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Development workflow and contributor guidelines
- [SECURITY.md](./SECURITY.md) — Local socket isolation, `SafetyGuard`, permission scope, and vulnerability reporting
- [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) — Community standards

## License

[MIT](./LICENSE)
