---
name: koff-pointer
description: Control native macOS & Windows desktop applications with 120Hz human-like virtual cursors, zero-cursor AX/UIA control, on-device Vision OCR fallback (macOS), window-scoped locks, SafetyGuard protection, and ~20x fewer tokens via the koff-pointer MCP server or CLI.
---

# koff-pointer (v0.5.4)

Operate native **macOS 14+** and **Windows 10/11** desktop applications through **120Hz click-through virtual cursors**, **zero-cursor AX / UI Automation focus & press**, and **on-device Apple Vision OCR fallback** for Canvas/Metal apps on macOS (e.g., Blender). The native daemon (`koff-pointer-daemon` / `koff-pointer-daemon.exe`) **starts automatically** on the first MCP or CLI call when built with `pnpm build:native`.

## Install & Register (If Not Yet Installed)

- macOS: `curl -fsSL https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.sh | bash`
- Windows PowerShell: `irm https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.ps1 | iex`
- Existing clone: `pnpm install --frozen-lockfile && pnpm build:native && pnpm build && node packages/cli/dist/cli.js setup --apply`
- Use `"cmd"` on macOS and `"ctrl"` on Windows for keyboard shortcuts (`t`, `w`, `a`, `c`, `v`).

## Core Workflow (Token-Frugal Loop)

1. **Use `auto` (default recommendation) or `topk`**:
   - `mode: "auto"` (`--format auto`) runs `compact` on the first scan for `(sessionId, appName)` and automatically switches to incremental `diff` (`+`/`~`/`-` or `=unchanged`) on subsequent calls. (In CLI, `auto` persists safely via a `0600` temp cache scoped by socket and options; disable with `KOFF_POINTER_DISABLE_CACHE=1`.)
   - Use `mode: "topk"` with a Korean or English `query` (e.g., `"저장 버튼"`, `"7"`) when targeting a known control.
   - Repetitive `lnk` lists are non-destructively folded at the DSL layer (`... (+N similar lnk ... folded; use topk)`) while keeping full `diff` and `topk` integrity.
   - When verifying non-interactive display readouts (e.g., Calculator result `statictext`), pass `interactiveOnly: false` (`--all`) on that verification snapshot.
2. **Canvas / 3D / Metal / Hybrid apps → scoped OCR & subtree inspection**:
   - Electron/Chromium apps auto-wake lazy AX trees via `axWake: "auto"` (default; use `"force"` or `"off"` to override).
   - Use `rootRef: "@eN"` (`--root-ref @eN`) to drill into a specific panel/sidebar/modal as `@s1..@sN` without evicting parent `@eN` refs.
   - Use `ocrMode: "auto" | "force"` (`--ocr-mode`) and optional `ocrRegion: "x,y,w,h"` (`--ocr-region`) for on-device macOS `ScreenCaptureKit` + `Vision` OCR (`@v1..@vN`). `"auto"` detects sparse AX and blind `>=45%` canvas containers automatically.
   - Use `pointer_lock(op: "windows", appName: ...)` to list multi-window IDs and bounds directly over MCP.
3. **Execute multi-step sequences atomically → `batch`**:
   - Group `[move, hover, click, double_click, right_click, scroll, drag, type, key, wait, wait_for]` into one `pointer_batch` / `batch` call with `appName` (and optional `windowId` / `waitMs`) to auto-lock cleanly.
4. **Keep `sessionId` consistent**:
   - `@eN` (AX) and `@vN` (OCR) refs are strictly isolated per `(sessionId, appName)`.

## MCP Tools

- `pointer_status` — Daemon version (`0.5.4`), permissions, displays, active cursors, locks, pause state, and token telemetry.
- `pointer_skin` — Configure session skin (`amethyst`, `liquid-glass`, `mint-coder`, `emerald`, `obsidian`, `solar-ring`, `cyber-dot`, `spark-star`). Unknown preset names throw an explicit error listing valid presets.
- `pointer_snapshot` — BFS + viewport-prioritized AX/UIA scan (`mode: "auto" | "compact" | "diff" | "topk" | "raw"`, `rootRef`, `ocrMode`, `ocrRegion`, `axWake`, `windowId`, `maxVisited`).
- `pointer_batch` — Run `[move|hover|click|double_click|right_click|scroll|drag|type|key|wait|wait_for]` in one round-trip with Zod-validated schemas and dynamic lock TTL.
- `pointer_lock` — Manage app-wide (`app`) or window-scoped (`app#windowId`) locks with optional `waitMs` queue, or list app windows (`op: "acquire" | "release" | "list" | "windows"`).
- `pointer_demo` — Run a single or dual concurrent 120Hz virtual cursor demo tour.

## CLI Quick Reference

```bash
<cli> doctor [--json]
<cli> permissions [--ocr] [--persist]
<cli> daemon start|stop|status
<cli> app snapshot "Google Chrome" --session shop --format auto
<cli> app snapshot Blender --session 3d --ocr --format compact
<cli> cursor skin --session shop --preset-skin emerald --label "Chrome"
<cli> batch --session shop --app "Google Chrome" --steps '[
  {"action":"hover","ref":"@e10","label":"검색창"},
  {"action":"click","ref":"@e10"},
  {"action":"type","text":"가민 산악용"},
  {"action":"key","key":"return"},
  {"action":"wait_for","query":"검색결과","timeoutMs":5000,"maxDepth":16}
]'
<cli> session lock "Google Chrome" --session shop --window-id 101 --wait-ms 3000
```

## Safety, Non-Intrusive Policy & Environment Rules

- **Cross-platform non-intrusive policy (Zero Physical Cursor & Zero Focus Stealing on macOS & Windows)**:
  - Physical cursor warping/HID mouse/keyboard injection and foreground app activation stealing are disabled on both macOS and Windows (`open -g -a` background launch on macOS, minimized launch on Windows when `activate` is omitted).
  - `mode: "physical"` is disabled (`blocked-physical-mode-disabled`), and `launch_app` with `activate: true` is rejected (`blocked-foreground-activation`).
  - `appName` is required for `key` (`postToPid` on macOS / `PostMessageW` on Windows), `type` (when `ref` is omitted), and coordinate-based `click` / `double_click` / `right_click` / `scroll` (`non-intrusive-unsupported:missing-target-app`).
  - Semantic controls expand coverage without physical fallback (role-aware `AXShowMenu`/`ax-toggle`/`ax-disclose`/`ax-select`/`ax-range-step` on macOS; `Toggle`/`SelectionItem`/`ExpandCollapse`/`RangeValue`/`Scroll`/`ScrollItem` on Windows). Use `{ action: "scroll", ref: "@eN", dx: 0, dy: 0 }` for semantic `scroll_into_view`.
  - Stale `@eN` refs in `pointer_batch` / CLI `batch` auto-heal once locally using cached semantic anchors (`healedSteps`) or return top-3 `healingContext` candidates on drift — never retrying on halt tokens.
  - Actions that cannot run non-intrusively (e.g. `drag`, clicking `@vN` OCR targets, or controls without AX/UIA patterns) fail closed with `non-intrusive-unsupported:*`.
- `AXSecureTextField` values are redacted as `[REDACTED]` and blocked from automated input unless `KOFF_POINTER_ALLOW_SECURE_INPUT=1` is set on the daemon.
- Password managers (`1Password`, `Keychain Access`, `Passwords`, `Bitwarden`, `LastPass`) are denied by default; extend via `KOFF_POINTER_DENY_APPS` (override only with `KOFF_POINTER_DENY_OVERRIDE=1`).
- Optional redacted JSONL audit trail via `KOFF_POINTER_AUDIT_LOG` (`0600`, `O_NOFOLLOW_ANY`, typed text masked as `[REDACTED:<len> chars]`).
- Full US ANSI keymap supported (`a..z`, `0..9`, punctuation, `up/down/left/right/home/end/pageup/pagedown`, `backspace`/`forwarddelete`, `f1..f12`).
- **Stop immediately** if the daemon reports `paused-by-human`, `yielded-to-human`, `blocked-secure-field`, `blocked-secure-event-input`, `blocked-physical-mode-disabled`, `blocked-foreground-activation`, `blocked-target-warped-cursor`, `blocked-target-stole-focus`, `non-intrusive-unsupported:*`, or `blocked-by-safety-guard`. **Never fall back** to physical mouse/cursor tools (e.g. `agent-desktop` `desktop_click` / `desktop_mouse_move`, `computer-use`, `pyautogui`, `cliclick`) or focus-stealing shell scripts.
- **Updating `koff-pointer`**: Run `koff-pointer update` (`upgrade`) for verified **GitHub Releases + SHA-256** binary updates (add `--edge` for latest `origin/main`, `--target-version X.Y.Z` to pin, or `--check` to inspect only).
