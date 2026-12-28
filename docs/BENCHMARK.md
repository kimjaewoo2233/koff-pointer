# End-to-End Complex Workflow Benchmark (`koff-pointer` v0.4.0 vs. `agent-desktop` v1.4.1)

This report documents a live, multi-app, multi-session macOS desktop benchmark comparing **`koff-pointer v0.4.0`** against **`agent-desktop v1.4.1`** (both **Default** mode and **Tuned `-i --compact` + `find`** mode) across three architecturally distinct applications:

> **Version note (`v0.5.1`)**: Measurements below were captured on `v0.4.0` (`arm64` macOS). Optimizer v2 compression behavior is unchanged in `v0.5.1`; `pointer_snapshot` and Studio now default to `mode: "auto"` with 6-tuple cache isolation.

1. **Deep Web DOM** (`Google Chrome` — GitHub Trending TypeScript, scroll diff, targeted control lookup, repo drill-down & back)
2. **Compound Native App + Concurrent Locks** (`Calculator` / `계산기` — dual-session lock contention check, 13-step single-batch arithmetic `(128 × 45) + 360 = 6,120`, incremental `=unchanged` polling)
3. **Custom-Rendered Metal 3D UI** (`Blender 5.2.2 LTS` — pure AX perception vs. on-device `ScreenCaptureKit` + Apple `Vision` OCR hybrid `@vN` tab navigation)

---

## Executive Summary

| Metric | `agent-desktop` Default | `agent-desktop` Tuned | `koff-pointer v0.4.0` | Improvement (vs. Tuned) |
| --- | ---: | ---: | ---: | ---: |
| **MCP tool definitions** (`tools/list`) | `17,689` tok (`75` tools) | `17,689` tok (`75` tools) | **`2,181` tok** (`6` tools) | **`-87.7%`** |
| **MCP schemas + guide** (`instructions` / `SKILL.md`) | `18,001` tok | `18,001` tok | **`3,538` tok** | **`-80.3%`** |
| **Observation tokens** (8 checkpoints, A1–C1) | `259,890` tok | `156,868` tok | **`7,703` tok** | **`-95.1%` (`20.4×` leaner)** |
| **Grand total** (observation + 1× schemas & guide) | `277,891` tok | `174,869` tok | **`11,241` tok** | **`-93.6%` (`15.6×` leaner)** |
| **Chrome deep DOM snapshot latency** (`depth 16`) | `564–2,690 ms` | `552–690 ms` | **`242–287 ms`** | **`~2.3×` faster** |
| **Blender Metal 3D interactive elements** | `7` nodes (window chrome) | `4` nodes (window chrome) | **`83`** (`80` OCR `@vN` + `3` AX) | **Blind → Operable** |

---

## Test Environment & Methodology

- **Host**: macOS (`arm64`, 3 displays: Built-in Retina `1512×982`, `16MR70` `1280×800`, `ASUS VA27EHE` `1920×1080`)
- **`koff-pointer`**: `v0.4.0` (`120Hz` daemon, `Accessibility` / `Input Monitoring` / `Screen Recording` granted)
- **`agent-desktop`**: `1.4.1` (`/opt/homebrew/bin/agent-desktop`)
- **Token counter**: Identical `estimateTokens` function (ASCII + CJK-aware heuristic from `@koff-pointer/core`) applied to every raw CLI stdout / MCP schema / DSL output.
- **Sessions & skins**:
  - `researcher` (`emerald`) → `Google Chrome`
  - `analyst` (`solar-ring`) → `Calculator` / `계산기`
  - `3d-inspector` (`liquid-glass`) → `Blender`
- **Multi-session lock verification**: While `researcher` held an active lock on `Google Chrome`, `analyst` acquired an independent lock on `Calculator` (`simultaneousActiveLockCount: 2`), and a contending probe from `researcher` on `Calculator` (`waitMs: 0`) was rejected cleanly with `{ "acquired": false, "holder": "analyst" }`.

---

## 1. Upfront MCP Tool-Definition Overhead (`tools/list`)

Every MCP turn pays for tool definitions loaded into the system context:

| Component | `agent-desktop v1.4.1` | `koff-pointer v0.4.0` | Reduction |
| --- | ---: | ---: | ---: |
| Tool count | `75` | `6` | **`-92.0%`** |
| Tool schemas JSON | `17,689` tok (`43,957 B`) | `2,181` tok (`4,373 B`) | **`-87.7%`** |
| Instructions / `SKILL.md` | `312` tok (`1,108 B`) | `1,357` tok (`4,499 B`) | — |
| **Total (schemas + guide)** | **`18,001` tok** (`45,066 B`) | **`3,538` tok** (`8,873 B`) | **`-80.3%`** |

---

## 2. Per-Checkpoint Observation Results

### Stage A — Deep Web DOM (`Google Chrome` · GitHub Trending TypeScript)

Actions executed via `koff-pointer`: new tab (`cmd+t`) → navigate to `https://github.com/trending/typescript?since=weekly` (`wait_for "Trending"` matched in **`81 ms`**) → targeted lookup `"Date range"` → smooth scroll (`-520px`, `8` steps) → drill-down click into **`Leonxlnx / cinetic`** → verify navigation (`github.com/Leonxlnx/cinetic`) → back → close test tab (`cmd+w`).

| Checkpoint | `agent-desktop` Default | `agent-desktop` Tuned | `koff-pointer v0.4.0` | Savings (vs. Tuned) |
| --- | ---: | ---: | ---: | ---: |
| **A1** Initial scan (`depth 16`) | `75,597` tok (`994` nodes, `2,690ms`) | `45,470` tok (`552` nodes, `552ms`) | **`2,276` tok** (`compact`, `219` kept, `250ms`) | **`-95.0%`** |
| **A2** Lookup `"Date range"` | `2,364` tok *(`find` baseline)* | `2,364` tok (`find`, `14` matches, `494ms`) | **`57` tok** (`topk`, `5` matches, `249ms`) | **`-97.6%`** |
| **A3** After scroll (`-520px`) | `75,608` tok (`994` nodes, `564ms`) | `45,470` tok (`552` nodes, `556ms`) | **`1,408` tok** (`diff`: `+7 / ~91`, `242ms`) | **`-96.9%`** |
| **A4** After repo drill-down | `98,008` tok (`1,228` nodes, `673ms`) | `55,688` tok (`663` nodes, `690ms`) | **`2,777` tok** (`diff`: `+15 / ~162 / -56`, `287ms`) | **`-95.0%`** |
| **Stage A subtotal** | **`251,577` tok** | **`148,992` tok** | **`6,518` tok** | **`-95.6%`** |

### Stage B — Compound Native App (`Calculator` / `계산기` · 13-Step Atomic Batch)

Executed `(128 × 45) + 360 =` in **one atomic `batch` turn** (`13/13` steps succeeded in `5,297 ms`, `905` tokens request+response payload).

| Checkpoint | `agent-desktop` Default | `agent-desktop` Tuned | `koff-pointer v0.4.0` | Savings (vs. Tuned) |
| --- | ---: | ---: | ---: | ---: |
| **B1** Initial tree *(complete, no cap)* | `2,646` tok (`36` nodes, `371ms`) | `2,524` tok (`33` nodes, `295ms`) | **`252` tok** (`compact`, `24` kept, `69ms`) | **`-90.0%`** |
| **B3** After 13-step calculation | `2,642` tok (`37` nodes, `250ms`) | `2,524` tok (`33` nodes, `261ms`) | **`3` tok** (`=unchanged`, `29ms`) | **`-99.9%`** |
| **B4** Idempotent re-check | `2,642` tok (`37` nodes, `260ms`) | `2,524` tok (`33` nodes, `254ms`) | **`3` tok** (`=unchanged`, `31ms`) | **`-99.9%`** |
| **Stage B subtotal** | **`7,930` tok** | **`7,572` tok** | **`258` tok** | **`-96.6%`** |

> **Practical verification tip**: Because Calculator's result readout (`statictext "6,120"`) is non-interactive, `interactiveOnly: true` sees zero button changes (`=unchanged`, `3` tok). Pass `interactiveOnly: false` (`--all`) once when you specifically need to verify a non-interactive display label — in this run, `--all` confirmed **`‎6,120`**.

### Stage C — Custom-Rendered Metal 3D App (`Blender 5.2.2 LTS`)

Pure macOS Accessibility exposes only window controls (`close`, `minimize`, `zoom`) on Metal/Canvas viewports. Enabling `ocrFallback: true` (`ScreenCaptureKit` + Apple `Vision`, strictly in memory) unlocked full workspace navigation — including clicking **`@v8 "Modeling"`** via `cgevent-restored` (`3/3` steps succeeded).

| Checkpoint | `agent-desktop` Default | `agent-desktop` Tuned | `koff-pointer v0.4.0` (OCR) |
| --- | ---: | ---: | ---: |
| **C1** Blender UI perception | `383` tok (`7` nodes, `2,965ms`) | `304` tok (`4` nodes, `589ms`) | **`927` tok** (`83` kept = **`80` OCR `@vN`** + `3` AX, `1,442ms`) |
| **C2** Top-K `"Shading"` lookup | — *(not visible to pure AX)* | — *(not visible to pure AX)* | **`62` tok** (`5` matches, `978ms`) |

---

## 3. Cumulative Totals

| Scope | `agent-desktop` Default | `agent-desktop` Tuned | `koff-pointer v0.4.0` | vs. Default | vs. Tuned |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Observation only (A1–C1)** | `259,890` tok | `156,868` tok | **`7,703` tok** | **`-97.0%`** (`33.7×`) | **`-95.1%`** (`20.4×`) |
| **+ 1× MCP schemas & guide** | `277,891` tok | `174,869` tok | **`11,241` tok** | **`-96.0%`** (`24.7×`) | **`-93.6%`** (`15.6×`) |

---

## 4. Fairness & Architectural Trade-Offs

- **Where the web DOM savings come from**: On large Chromium pages (`A1`–`A4`), `agent-desktop` emits full unbounded trees (`552–1,228` nodes), whereas `koff-pointer` combines a **viewport-prioritized `260`-element cap**, **Compact DSL**, and **FNV-1a incremental `diff`**. That cap accounts for part of the `95%+` reduction on deep DOMs; on `Calculator` (`B1`–`B4`), where **neither tool truncates a single control**, pure DSL + `diff` alone achieves **`90.0%`–`99.9%`** savings.
- **Where each tool shines**:
  - **`koff-pointer`**: macOS token frugality on multi-step loops, visible 120Hz human-like virtual cursors, zero physical cursor theft (`ax-focus`/`ax-ref`), `app#windowId` multi-session locks with wait queues, and in-memory Vision OCR (`@vN`) for Metal/Canvas apps.
  - **`agent-desktop`**: Cross-platform OS coverage, broad OS-surface APIs (`75` tools covering sandboxes, notifications, menu bar, dock, clipboard), and targeted `--root` subtree snapshots.

---

## Reproduce Locally

For single-app micro-benchmarks (Layers 1–3) on any running macOS app:

```bash
node packages/cli/dist/cli.js benchmark Calculator --query "7"
```

For multi-step native batch actions (Layer 4) and Vision OCR fallback:

```bash
node packages/cli/dist/cli.js app snapshot Blender --session 3d --ocr --format compact
node packages/cli/dist/cli.js app snapshot "Google Chrome" --session shop --format auto
```
