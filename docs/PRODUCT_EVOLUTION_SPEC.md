# `koff-pointer` Candidate A 마스터 제품 기획 및 엔지니어링 명세서 (`v0.5.1` ~ `v0.6.5`)

> **제품 북극성(North Star)**: **후보 A — Human-in-the-Loop 안전 · 다중 에이전트 · 초저토큰 데스크톱 협업 런타임**  
> **기준 버전**: `v0.5.0` (저장소 소스 코드·테스트·문서 실측 감사 기반)  
> **연관 문서**: [README (KR)](../README.ko.md) · [README (EN)](../README.md) · [Architecture Spec (`SPEC.md`)](../SPEC.md) · [Agent Guide (`AGENTS.md`)](../AGENTS.md) · [Benchmark (`docs/BENCHMARK.md`)](./BENCHMARK.md) · [MCP & Optimizer Guide (`docs/MCP.md`)](./MCP.md)  
> **공통 검증 기준선 (Baseline Verification)**:
> - **macOS**: `pnpm build:native && swift test --package-path native/mac-core && pnpm build && pnpm typecheck && pnpm test`
> - **Windows**: `pnpm build:native && dotnet run --project native/win-core/KoffPointerWinTests/KoffPointerWinTests.csproj -c Release && pnpm build && pnpm typecheck && pnpm test`

---

## 목차

1. [제품 비전 및 포지셔닝 헌장 (Product Charter)](#1-제품-비전-및-포지셔닝-헌장-product-charter)
2. [후보 A의 3대 핵심 필러 및 런타임 아키텍처 계약](#2-후보-a의-3대-핵심-필러-및-런타임-아키텍처-계약)
3. [후보 A 대표 실전 시나리오 3선](#3-후보-a-대표-실전-시나리오-3선)
4. [현행 `v0.5.0` 코드베이스 진단 및 필러별 격차 매핑](#4-현행-v050-코드베이스-진단-및-필러별-격차-매핑)
5. [후보 A 엔지니어링 상세 명세 (`SAFE` · `CONC` · `TOKEN` · `OPS`)](#5-후보-a-엔지니어링-상세-명세-safe--conc--token--ops)
6. [`AGENTS.md` 불변량 검증 및 단계별 릴리스 로드맵 (`v0.5.1` → `v0.6.0` → `v0.6.5`)](#6-agentsmd-불변량-검증-및-단계별-릴리스-로드맵-v051--v060--v065)
7. [Appendix A — 후보 A 완성 이후 확장 백로그 (`v0.7.0+`)](#7-appendix-a--후보-a-완성-이후-확장-백로그-v070)

---

## 1. 제품 비전 및 포지셔닝 헌장 (Product Charter)

### 1.1 단일 제품 정의 (One-Line Charter)

> **"하나의 물리 데스크톱(macOS & Windows) 위에서 사람과 N개의 로컬 AI 에이전트가 마우스 납치·포커스 충돌·보안 사고·컨텍스트 폭발 없이 동시에 일하는 초경량(0-외부의존성) 협업 런타임"**

### 1.2 전략 결정 요약 (Why Candidate A Wins)

| 후보 전략 | 핵심 방향 | 판단 | 채택 여부 및 이유 |
| --- | --- | :---: | --- |
| **후보 A (선정)** | **HITL 안전 · 다중 창 병렬성 · 초저토큰 6-도구 런타임** | **본선 채택** | `koff-pointer` 최대 해자(`-95.1%` 관찰 토큰, 물리 커서 보존 120Hz 다중 커서, 네이티브 0-의존성)를 극대화하며 `v0.5.0`의 보안/락/캐시/Windows 패리티 결함과 직결됨 |
| **후보 B (배제)** | 범용 OS-Surface API(알림/클립보드/시스템) & Linux 우선 확장 | **도구 팽창 배제** | 도구 수 수십 개 팽창 시 `2,181` tok 스키마 해자가 훼손되고 기존 macOS/Windows 품질 부채가 3개 OS로 분산됨 (Linux는 `Appendix A`로 격리) |
| **후보 C (선별 흡수)** | Visual/OCR-First & Studio 리플레이 RPA 플랫폼 | **고시너지 흡수** | AX/UIA 초저지연(`242~287ms`) 강점을 해치지 않는 선에서 **Windows 창 격리 OCR(`CONC-04`), Studio 관측성(`SAFE-03`), 마스킹 궤적 리플레이(`OPS-01`)**만 보조 수단으로 편입 |

### 1.3 명시적 비목표 (Explicit Non-Goals — 하지 않을 것 4가지)

1. **No MCP Tool-Bloat**: MCP 도구 수는 **6개(`pointer_status`, `pointer_skin`, `pointer_snapshot`, `pointer_batch`, `pointer_lock`, `pointer_demo`)** 및 스키마 단독 토큰 예산 **`<= 2,500` tok**(현행 `2,181` tok)으로 고정한다. 클립보드·OS 알림·파일·셸 등 범용 OS 제어 도구를 추가하지 않는다.
2. **No Physical Cursor Hijacking by Default**: 물리 마우스를 강제로 이동시켜 클릭하는 백그라운드 클릭커를 지향하지 않는다. 시맨틱 AX/UIA(`virtual`) 액션을 최우선으로 사용하며, 물리 입력 폴백 시에는 좌표를 즉시 복원하고 인간 개입 시 즉시 양보한다.
3. **No External Native/MCP Dependencies or Network Exposure**: `native/mac-core` SwiftPM 외부 패키지 **0개**, `native/win-core` NuGet `<PackageReference>` **0개**(`AllowUnsafeBlocks=false`), Zero-MCP-SDK, `@koff-pointer/core/browser`의 `node:*` 비의존, 소켓 `0600` / Named Pipe CurrentUser SID ACL, Studio 루프백(`127.0.0.1`/`localhost`/`::1`) + Zod 검증 원칙을 절대 완화하지 않는다.
4. **No Premature OS Dispersion**: Linux(`AT-SPI2`) 데몬 및 이식형 스킨 번들/테마 마켓은 후보 A 핵심 릴리스(`v0.5.1`~`v0.6.5`)에서 제외하고 [Appendix A](#7-appendix-a--후보-a-완성-이후-확장-백로그-v070)로 분리 보관한다.

### 1.4 후보 A 핵심 정량 목표 (North-Star SLOs)

| SLO 지표 | 현행 `v0.5.0` 기준선 | 후보 A 목표 (`v0.6.5` 완료 기준) | 측정 수단 |
| --- | --- | --- | --- |
| **MCP 스키마 표면적** | 6 tools / `2,181` tok (`tools/list`+가이드 `3,538` tok) | **6 tools / `<= 2,500` tok 유지** | `tools/list` `estimateTokens` |
| **관찰 토큰 및 왕복 턴 효율** | `-95.1%` (`7,703` vs `156,868` tok, `20.4×`) | 관찰 **`-95%+`** 유지 + `auto` 기본화·`afterSnapshot`·`matchedRef`로 **멀티턴 LLM 왕복 `30~40%` 추가 절감** | `docs/BENCHMARK.md`, `benchmark --suite` |
| **인간 개입 양보 (Takeover SLO)** | 타이머 가동 중만 감지 (macOS `>35px`, Windows `>=8px`) | 활성/유휴(활성 락 존재 시) 막론 **`>= 24px` 이동 시 `<= 150ms` 감지 → 즉시 `yielded-to-human`** (`1.25s` 홀드, 무락 유휴 CPU `0%`) | 네이티브 단위 테스트 + 실측 |
| **멀티 에이전트 창 격리성** | 락만 `app#windowId`, `RefStore`/스냅샷/배치는 창 미격리 | 동일 앱 다중 창 병렬 실행 시 **락 누수 `0건`, `@eN`/`diff` 캐시 교차 오염 `0건`, 타 세션 포커스 침범 `0건`** | 양 OS 통합 동시성 테스트 |
| **프리플라이트 보안 무결성** | Windows 애니메이션 선실행·무-`ref` 패스워드 입력 우회 가능 | macOS·Windows 모두 커서 이동·키 입력 **이전 `100%` 사전 차단** (`blocked-by-safety-guard`, `blocked-secure-field`, `blocked-secure-event-input`) | 네이티브 & MCP 테스트 |

---

## 2. 후보 A의 3대 핵심 필러 및 런타임 아키텍처 계약

### 2.1 Pillar 1 — Human-First Co-habitation & Deterministic Safety (인간 우선 공존 및 무결점 안전 통제)

#### (1) 4-State Human-Agent Co-habitation State Machine

양 플랫폼(`SessionCoordinator.swift` / `SessionCoordinator.cs`)은 동일한 4상태 기계와 독립 불리언 `{ paused, humanActive }` 계약을 공유한다. 입력 게이트 판별 함수(`shouldBlockAgentInput`)에서만 `paused || humanActive`로 결합한다.

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> AGENT_ACTIVE: "acquire lock / start action / show cursor"
    AGENT_ACTIVE --> IDLE: "locks == 0 and overlay faded (CPU 0%)"
    AGENT_ACTIVE --> YIELDED_TO_HUMAN: "physical cursor delta >= 24px (<= 150ms)"
    YIELDED_TO_HUMAN --> AGENT_ACTIVE: "holdSec (1.25s) elapsed & !paused"
    YIELDED_TO_HUMAN --> PAUSED_BY_HUMAN: "pause_agents (HUD/Studio/CLI)"
    AGENT_ACTIVE --> PAUSED_BY_HUMAN: "pause_agents (HUD/Studio/CLI)"
    IDLE --> PAUSED_BY_HUMAN: "pause_agents (HUD/Studio/CLI)"
    PAUSED_BY_HUMAN --> AGENT_ACTIVE: "resume_agents & activeLocks > 0"
    PAUSED_BY_HUMAN --> IDLE: "resume_agents & activeLocks == 0"
```

- **`IDLE`**: 활성 락·세션·오버레이 이펙트가 모두 없을 때 120Hz 렌더 타이머 및 유휴 폴러를 전부 정지해 **CPU `0%`**를 유지한다.
- **`AGENT_ACTIVE`**: 120Hz 오버레이가 활성 중이면 프레임 루프에서, 오버레이가 페이드 아웃됐지만 **활성 락/세션이 남아 있으면 저주파(`100~150ms`) 백그라운드 폴러**로 물리 마우스 이동을 감시한다.
  - macOS는 `--headless`와 충돌하는 `NSEvent.addGlobalMonitorForEvents` 대신 **`syntheticInputDepth == 0`으로 게이트된 저주파 `CGEvent(source: nil)?.location` 타이머**를 사용한다.
  - Windows는 저주파 `GetCursorPos` 폴러를 사용한다.
- **`YIELDED_TO_HUMAN`**: 물리 마우스가 논리 `24.0px`(환경변수 `KOFF_POINTER_TAKEOVER_PX`로 조정 가능) 이상 이동하면 진입한다. `holdSec = 1.25s` 동안 진행 중/신규 변경 액션은 즉시 `yielded-to-human`으로 중단된다.
- **`PAUSED_BY_HUMAN`**: Studio 콘솔, HUD, CLI `pause` 호출 시 진입하며 명시적 `resume_agents` 전까지 모든 변경 액션이 `paused-by-human`으로 차단된다.

#### (2) 2-Tier Focus-Preserving Action Dispatch (비침습 포커스 보존 실행 계층)

- **Tier 1 (Zero-Focus Semantic)**: 포그라운드 창 활성화나 물리 커서 이동 없이 비침습적으로 실행한다.
  - macOS: `AXPress` / `AXSetValue` / `AXShowMenu` + 좌표 클릭 시 `AXUIElementCopyElementAtPosition`.
  - Windows: `InvokePattern` / `TogglePattern` / `SelectionItemPattern` / `ExpandCollapsePattern` + 좌표 클릭 시 `AutomationElement.FromPoint`(최대 4단계 상위 탐색).
- **Tier 2 (Guarded Physical Fallback)**: 시맨틱 미지원 요소, `@vN` OCR 좌표 클릭, 드래그, 키 입력 시에만 진입하되 아래 3조건을 모두 통과해야 한다.
  1. **프리플라이트 `SafetyGuard` 통과** (대상 PID/앱 차단 목록 및 포커스 패스워드 필드 검사 선행).
  2. **`paused || humanActive == false` 확인**.
  3. **교차 세션 포커스 보호**: 다른 세션이 현재 다른 창/앱의 활성 락을 잡고 포그라운드 입력 중이 아닐 것. 충돌 시 포커스를 강제로 탈취하지 않고 명시적 `focus-locked-by-other-session`으로 대기 또는 거부한다.
  - 통과 시에만 물리 커서 좌표를 저장하고 이벤트 주입 직후 원위치로 복원한다.

#### (3) Unified Preflight SafetyGuard & Structured MCP Halt Contract

- 모든 액션 및 OCR 캡처 **이전**에 `PreflightTargetAllowed`와 보안 입력 필드(`AXSecureTextField` / `IsSecureEventInputEnabled` / `FocusedElement.Current.IsPassword`)를 검사해 차단 대상 앱 위에서는 커서 애니메이션·하이라이트·리플조차 노출하지 않는다.
- 데몬이 예외 대신 `ok: true` 페이로드(`BatchResult.results[i].detail`, `click.method`, `type_text.reason`)로 중단 신호를 내려보내더라도 MCP 계층(`tools.ts` + `server.ts`)이 아래 정확 토큰 집합 및 접두사를 감지해 **`{ halted: true, haltReason, retryable: false }`**로 구조화 반환한다.
  - `paused-by-human`
  - `yielded-to-human`
  - `blocked-secure-field`
  - `blocked-secure-event-input`
  - `blocked-by-safety-guard*` (접두사 매칭)

---

### 2.2 Pillar 2 — End-to-End Window-Scoped Multi-Agent Concurrency (창 단위 종단 격리 멀티 에이전트 병렬성)

현행 `v0.5.0`은 **`WindowLockScheduler`만 `app#windowId`를 알고 스냅샷 루트·`RefStore`·배치 스텝은 창을 구분하지 못하는 '반쪽 격리'** 상태다. 후보 A에서는 이를 **4계층 종단 창 격리(End-to-End Window Isolation)**로 완성한다.

| 격리 계층 | 현행 `v0.5.0` 상태 | 후보 A 목표 계약 |
| --- | --- | --- |
| **1. Lock Scheduler** (`WindowLockScheduler`) | `batch` 오토락 해제 시 `windowId == nil`이면 동일 세션의 `app#w1`까지 함께 해제; Windows `dynamicTtl`에 `wait`/`wait_for` 미합산 | `releaseExact`(`exactScopeOnly: true`)로 `batch`가 새로 획득한 정확 키만 해제; Windows TTL에 `wait`+`wait_for` 시간 합산 |
| **2. Window Root Perception** (`AXBridge`/`UiaBridge`/`OCR`) | `preferredWindowId`가 있어도 AX/UIA 루트는 focused/main 창만 탐색 (`VisionOcrBridge`만 사용) | macOS 공개 `CGWindowListCopyWindowInfo` ↔ `kAXWindowsAttribute`, Windows `EnumWindows` ↔ `FromHandle` + `PrintWindow(PW_RENDERFULLCONTENT)` 창 전용 캡처; **미매칭 시 `window-not-found` Fail-Closed** |
| **3. `RefStore` & `BatchStepHandler`** | `RefStore.swift:26-28`/`RefStore.cs:20` 스코프 키가 `(sessionId, appKey)`뿐; `RpcRouter.swift:489`가 `req.windowId`를 스텝 핸들러에 미전달 | `RefStore` 스코프 키를 **`(sessionId, appKey, windowId?)` (`sessionId::appKey#windowId`)**로 확장하고 타 앱 암묵 폴백 제거; `executeBatch`가 모든 `BatchStepHandler`에 `req.windowId` 전파; TTL(`1800s`)·LRU(`64`) 자동 퇴거 |
| **4. 120Hz Multi-Cursor Overlay** (`OverlayCompositor`) | Windows 매 8ms 전체 `VirtualScreen` `Bitmap` 할당, `HideCursor` 락 내부 콜백, HiDPI 미스케일, 세션 무기한 잔존 | Windows `CreateDIBSection` 영구 공유 백버퍼 + 더티 박스 클리핑 + `shcore.dll` 모니터별 DPI 스케일링; 양 OS 비핀 유휴 세션 `300s`/LRU `64` 자동 퇴거; `MotionPhysics`/`SvgPathCache`/`demo_tour --multi` 100% 패리티 |

---

### 2.3 Pillar 3 — Ultra-Low-Token Lock-Atomic Observation-Action Loop (초저토큰 원자적 관찰-실행 루프)

기존 3-왕복 흐름(`snapshot` → `batch` → `snapshot`)은 LLM 턴을 낭비할 뿐 아니라 `batch` 종료 시점에 오토락이 먼저 풀려 **TOCTOU 레이스**가 발생한다. 후보 A는 이를 **단일 락-원자적 `pointer_batch` 호출**로 압축한다.

```mermaid
sequenceDiagram
    participant LLM as "Agent (LLM)"
    participant MCP as "koff-pointer MCP"
    participant Daemon as "Native Daemon (mac/win)"
    participant Lock as "WindowLockScheduler"

    Note over LLM,Daemon: "기존 v0.5.0: 3회 왕복 + 락 해제 후 TOCTOU 노출"
    LLM->>MCP: "1) pointer_snapshot(app, windowId)"
    MCP->>Daemon: "snapshot"
    LLM->>MCP: "2) pointer_batch(app, windowId, actions)"
    MCP->>Daemon: "batch (lock acquire -> run -> unlock)"
    LLM->>MCP: "3) pointer_snapshot(app, windowId) [UNLOCKED!]"

    Note over LLM,Daemon: "후보 A (TOKEN-02): 1회 왕복 + 락 내부 원자적 검증"
    LLM->>MCP: "pointer_batch(app, windowId, actions + afterSnapshot: { mode: 'auto' })"
    MCP->>Daemon: "batch (client timeout += 3s / OCR 4s)"
    Daemon->>Lock: "acquire(app#windowId, dynamicTtl)"
    Daemon->>Daemon: "execute actions (windowId propagated) + wait_for -> matchedRef"
    Daemon->>Daemon: "capture raw afterSnapshot (BEFORE unlock)"
    Daemon->>Lock: "releaseExact(acquiredScope)"
    Daemon-->>MCP: "BatchResult + raw afterSnapshot + matchedRef"
    MCP->>MCP: "Optimizer v2 (6-tuple cacheKey, auto diff / viewportOnly)"
    MCP-->>LLM: "1 turn: results + matchedRef + minimal diff (or halted)"
```

---

## 3. 후보 A 대표 실전 시나리오 3선

### 시나리오 A — 동일 앱 다중 창 2-에이전트 무충돌 병렬 작업 (`coder` + `researcher`)
- `coder` 세션이 `Chrome#w1`(로컬 프리뷰 창)을, `researcher` 세션이 `Chrome#w2`(API 문서 창)를 동시에 잠그고 각자 다른 스킨의 120Hz 가상 커서로 조작한다.
- **`CONC-01` + `CONC-02` + `TOKEN-01` 보장**:
  - `coder`가 `w1`에서 `pointer_snapshot(mode: "auto")` 후 `pointer_batch`를 실행해도 `researcher`의 `w2` 락, `@e1` 참조, `diff` 베이스라인이 단 하나도 오염되지 않는다.
  - `coder`가 실수로 `windowId` 없이 `Chrome` 전체 `batch`를 호출해도 `releaseExact` 덕분에 `coder`가 미리 잡아 둔 `Chrome#w1` 락이 함께 풀리지 않는다.

```json
{
  "tool": "pointer_batch",
  "arguments": {
    "sessionId": "coder",
    "appName": "Google Chrome",
    "windowId": "1042",
    "actions": [
      { "action": "click", "ref": "@e5" },
      { "action": "wait_for", "query": "Saved", "timeoutMs": 3000 }
    ],
    "afterSnapshot": { "mode": "auto", "viewportOnly": true }
  }
}
```

### 시나리오 B — 인간 즉시 개입(Takeover) 및 패스워드 입력란 가드레일
- `researcher` 에이전트가 4단계 폼 입력 `batch`를 실행하는 도중 사용자가 물리 마우스를 `30px` 움직이거나, 포커스가 `IsPassword == true` / `AXSecureTextField` 입력란에 놓인다.
- **`SAFE-01` + `SAFE-02` + `SAFE-03` 보장**:
  - 커서 애니메이션·하이라이트·키 입력이 **발생하기 전**에 즉시 중단된다.
  - 데몬 응답이 `ok: true` 페이로드에 `detail: "yielded-to-human"`(또는 `"blocked-secure-field"`)을 담아 반환하더라도 MCP가 `{ halted: true, haltReason: "yielded-to-human", retryable: false }`로 구조화해 LLM의 무분별한 재시도를 멈추고, Studio `500ms` 콘솔과 클릭-스루 HUD 배지가 즉시 상태를 표시한다.

### 시나리오 C — 단일 호출 원자적 제출 및 증분 Diff 검증
- 에이전트가 검색어 입력 → 확인 클릭 → 결과 대기 → 화면 변화 확인을 단 1회의 `pointer_batch`로 수행한다.
- **`TOKEN-02` 보장**: `wait_for`가 결과 요소의 `matchedRef`(`@e12`)와 `bounds`를 즉시 돌려주고, 락 해제 직전 캡처된 `afterSnapshot`이 Optimizer v2를 거쳐 10~30 토큰 내외의 증분 `diff`만 LLM에 돌려준다. 중간 액션이 `stopOnError: true`로 일반 실패한 경우에도 직후 상태 진단용 `afterSnapshot`이 함께 반환된다(안전/인간 중단 시에는 보안 경계를 위해 생략).

---

## 4. 현행 `v0.5.0` 코드베이스 진단 및 필러별 격차 매핑

### 4.1 검증된 핵심 강점 (Baseline Assets to Protect)

- **최소 MCP 스키마 및 4계층 Optimizer v2**: `packages/core/src/optimizer.ts` (`compressSnapshot` DSL + `lnk` 폴딩, `fnv1a32` `diffSnapshots`, `queryTopKElements`, `batch`) 및 `packages/mcp/src/tools.ts` **6개 도구**. [docs/BENCHMARK.md](./BENCHMARK.md) 기준 `tools/list` 스키마+가이드 `3,538` tok(단독 `2,181` tok) vs `agent-desktop v1.4.1` `18,001` tok(**`-80.3%`**, 단독 **`-87.7%`**); 3-앱 8개 관찰 체크포인트 `7,703` tok(Chrome `6,518` + Calculator `258` + Blender `927`) vs Tuned `156,868` tok(**`-95.1%`**, **`20.4×`**) / Default `259,890` tok(**`-97.0%`**); Calculator 단일 앱(`1,892` raw tok) Compact `252`(`86.7%`), Diff 1-edit `16`(`99.2%`), Diff unchanged `3`(`99.8%`), Top-K `"7"` `56`(`97.0%`).
- **제로 외부 의존성 런타임**: `native/mac-core/Package.swift` (외부 SwiftPM 0개, Apple 프레임워크 8종, `.macOS(.v14)`, Swift 5.9+), `native/win-core/KoffPointerWinCore/KoffPointerWinCore.csproj` (NuGet 0개, `net8.0-windows`, `UseWindowsForms=true`, `UseWPF=true`, `AllowUnsafeBlocks=false`), `packages/mcp/package.json` (Zero-SDK JSON-RPC 2.0 `2024-11-05`), `packages/core/src/browser.ts` (`schema.ts`, `physics.ts`, `optimizer.ts` Node 비의존).
- **보안 및 자동 온보딩 기반**: `UnixSocketServer.swift` (`lstat`+inode+`0600`), `NamedPipeServer.cs` (CurrentUser SID ACL), `SafetyGuard` (비밀번호 관리자 차단, `[REDACTED]` 마스킹), `packages/cli/src/setup.ts` (`Antigravity`, `Claude Code`, `Codex`, `Cursor`, `Claude Desktop` 자동 등록).

### 4.2 필러별 `v0.5.0` 핵심 결함 및 macOS↔Windows 격차

| 관련 필러 | 코드베이스 결함 / OS 격차 | 정확한 근거 (파일·라인) | 대응 명세 ID |
| --- | --- | --- | --- |
| **Pillar 1 (안전·공존)** | `win-core`가 `SafetyGuard` 검사 전에 커서 애니메이션/하이라이트 실행; 무-`ref` `TypeText`/`PressKey`가 `FocusedElement.Current.IsPassword` 미검사 | `native/win-core/KoffPointerWinCore/RpcRouter.cs`, `UiaBridge.cs:934-1052` | `SAFE-01` |
| **Pillar 1 (안전·공존)** | `mac-core` `AXBridge` 강제 타입 캐스팅(`as!`)으로 비표준 앱에서 데몬 크래시 위험 | `native/mac-core/Sources/KoffPointerCore/AXBridge.swift:314-315, 346, 484, 487, 653, 710` | `SAFE-01` |
| **Pillar 1 (안전·공존)** | `@koff-pointer/mcp` 테스트 부재; `batch`/`click`/`type_text` 비예외 중단 응답을 MCP가 `halted` 구조화 필드로 승격하지 못함 | `packages/mcp/package.json`, `packages/mcp/src/server.ts`, `tools.ts` | `SAFE-01` |
| **Pillar 1 (안전·공존)** | `HumanTakeoverMonitor` 유휴 상태 감지 공백(오버레이 타이머 정지 시 미감지), 임계값(`>35px`/`1.2s` vs `>=8px`/`1.25s`)·`state()` 의미론 불일치 | `SessionCoordinator.swift`, `SessionCoordinator.cs`, `OverlayCompositor.swift/.cs` | `SAFE-02` |
| **Pillar 1 (안전·공존)** | Studio `/api/agents/pause`, `/resume`, `/telemetry` 및 `ocrFallback`/`interactiveOnly`/`windowId` UI 미노출; Google Fonts CDN 의존; Windows 권한/UIPI 하드코딩 `true` | `apps/studio/src/hooks/useStudioController.ts:246`, `AxDrawer.tsx:77`, `SkinInspector.tsx:278`, `index.html`, `vite.config.ts`, `doctor.ts` | `SAFE-03`, `SAFE-04` |
| **Pillar 2 (창 병렬·패리티)** | `batch` 오토락 해제 시 `windowId == nil`이면 동일 세션의 `app#w1`까지 함께 해제; Windows `dynamicTtl`에 `wait`/`wait_for` 미합산; `RefStore`·`OverlayCompositor` 세션 무기한 잔존 및 `RefStore` `windowId` 미격리; `BatchStepHandler`에 `req.windowId` 미전파 | `RpcRouter.swift:436-511`(`489`), `RpcRouter.cs:476-672`(`485`), `RefStore.swift:26-28,67-90`, `RefStore.cs:20,80-114` | `CONC-01` |
| **Pillar 2 (창 병렬·패리티)** | `preferredWindowId`가 AX/UIA 루트 창 전환에 미사용; Windows `UiaBridge.Snapshot` 순환 참조 감지 부재, `PerformDrag` `SetCursorPos`, `PerformScroll` `WHEEL_DELTA`·수평 부호 미정렬, `ListApps` dead ternary | `AXBridge.swift:481-492,905`, `UiaBridge.cs:181,323-474,355,687-768,798,812,826` | `CONC-02` |
| **Pillar 2 (창 병렬·패리티)** | Windows 매 8ms `VirtualScreen` 전체 `Bitmap` 할당·`HideCursor` 락 내부 콜백·HiDPI 미스케일·`batch` 시각 이펙트 누락·`demo_tour multi` 미병렬·SVG 상대 명령(`m/l/c/q`) 및 캐시 부재·`MotionPhysics` 계수 불일치 | `OverlayCompositor.cs:357-390,591-647`, `CursorRenderer.cs:82,238-329`, `RpcRouter.cs:319-348,476-672`, `MotionPhysics.cs` | `CONC-03` |
| **Pillar 2 (창 병렬·패리티)** | Windows `WindowsOcrBridge` 스텁; 좌표 클릭 `FromPoint` 시맨틱 경로 부재; macOS `--headless` 미지원 | `WindowsOcrBridge.cs:17,19-27`, `UiaBridge.cs`, `KoffPointerDaemon/main.swift:55-63`, `OverlayCompositor.swift:106,131,380` | `CONC-04` |
| **Pillar 3 (초저토큰 루프)** | `TokenTelemetryTracker.cacheKey`에 `windowId`/`interactiveOnly`/`maxDepth`/`ocrFallback` 누락; `viewport` 프루닝 미연결; 기본 `mode`가 문서(`auto`)와 코드(`compact`)에서 불일치; CLI 버전 `'0.5.0'` 하드코딩 | `packages/core/src/optimizer.ts`, `packages/mcp/src/tools.ts:186,232`, `apps/studio/server.mjs:265`, `useStudioController.ts:52`, `packages/cli/src/commands.ts:402` | `TOKEN-01` |
| **Pillar 3 (초저토큰 루프)** | `pointer_batch` 락 내부 `afterSnapshot` 및 `wait_for matchedRef` 부재로 3-왕복 및 TOCTOU 발생 | `packages/core/src/schema.ts`, `client.ts`, `packages/mcp/src/tools.ts`, `RpcRouter.swift/.cs` | `TOKEN-02` |
| **운영·문서** | Redacted Action Trace 리플레이 및 크로스-OS 회귀 벤치마크 부재; `SPEC.md` `v0.4.0` 잔존, `BENCHMARK.md` 버전 표기, `server.test.mjs` 목 `'0.4.0'` | `SPEC.md:15`, `docs/BENCHMARK.md`, `apps/studio/server.test.mjs`, `packages/cli/src/commands.ts` | `OPS-01`~`03` |

---

## 5. 후보 A 엔지니어링 상세 명세 (`SAFE` · `CONC` · `TOKEN` · `OPS`)

> 각 항목 옆의 `[<= IMP-xx / NEW-xx]` 표기는 초기 감사 ID와의 1:1 추적성 태그입니다.

### 5.1 Pillar 1 — 안전 & 인간 우선 공존 (`SAFE-01` ~ `SAFE-04`)

#### `SAFE-01`: Unified Preflight `SafetyGuard`, `AXBridge` 안전 캐스팅 및 MCP 구조화 중단 계약 `[<= IMP-02 + IMP-09]`

- **해결 대상 문제**:
  - `native/win-core/KoffPointerWinCore/RpcRouter.cs`: `click`, `double_click`, `right_click`, `batch`가 `SafetyGuard` 검사 전에 `AnimateAndWait`/`TriggerHighlight`/`TriggerClickEffect`를 실행함.
  - `native/win-core/KoffPointerWinCore/UiaBridge.cs:934-1052`: `ref` 없는 `TypeText`(`934-991`)와 `PressKey`(`993-1052`)가 `AutomationElement.FocusedElement.Current.IsPassword`를 검사하지 않음.
  - `native/mac-core/Sources/KoffPointerCore/AXBridge.swift:314-315, 346, 484, 487, 653, 710`: `as! AXValue` / `as! AXUIElement` 강제 캐스팅 크래시 위험.
  - `packages/mcp/package.json` 테스트 전무 및 `packages/mcp/src/server.ts`/`tools.ts`가 비예외 `ok: true` 중단 응답(`BatchResult.results[i].detail`, `click.method`, `type_text.reason`)을 구조화 중단 계약으로 승격하지 못함.
- **목표 동작 및 계약**:
  - `win-core` `RpcRouter.cs`에 `PreflightTargetAllowed`를 도입해 **애니메이션·하이라이트·리플 이전**에 `SafetyGuard` 차단을 평가한다.
  - `win-core` `TypeText`/`PressKey`는 `ref == null`이라도 `AllowSecureInput == false`이면 `FocusedElement.Current.IsPassword`를 검사해 `SafetyGuard.CheckSecureInputAllowed`를 호출하고 `"blocked-secure-field"`를 일관 반환한다(COM 예외 시 fail-closed).
  - `mac-core` `AXBridge.swift`의 모든 `as!`를 `CFGetTypeID` 검증(`castAXValue`, `castAXElement`) 기반 `guard let`으로 교체한다.
  - `packages/mcp/src/tools.ts`와 `server.ts`가 예외/비예외 양 경로에서 중단 토큰(`paused-by-human`, `yielded-to-human`, `blocked-secure-field`, `blocked-secure-event-input`, `blocked-by-safety-guard*`)을 감지하면 기존 스텝 `results`를 보존한 채 `{ halted: true, haltReason, retryable: false }`를 첨부하고(예외 승격 시 `isError: true`) 에이전트가 즉시 멈추게 한다.
  - `packages/mcp/src/__tests__/mcp-server.spec.ts`를 신설하고 루트 `package.json` `test` 스크립트에 `pnpm --filter @koff-pointer/mcp test`를 편입한다.
- **우선순위 / 릴리스 / 범위**: **`P0`** · `v0.5.1` · `macOS`, `Windows`, `TS Shared`
- **검증 기준**:
  - `KoffPointerWinTests`: 프리플라이트 차단 시 커서 미이동 및 무-`ref` `TypeText`/`PressKey` `"blocked-secure-field"` 반환 검증.
  - `swift test`: 비정상 `CFTypeRef` 입력 시 크래시 없이 `nil`/오류 반환.
  - `mcp-server.spec.ts`: `initialize`, `ping`, `tools/list`(6도구·annotations), 전 6도구 실행, 비예외 `results[i].detail` 접두사 포함 중단 신호 감지 및 stdio 파이프 통합 테스트 통과.
- **`AGENTS.md` 불변량 검증**: 네이티브 외부 의존성 0개, Zero-MCP-SDK, `SafetyGuard` 보호 범위 강화(비약화).
- **후속 구현 태스크 분해**:
  1. `AXBridge.swift`: `castAXValue`/`castAXElement` 도입 및 `as!` 전수 제거.
  2. `win-core` `RpcRouter.cs` & `UiaBridge.cs`: `PreflightTargetAllowed` 및 `FocusedElement.Current.IsPassword` 차단 구현 + 테스트.
  3. `packages/mcp/src/tools.ts`, `server.ts`, `mcp-server.spec.ts`, 루트 `package.json`: 이중 중단 감지 계약 및 테스트 편입.

---

#### `SAFE-02`: 4-State `HumanTakeoverMonitor` 유휴 감시 및 Tier 2 포커스 탈취 가드 `[<= IMP-04 + Focus Guard]`

- **해결 대상 문제**:
  - 양 플랫폼 모두 오버레이 타이머 정지 시 물리 마우스 폴링이 멈추는 감지 공백이 있고, 임계값(macOS `>35.0px`/`1.2s` vs Windows `>=8px`/`1.25s`)과 `state()` 반환 의미론(`paused || humanActive` vs 독립 불리언)이 불일치한다.
  - Tier 2 물리 입력 폴백 시 타 세션이 다른 창/앱의 활성 락으로 포그라운드 입력 중일 때 포커스를 탈취할 여지가 있다.
- **목표 동작 및 계약**:
  - `activeLocks > 0 || activeSessions > 0`인 동안 오버레이가 페이드 완료돼도 저주파(`100~150ms`) 폴러(macOS: `syntheticInputDepth == 0` 게이트 `CGEvent(source: nil)?.location` 타이머, Windows: `GetCursorPos`)를 유지하고, 완전 무락 유휴 시에는 타이머를 정지(CPU `0%`)한다.
  - 양 OS 기본 임계값을 **`24.0` 논리 px**(`KOFF_POINTER_TAKEOVER_PX`로 오버라이드 가능) 및 **`holdSec = 1.25s`**로 정렬하고, `state()` 반환 필드는 `{ paused, humanActive }` 독립 불리언으로 통일하되 입력 게이트(`shouldBlockAgentInput`)에서만 `paused || humanActive`로 결합한다.
  - Tier 2 물리 폴백(포그라운드 활성화 수반 입력) 진입 시 타 세션의 활성 포그라운드 입력 뮤텍스/락 점유 여부를 검사해 충돌 시 포커스 탈취 대신 `focus-locked-by-other-session`을 반환한다.
- **우선순위 / 릴리스 / 범위**: **`P0`** · `v0.5.1` · `macOS`, `Windows` (`TS Shared`: `AgentPauseState` 스키마 유지)
- **검증 기준**: 양 OS 단위 테스트에서 `paused=false, humanActive=true` 독립 분리, 유휴→`24px+` 이동→`yielded-to-human` 전환, 교차 세션 Tier 2 포커스 보호 검증.
- **`AGENTS.md` 불변량 검증**: 외부 의존성 0개, 안전 중단 보장 강화.
- **후속 구현 태스크 분해**:
  1. `SessionCoordinator.swift` & `OverlayCompositor.swift`: 임계값/상태 분리, `syntheticInputDepth == 0` 저주파 폴러, Tier 2 포커스 뮤텍스.
  2. `SessionCoordinator.cs` & `OverlayCompositor.cs`: 동일 정렬 및 단위 테스트.

---

#### `SAFE-03`: 클릭-스루 Status HUD & Studio Live Takeover/Pause 콘솔 `[<= NEW-02 + IMP-10]`

- **해결 대상 문제**:
  - 실행 중 에이전트 일시정지/재개/락 점유 상태를 실시간 제어할 수 있는 시각 콘솔이 없다(`apps/studio/server.mjs`의 `/api/agents/pause`, `/resume`, `/telemetry` 미연결).
  - `useStudioController.ts:246`이 `interactiveOnly: true`를 고정하고 `AxDrawer.tsx`에 `ocrFallback`/`windowId`/`maxDepth`/`maxVisited` UI가 없으며, `vite.config.ts` `/api` 프록시 부재, `index.html` Google Fonts CDN 참조, macOS 전용 한글 문구 하드코딩(`AxDrawer.tsx:77`, `SkinInspector.tsx:278`, `useStudioController.ts:135`)이 남아 있다.
- **목표 동작 및 계약**:
  - **네이티브 클릭-스루 HUD (Opt-in)**: `Protocol.swift`/`Protocol.cs`/`packages/core/src/schema.ts`에 `set_hud_mode` RPC(`{ enabled: boolean }`) 및 `DaemonStatus.showStatusHud?: boolean`을 추가한다. `ignoresMouseEvents = true` / `WS_EX_TRANSPARENT` 상태로 `RUNNING` / `YIELDED` / `PAUSED BY HUMAN` / `LOCKED: <app#win>` 경량 배지를 표시한다.
  - **Studio Live Console**: `Toolbar.tsx` / `SessionDock.tsx`에 긴급 일시정지/재개 버튼, `humanActive` 실시간 배너, HUD 토글(`/api/hud`), 활성 `WindowLock` 목록 + 강제 해제(`Unlock`), 토큰 절감 텔레메트리 카드(`/api/telemetry`)를 연결한다. 폴링 주기를 `5000ms` → 활성 시 **`500ms`(또는 `/api/events` SSE)**로 단축해 `1.25s` `humanActive` 윈도우가 누락되지 않게 한다.
  - `AxDrawer.tsx`에 `interactiveOnly`/`ocrFallback`/`windowId`/`maxDepth`/`maxVisited` 제어 UI 노출, macOS 전용 문구 크로스 플랫폼 중립화, `vite.config.ts` `/api` 프록시 추가, `index.html` Google Fonts 제거(시스템 폰트 스택 완전 오프라인화), `server.test.mjs` 목 버전 `'0.5.0'` 갱신.
- **우선순위 / 릴리스 / 범위**: **`P1`** · `v0.6.0` · `macOS`, `Windows`, `TS Shared`
- **검증 기준**: Studio Pause 클릭 시 `/api/agents/pause`→`status.paused === true`, `1.25s` `humanActive` 시뮬레이션 포착, `set_hud_mode` 상태 반영, 네트워크 차단 환경 외부 요청 0건, `pnpm --filter @koff-pointer/studio build && test` 통과.
- **`AGENTS.md` 불변량 검증**: Studio 루프백(`127.0.0.1`/`localhost`/`::1`)·`Host`/`Origin`/64KB 제한·Zod 검증 유지; `@koff-pointer/core/browser` 순수성 유지.
- **후속 구현 태스크 분해**:
  1. `schema.ts`, `client.ts`, `apps/studio/server.mjs`: `set_hud_mode`·`showStatusHud`·`/api/hud` 계약 구현.
  2. `apps/studio`: `index.html`, `vite.config.ts`, `server.test.mjs`, `useStudioController.ts`(`500ms` 폴링/SSE), `AxDrawer.tsx`, `SkinInspector.tsx`, `Toolbar.tsx`, `SessionDock.tsx`.
  3. `OverlayCompositor.swift/.cs`, `Protocol.swift/.cs`, `RpcRouter.swift/.cs`: 클릭-스루 HUD 배지 렌더링 및 RPC 핸들러.

---

#### `SAFE-04`: `doctor` 실권한 · Windows UIPI/OCR · 보안 오버라이드 경고 진단 `[<= IMP-11]`

- **해결 대상 문제**: `win-core` `RpcRouter.cs`가 `accessibilityGranted`/`inputMonitoringGranted`/`screenRecordingGranted`를 전부 `true`로 하드코딩해 UIPI 차단이나 OCR 언어팩 미설치를 진단할 수 없고, `packages/cli/src/doctor.ts`가 `KOFF_POINTER_ALLOW_SECURE_INPUT`/`KOFF_POINTER_DENY_OVERRIDE` 활성 시 경고를 출력하지 않음.
- **목표 동작 및 계약**: `win-core` `status`에 실제 OCR 가용성(`WindowsOcrBridge.IsAvailable()`) 및 Elevation/UIPI 진단 필드를 반영(`DaemonStatus` 하위 호환 유지)하고, `doctor.ts`가 OCR 비가용 시 `Get-WindowsCapability` 안내와 보안 오버라이드 환경변수 활성 시 `warn` 항목을 출력한다.
- **우선순위 / 릴리스 / 범위**: **`P1`** · `v0.6.0` · `macOS`, `Windows`, `TS Shared`
- **검증 기준**: `packages/cli/src/__tests__/doctor.spec.ts`에 OCR 비가용·보안 오버라이드 경고 테스트 추가 통과.
- **`AGENTS.md` 불변량 검증**: 소켓/파이프 ACL 검사 유지 및 `SafetyGuard` 비활성화 가시성 강화.
- **후속 구현 태스크 분해**:
  1. `WindowsOcrBridge.cs` & `RpcRouter.cs`: 실제 가용성·Elevation 상태 산출.
  2. `packages/cli/src/doctor.ts` & `doctor.spec.ts`: 진단 규칙 및 테스트 추가.

---

### 5.2 Pillar 2 — 창 단위 멀티 에이전트 병렬성 & 크로스-OS 실행 패리티 (`CONC-01` ~ `CONC-04`)

#### `CONC-01`: 종단 `windowId` 격리(`WindowLockScheduler` · `RefStore` · `BatchStepHandler`) 및 세션 수명 퇴거 `[<= IMP-03 + Window-Scoped RefStore/Batch]`

- **해결 대상 문제**:
  - `RpcRouter.swift:436-511` & `RpcRouter.cs:476-672`: 동일 세션 `sid`가 `app#w1`을 보유한 채 `windowId == nil`인 `batch(appName: "app")`를 실행하면 배치 종료 시 `release(app, nil, sid)`가 호출되어 기존 `app#w1` 락까지 함께 해제됨.
  - `RpcRouter.cs:485`: Windows `dynamicTtl`이 `wait`/`wait_for` 합산 시간을 반영하지 못함(`mac-core` `444-450`과 불일치).
  - `RefStore.swift:26-28, 67-90` & `RefStore.cs:20, 80-114`: 스코프 키가 `(sessionId, appKey)`뿐이라 같은 앱의 두 창(`#w1`, `#w2`) 참조(`@e1`)가 덮어씌워지며, `RefStore.swift`는 앱 미스 시 `latestAppBySession` 타 앱으로 암묵 폴백함. 또한 `clearSession`이 호출되지 않으며 `OverlayCompositor.sessions`/`_sessions`도 무기한 잔존함.
  - `RpcRouter.swift:489` 및 `RpcRouter.cs`: `executeBatch`가 `BatchStepHandler`에 `req.windowId`를 전달하지 않아 배치 내부 스텝이 창 스코프를 잃어버림.
- **목표 동작 및 계약**:
  - `WindowLockScheduler.release`에 `exactScopeOnly: Bool = false`를 추가해 `batch` 오토락 종료 시 자신이 새로 잡은 정확 키(`app` 또는 `app#windowId`)만 해제한다(명시적 `unlock_app`의 기존 전체 해제 호환 유지).
  - `win-core` `dynamicTtl`에 `sumWaitMs/1000.0 + sumWaitForMs/1000.0`을 합산해 `mac-core`(`max(15.0, count * 4.0 + wait + waitFor + 5.0)`)와 일치시킨다.
  - **`RefStore` 스코프 키 확장**: `(sessionId, appKey, windowId?)` → `sessionId::appKey#windowId`(미지정 시 `sessionId::appKey`). `windowId`가 명시되면 해당 창 스코프에서 정확 조회하고, `appName`이 명시됐을 때 캐시가 없으면 **타 앱(`latestAppBySession`)으로 폴백하지 않고 `nil` 반환**(양 OS 동일).
  - **`BatchStepHandler` `windowId` 전파**: `RpcRouter.swift`/`RpcRouter.cs`의 `BatchStepHandler` 시그니처에 `windowId` 인자를 추가해 모든 배치 스텝(`click`, `double_click`, `right_click`, `scroll`, `drag`, `type`, `key`, `wait_for`)이 잠긴 `windowId` 스코프 `RefStore`를 조회하도록 종단 연결한다.
  - **자동 퇴거(Eviction)**: `RefStore` 엔트리(`TTL 1800s`, `maxSessions = 64` LRU) 및 `OverlayCompositor` 비핀 유휴 세션(`TTL 300s`, `maxSessions = 64` LRU, `"default"` 및 핀 세션 제외) 자동 정리.
- **우선순위 / 릴리스 / 범위**: **`P0`** · `v0.5.1` · `macOS`, `Windows` (`TS Shared`: 변경 없음)
- **검증 기준**: 양 OS 단위 테스트에서 "`app#w1` 보유 중 `app` 스코프 `batch` 후 `app#w1` 유지", "`wait_for` 포함 TTL 연장", "`RefStore` 창 스코프 분리(`#w1` vs `#w2`) 및 교차 앱 미오염", "`batch` 내 `windowId` 스텝 전파", "`RefStore`/`OverlayCompositor` TTL/LRU 퇴거" 모두 통과.
- **`AGENTS.md` 불변량 검증**: 외부 의존성 0개, 락 상호배제 안전성 강화.
- **후속 구현 태스크 분해**:
  1. `SessionCoordinator.swift`, `RefStore.swift`, `RpcRouter.swift`, `OverlayCompositor.swift` + `CoreTests.swift`.
  2. `SessionCoordinator.cs`, `RefStore.cs`, `RpcRouter.cs`, `OverlayCompositor.cs` + `KoffPointerWinTests/Program.cs`.

---

#### `CONC-02`: `preferredWindowId` 실창 루트 선택(Fail-Closed) 및 `UiaBridge` 순환·드래그·스크롤·`ListApps` 수정 `[<= IMP-01 + NEW-01(preferredWindowId)]`

- **해결 대상 문제**:
  - (`CONC-02a`, `v0.5.1`): `UiaBridge.cs:323-474`(순환 감지 부재), `798,812,826`(`SetCursorPos` 드래그), `687-768`(`WHEEL_DELTA=120` 및 수평 부호 미정렬), `181`(`ListApps` dead ternary), `AXBridge.swift:905`(`wheel2` 수평 부호).
  - (`CONC-02b`, `v0.6.0`): `AXBridge.swift:481-492`와 `UiaBridge.cs:355`가 `preferredWindowId`를 받아도 AX/UIA 루트를 해당 창으로 전환하지 못함.
- **목표 동작 및 계약**:
  - **`CONC-02a` (`v0.5.1`, P0)**:
    - `UiaBridge.Snapshot` BFS에 `GetRuntimeId()`(폴백: 핸들/바운드+역할 복합 키) `HashSet<string>` 순환 감지 적용.
    - `PerformDrag`의 시작/중간 드래그 이동(`798, 812`)을 `SendInput`(`MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`)으로 통일(`826` 복원 유지).
    - `PerformScroll`에 잔여량 누적 `120 / 40px` `WHEEL_DELTA` 스케일 적용; **수평 스크롤 계약 `dx > 0` 오른쪽 / `dx < 0` 왼쪽** 통일(Windows `HWHEEL` 동일 부호, macOS `AXBridge.swift:905` `wheel2` `-dx` 반전).
    - `UiaBridge.ListApps`(`181`) dead ternary 내부 정리(`RunningApp` 스키마 비변경).
  - **`CONC-02b` (`v0.6.0`, P1)**:
    - macOS: 비공개 `_AXUIElementGetWindow` SPI를 절대 사용하지 않고 공개 `CGWindowListCopyWindowInfo`의 `kCGWindowNumber`·`OwnerPID`·`Bounds`·`Name`과 `kAXWindowsAttribute`를 매칭해 `preferredWindowId` 창을 루트로 선택.
    - Windows: `EnumWindows` PID 매칭 HWND 중 `windowId` 창을 `AutomationElement.FromHandle` 루트로 선택.
    - **Fail-Closed**: 명시된 `windowId` 창이 없으면 조용히 focused/main 창으로 폴백하지 않고 **`window-not-found`** 반환(미지정 시에만 기존 폴백).
- **우선순위 / 릴리스 / 범위**: `CONC-02a` **`P0`** (`v0.5.1`) / `CONC-02b` **`P1`** (`v0.6.0`) · `macOS`, `Windows`
- **검증 기준**: 순환 mock 트리 스킵, 수직/수평 `WHEEL_DELTA` 누적 및 `dx > 0` 부호 파리티 테스트, 동일 앱 창 #1/#2 분리 스냅샷 및 미존재 `windowId` → `window-not-found` 검증.
- **`AGENTS.md` 불변량 검증**: 네이티브 외부 의존성 0개, 공개 Apple API 전용(private SPI 배제).
- **후속 구현 태스크 분해**:
  1. (`v0.5.1`): `UiaBridge.cs` 순환/드래그/스크롤/`ListApps` + `AXBridge.swift` `-dx` 반전 + 양 OS 단위 테스트.
  2. (`v0.6.0`): `AXBridge.swift` `CGWindowListCopyWindowInfo` 매칭 및 `UiaBridge.cs` `EnumWindows` 매칭 + `window-not-found` Fail-Closed 테스트.

---

#### `CONC-03`: Windows `OverlayCompositor` 백버퍼·DPI 스케일링 및 시각/`MotionPhysics` 패리티 `[<= IMP-05 + IMP-06]`

- **해결 대상 문제**: `OverlayCompositor.cs:591-647`(매 8ms 전체 `Bitmap` 할당), `357-390`(`HideCursor` 락 내부 콜백 및 타이머 재시작), `CursorRenderer.cs:82, 238-329`(HiDPI 미스케일, `m/l/c/q` 미지원 및 캐시 부재), `RpcRouter.cs:319-348, 476-672`(`demo_tour multi` 미병렬, `batch` 시각 피드백 누락), `MotionPhysics.cs` 계수 불일치.
- **목표 동작 및 계약**:
  - `LayeredOverlayForm`에 `VirtualScreen` 크기 변경 시에만 재할당하는 **영구 `CreateDIBSection`(`gdi32.dll`) 공유 픽셀 버퍼** + 더티 바운딩 박스 `Graphics.SetClip` + 유휴 시 1회 클리어 후 8ms 타이머 즉시 정지 + `HideCursor` 락 외부 콜백 분리.
  - `shcore.dll` `GetDpiForMonitor` 기반 모니터별 스케일(`dpi / 96.0f`)을 `skin.Size`, 폰트, `DrawRipples`(`6..32px`) 반경에 적용.
  - `ExecuteBatch` `scroll`/`drag`/`double_click`/`right_click` 시각 이펙트 추가, `demo_tour` `req.Multi == true` 시 `Task.WhenAll` 병렬 실행, `SvgPathCache`(LRU 32) + `m/l/c/q` 파서 구현, `MotionPhysics.cs` 계수를 `packages/core/src/physics.ts`/`MotionPhysics.swift`와 100% 정렬.
- **우선순위 / 릴리스 / 범위**: **`P0`** · `v0.5.1` · `Windows`
- **검증 기준**: `KoffPointerWinTests`에 더티 영역·유휴 정지·`MotionPhysics` 계수·상대 SVG 캐시 히트·`demo_tour multi` 테스트 통과; HiDPI 환경 커서 크기 정합성 확인.
- **`AGENTS.md` 불변량 검증**: 시스템 DLL P/Invoke(`gdi32`, `shcore`, `user32`) 전용, NuGet 0개, `AllowUnsafeBlocks=false` 유지.
- **후속 구현 태스크 분해**:
  1. `OverlayCompositor.cs`: `CreateDIBSection`, 더티 클리핑, 유휴 정지, `HideCursor` 수정.
  2. `CursorRenderer.cs` & `MotionPhysics.cs`: DPI 스케일링, `SvgPathCache`(`m/l/c/q`), 계수 정렬.
  3. `RpcRouter.cs`: `ExecuteBatch` 이펙트 및 `demo_tour multi` 병렬화.

---

#### `CONC-04`: Windows 창 격리 Native OCR, `FromPoint` 시맨틱 클릭 & `mac-core` Headless 모드 `[<= IMP-07]`

- **해결 대상 문제**: `WindowsOcrBridge.cs:17,19-27` 스텁, `UiaBridge.cs` 좌표 클릭 시 `FromPoint` 시맨틱 미시도, `KoffPointerDaemon/main.swift:55-63` 및 `OverlayCompositor.swift:106,131,380` macOS `--headless` 미지원.
- **목표 동작 및 계약**:
  - **Windows Native OCR (Zero-NuGet)**:
    - 1차 검증 경로: `TargetFramework`를 `net8.0-windows10.0.19041.0`으로 상향해 `Microsoft.Windows.SDK.NET.Ref` 타기팅 팩 기반 `Windows.Media.Ocr.OcrEngine` 사용(`.csproj` `<PackageReference>` 0개, 콜드 머신 타기팅 팩 복원 필요 조건 명시).
    - 2차 폴백 경로: 타기팅 팩 부재·완전 오프라인 환경에서는 OS 기본 내장 WinRT 호스트 프로세스로 격리 호출.
    - **보안·캡처 경계**: 캡처 전 `SafetyGuard` preflight, 바탕화면 `BitBlt` 대신 **`PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT)`** 창 전용 인메모리 캡처(겹친 비밀번호 관리자 화면 유출 방지, 디스크 저장 0건), 동시성 **`SemaphoreSlim(2, 2)`(`ocr-busy`)**, 타임아웃 **`3.0s`(`ocr-timeout`)**.
  - **Windows `FromPoint`**: `ref == null` `PerformClick`에서도 `mode == "virtual"`이면 `AutomationElement.FromPoint`로 최대 4단계 상위까지 `Invoke`/`Toggle`/`SelectionItem` 시맨틱 클릭 시도.
  - **macOS Headless**: `--headless` / `KOFF_POINTER_HEADLESS=1` 시 `NSApplication.shared`·`OverlayWindow` 생성 및 `NSScreen.screens`(`106,131,380`) 참조를 단락하고, **영구 keepalive `CFRunLoopSource`(또는 `dispatch_main()` + 직렬 컴포지터 큐)**로 런루프를 유지하며 `DispatchSourceSignal`에서 `CFRunLoopStop`으로 안전 종료.
- **우선순위 / 릴리스 / 범위**: **`P1`** · `v0.6.0` · `macOS`, `Windows`, `TS Shared`(`tools.ts`/`SKILL.md` 문구)
- **검증 기준**: Windows CI에서 `<PackageReference>` 0개·`AllowUnsafeBlocks=false` 상태에서 OCR 인식/graceful fallback·동시성 2·타임아웃 3s·preflight 거부 검증; macOS CI에서 `KOFF_POINTER_HEADLESS=1` 기동→`status`→`cursor move`→`daemon stop` 스모크 통과.
- **`AGENTS.md` 불변량 검증**: NuGet 0개, `AllowUnsafeBlocks=false`, `SafetyGuard` preflight 및 `PW_RENDERFULLCONTENT` 창 격리 강화.
- **후속 구현 태스크 분해**:
  1. `native/win-core`: `WindowsOcrBridge.cs` + `UiaBridge.cs` `FromPoint`.
  2. `native/mac-core`: `main.swift` + `OverlayCompositor.swift` headless 모드.
  3. `packages/mcp/src/tools.ts` & `skills/koff-pointer/SKILL.md`: 크로스 플랫폼 OCR 안내 갱신.

---

### 5.3 Pillar 3 — 초저토큰 원자적 관찰-실행 루프 (`TOKEN-01` ~ `TOKEN-02`)

#### `TOKEN-01`: Optimizer v2 6-튜플 캐시 격리, 팝업 안전 `viewportOnly`, `mode: "auto"` 기본화 & CLI 버전 수정 `[<= IMP-08]`

- **해결 대상 문제**: `TokenTelemetryTracker.cacheKey`가 `(sessionId, appName)`만 사용해 창/옵션 전환 시 diff 오염; `viewport` 프루닝 미연결(단, 무조건 적용 시 팝업/드롭다운 탈락 위험); 문서(`auto`)와 코드(`compact`: `tools.ts:186,232`, `server.mjs:265`, `useStudioController.ts:52`) 기본값 불일치; `commands.ts:402` `'0.5.0'` 하드코딩.
- **목표 동작 및 계약**:
  - `TokenTelemetryTracker.cacheKey`를 **`${sessionId}::${appName.trim().toLowerCase()}::${windowId?.trim() ?? ''}::${interactiveOnly ? 1 : 0}::${maxDepth}::${ocrFallback ? 1 : 0}`** 6-튜플로 격리한다.
  - `StudioSnapshotRequestSchema` 및 `pointer_snapshot.inputSchema`에 옵트인 `viewportOnly?: boolean`을 추가하고, `true`일 때만 `viewport: snap.windowBounds`를 전달하되 `compressSnapshot`에서 **`menuitem`·`ocr_text`·팝업 역할 요소는 개별 면제**해 드롭다운/OCR 유실을 막는다(`interactiveOnly: false` 또는 `mode: "topk"` 시 비활성화).
  - **Breaking Default 전환**: `pointer_snapshot` 및 Studio 기본 `mode`를 `'compact'` → **`'auto'`**로 전환한다(stateless 전체 DSL이 필요한 호출자는 `mode: 'compact'` 명시 — 마이그레이션 노트 문서화).
  - `commands.ts:402`도 `353`행과 동일하게 `status.daemonVersion`을 동적 조회한다.
- **우선순위 / 릴리스 / 범위**: **`P0`** · `v0.5.1` · `TS Shared`
- **검증 기준**: `optimizer.spec.ts` 6-튜플 격리 및 `viewportOnly` 면제 테스트 + `pnpm test && pnpm typecheck` 통과.
- **`AGENTS.md` 불변량 검증**: `schema.ts`, `optimizer.ts` Node 내장 모듈 0개(`@koff-pointer/core/browser` 순수성 유지).
- **후속 구현 태스크 분해**:
  1. `schema.ts` & `optimizer.ts` + `optimizer.spec.ts`.
  2. `packages/mcp/src/tools.ts`, `packages/cli/src/commands.ts:402`, `apps/studio/server.mjs:265`, `useStudioController.ts:52`.

---

#### `TOKEN-02`: 락 내부 원자적 `BatchRequest.afterSnapshot` & `wait_for matchedRef` 반환 `[<= NEW-01(afterSnapshot & matchedRef)]`

- **해결 대상 문제**: `pointer_batch` 이후 상태를 보려면 별도 `pointer_snapshot` 왕복이 필요해 LLM 턴이 낭비되고 오토락 해제 후 TOCTOU 레이스가 발생한다. `wait_for`가 `matchedRef`를 반환하지 않아 재스캔이 필요하다.
- **목표 동작 및 계약**:
  - `BatchRequest`에 `afterSnapshot?: { mode?: 'auto'|'diff'|'compact'|'topk', query?: string, interactiveOnly?: boolean, ocrFallback?: boolean, maxDepth?: number }`를 추가한다(TS Zod에서 `afterSnapshot` 지정 시 `appName` 필수 검증).
  - `RpcRouter.swift`/`RpcRouter.cs`가 `WindowLockScheduler` 락 해제 **직전(`defer` 이전)** raw `afterSnapshot`을 캡처해 반환하고 MCP가 `optimizer.optimize`로 압축한다. `stopOnError: true` 일반 실패 시 진단용으로 캡처하되, **안전/인간 중단(`paused-by-human`, `yielded-to-human`, `blocked-by-safety-guard*`, `blocked-secure-*`) 시에는 생략**한다.
  - `packages/core/src/client.ts` `batch()` 타임아웃 예산에 `afterSnapshot` 일반 `+3,000ms` / `ocrFallback: true` `+4,000ms`를 합산한다.
  - `wait_for`(`state: "present" | "changed"`) 성공 시 첫 매칭 요소를 `RefStore`에 즉시 등록하고 `matchedRef` 및 `bounds`를 반환한다.
- **우선순위 / 릴리스 / 범위**: **`P1`** · `v0.6.0` · `macOS`, `Windows`, `TS Shared`
- **검증 기준**: 락 해제 전 원자적 캡처 및 중단 시 생략 테스트, `client.ts` 타임아웃 예산 단위 테스트, `wait_for` `matchedRef` 즉시 클릭, `mcp-server.spec.ts` 1-호출 `batch`+`diff` 완결 검증.
- **`AGENTS.md` 불변량 검증**: `@koff-pointer/core/browser` 순수성 유지, 6개 MCP 도구 표면적 유지.
- **후속 구현 태스크 분해**:
  1. `schema.ts` & `client.ts`: `afterSnapshot`, `matchedRef` 계약 및 타임아웃 합산.
  2. `native/mac-core` & `native/win-core`: 락 내부 캡처 + `wait_for` `matchedRef` 등록.
  3. `packages/mcp/src/tools.ts` & `mcp-server.spec.ts`: 압축 통합 및 검증.

---

### 5.4 관측성 · 회귀 검증 · 문서 동기화 (`OPS-01` ~ `OPS-03`)

#### `OPS-01`: Redacted Action Trace & Studio 120Hz 타임라인 리플레이 `[<= NEW-03]`

- **해결 대상 문제**: `KOFF_POINTER_AUDIT_LOG` 외에 실패 지점과 커서 경로를 시각적으로 재현할 수 있는 비식별화 궤적 리플레이 기능이 없다.
- **목표 동작 및 계약**: `KOFF_POINTER_TRACE_LOG=<path>` 활성화 시 `SafetyGuard` 보안 규칙(`0600` / CurrentUser SID ACL, `O_NOFOLLOW_ANY`/non-reparse, `[REDACTED:<N> chars]`, 10MiB 로테이션)으로 네이티브 요약 `{ ts, sessionId, cmd, appName, windowId, from, to, durationMs, ok, error }`를 기록한다(**`tokensSaved`는 TS 텔레메트리 책임이므로 네이티브 로그에서 제외**하고 CLI/Studio 병합 시에만 선택적 `tokensSaved?: number` 결합). `koff-pointer trace export --input <trace.jsonl> [--format json|csv|md] [--out <path>]` CLI 및 Studio `PreviewStage.tsx` 브라우저 로컬 파일 선택 기반 120Hz 리플레이어를 제공한다(서버 임의 파일 경로 읽기 금지).
- **우선순위 / 릴리스 / 범위**: **`P1`** · `v0.6.5` · `macOS`, `Windows`, `TS Shared`
- **검증 기준**: 평문 미노출·필드 계약 단위 테스트, `TraceEventSchema` Zod 검증, `trace export` 안전 경로/심볼릭 링크 거부 테스트, Studio 파서 테스트.
- **`AGENTS.md` 불변량 검증**: 외부 의존성 0개, `SafetyGuard` 마스킹/ACL 상속, Studio 임의 파일 읽기 금지.
- **후속 구현 태스크 분해**:
  1. `schema.ts`: `TraceEventSchema`(browser-safe).
  2. `SafetyGuard.swift/.cs` + `RpcRouter.swift/.cs`: 궤적 라이터.
  3. `commands.ts` (`trace export`) + `PreviewStage.tsx` 리플레이 UI.

---

#### `OPS-02`: 크로스-OS 후보 A 회귀 벤치마크 하네스 (`benchmark --suite`) `[<= NEW-05]`

- **해결 대상 문제**: `benchmark <app>`가 단일 앱 로컬 Layer 1~3만 시뮬레이션해 macOS/Windows 간 토큰·지연·다중 창 락 경합·OCR 가용성을 표준 검증할 수 없다.
- **목표 동작 및 계약**: `--suite <basic|cross-os> --json-out <path>` 옵션을 추가해 결정론적 다중 앱 합성 픽스처(Deep Web DOM, Native Calculator, Canvas/OCR) + 라이브 OS 어댑터로 `{ os, daemonVersion, suites, parityMetrics: { tokens, latencyP50Ms, latencyP95Ms, lockContentionOk, ocrAvailable } }` 통합 JSON 리포트를 출력한다.
- **우선순위 / 릴리스 / 범위**: **`P2`** · `v0.6.5` · `TS Shared`, `Docs`
- **검증 기준**: 모의 `KoffPointerClient` 기반 `basic`/`cross-os` 통합 JSON 스키마 단위 테스트 통과.
- **`AGENTS.md` 불변량 검증**: `core` 순수성 및 보안 규칙과 무관.
- **후속 구현 태스크 분해**:
  1. `packages/cli/src/commands.ts`: `--suite`, `--json-out` 러너 구현.
  2. `packages/cli/src/__tests__/`: 통합 JSON 스키마 검증 테스트.

---

#### `OPS-03`: 저장소 문서 후보 A 아키텍처 동기화 (`OPS-03a` / `OPS-03b`) `[<= IMP-12a/12b]`

- **해결 대상 문제**: 루트 `SPEC.md:15`가 `v0.4.0` macOS 전용으로 남아 있고, `docs/BENCHMARK.md` 버전 라벨 및 `docs/MCP.md`/`SKILL.md` 기본 `mode` 설명이 실제 코드와 불일치한다.
- **목표 동작 및 계약**:
  - **`OPS-03a` (`v0.5.1`)**: `SPEC.md` 듀얼 OS 아키텍처·`mode: "auto"` 마이그레이션 노트 동기화 및 `README.md`/`docs/BENCHMARK.md` 측정 시점 명시.
  - **`OPS-03b` (`v0.6.0`)**: `README.md`, `README.ko.md`, `docs/MCP.md`, `skills/koff-pointer/SKILL.md`에 Windows Native OCR, `batch` `afterSnapshot`/`matchedRef`, `preferredWindowId`, Status HUD/Studio 콘솔 반영.
- **우선순위 / 릴리스 / 범위**: **`P2`** · `v0.5.1` & `v0.6.0` · `Docs`
- **검증 기준**: 문서 내 파일 경로, 도구 수(6개), 프리셋 수(8개), 액션 수(11개), 기본 `mode`(`auto`) 전수 대조 일치.
- **`AGENTS.md` 불변량 검증**: 불변량 문서화 유지.
- **후속 구현 태스크 분해**: 1. (`v0.5.1`) `SPEC.md`/`BENCHMARK.md`/`README.md` 정비 → 2. (`v0.6.0`) `MCP.md`/`SKILL.md`/`README*.md` 최종 동기화.

---

## 6. `AGENTS.md` 불변량 검증 및 단계별 릴리스 로드맵 (`v0.5.1` → `v0.6.0` → `v0.6.5`)

### 6.1 `AGENTS.md` 불변량 정합성 매트릭스

| 불변량 | 검증 기준 | 해당 명세 ID | 판정 |
| --- | --- | --- | :---: |
| **네이티브 외부 의존성 0개** | `mac-core` SwiftPM 0개, `win-core` NuGet `<PackageReference>` 0개(`AllowUnsafeBlocks=false`) | `SAFE-01`~`04`, `CONC-01`~`04`, `OPS-01` | **Pass** |
| **`@koff-pointer/core/browser` 순수성** | `schema.ts`, `physics.ts`, `optimizer.ts` 내 `node:*` 0개 | `SAFE-03`, `TOKEN-01`, `TOKEN-02`, `OPS-01` | **Pass** |
| **로컬 IPC ACL & `SafetyGuard` 비약화** | `0600`/`lstat`/CurrentUser SID ACL, 비밀번호 차단·마스킹, `PW_RENDERFULLCONTENT` 창 격리 | `SAFE-01`, `SAFE-02`, `SAFE-04`, `CONC-04`, `OPS-01` | **Pass (강화)** |
| **Studio 루프백 + Zod 검증** | `127.0.0.1`/`localhost`/`::1`, `Host`/`Origin`/64KB 제한, Zod 검증, 임의 파일 읽기 금지 | `SAFE-03`, `TOKEN-01`, `OPS-01` | **Pass** |
| **MCP Zero-SDK & 6-도구 예산** | MCP SDK 비의존 JSON-RPC 2.0, 6개 도구 / 스키마 `<= 2,500` tok | `SAFE-01`, `TOKEN-01`, `TOKEN-02` | **Pass** |

### 6.2 후보 A 집중 3단계 릴리스 계획

| 릴리스 | 우선순위 | 릴리스 테마 | 포함 명세 ID | 선행 의존성 | 핵심 완료 기준 (Exit KPI) |
| --- | :---: | --- | --- | --- | --- |
| **Release 1 (`v0.5.1`)** | **`P0`** | **Safety, Window-Lock & Diff Cache Foundation** | `SAFE-01`, `SAFE-02`, `CONC-01`, `CONC-02a`, `CONC-03`, `TOKEN-01`, `OPS-03a` | 없음 (즉시 병렬 착수 가능) | • Windows 보안 프리플라이트/패스워드 우회 **0건**<br>• `batch` 락 누수 & `RefStore` 창 오염 **0건**<br>• Windows 8ms 전체 `Bitmap` 할당 제거 & `mode: "auto"` 통일<br>• `@koff-pointer/mcp` 테스트 CI 편입 |
| **Release 2 (`v0.6.0`)** | **`P1`** | **Multi-Window Perception, Lock-Atomic Batch & Live HITL Console** | `CONC-02b`, `CONC-04`, `TOKEN-02`, `SAFE-03`, `SAFE-04`, `OPS-03b` | `v0.5.1` (`SAFE-01`, `CONC-01`, `CONC-03`, `TOKEN-01`) | • `preferredWindowId` 실창 선택 & `window-not-found` Fail-Closed<br>• Windows 창 격리 Native OCR + macOS `--headless` CI 통과<br>• `pointer_batch` 1-호출 원자적 `afterSnapshot` + `matchedRef`<br>• Studio `500ms` Live Pause/Telemetry/HUD 콘솔 |
| **Release 3 (`v0.6.5`)** | **`P1`/`P2`** | **Audit Replay & Cross-OS Benchmark Proof** | `OPS-01`, `OPS-02` | `v0.6.0` (`SAFE-03`, `CONC-04`) | • `0600` 마스킹 궤적 리플레이 & `trace export` CLI<br>• macOS/Windows `benchmark --suite cross-os` 리포트 자동화 |

### 6.3 병렬 구현 트랙 및 파일 소유권 경계

1. **macOS Native 트랙**: `native/mac-core/Sources/KoffPointerCore/**`, `native/mac-core/Sources/KoffPointerDaemon/**`, `native/mac-core/Tests/**`
2. **Windows Native 트랙**: `native/win-core/KoffPointerWinCore/**`, `native/win-core/KoffPointerWinTests/**`
3. **TS Core & MCP 트랙**: `packages/core/src/**`, `packages/mcp/src/**` *(계약 변경 시 `schema.ts` 먼저 확정)*
4. **CLI & Studio 트랙**: `packages/cli/src/**`, `apps/studio/**`
5. **Docs 트랙**: `SPEC.md`, `README.md`, `README.ko.md`, `docs/**`, `skills/koff-pointer/SKILL.md`

### 6.4 기존 감사 ID(`IMP-01`~`12`, `NEW-01`~`06`) 1:1 추적 매핑

| 신규 필러 ID | 구 감사 ID | 비고 |
| --- | --- | --- |
| `SAFE-01` | `IMP-02` + `IMP-09` | 보안 프리플라이트/캐스팅/MCP 이중 중단 계약 통합 |
| `SAFE-02` | `IMP-04` + *(Tier 2 Focus Guard)* | 4-상태 인간-에이전트 공존 기계 + 교차 세션 포커스 보호 |
| `SAFE-03` | `NEW-02` + `IMP-10` | 클릭-스루 HUD + Studio Live Console + 오프라인화 통합 |
| `SAFE-04` | `IMP-11` | Windows OCR/UIPI/보안 오버라이드 `doctor` 진단 |
| `CONC-01` | `IMP-03` + *(Window-Scoped `RefStore`/`Batch`)* | `releaseExact` + `RefStore` `(session, app, win?)` + `windowId` 스텝 전파 |
| `CONC-02` (`a`/`b`) | `IMP-01` + `NEW-01[preferredWindowId]` | UIA 순환/드래그/스크롤(`a`) + 실창 루트 Fail-Closed(`b`) |
| `CONC-03` | `IMP-05` + `IMP-06` | Windows 백버퍼/DPI/이펙트/SVG/`MotionPhysics` 패리티 |
| `CONC-04` | `IMP-07` | Windows 창 격리 OCR + `FromPoint` + macOS `--headless` |
| `TOKEN-01` | `IMP-08` | 6-튜플 캐시 격리 + 옵트인 `viewportOnly` + `auto` 기본화 |
| `TOKEN-02` | `NEW-01[afterSnapshot & matchedRef]` | 락 내부 원자적 `afterSnapshot` + `wait_for matchedRef` |
| `OPS-01` | `NEW-03` | Redacted Action Trace & Studio 120Hz 리플레이 |
| `OPS-02` | `NEW-05` | 크로스-OS 표준 회귀 벤치마크 하네스 |
| `OPS-03` (`a`/`b`) | `IMP-12a` / `IMP-12b` | 문서 단계별 정합성 동기화 |
| `EXT-01` *(Appendix A)* | `NEW-04` | 이식형 `.cursor-skin.json` 번들 & Studio 테마 |
| `EXT-02` *(Appendix A)* | `NEW-06` | Linux `AT-SPI2` + `X11` 데몬 브리지 |

---

## 7. Appendix A — 후보 A 완성 이후 확장 백로그 (`v0.7.0+`)

> 본선(`v0.5.1` ~ `v0.6.5`) 집중도를 유지하기 위해 아래 항목은 후보 A 완성 이후 착수할 **Out-of-Core 확장 백로그**로 분리 보관합니다.

- **`EXT-01`: 이식 가능한 커서 스킨 번들(`.cursor-skin.json`) Import/Export & Studio Dark/Light 테마 스위처** (`<= NEW-04`):
  - `packages/core/src/schema.ts`에 `CursorSkinBundleSchema` (`{ format: 'koff-pointer-skin', version: 1, name, author?, skin }`, `@koff-pointer/core/browser` 순수성 유지) 추가.
  - CLI `cursor skin --export/--import <file>`, Studio `SkinInspector.tsx` 업로드/다운로드(Zod 검증 필수) 및 `localStorage` 기반 Dark/Sunlit Light CSS 변수 테마 스위처.
- **`EXT-02`: Linux (`X11`/`Wayland` `AT-SPI2`) 데몬 아키텍처 브리지** (`<= NEW-06`):
  - 기존 6개 MCP 도구와 동일한 NDJSON 프로토콜을 유지한 채 `native/linux-core` MVP 스켈레톤(서드파티 패키지 매니저 의존성 **0개**, OS 기본 `libX11`, `libXext` XShape, `libdbus-1` `AT-SPI2`만 동적 링크, `$XDG_RUNTIME_DIR/koff-pointer.sock` `0600`)을 정의.
  - `scripts/build-native.mjs` 및 `packages/core/src/daemon-launcher.ts` Linux 분기 + Ubuntu CI(`Xvfb` + `dbus-run-session` + `at-spi2-core` + 경량 테스트 GUI 창) 스모크 검증.
