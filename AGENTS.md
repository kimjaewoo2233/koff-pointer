# AGENTS.md — `koff-pointer` Domain & Agent Onboarding Guide

`koff-pointer` (`v0.5.3`) is a **cross-platform (macOS 14+ & Windows 10/11)** desktop agent runtime featuring **120Hz human-like virtual cursors**, **zero-physical-cursor Accessibility/UI Automation control**, **window-scoped multi-session locks**, and **~20× fewer LLM tokens** (`95.1%` reduction vs. tuned `agent-desktop v1.4.1` on the 3-app benchmark; see [docs/BENCHMARK.md](./docs/BENCHMARK.md)).

This file is structured for autonomous AI coding agents (**Codex**, **Antigravity**, **Cursor**, **Claude Code**) to understand the repository, install the runtime, register MCP + `SKILL.md`, and operate desktop apps safely with minimal tokens.

---

## 1. Domain Architecture Map

| Layer | Path | Platform | Responsibility |
| --- | --- | --- | --- |
| Native macOS Daemon | `native/mac-core` | macOS 14+ (Swift 5.9+, 0 external deps) | `OverlayCompositor` (per-display `CGDisplayBounds`), `AXBridge` (`AXUIElement`), `VisionOcrBridge` (`ScreenCaptureKit` + `Vision`), `SafetyGuard`, `RefStore`, `UnixSocketServer` (`0600`) |
| Native Windows Daemon | `native/win-core` | Windows 10/11 (`.NET 8`, 0 NuGet deps) | `OverlayCompositor` (`UpdateLayeredWindow` click-through), `UiaBridge` (`UIAutomation` + `SendInput` save/restore), `SafetyGuard`, `RefStore`, `NamedPipeServer` (CurrentUser SID ACL) |
| Shared Core | `packages/core` | Cross-platform TS | Zod schemas, `8` skin presets (`resolveSkinPreset`), kinematics mirror, Optimizer v2 (`auto`, `lnk` folding, FNV-1a diff, Top-K), IPC client (`./browser` Node-free export) |
| CLI & Installer | `packages/cli` | Cross-platform TS | `status`, `daemon start\|stop\|status`, `doctor`, `setup --apply [--socket <path>]`, `app`, `cursor`, `session`, `batch`, `benchmark` |
| Stdio MCP Server | `packages/mcp` | Cross-platform TS | Zero-MCP-SDK-dependency JSON-RPC 2.0 server (`6` tools: `pointer_status`, `pointer_skin`, `pointer_snapshot`, `pointer_batch`, `pointer_lock`, `pointer_demo`) |
| Studio UI | `apps/studio` | Web (loopback only) | Liquid Glass skin customizer, physics stage, AX token drawer (`http://127.0.0.1:4173`) |
| Agent Skill | `skills/koff-pointer/SKILL.md` | All agents | Runtime usage instructions installed into agent skill directories |

**IPC Defaults**:
- macOS: `AF_UNIX` socket `/tmp/koff-pointer.sock` (`umask 0077`, `chmod 0600`)
- Windows: Named Pipe `\\.\pipe\koff-pointer-<username>` (CurrentUser SID ACL)
- Override anywhere via `KOFF_POINTER_SOCKET`.

---

## 2. Autonomous Install & Registration Runbook (For Agents)

When a user asks you to install or register `koff-pointer` on their machine:

1. **Build native daemon & TypeScript packages**:
   - **macOS** (requires Node 20+, `pnpm` 10+, Xcode Command Line Tools / Swift 5.9+):
     ```bash
     pnpm install --frozen-lockfile && pnpm build:native && pnpm build
     ```
   - **Windows PowerShell** (requires Node 20+, `pnpm` 10+, `.NET 8+ SDK`):
     ```powershell
     pnpm install --frozen-lockfile; pnpm build:native; pnpm build
     ```
   - *Or run the 1-line installer*:
     - macOS: `curl -fsSL https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.sh | bash`
     - Windows: `irm https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.ps1 | iex`

2. **Preview & apply universal agent registration** (installs **both** MCP config and `SKILL.md`):
   ```bash
   node packages/cli/dist/cli.js setup            # safe dry-run preview
   node packages/cli/dist/cli.js setup --apply    # writes configs for all detected clients
   ```
   Exact files managed non-destructively by `setup --apply`:
   - **Antigravity** (`--targets antigravity`): `~/.gemini/config/mcp_config.json` + `~/.gemini/config/skills/koff-pointer/SKILL.md`
   - **Claude Code** (`--targets claude-code`): `~/.claude.json` + `~/.claude/skills/koff-pointer/SKILL.md`
   - **Codex** (`--targets codex`): `~/.codex/config.toml` (`[mcp_servers.koff-pointer]`) + `~/.codex/skills/koff-pointer/SKILL.md`
   - **Cursor** (`--targets cursor`): `~/.cursor/mcp.json`
   - **Claude Desktop** (`--targets claude-desktop`): macOS `~/Library/Application Support/Claude/claude_desktop_config.json` | Windows `%APPDATA%\Claude\claude_desktop_config.json`

3. **Verify health**:
   ```bash
   node packages/cli/dist/cli.js doctor
   ```
   On macOS, only **`Accessibility`** is required (`Input Monitoring` is unused; `Screen Recording` is optional for `--ocr`). If `accessibilityGranted` is `false`, run `koff-pointer permissions` (or `--persist` for a local signing cert that survives rebuilds/updates). The daemon auto-starts on first CLI/MCP call.

4. **Update an existing installation**:
   Run `koff-pointer update` (alias: `koff-pointer upgrade`) to upgrade via **GitHub Releases + `SHA256SUMS.txt` verified prebuilt binaries** with atomic swap/rollback (or pass `--edge` / run `pnpm self-update` inside a git clone to track `origin/main`). Use `koff-pointer update --check` (or `doctor --check-update`) for a read-only check. Maintainers cut releases with `pnpm version:bump <patch|minor|major>` and pushing a `v*.*.*` tag (`.github/workflows/release.yml`).

---

## 3. Token-Frugal Runtime Rules (Operating Desktop Apps)

- Prefer `mode: "auto"` (first scan `compact`, subsequent scans FNV-1a incremental `diff` / `=unchanged`) or `mode: "topk"` with a natural-language `query`.
- When verifying non-interactive result text (e.g., Calculator display `statictext`), pass `interactiveOnly: false` (`--all`).
- For Canvas/Metal apps on macOS (e.g., Blender), pass `ocrFallback: true` (`--ocr`) to receive `@v1..@vN` (`ocr_text`) targets.
- Group sequential actions `[move, hover, click, double_click, right_click, scroll, drag, type, key, wait, wait_for]` into a single `pointer_batch` call with `appName` (and optional `windowId` / `waitMs`).
- Use `"cmd"` modifier on macOS and `"ctrl"` modifier on Windows for shortcuts (`t`, `w`, `a`, `c`, `v`).
- Stop immediately if the daemon returns `paused-by-human`, `yielded-to-human`, or `blocked-by-safety-guard`.

---

## 4. Development Invariants & Verification

- Keep `native/mac-core` and `native/win-core` at **zero external dependencies** (no third-party SwiftPM or NuGet packages).
- Keep `packages/core/src/schema.ts`, `physics.ts`, and `optimizer.ts` strictly free of Node built-ins (`@koff-pointer/core/browser`).
- Never weaken local socket/pipe ACLs, `SafetyGuard` defaults, or Studio loopback-only + Zod validation.
- Full verification suite:
  - macOS: `pnpm build:native && swift test --package-path native/mac-core && pnpm build && pnpm typecheck && pnpm test`
  - Windows: `pnpm build:native && dotnet run --project native/win-core/KoffPointerWinTests -c Release && pnpm build && pnpm typecheck && pnpm test`
