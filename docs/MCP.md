# `@koff-pointer/mcp` & 4-Layer Token Optimization Guide

`@koff-pointer/mcp` is a stdio **Model Context Protocol (MCP)** server (`JSON-RPC 2.0`, `protocolVersion: "2024-11-05"`) with zero MCP SDK dependency (runtime uses only `@koff-pointer/core` / `zod`) that exposes the 120Hz `koff-pointer` runtime and its 4-layer token optimizer to AI coding agents.

---

## 1. Setup

Build the native Swift daemon and workspace packages first:

```bash
pnpm build:native && pnpm build
```

The native daemon (`koff-pointer-daemon`) **auto-starts on first MCP or CLI call** (opt out with `KOFF_POINTER_NO_AUTOSTART=1`).

Auto-detect and configure supported clients (dry-run by default; installs **both MCP and `SKILL.md`** for **Antigravity**, **Claude Code**, and **Codex**, plus MCP for **Cursor** and **Claude Desktop** on macOS & Windows):

```bash
pnpm setup
node packages/cli/dist/cli.js setup --apply
# On shared Macs, inject a private socket path into MCP env automatically:
node packages/cli/dist/cli.js setup --apply --socket "$HOME/.koff-pointer/koff-pointer.sock"
```

> **macOS TCC note**: Under MCP clients (`Claude Desktop`, `Cursor`, `Antigravity`), Accessibility / Screen Recording permissions apply to the host app or `koff-pointer-daemon` binary. If permissions appear disabled after rebuilding, run `node packages/cli/dist/cli.js doctor`, toggle the permission off/on in System Settings, and restart both the host app and daemon (`node packages/cli/dist/cli.js daemon stop && node packages/cli/dist/cli.js daemon start`).

Or add the server manually to your MCP client configuration (Claude Desktop, Cursor, Antigravity, etc.):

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

### Quick Smoke Test

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"pointer_status","arguments":{}}}' \
  | node packages/mcp/dist/server.js
```

---

## 2. Compact DSL Grammar (Layer 1)

`compressSnapshot` prunes invalid/tiny bounds (`width <= 1 || height <= 1`), off-screen nodes (when a multi-monitor viewport `{ x?, y?, width, height }` is passed), disabled nameless controls, and spatial duplicates (rounded 2px center buckets), then emits one line per interactive element (native AX traversal is capped at `260` elements per snapshot):

```text
@<id> <role_abbr> ["<name>"] [="<value>"] [[<cx>,<cy>]] [!off]
```

Examples from live macOS `Calculator` (`계산기`):

```text
@e1 btn "삭제" [-752,1328]
@e5 btn "7" [-752,1382]
@e23 btn [-760,1197]
```

### Role Abbreviation Table

| AX Role (lowercased) | DSL Abbr |
| --- | --- |
| `button` | `btn` |
| `textfield` | `inp` |
| `searchfield` | `inp` |
| `securetextfield` | `pwd` |
| `textarea` | `txt` |
| `checkbox` | `chk` |
| `radiobutton` | `rad` |
| `popupbutton` | `sel` |
| `combobox` | `cmb` |
| `menuitem` | `menu` |
| `tab` | `tab` |
| `link` | `lnk` |
| `slider` | `sld` |
| `incrementor` | `inc` |
| `disclosuretriangle` | `exp` |
| `segmentedcontrol` | `seg` |
| `ocr_text` | `ocr` |

---

## 3. Incremental Diff Grammar (Layer 2) & Auto Mode

`@koff-pointer/mcp` keeps an in-memory previous compressed snapshot per `(sessionId, appName)`. Calling `pointer_snapshot` with `mode: "diff"` (or `mode: "auto"`, which runs `compact` on the first scan and switches to incremental `diff` automatically thereafter) hashes each DSL line via pure-JS FNV-1a (`fnv1a32`) and returns only changes:

- `=unchanged` — identical tree hash (`3` tokens, **~99.8%** reduction)
- `+ <line>` — newly added element
- `~ <line>` — modified element (name, value, enabled state, or bounds)
- `- <ref>` — removed element reference

**Non-destructive `lnk` list folding**: Consecutive runs of `>= 6` `link` elements whose sanitized name length is `>= 12` characters keep the first `4` lines and fold the rest into a summary line (`... (+N similar lnk ... folded; use topk)`). The underlying `treeHash` is computed from unfolded lines, preserving exact `diff` and `topk` accuracy.

The first `auto`, `compact`, or `diff` call for a `(sessionId, appName)` primes the cache automatically.

---

## 4. Korean / English Intent Top-K (Layer 3)

Calling `pointer_snapshot` with `mode: "topk"` and a natural-language `query` ranks pruned elements using:

1. Exact label match (`+12`) / name substring match (`+7`) / haystack (`value` + `role`) substring match (`+4.5`)
2. Token overlap (after stripping generic role keywords): exact token (`+8`), name substring (`+4`), haystack substring (`+2.5`)
3. Character bigram Jaccard overlap: up to `+6` (`bigramJaccard * 6`, effective for Korean agglutinative labels)
4. Role-intent keyword boost (`+3.5` for keywords mapping to `button`, `textfield`/`searchfield`/`textarea`/`combobox`, `ocr_text`, `checkbox`/`radiobutton`, `menuitem`, `tab`, `slider`)
5. Enabled state tie-breaker (`+0.5`)

---

## 5. MCP Tool Reference

### `pointer_status`
Returns daemon health (`daemonVersion`, `refreshRateHz`, `displayCount`, `rssMb`, `accessibilityGranted`, `inputMonitoringGranted`, `screenRecordingGranted`), active virtual cursors, window locks, pause/humanActive state, and cumulative token telemetry.

- **Arguments**: `{}`

### `pointer_skin`
Updates a session virtual cursor skin. Unknown `presetSkin` values throw an explicit error listing all 8 valid presets (`amethyst`, `liquid-glass`, `mint-coder`, `emerald`, `obsidian`, `solar-ring`, `cyber-dot`, `spark-star`).

- **Arguments**:
  - `sessionId` (`string`, default `"default"`)
  - `presetSkin` (`"amethyst" | "liquid-glass" | "mint-coder" | "emerald" | "obsidian" | "solar-ring" | "cyber-dot" | "spark-star"`)
  - `shape` (`"arrow" | "glass" | "ring" | "dot" | "custom-svg"`)
  - `primaryColor`, `secondaryColor` (`"#RRGGBB"` or `"#RRGGBBAA"`)
  - `size` (`16..48`), `trailLength` (`0..24`)
  - `label` (`string`), `preset` (`"human" | "precise" | "swift" | "instant"`)

### `pointer_snapshot`
Scans an application's Accessibility/UIA tree via bounded BFS + viewport priority, automatic Electron/Chromium AX wake (`axWake`), subtree scoping (`rootRef` → `@s1..@sN` preserving parent `@eN` refs), and smart/region-cropped on-device macOS Vision OCR (`ocrMode`, `ocrRegion` → `@v1..@vN`). Matches apps by `localizedName`, `bundleURL` basename (e.g. `"Calculator"` → `"계산기"`), or `bundleIdentifier`.

- **Arguments**:
  - `appName` (`string`, **required**)
  - `sessionId` (`string`, default `"default"`)
  - `mode` (`"auto" | "compact" | "diff" | "topk" | "raw"`, default `"auto"`)
  - `query` (`string`, used when `mode: "topk"`)
  - `topK` (`integer`, `1..50`, default `8`)
  - `interactiveOnly` (`boolean`, default `true`)
  - `maxDepth` (`integer`, `1..24`, default `8`)
  - `maxVisited` (`integer`, `50..8000`, default `2000`)
  - `ocrFallback` (`boolean`, default `false` — legacy alias for `ocrMode: "auto"`)
  - `ocrMode` (`"off" | "auto" | "force"` — `"auto"` triggers on sparse AX, blind `>=45%` containers, or explicit `ocrRegion`; `"force"` always runs OCR)
  - `ocrRegion` (`"x,y,w,h"`, optional global-coordinate Retina crop for Vision OCR)
  - `rootRef` (`string`, optional `@eN`/`@sN` container ref to inspect a scoped subtree as `@s1..@sN` without evicting parent refs)
  - `axWake` (`"off" | "auto" | "force"`, default `"auto"` — automatically wakes Chromium/Electron lazy AX trees)
  - `windowId` (`string`, optional target window ID)
  - `viewportOnly` (`boolean`, default `false`)

### `pointer_batch`
Executes multiple sequential actions in a single round-trip (Layer 4) with Zod-validated discriminated-union schemas. When `appName` is provided, automatically acquires the per-app/window lock for the dynamic batch duration (including summed `wait` and `wait_for` durations) and releases it afterward if newly acquired by this call.

- **Arguments**:
  - `sessionId` (`string`, default `"default"`)
  - `appName` (`string`, optional auto-lock target)
  - `windowId` (`string`, optional window-scoped lock target)
  - `waitMs` (`number`, `0..10000`, optional lock wait queue timeout)
  - `stopOnError` (`boolean`, default `true`)
  - `actions` (`array`, **required**, non-empty):
    - `{ action: "move", x, y, label?, preset?, appName? }`
    - `{ action: "hover", ref? | (x, y), label?, preset?, appName? }`
    - `{ action: "click", ref? | (x, y), label?, preset?, mode?: "virtual" | "physical", appName? }` (`mode: "physical"` disabled on macOS; coordinate clicks require `appName` on macOS)
    - `{ action: "double_click", ref? | (x, y), label?, preset?, mode?: "virtual" | "physical", appName? }` (via `AXConfirm` on macOS; coordinate targets require `appName`)
    - `{ action: "right_click", ref? | (x, y), label?, preset?, mode?: "virtual" | "physical", appName? }` (via `AXShowMenu` on macOS; coordinate targets require `appName`)
    - `{ action: "scroll", dx?, dy?, ref? | (x, y)?, steps?: 1..20, label?, preset?, mode?, appName? }` (requires non-zero `dx` or `dy`; cannot pass only one of `x` or `y`; via `AXScrollBar` on macOS, requires `ref` or `appName`)
    - `{ action: "drag", fromRef? | (fromX, fromY), toRef? | (toX, toY), steps?: 6..40, label?, preset?, mode?, appName? }` (fails closed with `non-intrusive-unsupported:drag` on macOS)
    - `{ action: "type", text, ref?, appName? }` (requires `ref` or `appName` on macOS; uses `AXValue` or PID-targeted `postToPid`)
    - `{ action: "key", key, modifiers?: ["cmd"|"shift"|"alt"|"ctrl"], appName? }` — full US ANSI map (`a..z`, `0..9`, punctuation, arrows, `home`/`end`/`pageup`/`pagedown`, `backspace`/`forwarddelete`/`delete`, `f1..f12`); requires `appName` on macOS (`postToPid`)
    - `{ action: "wait", ms? }` (default `100`, clamped `0..5000`)
    - `{ action: "wait_for", appName?, query?, role?, state?: "present"|"absent"|"changed", timeoutMs?: 100..15000, pollMs?: 100..500, maxDepth?: 1..24 }` (defaults: `state: "present"`, `timeoutMs: 5000`, `pollMs: 150`, `maxDepth: 16`)

### `pointer_lock`
Manages app-wide (`app`) or window-scoped (`app#windowId`) mutual-exclusion locks across concurrent sessions (`NSCondition` timed waiting), and lists an app's windows (`op: "windows"`) so agents can target multi-window IDs directly over MCP. App-wide locks conflict with every window lock on the same app.

- **Arguments**:
  - `op` (`"acquire" | "release" | "list" | "windows"`, **required**)
  - `appName` (`string`, required for `acquire` and `windows`)
  - `windowId` (`string`, optional)
  - `waitMs` (`number`, `0..10000`, default `0`)
  - `sessionId` (`string`, default `"default"`)
  - `ttlSec` (`number`, default `15`, clamped `1..300`)

### `pointer_demo`
Runs a live 120Hz cursor tour on screen.

- **Arguments**:
  - `sessionId` (`string`, default `"default"`)
  - `multi` (`boolean`, default `false`)

---

## 6. Multi-Session Concurrency Recipe

When two agents (`coder` and `researcher`) work concurrently on macOS:

1. Assign distinct skins with `pointer_skin` so humans can visually track each agent.
2. Call `pointer_lock` (`op: "acquire"`, `appName: "Google Chrome"`, `windowId: "101"`, `sessionId: "coder"`, `ttlSec: 30`, `waitMs: 3000`) before interacting with a shared app or window (`app#windowId` lets two sessions operate separate windows of the same app concurrently; omitting `windowId` acquires an app-wide lock conflicting with every window lock on that app).
3. If `researcher` attempts to acquire a conflicting lock without waiting (or after `waitMs` expires), the daemon returns `{ "acquired": false, "holder": "coder" }` — preventing interleaved clicks.
4. Keep `sessionId` (and `appName`) consistent between `pointer_snapshot` and `pointer_batch` / `click` because both `@eN` (AX) and `@vN` (OCR) reference caches are strictly isolated per `(sessionId, appName)` in `RefStore`.
5. Release the lock explicitly (`op: "release"`) when finished, or rely on the TTL auto-expiration.

---

## 7. Cross-Platform Non-Intrusive Policy, Semantic Controls & Self-Healing

On both **macOS** and **Windows**, `koff-pointer` strictly enforces **zero physical cursor movement** and **zero foreground focus/activation stealing**:

- **No physical pointer/HID fallback**: `mode: "physical"` is disabled (`blocked-physical-mode-disabled`). macOS never calls `.cghidEventTap` / `CGWarpMouseCursorPosition`, and Windows never calls `SetCursorPos` / `SendInput` / `SetForegroundWindow` for action dispatch.
- **No foreground activation stealing**: `launch_app` launches apps in the background (`open -g -a` on macOS, minimized on Windows) when `activate` is omitted; passing explicit `activate: true` fails closed (`blocked-foreground-activation`).
- **Explicit target app scoping**: `key`, `type` (without `ref`), and coordinate-based `click` / `double_click` / `right_click` / `scroll` require `appName` (`non-intrusive-unsupported:missing-target-app` when missing).
- **Expanded semantic controls (Semantic++)**:
  - **macOS (`AXBridge`)**: Role-aware action ordering (`AXPopUpButton`/`AXMenuButton`/`AXMenuBarItem`/`AXComboBox` → `AXShowMenu`, `AXSlider`/`AXIncrementor` → `AXIncrement`/`AXDecrement`), attribute fallbacks (`ax-toggle` for checkboxes/switches, `ax-disclose` for disclosure triangles/rows, `ax-select` for tabs/radio buttons/rows), `AXOpen` double-click fallback, `AXScrollToVisible` / `AXScrollArea` page-scroll fallback, and NFC + readback-verified `AXValue` typing.
  - **Windows (`UiaBridge`)**: Role-aware UIA pattern ordering (`Toggle`, `SelectionItem`, `ExpandCollapse`, `Invoke`, `RangeValue`, `Value`, `Scroll`, `ScrollItem`), PID-filtered `AutomationElement.FromPoint`, non-intrusive `PostMessageW` (`WM_CHAR` / `WM_KEYDOWN` / `WM_KEYUP` / `WM_SYSKEY*`) keyboard fallback, and NFC + readback-verified `ValuePattern` typing.
  - **Semantic `scroll_into_view`**: Pass `{ action: "scroll", ref: "@eN", dx: 0, dy: 0 }` (non-OCR AX/UIA ref) to scroll an element into view semantically (`ax-scroll-into-view` / `uia-scroll-into-view`).
- **Local 0-token self-healing & `healingContext`**:
  - `RefStore` diagnoses misses as `window-mismatch`, `session-mismatch`, `stale-ref`, or `invalid-ref` (without leaking other sessions' IDs or titles).
  - `pointer_batch` and CLI `batch` run `executeSelfHealingBatch`: steps with explicit `anchor` pre-resolve locally, and a single stale-ref miss triggers one bounded local re-resolution + retry using the cached snapshot (`healedSteps`). On ambiguity or UI drift, the top-3 matches are returned in `healingContext` without blind retries.
  - **Strict zero-retry halt boundary & anti-fallback directive**: Self-healing never retries on any halt token, and `pointer_batch` / MCP error normalization immediately halt with `halted: true, retryable: false, forbidPhysicalFallback: true`. Agents MUST NOT fall back to physical mouse/cursor MCP tools (e.g., `agent-desktop` `desktop_click`/`desktop_mouse_move`, `computer-use`, `pyautogui`, `cliclick`) or focus-stealing scripts.
- **Fail-closed unsupported actions**: Actions that cannot complete non-intrusively (e.g. `drag`, clicking `@vN` OCR targets, legacy MSAA/non-client cursor-risk proxies, or controls without AX/UIA patterns) fail closed with `non-intrusive-unsupported:*`.
- **Halt tokens (`halted: true`, `retryable: false`, `forbidPhysicalFallback: true`)**:
  - `paused-by-human`, `yielded-to-human`
  - `blocked-secure-field`, `blocked-secure-event-input`, `blocked-by-safety-guard*`
  - `blocked-physical-mode-disabled`, `blocked-foreground-activation`, `blocked-target-warped-cursor`, `blocked-target-stole-focus`, `non-intrusive-unsupported:*`
