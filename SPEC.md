# `koff-pointer` — Architecture & Product Specification

> **Open-source cross-platform (macOS & Windows) desktop agent runtime with 120Hz human-like virtual cursors, customizable multi-session skins, on-device Vision OCR fallback, and token-frugal AX/UIA perception.**

> See [docs/PRODUCT_EVOLUTION_SPEC.md](./docs/PRODUCT_EVOLUTION_SPEC.md) for the Candidate A product charter (`SAFE`, `CONC`, `TOKEN`, `OPS`) and `v0.5.1` → `v0.6.5` roadmap.

---

## 1. Problem Statement

1. **Invisible, jarring actions**: Existing CLI/AX desktop agents move nothing on screen. Users cannot see what is about to be clicked, whether an agent stalled, or where focus went.
2. **Rigid skin & single-session bottleneck**: Multi-agent workflows need distinct visual cursors per session (`default`, `coder`, `researcher`) so humans can distinguish concurrent agents at a glance, plus window-scoped mutual-exclusion locks.
3. **Massive LLM token waste**: Raw macOS Accessibility trees contain verbose wrappers, off-screen elements, and duplicate nodes. Resending full JSON snapshots after every action wastes **85–99%+** of context tokens and multiplies round-trips.

---

## 2. Two-Layer Dual-OS Architecture (`v0.5.1`)

```text
[AI Agents: Claude / Codex / Cursor / Antigravity / Custom]
          │  CLI (`@koff-pointer/cli`, `doctor`, `0600` cache) or stdio MCP
┌─────────▼────────────────────────────────────────────────────┐
│  TypeScript Layer  (packages/core · cli · mcp · apps/studio) │
│  ├─ Skin Registry (8 presets, resolveSkinPreset) & Physics   │
│  ├─ Optimizer v2: auto default · 6-tuple cache · viewportOnly│
│  ├─ TokenTelemetryTracker (session/app/window/opts isolated) │
│  ├─ Stdio MCP Server (6 tools, JSON-RPC 2.0, halt contract)  │
│  └─ Pointer Studio UI (http://127.0.0.1:4173)                │
└──────────────┬─────────────────────────────────┬─────────────┘
               │ AF_UNIX NDJSON (`0600`)         │ Named Pipe (CurrentUser SID)
┌──────────────▼─────────────────┐ ┌─────────────▼───────────────────────────┐
│  macOS Core (native/mac-core)  │ │  Windows Core (native/win-core, .NET 8) │
│  Swift 5.9+, 0 external deps   │ │  0 NuGet deps, AllowUnsafeBlocks=false  │
│  ├─ UnixSocketServer (`lstat`) │ │  ├─ NamedPipeServer (SID ACL)           │
│  ├─ OverlayCompositor (per-dsp)│ │  ├─ OverlayCompositor (DIB backbuffer)  │
│  ├─ MotionPhysics / Renderer   │ │  ├─ CursorRenderer (DPI + SvgPathCache) │
│  ├─ SessionCoordinator (4-st)  │ │  ├─ SessionCoordinator (4-st + FocusG)  │
│  ├─ SafetyGuard (0600 audit)   │ │  ├─ SafetyGuard (preflight + IsPassword)│
│  ├─ RefStore (win-scoped LRU)  │ │  ├─ RefStore (win-scoped LRU)           │
│  ├─ VisionOcrBridge (on-device)│ │  ├─ WindowsOcrBridge (stub -> v0.6.0)   │
│  └─ AXBridge (safe CF casts)   │ │  └─ UiaBridge (cycle guard + SendInput) │
└────────────────────────────────┘ └─────────────────────────────────────────┘
```

### Design Invariants
- **Physical mouse untouched by default**: `virtual` mode renders only the click-through overlay cursor (`.screenSaver` level, `ignoresMouseEvents = true`) and invokes `AXUIElementPerformAction(kAXPressAction)` or `kAXFocusedAttribute` directly (element + up to 3 parent hops). Fallback `CGEvent` clicks save and restore the user's physical pointer position.
- **Zero idle CPU**: The 120Hz `DispatchSourceTimer(8.33ms)` automatically cancels when all session cursors have stopped, faded after `5.0s`, and all active `TargetHighlight` frames (`0.42s`) have finished.
- **Per-display global top-left coordinate frame**: `OverlayCompositor` creates one `OverlayWindow` per connected display positioned via `CGDisplayBounds(displayId)` (`isReleasedWhenClosed = false`, `animationBehavior = .none`) with `OverlayCanvasView.isFlipped = true`, rebuilding cleanly on `didChangeScreenParametersNotification` so `AXUIElement` bounds, `CGEvent`, Vision OCR, and overlays map 1:1 across multi-monitor setups.
- **Browser-safe core boundary**: `packages/core/src/browser.ts` exports strictly Node-free modules (`schema`, `physics`, `optimizer`) so browser bundles (`apps/studio`) never pull in `node:net` or `node:crypto`.
- **Zero external Swift dependencies**: `native/mac-core/build.sh` builds with `swift build -c release` (`Package.swift`: `KoffPointerCore` library + `KoffPointerDaemon` executable + `KoffPointerCoreTests`, macOS 14.0+, Swift 5.9+) linking solely against 8 Apple system frameworks (`AppKit`, `CoreGraphics`, `QuartzCore`, `ApplicationServices`, `Foundation`, `Vision`, `ScreenCaptureKit`, `Carbon`).

---

## 3. `CursorSkin` & Motion Kinematics Contract

```ts
type MotionPreset = 'human' | 'precise' | 'swift' | 'instant';
type CursorShape = 'arrow' | 'glass' | 'ring' | 'dot' | 'custom-svg';

interface CursorSkin {
  shape: CursorShape;
  primaryColor: string;    // #RRGGBB or #RRGGBBAA
  secondaryColor: string;  // #RRGGBB or #RRGGBBAA gradient end
  strokeColor: string;     // #RRGGBB or #RRGGBBAA rim
  rippleColor: string;     // #RRGGBB or #RRGGBBAA click ripple
  size: number;            // 16..48 px
  trailLength: number;     // 0..24 samples
  glowIntensity: number;   // 0..1
  label: string;           // e.g. "koff-pointer"
  showLabel: boolean;
  svgPath?: string;        // M/L/C/Q/Z path in 28x28 space for custom-svg
  preset: MotionPreset;
}
```

### Human Kinematics Model (`MotionPhysics.swift` & `physics.ts`)
1. **Fitts's Law duration**:

$$
T = \operatorname{clamp}\left(a + b \cdot \log_2\left(1 + \frac{D}{\max(12, W)}\right),\; T_{\min},\; T_{\max}\right)
$$

2. **Minimum-Jerk easing**:

$$
s(\tau) = 10\tau^3 - 15\tau^4 + 6\tau^5, \quad \tau \in [0, 1]
$$

3. **Asymmetric Cubic Bézier arc**: Lateral control-point deflection proportional to `min(110, curveRatio * D)` simulates natural wrist curvature rather than straight robotic segments.
4. **Overshoot & damped micro-tremor**: `human` (`3.5px` overshoot, `1.15` tremor) and `swift` (`1.0px` overshoot, `0.25` tremor) add subtle settle and decaying tremor; `precise` uses `0.0px` overshoot with minimal `0.35` tremor.

---

## 4. Roadmap & Implementation Status

### Milestone 1 — `v0.1.0` (Completed)
- Zero-dependency Swift 120Hz daemon (`native/mac-core`) supporting multi-cursor map, 5 shapes (`arrow`, `glass`, `ring`, `dot`, `custom-svg`), trails, ripples, label pills, auto-fade, and direct `AXUIElement` snapshot/press/type.
- `@koff-pointer/core` Zod schemas, `6` curated skin presets, TS kinematics mirror, NDJSON socket client, and Vitest suite.
- `@koff-pointer/cli` (`status`, `cursor`, `app` commands).
- `apps/studio` real-time Cursor Skin Customizer & interactive physics playground (`http://127.0.0.1:4173`).

### Milestone 2 — `v0.2.0` (Completed)
- `SessionCoordinator.swift`: TTL-based per-app mutual-exclusion locks (`WindowLockScheduler`) and passive physical-mouse Human-Takeover guard (`HumanTakeoverMonitor`, plus manual `pause_agents` / `resume_agents`).
- `AXBridge.swift`: Strictly isolated `sessionRefCache[sessionId]` (no cross-session fallback), `160`-element snapshot traversal cap, and bilingual/bundle app lookup (`localizedName`, `bundleURL` basename, `bundleIdentifier` — e.g., `"Calculator"` matches Korean macOS `"계산기"`).
- `OverlayCompositor.swift`: Initial multi-monitor union overlay projection (replaced in `v0.4.0` with per-display `OverlayWindow` + `CGDisplayBounds`).

### Milestone 3 — `v0.3.0` (Completed)
- **4-Layer Token Optimizer (`packages/core/src/optimizer.ts`)**:
  1. **Tree Pruning + Compact DSL (`compressSnapshot`)**: Measured **`86.7%`** token reduction on live macOS `Calculator` (`1,892` → `252` tok).
  2. **FNV-1a Incremental Diff (`diffSnapshots`)**: Measured **`99.2%`** (1 edit, `16` tok) and **`99.8%`** (unchanged, `3` tok).
  3. **Korean/English Intent Top-K (`queryTopKElements`)**: Measured **`97.0%`** (`56` tok, exact target ranked `#1`).
  4. **Atomic Macro Batch RPC (`batch`)**: Execute `[move|click|type|key|wait]` sequentially in a single IPC/LLM round-trip with optional automatic window lock.
- **Zero-MCP-SDK-Dependency Stdio MCP Server (`packages/mcp/src/server.ts`)**: JSON-RPC 2.0 (`2024-11-05`) with 6 tools and stateful diff telemetry (runtime uses `@koff-pointer/core` / `zod`; see [docs/MCP.md](./docs/MCP.md)).
- **CLI Upgrades**: `setup`, `app snapshot --format`, `session lock/unlock/locks/pause/resume`, `batch`, and `benchmark`.
- **Studio Redesign & Drawer Telemetry**: Sunlit architectural silver-stone Liquid Glass interface with custom crystal icon, strict `0px` structural corners, responsive mobile layout, and high-opacity AX drawer with live token-savings strip, DSL toggle, lock toggle, and sample batch click.

### Milestone 4 — `v0.4.0` (Completed)
- Expanded actions (`hover`, `double_click`, `right_click`, `scroll`, `drag`, `wait_for` with configurable `maxDepth` `1..24`) and full US ANSI keymap.
- On-device `ScreenCaptureKit` (`captureImage`) + Apple `Vision` OCR hybrid (`@v1..@vN`) isolated in `RefStore`.
- Bounded BFS + viewport-prioritized AX traversal (`260`-element cap) with public `CGWindowID`, Optimizer v2 (`auto` mode, non-destructive `lnk` list folding, multi-monitor viewport origin), and CLI `0600` persistent snapshot cache (`95.1%` fewer observation tokens vs. tuned `agent-desktop v1.4.1` across the 3-app benchmark; see [docs/BENCHMARK.md](./docs/BENCHMARK.md)).
- `SafetyGuard` (default password-manager deny list, `AXSecureTextField` role/subrole masking + `IsSecureEventInputEnabled()`, redacted `O_NOFOLLOW_ANY` audit log flushed on shutdown), `app#windowId` locks with `NSCondition` wait queue, per-display `OverlayWindow` + `TargetHighlight` spotlight frames, `8` curated presets (`resolveSkinPreset`), and `koff-pointer doctor`.
- Hardened `UnixSocketServer` (`lstat` symlink/live-daemon refusal, serialized `umask(0o077)` + `chmod 0600` + inode check, `SO_NOSIGPIPE`, `1 MiB` per-line cap, `30s`/`5s` timeouts, `32` concurrent clients, `DispatchSource.makeReadSource` lifecycle) and async-signal-safe `DispatchSourceSignal` shutdown in `main.swift`.

### Milestone 5 — `v0.5.0` (Completed)
- **Windows native daemon (`native/win-core`, zero NuGet packages)**: `.NET 8` (`net8.0-windows`) `UpdateLayeredWindow` 120Hz click-through overlay, `UIAutomation` + `SendInput` save/restore bridge, full US ANSI `VK_*` keymap, `SafetyGuard` + CurrentUser ACL audit log, `WindowLockScheduler` (`app#windowId` + `waitMs`), headless CI mode, and CurrentUser-SID-ACL `NamedPipeServer` (`\\.\pipe\koff-pointer-<user>`).
- **Cross-platform launcher, cache, doctor & CLI**: `scripts/build-native.mjs`, `resolveDefaultSocketPath()`, Windows-safe `snapshot-cache.ts` and `doctor.ts`, and `scripts/install.sh` / `scripts/install.ps1` one-line installers.
- **Universal agent onboarding (`MCP + SKILL.md`)**: `setup --apply` now configures both MCP and `SKILL.md` for **Antigravity** (`~/.gemini/config/mcp_config.json`), **Claude Code** (`~/.claude.json`), and **Codex** (`~/.codex/config.toml` surgical TOML merger with Windows backslash escaping), plus **Cursor** and **Claude Desktop** (macOS & Windows `%APPDATA%`). Added `AGENTS.md`, `CLAUDE.md`, and `llms.txt`.
- **Dual-OS GitHub Actions CI**: Parallel `macos-15` (Swift + TS) and `windows-latest` (`.NET 8` + TS + live Named Pipe smoke check).

### Milestone 5.1 — `v0.5.1` Candidate A Foundation (Completed)
- **Safety & Halt Contract (`SAFE-01`, `SAFE-02`)**: Removed all `as!` force casts in `AXBridge.swift` via `CFGetTypeID` guards; added `PreflightTargetAllowed` before Windows cursor animations and `FocusedElement.Current.IsPassword` guard on ref-less `TypeText`/`PressKey`; unified 4-state `HumanTakeoverMonitor` (`24.0px` default / `KOFF_POINTER_TAKEOVER_PX`, `1.25s` hold, independent `{ paused, humanActive }`, low-power `125ms` idle watcher while locks are active) and cross-session `ForegroundFocusGuard` (`focus-locked-by-other-session`); wired `@koff-pointer/mcp` automated test suite into `pnpm test` with structured `{ halted: true, haltReason, retryable: false }` detection across both non-throwing payloads and thrown errors.
- **End-to-End Window Isolation & Windows Parity (`CONC-01`, `CONC-02a`, `CONC-03`)**: Added `exactScopeOnly` lock release preventing `batch` auto-locks from clearing existing `app#windowId` locks; aligned Windows `ExecuteBatch` dynamic TTL (`wait` + `wait_for`); scoped `RefStore` to `(sessionId, appKey, windowId?)` with no cross-app fallback on explicit `appName` and `1800s`/LRU-64 eviction (plus `OverlayCompositor` `300s`/LRU-64 unpinned idle eviction); propagated `req.windowId` into all `BatchStepHandler`s; added `UiaBridge` `GetRuntimeId()` cycle guard, normalized `SendInput` drag, cumulative `WHEEL_DELTA` scroll & horizontal sign alignment (`dx > 0` right); upgraded Windows `OverlayCompositor` to persistent `CreateDIBSection` backbuffer + dirty-rect clipping, `shcore.dll` Per-Monitor DPI scaling, LRU-32 `SvgPathCache` (`m/l/c/q/z`), exact `MotionPhysics` parity, `ExecuteBatch` visual effects, and concurrent `demo_tour --multi`.
- **Token Optimizer Isolation & Breaking Default Migration (`TOKEN-01`)**: Expanded `TokenTelemetryTracker.cacheKey` to 6-tuple (`sessionId::appName::windowId::interactiveOnly::maxDepth::ocrFallback`); added opt-in `viewportOnly` with per-element exemption for `menuitem`, `ocr_text`, and popup roles; fixed CLI `compact` dynamic `daemonVersion` caching.
  > **Breaking Default Migration (`v0.5.0` → `v0.5.1`)**: `pointer_snapshot` (MCP), `SnapshotOptimizer.optimize`, and Pointer Studio (`/api/apps/snapshot`) now default to **`mode: "auto"`** instead of `"compact"` (matching `AGENTS.md`, `SKILL.md`, and `SERVER_INSTRUCTIONS`). First call for a given 6-tuple returns `compact`; subsequent calls return incremental `diff` / `=unchanged`. Stateless callers requiring full DSL every call should pass `mode: "compact"` explicitly.

### Milestone 6 — `v0.6.0` ~ `v0.6.5` (Planned — Candidate A)
- See [docs/PRODUCT_EVOLUTION_SPEC.md](./docs/PRODUCT_EVOLUTION_SPEC.md): `preferredWindowId` fail-closed root selection (`CONC-02b`), zero-NuGet Windows window-isolated Native OCR + `FromPoint` & macOS `--headless` (`CONC-04`), lock-atomic `batch` `afterSnapshot` + `wait_for matchedRef` (`TOKEN-02`), click-through Status HUD + Studio Live Console (`SAFE-03`), `doctor` Windows UIPI/OCR/override warnings (`SAFE-04`), Redacted Action Trace & replay (`OPS-01`), and cross-OS benchmark harness (`OPS-02`).
