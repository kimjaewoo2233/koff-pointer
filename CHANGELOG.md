# Changelog

All notable changes to `koff-pointer` are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.5.0] - 2026-12-28

### Added
- **Windows native daemon (`native/win-core`, zero NuGet packages)**: `.NET 8` (`net8.0-windows`) runtime implementing `UpdateLayeredWindow` 120Hz click-through overlay, `UIAutomation` + `SendInput` save/restore bridge (11 actions + full US ANSI `VK_*` keymap), `SafetyGuard` (deny list, password redaction, redacted CurrentUser-ACL audit log), `WindowLockScheduler` (`app#windowId` + `waitMs`), headless mode for CI, and CurrentUser-SID-ACL `NamedPipeServer` (`\\.\pipe\koff-pointer-<user>`), plus `KoffPointerWinTests` (7 tests).
- **One-line cross-platform installers**: `scripts/install.sh` (macOS) and `scripts/install.ps1` (Windows PowerShell) plus cross-platform `scripts/build-native.mjs`.
- **Universal agent onboarding & domain discovery**:
  - Expanded `koff-pointer setup --apply` to register **both MCP and `SKILL.md`** for **Antigravity** (`~/.gemini/config/mcp_config.json`), **Claude Code** (`~/.claude.json`), and **Codex** (`~/.codex/config.toml` surgical TOML merger with Windows backslash escaping), alongside **Cursor** and **Claude Desktop** (macOS & Windows `%APPDATA%`).
  - Added `AGENTS.md`, `CLAUDE.md`, and `llms.txt`.
- **Cross-platform Core & CLI**: `resolveDefaultSocketPath()`, platform-aware `resolveDaemonBinary()`, `windowsHide: true` auto-spawn, Windows-safe `snapshot-cache.ts` and `doctor.ts` Named Pipe checks.
- **Dual-OS GitHub Actions CI**: Parallel `macos-15` (Swift + TS) and `windows-latest` (`.NET 8` + TS + live Named Pipe smoke check).

### Changed
- Aligned all monorepo packages, MCP server, CLI banner, `doctor`, and native macOS/Windows daemons to `0.5.0`.

## [0.4.0] - 2026-12-27

### Added
- **Expanded native actions & full US ANSI keymap** (`AXBridge.swift`, `RpcRouter.swift`, `schema.ts`, `tools.ts`):
  - Added `scroll` (pixel-unit smooth interpolation with cumulative remainder distribution), `drag` (`.leftMouseDragged` with `defer` `leftMouseUp` release guarantee & intermediate-window `SafetyGuard` check), `hover` (zero-cursor spotlight), `double_click` (paired `clickState = 1 -> 2`), and `right_click` (`AXShowMenu` zero-cursor preferred).
  - Added native `wait_for` (`present` | `absent` | `changed`, configurable `maxDepth` `1..24` default `16`, concurrency-capped, EOF `isCancelled` via `poll`/`MSG_PEEK`).
  - Expanded keyboard map to full US ANSI (`a..z`, `0..9`, punctuation + aliases, arrows, `home`/`end`/`pageup`/`pagedown`, `backspace`/`forwarddelete`/`delete`, `f1..f12`).
- **On-device Apple Vision + ScreenCaptureKit OCR hybrid** (`VisionOcrBridge.swift`, `RefStore.swift`):
  - Uses macOS 14+ `SCScreenshotManager.captureImage` (`SCContentFilter(desktopIndependentWindow:)`, `filter.pointPixelScale`) + `VNRecognizeTextRequest` (`ko-KR`, `en-US`) strictly in-memory with `CGPreflightScreenCaptureAccess()` hard gate.
  - Emits `@v1..@vN` (`ocr_text`) isolated inside `RefStore` (`CachedTarget.ax | .ocr`, keyed by `(sessionId, appName)`).
- **BFS + viewport-prioritized AX traversal & public `CGWindowID`** (`AXBridge.swift`):
  - Replaced DFS with bounded BFS (`maxVisited = 2000`, `NSMutableSet` cycle detection, `2500ms` wall-clock budget) returning `windowId` via `CGWindowListCopyWindowInfo`.
- **Optimizer v2** (`packages/core/src/optimizer.ts`, browser-safe):
  - Added `auto` mode (`compact` on first scan → `diff` thereafter), `searchfield`/`ocr_text` roles, multi-monitor viewport origin (`x`, `y`), and non-destructive DSL list folding for repetitive `lnk` runs (unfolded `treeHash` preserves diff/topk accuracy).
  - Added CLI `0600` atomic temp snapshot cache (`packages/cli/src/snapshot-cache.ts`, `KOFF_POINTER_DISABLE_CACHE=1`).
- **Target spotlight highlight frame** (`OverlayCompositor.swift`, `CursorRenderer.swift`):
  - 0.42s `0px` architectural highlight frame across multi-display overlays using `padded.intersects(rect)`.
- **SafetyGuard & redacted JSONL audit log** (`SafetyGuard.swift`):
  - Redacts `AXSecureTextField` (role & subrole) as `[REDACTED]`, enforces `IsSecureEventInputEnabled()`, blocks default password managers + `KOFF_POINTER_DENY_APPS` across all input/snapshot/OCR boundaries (dot-boundary matching), and writes optional `0600` audit logs via `O_NOFOLLOW_ANY` + `fchmod` + `fstat` rotation on a serial queue.
- **Window-scoped locks & `NSCondition` wait queue** (`SessionCoordinator.swift`):
  - Supports `app#windowId` scoping (`app` conflicts with `app#*`), monotonic TTLs, `waitMs` early wakeup, and ref-counted `HumanTakeoverMonitor` synthetic-input suppression.
- **Self-diagnostic CLI (`koff-pointer doctor`)** (`packages/cli/src/doctor.ts`):
  - Offline-safe (`autoStart: false`) checks for binary, `lstat` socket security/staleness, daemon version, TCC permissions (including Screen Recording), MCP/Skill readiness, and AI client config presence with CI exit codes.
- **Strict skin preset validation & new presets**: Added `emerald` and `obsidian` (`8` presets total) plus `resolveSkinPreset()` throwing explicit errors listing valid names.
- **Native Swift XCTest suite (`KoffPointerCoreTests`)** & CLI Vitest suite (`snapshot-cache.spec.ts`, `doctor.spec.ts`).

### Changed
- Split `native/mac-core/Package.swift` into `KoffPointerCore` library, `KoffPointerDaemon` executable (`main.swift`), and `KoffPointerCoreTests` (macOS 14.0+); updated `build.sh` to `swift build -c release` and added `swift test` to `.github/workflows/ci.yml`.
- Upgraded `BatchActionSchema` to a Zod v3 `discriminatedUnion` with `.superRefine()` coordinate validation; enforced runtime validation in MCP `pointer_batch`.
- Aligned all package, MCP server, CLI banner, and daemon status versions to `0.4.0`.
- Updated `apps/studio` (`server.mjs`, `AxDrawer.tsx`, `useStudioController.ts`) for `auto` mode, OCR/folding metadata, and own-session-first window-scoped lock toggling.
- Synchronized `README.md`, `README.ko.md`, `SPEC.md`, `SECURITY.md`, `docs/MCP.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `skills/koff-pointer/SKILL.md`, and `.github/` templates with `v0.4.0` (`macOS 14+`, Screen Recording optional scope, stateful CLI `0600` cache, `SafetyGuard`, `wait_for` `maxDepth`, and PII-free maintainer reporting).
- Added [docs/BENCHMARK.md](./docs/BENCHMARK.md) and showcase comparison tables in `README.md` / `README.ko.md` measuring a live 3-app complex workflow (`Google Chrome`, `Calculator`, `Blender 5.2.2 LTS`) against `agent-desktop v1.4.1` (`7,703` vs. `156,868` tuned / `259,890` default observation tokens, `-95.1%` / `-97.0%`).

### Fixed
- Enabled automatic `ocrFallback` and exact `appName` scoping in CLI `app click <name> <@eN|@vN>`.
- Added `DispatchSourceSignal` async-signal-safe `SIGINT`/`SIGTERM` shutdown flushing `SafetyGuard` audit logs before exit, plus global `signal(SIGPIPE, SIG_IGN)` in `main.swift`.

### Security
- Hardened `UnixSocketServer.swift` with `lstat` symlink/non-socket/other-UID refusal, live-daemon `EADDRINUSE` protection, serialized `umask(0o077)` + `chmod 0600` + `(st_dev, st_ino)` ownership tracking, `DispatchSource.makeReadSource` lifecycle, `SO_NOSIGPIPE`, `1 MiB` per-line NDJSON framing cap, `30s`/`5s` read/write timeouts, `NSLock`-backed `32`-client cap with non-blocking busy rejection, and `writeAll` partial-write/timeout handling (`12` XCTests total).
- Hardened `apps/studio/server.mjs` with fail-fast loopback-only `KOFF_POINTER_STUDIO_HOST` validation (`127.0.0.1`, `localhost`, `::1`), IPv6 loopback Host/Origin support, and runtime Zod validation across all `POST /api/*` routes (with `node:test` HTTP regression suite in `apps/studio/server.test.mjs`).
- Added graceful `shutdown` RPC (`RpcRouter.swift`, `main.swift`, `client.shutdown()`), `koff-pointer daemon start|stop|status` CLI commands, `setup --socket <path>` MCP `env.KOFF_POINTER_SOCKET` injection (with `<= 103` byte guard), and macOS TCC/MCP troubleshooting docs in `README.md`, `README.ko.md`, and `docs/MCP.md`.
- Removed personal email addresses from `SECURITY.md` and `CODE_OF_CONDUCT.md` ahead of public open-source release.

## [0.3.0] - 2026-12-27

### Added
- **4-layer token-reduction optimizer** (`packages/core/src/optimizer.ts`, exported in both `@koff-pointer/core` and `@koff-pointer/core/browser`):
  - Layer 1: Tree pruning & Compact DSL formatter (`compressSnapshot`, **86.7%** reduction on live `Calculator`).
  - Layer 2: Pure-JS FNV-1a incremental diff (`diffSnapshots`, **99.2%** on 1 edit, **99.8%** unchanged).
  - Layer 3: Korean/English intent-aware Top-K retrieval (`queryTopKElements`, **97.0%** on `"7"`).
  - Layer 4: Cumulative telemetry, interchangeable `SnapshotOptimizer` strategies, and stateful per-session/app diff cache (`TokenTelemetryTracker`).
- **Atomic batch RPC (`batch`)** in `native/mac-core/Sources/KoffPointerDaemon/RpcRouter.swift` supporting `move`, `click`, `type`, `key`, and `wait` with optional auto-locking.
- **Zero-MCP-SDK-dependency stdio MCP server** (`packages/mcp`, `@koff-pointer/mcp`) implementing JSON-RPC 2.0 (`2024-11-05`) with 6 tools (`pointer_status`, `pointer_skin`, `pointer_snapshot`, `pointer_batch`, `pointer_lock`, `pointer_demo`; runtime uses `@koff-pointer/core` / `zod`).
- **Lazy auto-spawn daemon (`packages/core/src/daemon-launcher.ts`)**: `KoffPointerClient` automatically launches `koff-pointer-daemon` detached when `/tmp/koff-pointer.sock` is absent (deduplicated per socket path; opt out via `KOFF_POINTER_NO_AUTOSTART=1` or `{ autoStart: false }`). Studio server stays passive (`autoStart: false`).
- **Auto-configuration wizard (`koff-pointer setup`)**: Detects Claude Desktop, Cursor, Claude Code, Antigravity, and Codex; previews changes in safe dry-run mode by default, installs/updates MCP JSON non-destructively and copies `SKILL.md` with `--apply`, and removes only `koff-pointer` entries with `--uninstall`.
- **Bundled Agent Skill (`skills/koff-pointer/SKILL.md`)**: Standard open `SKILL.md` guiding MCP and CLI coding agents to use `compact`, `topk`, `diff`, `batch`, per-app locks, and Human-Takeover pause rules automatically.
- **CLI commands**: `setup`, `app snapshot --format <json|compact|diff|topk>`, `session lock/unlock/locks/pause/resume`, `batch`, and `benchmark`.
- **Studio AX Drawer telemetry**: 4-mode optimizer segment bar, monochrome token-savings strip, `요소` / `DSL` view toggle, lock toggle, and sample 2-step batch click.
- **Open-source documentation suite**: `README.ko.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `docs/MCP.md`, and `.github/` templates & macOS CI workflow.
- **Vitest unit test suites** (`daemon-launcher.spec.ts`, `optimizer.spec.ts`, `physics-and-schema.spec.ts`), bringing total unit tests to `12/12`.

### Changed
- Renamed the project from `cursor-use` to `koff-pointer` before the first public release: packages (`@koff-pointer/*`), daemon binary (`koff-pointer-daemon`), Swift module (`KoffPointerDaemon`), client class (`KoffPointerClient`), environment variables (`KOFF_POINTER_*`), default socket (`/tmp/koff-pointer.sock`), MCP tools (`pointer_*`), bundled skill (`skills/koff-pointer`), and Studio (`Pointer Studio`).
- Redesigned `apps/studio` into a sunlit architectural silver-stone Liquid Glass interface with a custom optical quartz crystal icon, `Plus Jakarta Sans` + `JetBrains Mono` typography (`>= 13px` body scale), `tabular-nums`, explicit CSS transitions, `prefers-reduced-motion` support, responsive `390×844` dock wrapping, and zero unnecessary `border-radius` (`0px` structural corners).
- Modularized daemon RPC dispatch (`RpcRouter.swift`), MCP tool registry (`packages/mcp/src/tools.ts`), CLI command handlers (`packages/cli/src/commands.ts`), and Studio state controller (`useStudioController.ts`).
- Aligned monorepo package versions (`core`, `cli`, `mcp`, `studio`) to `0.3.0`, declared `engines.node >= 20`, and added `permissions: { contents: read }` / `concurrency` to `.github/workflows/ci.yml`.
- Corrected build order (`pnpm build && pnpm typecheck && pnpm test`), MCP SDK dependency wording, benchmark footnotes, GitHub `$$` math blocks, and CLI/MCP edge-case documentation across all docs.
- Resolved the unused return-value warning in `native/mac-core/Sources/KoffPointerDaemon` (now compiles with zero warnings) and fixed `ResizeObserver` loop warning in `PreviewStage.tsx` via `requestAnimationFrame`.
- Moved the Swift module cache from the shared `/tmp/swift-module-cache` to the git-ignored `native/mac-core/.build/module-cache`.
- Documented `KOFF_POINTER_SOCKET` usage for shared multi-user Macs (private `0700` socket directory and MCP `env` example) in `README.md`, `README.ko.md`, and `SECURITY.md`.

### Security
- Replaced wildcard CORS (`*`) in `apps/studio/server.mjs` with strict loopback `Origin` allow-listing (`403 Forbidden` for cross-origin `/api/*` requests), added `X-Content-Type-Options: nosniff`, and hardened static file checks with `DIST_DIR + path.sep` and `isFile()`.
- Added loopback `Host` header validation to every Studio request (DNS-rebinding guard), required `Content-Type: application/json` on `POST /api/*` (`415`), and capped request bodies at `64 KB` (`413`); invalid JSON now returns `400` instead of `503`.
- Bracketed Unix socket `bind()` with `umask(0o077)` in `UnixSocketServer.swift` to close the creation-time permission race.
- Enforced strict per-session AX ref cache isolation in `AXBridge.swift` (removed `"default"` session fallback) and extended `session pause` checks to block `typeText` and `pressKey` as well as `performClick`.
- Added `resetSampleBaseline()` on `HumanTakeoverMonitor` when waking the 120Hz timer from idle to prevent stale-position false-positive yields.

## [0.2.0] - 2026-12-27

### Added
- **Multi-session concurrency & safety** (`native/mac-core/Sources/KoffPointerDaemon/SessionCoordinator.swift`):
  - `WindowLockScheduler`: TTL-based per-app mutual-exclusion locks with re-entrant renewal for owning sessions.
  - `HumanTakeoverMonitor`: Passive physical-mouse movement guard (`yielded-to-human`) plus explicit `pause_agents` / `resume_agents` RPC commands.
- **Multi-monitor projection** in `OverlayCompositor.swift`: Union frame across all `NSScreen.screens` with `canvasOriginTopLeft` global coordinate translation.
- **Session-scoped AX ref cache & bilingual app matching** in `AXBridge.swift`: Isolated `sessionRefCache[sessionId]` and app resolution across `localizedName`, `bundleURL` basename, and `bundleIdentifier`.
- Extended `status` RPC response with `displayCount`, `locks`, `paused`, and `humanActive`.

## [0.1.0] - 2026-12-27

### Added
- Initial zero-dependency Swift 120Hz virtual cursor daemon (`native/mac-core`) with click-through overlay, Fitts's Law / Minimum-Jerk / Cubic Bézier kinematics, 5 shapes (`arrow`, `glass`, `ring`, `dot`, `custom-svg`), velocity trails, click ripples, frosted label pills, auto-fade, AF_UNIX NDJSON IPC (`/tmp/koff-pointer.sock`, `0600`), and non-invasive `AXUIElement` snapshot/press/type/key bridge.
- `@koff-pointer/core` Zod schemas, 6 curated skin presets, TS kinematics mirror, NDJSON client, `./browser` export, and unit tests.
- `@koff-pointer/cli` with `status`, `cursor`, and `app` commands.
- `apps/studio` live Cursor Skin Customizer & interactive physics canvas (`http://127.0.0.1:4173`).
