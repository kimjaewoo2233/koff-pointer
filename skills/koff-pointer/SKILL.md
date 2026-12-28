---
name: koff-pointer
description: Control native macOS desktop applications with 120Hz human-like virtual cursors, on-device Vision OCR fallback, window-scoped locks, SafetyGuard protection, and up to 99.8% token-reduced Accessibility (AX) snapshots via the koff-pointer MCP server or CLI.
---

# koff-pointer (v0.4.0)

Operate native macOS applications through **120Hz click-through virtual cursors**, **zero-cursor AX focus/press**, and **on-device Apple Vision OCR fallback** for Canvas/Metal apps (e.g., Blender). The native daemon (`koff-pointer-daemon`) **starts automatically** on the first MCP or CLI call when built with `pnpm build:native`.

## Core Workflow (Token-Frugal Loop)

1. **Use `auto` (default recommendation) or `topk`**:
   - `mode: "auto"` (`--format auto`) runs `compact` on the first scan for `(sessionId, appName)` and automatically switches to incremental `diff` (`+`/`~`/`-` or `=unchanged`) on subsequent calls. (In CLI, `auto` persists safely via a `0600` temp cache scoped by socket and options; disable with `KOFF_POINTER_DISABLE_CACHE=1`.)
   - Use `mode: "topk"` with a Korean or English `query` (e.g., `"저장 버튼"`, `"7"`) when targeting a known control.
   - Repetitive `lnk` lists are non-destructively folded at the DSL layer (`... (+N similar lnk ... folded; use topk)`) while keeping full `diff` and `topk` integrity.
   - When verifying non-interactive display readouts (e.g., Calculator result `statictext`), pass `interactiveOnly: false` (`--all`) on that verification snapshot.
2. **Canvas / 3D / Metal apps → enable OCR fallback**:
   - Pass `ocrFallback: true` (`--ocr`) when AX returns fewer than 5 elements. On-device `ScreenCaptureKit` + `Vision` returns `@v1..@vN` (`ocr` role) cached per `(sessionId, appName)`.
3. **Execute multi-step sequences atomically → `batch`**:
   - Group `[move, hover, click, double_click, right_click, scroll, drag, type, key, wait, wait_for]` into one `pointer_batch` / `batch` call with `appName` (and optional `windowId` / `waitMs`) to auto-lock cleanly.
4. **Keep `sessionId` consistent**:
   - `@eN` (AX) and `@vN` (OCR) refs are strictly isolated per `(sessionId, appName)`.

## MCP Tools

- `pointer_status` — Daemon version (`0.4.0`), permissions (`accessibilityGranted`, `inputMonitoringGranted`, `screenRecordingGranted`), displays, active cursors, locks, pause state, and token telemetry.
- `pointer_skin` — Configure session skin (`amethyst`, `liquid-glass`, `mint-coder`, `emerald`, `obsidian`, `solar-ring`, `cyber-dot`, `spark-star`). Unknown preset names throw an explicit error listing valid presets.
- `pointer_snapshot` — BFS + viewport-prioritized AX scan (`mode: "auto" | "compact" | "diff" | "topk" | "raw"`, `ocrFallback`, `windowId`, `maxVisited`).
- `pointer_batch` — Run `[move|hover|click|double_click|right_click|scroll|drag|type|key|wait|wait_for]` in one round-trip with Zod-validated schemas and dynamic lock TTL.
- `pointer_lock` — Manage app-wide (`app`) or window-scoped (`app#windowId`) locks with optional `waitMs` queue (`op: "acquire" | "release" | "list"`).
- `pointer_demo` — Run a single or dual concurrent 120Hz virtual cursor demo tour.

## CLI Quick Reference

```bash
<cli> doctor [--json]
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

## Safety & Environment Rules

- `AXSecureTextField` values are redacted as `[REDACTED]` and blocked from automated input unless `KOFF_POINTER_ALLOW_SECURE_INPUT=1` is set on the daemon.
- Password managers (`1Password`, `Keychain Access`, `Passwords`, `Bitwarden`, `LastPass`) are denied by default; extend via `KOFF_POINTER_DENY_APPS` (override only with `KOFF_POINTER_DENY_OVERRIDE=1`).
- Optional redacted JSONL audit trail via `KOFF_POINTER_AUDIT_LOG` (`0600`, `O_NOFOLLOW_ANY`, typed text masked as `[REDACTED:<len> chars]`).
- Full US ANSI keymap supported (`a..z`, `0..9`, punctuation, `up/down/left/right/home/end/pageup/pagedown`, `backspace`/`forwarddelete`, `f1..f12`).
- **Stop immediately** if the daemon reports `paused-by-human`, `yielded-to-human`, or `blocked-by-safety-guard`.
