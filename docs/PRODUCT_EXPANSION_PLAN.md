# `koff-pointer` 제품 확장 및 실사용 도약 기획서 (`v0.5.2` ~ `v0.6.5`)

> **문서 성격**: `koff-pointer` (`v0.5.1`, HEAD `73a3346`)가 기술 데모를 넘어 **개발자·파워유저·QA·자동화 실무자·AI 에이전트 빌더**가 매일 설치해 계속 사용하는 오픈소스로 도약하기 위한 **4인 합동(AI 시니어 개발자 2명 + 시니어 개발자 출신 PM 2명) 추가 제품 기획서**  
> **기준 저장소 / 커밋**: `/Users/kimjaewoo/projects/k-off` · HEAD `73a3346` (`v0.5.1`)  
> **연관 기준 문서**: [후보 A 마스터 명세 (`docs/PRODUCT_EVOLUTION_SPEC.md`)](./PRODUCT_EVOLUTION_SPEC.md) · [아키텍처 (`SPEC.md`)](../SPEC.md) · [에이전트 가이드 (`AGENTS.md`)](../AGENTS.md) · [벤치마크 (`docs/BENCHMARK.md`)](./BENCHMARK.md) · [MCP 가이드 (`docs/MCP.md`)](./MCP.md) · [보안 정책 (`SECURITY.md`)](../SECURITY.md)  
> **공통 검증 기준선 (Baseline Verification)**:
> - **macOS**: `pnpm build:native && swift test --package-path native/mac-core && pnpm build && pnpm typecheck && pnpm test`
> - **Windows**: `pnpm build:native && dotnet run --project native/win-core/KoffPointerWinTests/KoffPointerWinTests.csproj -c Release && pnpm build && pnpm typecheck && pnpm test`

---

## 목차

1. [문서 개요 및 `HEAD 73a3346` 기준선 정합성 매트릭스 (R3 경계 선언)](#1-문서-개요-및-head-73a3346-기준선-정합성-매트릭스-r3-경계-선언)
2. [5대 사용자군 Pain Point 발굴 및 임팩트×시급성 우선순위화 (R1)](#2-5대-사용자군-pain-point-발굴-및-임팩트시급성-우선순위화-r1)
3. [4인 역할별 심층 관점 분석 & 경쟁 포지셔닝 / 명시적 비목표 (R2)](#3-4인-역할별-심층-관점-분석--경쟁-포지셔닝--명시적-비목표-r2)
4. [신규 추가 기획 상세 명세 (`EXP-01` ~ `EXP-10`)](#4-신규-추가-기획-상세-명세-exp-01--exp-10)
5. [통합 실행 로드맵 (`v0.5.2` → `v0.6.0` → `v0.6.5`), 6대 불변량·5차원 트레이드오프 총괄 매트릭스 및 CI 거버넌스 게이트](#5-통합-실행-로드맵-v052--v060--v065-6대-불변량5차원-트레이드오프-총괄-매트릭스-및-ci-거버넌스-게이트)

---

## 1. 문서 개요 및 `HEAD 73a3346` 기준선 정합성 매트릭스 (R3 경계 선언)

### 1.1 `docs/PRODUCT_EVOLUTION_SPEC.md`와의 역할 구분 및 비중복 경계

본 문서는 기존 마스터 엔지니어링 명세서인 [docs/PRODUCT_EVOLUTION_SPEC.md](./PRODUCT_EVOLUTION_SPEC.md) (`v0.5.1` ~ `v0.6.5` 후보 A 로드맵)를 대체하거나 중복 기술하지 않는다. 두 문서의 경계는 다음과 같이 엄격히 분리된다.

1. **`docs/PRODUCT_EVOLUTION_SPEC.md` (기존 후보 A 코어 명세)**: `SAFE-01`~`04`, `CONC-01`~`04`, `TOKEN-01`~`02`, `OPS-01`~`03`, 그리고 `Appendix A` (`EXT-01`~`02`)의 상세 설계를 담당한다. 본 문서에서는 해당 항목들의 내부 구현을 재서술하지 않고 **선행 의존성(Prerequisites)** 및 **잔여 백로그 연계 지점**으로만 참조한다.
2. **`docs/PRODUCT_EXPANSION_PLAN.md` (본 문서 — 사용자 가치 확장 기획)**: HEAD `73a3346` 실측 감사에서 확인된 **기구현 진척분**, **MCP 스키마 토큰 드리프트 실측치**, 그리고 기존 후보 A 명세만으로 풀리지 않는 **현실 도입·리텐션·OS 브리지·QA/CI·SDK 워크플로 공백**을 **`EXP-01` ~ `EXP-10`**으로 신규 정의한다.

### 1.2 HEAD `73a3346` 기준 Candidate A 정합성 매트릭스

저장소 커밋 이력(`c2d062c` `v0.5.1`, `3bb2da4`, `73a3346`)을 소스 코드와 대조한 결과, 기존 `PRODUCT_EVOLUTION_SPEC.md`에서 `v0.6.0` 예정으로 표기되었던 **`CONC-02b`와 `TOKEN-02`가 `3bb2da4`에서 조기 완료**되었고, **`73a3346`에서는 macOS GPU `CALayer` + `CADisplayLink` 120Hz VSync 업그레이드**까지 반영되었음을 확인했다.

| Spec ID | `EVOLUTION_SPEC` 계획 티어 | HEAD `73a3346` 실측 상태 | 코드베이스 검증 근거 (파일 경로 · 라인 · 심볼) |
| --- | :---: | :---: | --- |
| **`SAFE-01`** | `v0.5.1` (`P0`) | **구현 완료** | `AXBridge.swift:343-348` (`castAXValue`/`castAXElement` `as!` 제거); `RpcRouter.cs:283,313,343,379,408,413,717-819` & `UiaBridge.cs:727` (`PreflightTargetAllowed`); `UiaBridge.cs:189-200` (`DefaultFocusedPasswordProbe` `IsPassword`); `packages/mcp/src/tools.ts:57-74` (`isHaltDetail`, `extractHaltReasonFromError`) & `server.ts:75-100` (`{ halted: true, haltReason, retryable: false }`, `isError: true`); `mcp-server.spec.ts` 루트 `test` 편입. |
| **`SAFE-02`** | `v0.5.1` (`P0`) | **구현 완료** | `SessionCoordinator.swift:219,306,345` & `SessionCoordinator.cs:239,349,391`: 4-State `HumanTakeoverMonitor` (`24.0px` 기본 / `KOFF_POINTER_TAKEOVER_PX`, `holdSec = 1.25s`, `{ paused, humanActive }` 독립 불리언, 활성 락 시 저주파 `125ms` 감시, 무락 유휴 CPU `0%`) + Tier 2 `ForegroundFocusGuard` (`focus-locked-by-other-session`). |
| **`SAFE-03`** | `v0.6.0` (`P1`) | **미구현** | `Protocol.swift/.cs`, `schema.ts`, `OverlayCompositor.swift/.cs`에 `set_hud_mode`/`showStatusHud`/`/api/hud` 부재. `apps/studio/server.mjs:448-458`에 `/api/telemetry`, `/api/agents/pause`, `/api/agents/resume` 라우트는 존재하나 `useStudioController.ts:84`가 여전히 `5000ms`로 `/api/status`만 폴링, `246`행 `interactiveOnly: true` 고정, `AxDrawer.tsx` 옵션 UI 미노출, `vite.config.ts` `/api` 프록시 부재, `index.html:7-11` Google Fonts CDN 잔존, macOS 전용 한국어 문구(`AxDrawer.tsx:77`, `SkinInspector.tsx:278`, `useStudioController.ts:135`) 잔존. |
| **`SAFE-04`** | `v0.6.0` (`P1`) | **미구현** | `UiaBridge.cs:273-274` (`AccessibilityGranted() => true`, `InputMonitoringGranted() => true`) 및 `WindowsOcrBridge.cs:17` (`ScreenRecordingGranted() => true`) 하드코딩; `packages/cli/src/doctor.ts`에 `KOFF_POINTER_ALLOW_SECURE_INPUT` / `KOFF_POINTER_DENY_OVERRIDE` 및 Windows UIPI/Elevation 진단 부재. |
| **`CONC-01`** | `v0.5.1` (`P0`) | **구현 완료** | `SessionCoordinator.swift:146-160` (`release(..., exactScopeOnly: Bool = false)`) & `SessionCoordinator.cs:136-146` (`Release(..., bool exactScopeOnly = false)`); `RpcRouter.cs:76-98` (`ComputeBatchTtlSec` `wait`+`wait_for` 합산); `RefStore.swift` & `RefStore.cs` `(sessionId, appKey, windowId?)` 격리, 명시적 `appName` 타 앱 폴백 제거, `1800s`/LRU-64 퇴거; `OverlayCompositor.swift/.cs` `300s`/LRU-64 비핀 퇴거; `windowId` 전 `BatchStepHandler` 전파. |
| **`CONC-02a`** | `v0.5.1` (`P0`) | **구현 완료** | `UiaBridge.cs:248-271` (`BuildElementVisitKey` `GetRuntimeId()` 순환 가드), `ToVirtualAbsoluteCoords` 정규화 `SendInput` 드래그, `ComputeWheelStepDeltas` `WHEEL_DELTA` 누적 및 `dx > 0` 수평 부호 양 OS 정렬(`UiaBridge.cs` & `AXBridge.swift`), `ListApps` 정리. |
| **`CONC-02b`** | `v0.6.0` (`P1`) | **조기 완료 (`3bb2da4`)** | `AXBridge.swift:520-544,644-685` (`CGWindowListCopyWindowInfo` + `kAXWindowsAttribute` `selectMatchingAxWindowIndex` + `window-not-found` Fail-Closed, private SPI 0개) & `UiaBridge.cs:470-615` (`EnumWindows` `ListWindows` + `FromHandle` `Snapshot` + `window-not-found`). `list_windows` RPC(`RpcRouter.swift:855`, `RpcRouter.cs`, `client.ts:318`, CLI `app windows`) 구현 완료. **잔여 공백**: MCP `packages/mcp/src/tools.ts` 미노출(`EXP-02`로 해결). |
| **`CONC-03`** | `v0.5.1` (`P0`) | **완료 + 고도화 (`73a3346`)** | Windows `OverlayCompositor.cs` `CreateDIBSection` 백버퍼·더티 클리핑·유휴 정지·`HideCursor` 락 분리, `CursorRenderer.cs:32-52` `shcore.dll` DPI 스케일링, LRU-32 `SvgPathCache` (`m/l/c/q/z`), `MotionPhysics.cs` 정렬, `ExecuteBatch` 이펙트, `demo_tour multi` 병렬화. **`73a3346` 추가**: macOS `OverlayCompositor.swift:66-220` GPU `CALayer` (`SessionOverlayLayers`) + `CADisplayLink` 120Hz VSync + 서브프레임 보간(`MotionPhysics.swift/.cs`, `physics.ts`). |
| **`CONC-04`** | `v0.6.0` (`P1`) | **미구현** | `WindowsOcrBridge.cs:1-28` 스텁(`KoffPointerWinCore.csproj`가 `net8.0-windows` 타깃); `UiaBridge.cs` `PerformClick`에 `FromPoint` 시맨틱 경로 없음(`PreflightTargetAllowed` 내 `CheckPointAllowed` `755`행에서만 사용); `KoffPointerDaemon/main.swift:55-63` 및 `OverlayCompositor.swift` `--headless` / `KOFF_POINTER_HEADLESS=1` 미지원. |
| **`TOKEN-01`** | `v0.5.1` (`P0`) | **구현 완료** | `packages/core/src/optimizer.ts:556-564` 6-튜플 `cacheKey` (`sessionId::appName::windowId::interactiveOnly::maxDepth::ocrFallback`); `VIEWPORT_EXEMPT_ROLES` + 옵트인 `viewportOnly`; 기본 `mode: 'auto'` 통일(`tools.ts:207,257`, `server.mjs:265`, `useStudioController.ts:52`); `commands.ts:362-365` 동적 `daemonVersion`. |
| **`TOKEN-02`** | `v0.6.0` (`P1`) | **조기 완료 (`3bb2da4`)** | `schema.ts:384-420,573` (`BatchStepResult`, `AfterSnapshotOptionsSchema`, `BatchResult`), `client.ts:24-44` (`computeBatchTimeoutMs`), `RpcRouter.swift:481,495-598,850` & `RpcRouter.cs:76-98,638-925` (`ComputeBatchTtlSec`, 락 내부 원자적 `afterSnapshot`, 중단 시 생략, `wait_for` `matchedRef`), `tools.ts:404-572`, `server.mjs:399-444`, 테스트(`CoreTests.swift:686-720`, `Program.cs:120-129`, `mcp-server.spec.ts:193-277`). |
| **`OPS-01`** | `v0.6.5` (`P1`) | **미구현** | `KOFF_POINTER_TRACE_LOG`, `TraceEventSchema`, `trace export`, Studio 120Hz 리플레이 부재. |
| **`OPS-02`** | `v0.6.5` (`P2`) | **미구현** | `commands.ts:475-522` (`handleBenchmark`)가 단일 앱 로컬 Layer 1~3만 지원 (`--suite` / `--json-out` 부재). |
| **`OPS-03`** | `v0.5.1`/`0.6.0` (`P2`) | **부분 완료 (`OPS-03a`)** | `OPS-03a`(`SPEC.md`, `README.md`, `docs/BENCHMARK.md`, `AGENTS.md`) 반영. 단, **`OPS-03b` 미완료**: `docs/MCP.md:144`가 기본 `mode`를 `"compact"`로 오기하고 `afterSnapshot`·`viewportOnly`·`v0.5.1` 누락; `skills/koff-pointer/SKILL.md:6,33` 및 `llms.txt:33`가 `v0.5.0` 표기; `PRODUCT_EVOLUTION_SPEC.md`가 `CONC-02b`·`TOKEN-02`를 미구현(`v0.6.0` 예정)으로 표기 중. |
| **`EXT-01`** | `v0.7.0+` (App. A) | **미구현 (유예)** | 이식형 `.cursor-skin.json` 번들 & Studio Dark/Light 테마 스위처. |
| **`EXT-02`** | `v0.7.0+` (App. A) | **미구현 (유예)** | Linux `X11`/`Wayland` `AT-SPI2` 데몬 브리지. |

### 1.3 핵심 실측 발견 (Critical Empirical Discovery): MCP `tools/list` 스키마 토큰 드리프트

빌드된 `packages/mcp/dist/tools.js` (`createDefaultToolRegistry().list()`)를 `@koff-pointer/core`의 `estimateTokens()`로 직접 계측한 결과, **후보 A 불변량 I1 (`<= 2,500` tok)이 이미 코드 레벨에서 크게 초과된 상태**임을 확인했다.

| 측정 항목 (`HEAD 73a3346`) | 실측 바이트 | 실측 토큰 (`estimateTokens`) | `v0.4.0` 기준 (`2,181` tok) 대비 변화 | 비고 |
| --- | ---: | ---: | ---: | --- |
| **`tools/list` JSON (`annotations` 포함)** | **`9,987 B`** | **`4,228` tok** | **`+93.9%` (`+2,047` tok)** | 실제 MCP 호스트 컨텍스트에 전달되는 페이로드 |
| `tools/list` JSON (`annotations` 제외) | `9,109 B` | `3,856` tok | `+76.8%` | 중첩 `properties.*.description`만으로도 `2,500` tok 초과 |
| `SERVER_INSTRUCTIONS` (`server.ts:20-28`) | `1,079 B` | `301` tok | — | `initialize` 응답에 포함되는 운영 지침 |
| **합산 (`tools/list` + `SERVER_INSTRUCTIONS`)** | **`11,066 B`** | **`4,529` tok** | — | `docs/BENCHMARK.md` 공개치(`3,538` tok w/ guide) 대비도 초과 |

도구별 토큰 분해:
- `pointer_batch` (`tools.ts:343-574`): **`1,856` tok (`4,240 B`, 점유율 `43.9%`)** — 평탄화 액션 스키마의 중첩 속성 설명만 `757` tok, 구조+최상위 설명 `1,038` tok, `annotations` `61` tok
- `pointer_snapshot` (`176-341`): **`808` tok (`1,991 B`, `19.1%`)** — 속성 설명 `311` tok
- `pointer_skin` (`99-174`): **`683` tok (`1,609 B`, `16.2%`)** — 속성 설명 `228` tok
- `pointer_lock` (`576-637`): **`467` tok (`1,123 B`, `11.0%`)** — 속성 설명 `148` tok
- `pointer_demo` (`639-667`): **`246` tok (`622 B`, `5.8%`)** — 속성 설명 `48` tok
- `pointer_status` (`79-97`): **`161` tok (`395 B`, `3.8%`)** — 속성 설명 `0` tok

> **테스트 우회 징후 (`packages/mcp/src/__tests__/mcp-server.spec.ts:91-128`)**: 해당 테스트는 제목상 `"within 6-tool / 2500-token schema budget"`을 표방하지만, 실제로는 `108`행에서 **`schemaTokens <= 4500`으로 상한을 느슨하게 완화**했고, `111-125`행에서 `annotations`와 중첩 `description`을 인위적으로 삭제한 `structuralTokens <= 2500`만 검사하고 있다. 본 기획서는 이를 묵인하지 않고 **`EXP-01`에서 무손실 재압축으로 실제 wire JSON 기준 `<= 2,500` tok을 복구하고 `mcp-server.spec.ts:108` 게이트를 환원**한다.

---

## 2. 5대 사용자군 Pain Point 발굴 및 임팩트×시급성 우선순위화 (R1)

### 2.1 첫 5분 이탈 깔때기 해부 (First-5-Minute Drop-Off Funnel)

`README.md`, `scripts/install.sh`, `scripts/install.ps1`, `packages/cli/src/setup.ts`, `packages/cli/src/doctor.ts`, `docs/MCP.md` 기준으로 신규 사용자가 첫 성공(`cursor demo` 또는 첫 MCP `pointer_snapshot` 호출)까지 겪는 7단계 이탈 요인은 다음과 같다.

| 단계 | 사용자 행동 | 현실 마찰 및 이탈 원인 (코드/문서 근거) | 이탈 위험 |
| --- | --- | --- | :---: |
| **1. 툴체인 확인** | `install.sh` / `install.ps1` 실행 | macOS `git`+`node 20+`+`swift`(Xcode CLT 수 GB)+`pnpm 10+` (`install.sh:29-43`), Windows `git`+`node 20+`+`.NET 8 SDK`+`pnpm 10+` (`install.ps1:16-36`) 강제. 미서명 바이너리 SmartScreen/Gatekeeper 경고. | **최상** |
| **2. 클론 & 로컬 빌드** | `~/.koff-pointer` 빌드 | `pnpm install` + Swift release / `dotnet publish` 1~3분 대기 및 디스크·네트워크 부하. | **중상** |
| **3. 전역 `PATH` 단절** | 터미널에서 `koff-pointer` 실행 | `packages/cli/package.json:6`에 `"bin": { "koff-pointer": "./dist/cli.js" }`가 있으나 설치 스크립트가 심볼릭 링크/래퍼를 생성하지 않아 `command not found` 발생(`cd ~/.koff-pointer` 및 긴 `node packages/cli/dist/cli.js` 입력 강제). | **상** |
| **4. `setup --apply` & 호스트 재시작** | MCP/스킬 자동 등록 | `setup.ts:243-325`는 5대 클라이언트를 감지하나 `cursor`는 규칙/가이드가 없고, 실행 중인 MCP 호스트 앱을 감지해 "재시작 필수"를 적극 경고하지 못함. | **중** |
| **5. `doctor` TCC 검사 맹점** | `install.sh:78`의 `doctor` 실행 | **`doctor.ts:153-155`가 `autoStart: false`로 접속해 데몬이 꺼진 첫 설치 직후 `status == null`이 되고, `doctor.ts:181`의 `if (status)` 블록 전체(macOS TCC `perm-ax`·`perm-input`·`perm-screen` 포함)를 건너뜀.** 사용자는 권한이 허용된 줄 착각하고 MCP에서 실패. | **최상** |
| **6. TCC 귀속 혼선 & 재빌드 리셋** | 첫 MCP `pointer_snapshot` 호출 | `native/mac-core/build.sh:12`가 `.app` 번들·Developer ID 서명 없는 raw 바이너리를 출력해 재빌드 시 CDHash가 바뀌어 TCC 권한이 무효화됨(`docs/MCP.md:27`). 또한 터미널 vs 호스트 앱(`Cursor`/`Claude`) 권한 귀속 혼선. | **최상** |
| **7. 첫 아하("Aha!") 지연** | 텍스트 확인 후 종료 | 120Hz 비침습 가상 커서를 5분 내에 눈으로 확인시키는 자동 `cursor demo` 루프 부재. | **중** |

### 2.2 5대 사용자군별 실전 작업 시나리오 및 미해결 공백

1. **개발자 (Developers — Claude Code / Codex / Cursor / Antigravity 일상 사용)**
   - *구체 시나리오*: VS Code/Cursor/Figma/Chrome Canvas에서 UI를 제어하려 `ocrFallback: true`로 `pointer_snapshot`을 호출했으나, 외곽 창 닫기/사이드바 버튼이 5개 이상 잡히자 `AXBridge.swift:778` · `UiaBridge.cs:694`의 `if ocrFallback && results.count < 5` 조건에 걸려 **OCR이 조용히 0건으로 스킵**되고 웹뷰 내부 DOM도 `AXManualAccessibility` 미설정으로 비어 있다. 또한 CLI `app click` (`commands.ts:433-443`)이 방금 `--all`로 읽은 `@eN`을 `interactiveOnly: true`로 덮어써 재스냅샷하다 실패한다.
2. **파워유저 (Power Users — 다중 에이전트 시각 감독 & 일일 통제)**
   - *구체 시나리오*: 영문 Windows 11 듀얼 모니터(100% + 150% 혼합 DPI) 환경에서 `coder`·`researcher`를 돌리며 Studio를 열었더니 전체 UI가 한국어(`SkinInspector.tsx:278`, `AxDrawer.tsx:77`)이고 외부 Google Fonts CDN(`index.html:7-11`)에 의존한다. 에이전트가 엉뚱한 창에 한글 문장을 입력하려 할 때 Studio 탭을 찾아 Pause를 누르는 사이 이미 `typeText`가 실행되거나 한글 IME 조합 버퍼와 충돌해 자모가 깨지고, mixed-DPI에서 좌표가 어긋난다.
3. **QA 엔지니어 (QA Engineers — 크로스-OS UI 회귀 & CI 파이프라인)**
   - *구체 시나리오*: PR마다 macOS/Windows headless CI에서 Electron 사내 툴 + 계산기/폼 회귀를 돌리려 하나, macOS `--headless`가 없고(`main.swift:55-63`), Windows OCR은 스텁(`WindowsOcrBridge.cs:19-27`)이다. 게다가 `elementCap = 260`(`AXBridge.swift:692`, `UiaBridge.cs:602`)으로 깊은 테이블/트리가 잘리고, `wait_for`는 값/활성화/개수 단언(`assert`)이 없으며, JUnit XML 리포트와 `SafetyGuard` 마스킹 실패 증거 번들도 없다.
4. **자동화 실무자 (Automation Practitioners — "No-Code / Low-Token Repeater")**
   - *구체 시나리오*: 매일 아침 Chrome ERP에서 미수금 내역을 조회해 Windows/macOS 회계 프로그램(또는 UWP/Store 앱)에 입력한다. 현재는 매번 LLM 채팅을 열어 15~20턴 토큰을 태워야 하며, 어제 저장한 `batch --steps`의 `@e14`는 앱 재시작 후 번호가 바뀌어 실패하고, UWP AUMID 앱은 `UiaBridge.cs:308-328` `LaunchApp`으로 열리지도 않는다.
5. **AI 에이전트 빌더 (AI Agent Builders — 저토큰 프로덕션 오케스트레이션 SDK)**
   - *구체 시나리오*: 다중 창 에이전트 오케스트레이션을 구축하려 하나, ① MCP `tools/list`가 시작부터 `4,228` tok(`4,529` tok w/ instructions)을 소비하고, ② RPC/CLI에는 있는 `list_windows`가 MCP에 없어 `windowId`를 추측해야 하며, ③ `RefStore` 실패 시 전부 일반 문자열 `"missing coords/ref"`(`RpcRouter.swift:255`, `RpcRouter.cs:709,733,757,781`; 단일 액션은 `RpcRouter.cs:282`)로 돌아와 `stale-ref`와 `session-mismatch`를 구분한 자가 복구 루프를 짤 수 없고, `@koff-pointer/core`에 `createAgentSession()` 헬퍼도 없다.

### 2.3 Pain Point 우선순위 매트릭스 (`Impact × Urgency`, 후보 A 잔여 vs. 신규 `EXP`)

| 순위 | 사용자군 | 핵심 Pain Point (요약) | Impact (1-5) | Urgency (1-5) | 점수 (I×U) | 해결 트랙 구분 (후보 A 잔여 vs. 신규) | 목표 티어 |
| :---: | --- | --- | :---: | :---: | :---: | --- | :---: |
| **1** | AI 빌더·개발자 | MCP `tools/list` 스키마 **`4,228` tok** 드리프트 (I1 위반) | 5 | 5 | **25** | **신규 `EXP-01`** (무손실 압축 `<= 2,500` tok + CI 게이트) | `v0.5.2` (`P0`) |
| **2** | 전체(신규 유입) | 툴체인 빌드 강제·전역 `PATH` 부재·`doctor` `autoStart:false` TCC 스킵·재빌드 TCC 무효화 | 5 | 5 | **25** | **신규 `EXP-04`** + 선행 **`SAFE-04`** 연계 | `v0.5.2`~`v0.6.0` (`P0`) |
| **3** | 개발자·QA·실무자 | Electron/WebView AX 블랙아웃 & `results.count < 5` OCR 조기 침묵 중단 | 5 | 5 | **25** | **신규 `EXP-03`** + 선행 **`CONC-04`** 연계 | `v0.5.2`~`v0.6.0` (`P0`/`P1`) |
| **4** | AI 빌더·파워유저 | MCP 내 `list_windows` 미노출로 다중 창 `windowId` 추측 | 4 | 5 | **20** | **신규 `EXP-02`** (`CONC-02b` MCP 완성) | `v0.5.2` (`P0`) |
| **5** | QA·개발자 | macOS `--headless` 부재, Windows Native OCR 스텁, `FromPoint` 미구현 | 5 | 4 | **20** | **후보 A 잔여 `CONC-04`** | `v0.6.0` (`P1`) |
| **6** | 파워유저·실무자 | Windows `PerMonitorV2` 프로세스 DPI 드리프트 & KR/EN IME·React 입력 유실 | 5 | 4 | **20** | **신규 `EXP-07`** | `v0.6.0` (`P1`) |
| **7** | 개발자·실무자 | 멀티프로세스 앱(`ResolveTargetProcess`) 오탐 & Windows UWP/MSIX 런칭 불가 | 4 | 4 | **16** | **신규 `EXP-05`** | `v0.5.2` (`P0`/`P1`) |
| **8** | AI 빌더·개발자 | `RefStore` 불투명 에러(`missing coords/ref`) & `batch` 자가 복구/SDK 부재 | 4 | 4 | **16** | **신규 `EXP-08`** | `v0.6.0` (`P1`) |
| **9** | 파워유저 | Status HUD·Studio Live Pause 미연결(`SAFE-03`) + 전역 Panic 핫키·KO/EN i18n·Stall 피드 부재 | 4 | 4 | **16** | **후보 A 잔여 `SAFE-03`** + **신규 `EXP-09`** | `v0.6.0`~`v0.6.5` (`P1`) |
| **10** | QA·개발자 | `elementCap=260` 서브트리 잘림 및 가상화 리스트 `scroll_into_view` 부재 | 4 | 4 | **16** | **신규 `EXP-06`** | `v0.6.0` (`P1`) |
| **11** | QA·실무자 | 반복 업무 LLM 재호출 낭비, QA 값/상태 `assert`·JUnit·마스킹 실패 증거 부재 | 5 | 3 | **15** | **신규 `EXP-10`** + 선행 **`OPS-01`·`OPS-02`** | `v0.6.5` (`P1`) |
| **12** | 전체(문서/AI) | `docs/MCP.md`, `SKILL.md`, `llms.txt`, `PRODUCT_EVOLUTION_SPEC` 구버전 드리프트 | 3 | 5 | **15** | **후보 A 잔여 `OPS-03b`** | `v0.5.2` (`P0`) |
| **13** | 파워유저·Linux | 스킨 번들 공유(`.cursor-skin.json`) & Linux `AT-SPI2` 데몬 | 3 | 2 | **6** | **Appendix A (`EXT-01`, `EXT-02`)** | `v0.7.0+` (유예) |

---

## 3. 4인 역할별 심층 관점 분석 & 경쟁 포지셔닝 / 명시적 비목표 (R2)

### 3.1 4인 전문가 관점별 핵심 기술·제품 판단

1. **AI 시니어 개발자 #1 (Native Runtime & OS Bridge 관점)**
   - **핵심 판단**: 외부 의존성 0개(`mac-core` SwiftPM 0, `win-core` NuGet 0, `AllowUnsafeBlocks=false`)를 유지하면서도 OS 표준 API만으로 실무 앱 커버리지의 80%를 막고 있던 4대 OS 브리지 결함을 제거할 수 있다.
   - **설계 결단**:
     - Electron/Chromium 대응은 전용 프로토콜(CDP) 도입 대신 macOS `AXManualAccessibility` + Windows `WM_GETOBJECT(OBJID_CLIENT)` 1회 활성화로 해결한다.
     - `results.count < 5` 하드 게이트를 폐지하고 `ocrMode` + ROI `ocrRegion` 크롭을 도입해 토큰과 지연을 동시에 제어한다.
     - Windows `KoffPointerWinDaemon/Program.cs` 최상단 `SetProcessDpiAwarenessContext(-4)` + `app.manifest`로 `PerMonitorV2`를 프로세스 전역 고정하고, `typeText`는 Web/React `SetValue` readback 검증 + NFC 정규화 + Carbon `TIS`/Win32 `IMM` + 마커 보호 클립보드 paste(보안 필드 금지 + `KOFF_POINTER_DISABLE_PASTE=1`)를 적용한다.
     - `CONC-02b`를 보완하는 순수 점수 기반 `AppResolver`와 `[ComImport]` `IApplicationActivationManager` UWP 런처를 추가한다.

2. **AI 시니어 개발자 #2 (MCP Protocol, Token Budget & Agent Orchestration 관점)**
   - **핵심 판단**: `tools/list`가 `4,228` tok까지 불어난 현 상태를 방치하거나 테스트 상한(`4,500` tok)으로 합리화하면 `koff-pointer`의 제1 해자가 붕괴된다. **예산 완화가 아닌 무손실 압축**이 정답이다.
   - **설계 결단**:
     - 자명한 중첩 `properties.*.description`(`-1,492` tok)을 제거하고 핵심 규칙은 `initialize` 1회성 `SERVER_INSTRUCTIONS`로 이관하며, JSON `default` 메타데이터(`-132` tok), MCP 기본값과 동일한 `annotations` 불리언 키(`-64` tok), 최상위 6개 설명 축약(`246 → 119` tok, `-127` tok)으로 **`4,228` → `2,413` tok (`-42.9%`, `4,753 B`)**으로 I1(`<= 2,500` tok)을 복구한다(신규 `EXP-02`/`EXP-03`/`EXP-06` 수용 후에도 **`2,486` tok / `4,879 B` <= `2,500` tok** 유지; `axWake`와 `inputStrategy`는 데몬/CLI/`BatchRecipe`/JSON-RPC 자동 제어로 두어 MCP 스키마 부담 `0` tok).
     - `list_windows`는 7번째 도구 대신 `pointer_lock(op: "windows", appName)` (**`+5` tok**)로 노출한다.
     - `RefStore` 진단과 `BatchResult.failedStepIndex`/`errorCode`/`recoverable`를 도입하되, `halted: true` (`SAFE-01`/`SAFE-02`)에서는 `recoverable: false, retryable: false`를 강제해 자가 복구 루프가 안전 가드를 우회하지 못하게 한다(`focus-locked-by-other-session`은 일시 경합으로 통일).
     - `@koff-pointer/core/browser`(`schema.ts`, `physics.ts`, `optimizer.ts`)의 `node:*` 0개 순수성을 100% 지키면서 Node 전용 `agent.ts`(`createAgentSession`)를 분리 제공한다.

3. **시니어 개발자 출신 PM #1 (Adoption, Onboarding, Power-User & Practitioner UX 관점)**
   - **핵심 판단**: 기술 완성도 대비 도입·리텐션이 막히는 이유는 **"첫 5분 마찰(빌드 툴체인 + `PATH` 부재 + `doctor` TCC 스킵)"**과 **"매일 쓰는 통제감·재실행 수단 부재"** 때문이다.
   - **설계 결단**:
     - 첫 설치자는 `Xcode CLT`/`.NET 8 SDK` 없이 프리빌트 아카이브 + 전역 `PATH` 심을 받고, `koff-pointer onboard` (`doctor --probe` + TCC 딥링크 + 호스트 재시작 경고 + 120Hz `cursor demo`)로 **2분 내 첫 아하 경험(TTFS `< 120s`)**을 달성해야 한다.
     - 파워유저 리텐션을 위해 `SAFE-03` 위에 **OS 전역 긴급 정지 단축키(Panic Hotkey)**, **Zero-Dep KO/EN i18n**, **실시간 정지 원인 피드(`/api/events`)**를 얹는다.
     - 자동화 실무자를 위해 휘발성 `@eN` 대신 로컬 `queryTopKElements` 기반 시맨틱 앵커를 쓰는 **`BatchRecipe` (`koff-pointer run`)**를 제공해 평상시 **0 LLM 토큰** 실행, 드리프트 시에만 AI 복구 에스컬레이션을 구현한다.

4. **시니어 개발자 출신 PM #2 (Competitive Positioning, QA/CI Market Fit & Governance 관점)**
   - **핵심 판단**: 개인 호기심 데모를 넘어 지속적인 팀 채택을 이끌려면 **매 PR마다 자동 실행되는 크로스-OS 데스크톱 QA/CI 엔진** 포지션을 해금해야 한다.
   - **설계 결단**:
     - `CONC-04` + `OPS-01` + `OPS-02`에 `BatchRecipe`의 **`assert`(값·상태·개수)**, **CI exit code (`0/1/2`)**, **JUnit/JSON 리포터**, **`SafetyGuard` 마스킹 실패 증거 번들**을 결합해 Playwright가 닿지 않는 Electron/네이티브 하이브리드 QA 시장을 점유한다.
     - 4대 CI Pre-Merge Gate(Schema `<= 2,500` tok, Zero-Dep & Browser-Pure, SafetyGuard Masking, Docs-to-Code Parity)로 오픈소스 품질 거버넌스를 제도화한다.

### 3.2 4대 경쟁군 포지셔닝 비교 매트릭스

| 비교 차원 | **`koff-pointer` (`v0.5.1` → `v0.6.5` 목표)** | **`agent-desktop` (`v1.4.1`)** | **Playwright / Browser MCP** | **Computer-Use / VLM 스크린샷 에이전트** |
| --- | --- | --- | --- | --- |
| **MCP 사전 스키마 부하** | **6 tools / `<= 2,500` tok** *(현행 `4,228` → `EXP-01` 복구)* | 75 tools / **`17,689` tok** (`18,001` w/ guide) | 15~30+ tools (웹 DOM 중심) | 1~5 tools, 대신 매 턴 이미지 토큰 누적 |
| **관찰 토큰 효율** | 3-앱 **`7,703` tok** (**`-95.1%`**, **`20.4×`**), `=unchanged` **`3` tok** | Tuned **`156,868`** / Default **`259,890` tok** | DOM 우수, OS 네이티브 불가 | 스크린샷 1장당 `1,000~2,500+` tok 매 턴 소모 |
| **지연시간 (Chrome Deep DOM)** | **`242–287 ms`** (네이티브 AX BFS) | `552–690 ms` (Tuned) / `564–2,690 ms` | 빠름(CDP), 브라우저 외부 불가 | VLM 추론 포함 수 초~십수 초/스텝 |
| **물리 커서·인간 공존** | **비침습 AX/UIA 우선** + 120Hz 클릭-스루 + **4-State Takeover (`24px`/`1.25s`)** + 전역 Panic 키 | 무헤드 CLI 중심 (시각 공존 4-state 미약) | 헤드리스/브라우저 탭 한정 | **물리 마우스/키보드 점유** (공존 불가) |
| **적용 범위 & 멀티 창** | **macOS 14+ & Win 10/11 네이티브 + Electron + OCR(`@vN`) + `app#windowId` 종단 격리** | 광범위 OS 표면(알림 등), 120Hz 시각 창 격리 미약 | 웹 브라우저 전용 | 전 화면 가능, 좌표 드리프트·병렬 불가 |
| **보안·의존성 경계** | **네이티브 외부 의존성 0개**, `0600`/SID ACL, `SafetyGuard` 마스킹 | 별도 바이너리/광범위 OS API | Node + Chromium 바이너리 | 전체 화면 외부 VLM 전송 리스크 |

> **포지셔닝 핵심 문장**:  
> - *vs `agent-desktop`*: "75개 OS API 백화점이 아니라, 멀티 에이전트 협업·시각적 통제·QA/CI에 최적화된 **초저토큰(`-95%`) 6-도구 런타임**"  
> - *vs Playwright*: "브라우저 탭 경계를 넘어 **IDE → 브라우저 → OS 네이티브/Electron 대화상자**를 단일 커서 루프로 연결"  
> - *vs VLM Computer-Use*: "스크린샷 비용과 마우스 납치 없이 **AX/UIA 트리로 `20×` 싸고 `10×` 빠르게**, 필요 시 ROI 온디바이스 OCR(`@vN`)로 Canvas 돌파"

### 3.3 명시적 거부 및 유예 목록 (Explicit Rejections & Non-Goals)

| 검토 아이디어 | 결정 | 거절/유예 사유 (후보 A 불변량 보호) | 채택 대안 |
| --- | :---: | --- | --- |
| **1. 7번째 이상 MCP 도구 신설** (`pointer_windows`, `pointer_assert`, `pointer_recipe`, `pointer_ocr` 등) | **REJECT** | MCP 6-도구 고정(I1) 및 `<= 2,500` tok 사전 예산 해자 붕괴 | `pointer_lock(op:"windows")`, `pointer_batch` 확장, CLI `koff-pointer run` + `@koff-pointer/core` SDK |
| **2. Studio 내 풀 노코드 RPA 플로우차트 IDE 구축** | **REJECT** | 중량 UI/보안 표면(임의 스크립트 실행·파일 쓰기) 폭증 및 유지보수 과부하 | Studio는 스킨/물리 + `SAFE-03` Live HITL 콘솔 + `OPS-01` 읽기 전용 리플레이 + 경량 레시피 내보내기/실행만 제공 |
| **3. 서드파티 네이티브/MCP 의존성 추가** (Tesseract, NuGet WinRT, SwiftPM, `@modelcontextprotocol/sdk`) | **REJECT** | 제로 외부 의존성(I2)·공급망 감사 가능성·빌드 단순성 파괴 | Apple 내장 `Vision`/`ScreenCaptureKit`/`Carbon`, Windows OS 내장 `Windows.Media.Ocr`/`Win32` P/Invoke만 사용 |
| **4. 원격 SaaS 텔레메트리·클라우드 대시보드·TCP 원격 리스너** | **REJECT** | `SECURITY.md`의 로컬 전용(`0600` 소켓, CurrentUser SID 파이프, 루프백 Studio) 신뢰 모델 위반 | 로컬 인메모리 링 버퍼 및 `0600` JSONL(`KOFF_POINTER_AUDIT_LOG`/`TRACE_LOG`)만 사용 |
| **5. `EXT-01` 스킨 번들 마켓 & `EXT-02` Linux `AT-SPI2` 데몬 본선 편입** | **DEFER (`v0.7.0+`)** | `v0.5.2`~`v0.6.5` 핵심 과제(토큰 회복, Electron/OCR, Headless/QA 패리티) 완료 전 3번째 OS(`Wayland`/`X11`) 분산 시 전 플랫폼 품질 저하 | `docs/PRODUCT_EVOLUTION_SPEC.md` Appendix A (`v0.7.0+`) 격리 유지 |

---

## 4. 신규 추가 기획 상세 명세 (`EXP-01` ~ `EXP-10`)

> 모든 항목은 `EXP-01` ~ `EXP-10` 단일 번호 체계로 통합되었으며, 각 항목에 **[출신 관점 태그]**와 **필수 8개 루브릭(① ID/선행연계 · ② 페르소나 · ③ 시나리오 · ④ 아키텍처/UX · ⑤ 우선순위/티어 · ⑥ 성공 지표 · ⑦ 실현 가능성/리스크 · ⑧ 6대 불변량 + 5차원 트레이드오프)**을 모두 포함한다.

---

### `EXP-01`: MCP 스키마 무손실 재압축 (`4,228` → `2,413` tok) & CI 토큰 게이트 `[Dev #2 · PM #2]`

1. **ID / 제목 / 선행 연계**: **`EXP-01`** · Lossless MCP Schema Re-Compression (`<= 2,500` tok I1 Recovery) & CI Gate · 선행: `TOKEN-01`, `TOKEN-02` 보완 (독립 즉시 착수 가능).
2. **대상 페르소나**: AI 에이전트 빌더, 개발자, 오픈소스 평가자.
3. **구체 시나리오**:
   - *Before*: `tools/list` 호출 시 **`4,228` tok**(`SERVER_INSTRUCTIONS` 포함 `4,529` tok)이 컨텍스트에 주입되어 `v0.4.0` 대비 약 2배를 소비하며, `mcp-server.spec.ts:108`은 `<= 4500`으로 상한이 완화되어 있다.
   - *After*: 기능·JSON Schema 제약(`additionalProperties: false` 포함)·유효 힌트를 100% 유지한 채 `tools/list` 실측치가 **`2,413` tok (`4,753 B`)**으로 복구되고(`EXP-02`/`EXP-03`/`EXP-06` 신규 옵션 수용 후에도 **`2,486` tok / `4,879 B` <= `2,500` tok**), PR마다 `mcp-server.spec.ts`가 wire JSON 기준 `<= 2500`을 강제 검증한다.
4. **제안 기능 / 아키텍처 / UX**:
   - `packages/mcp/src/tools.ts`: ① 자명한 중첩 `properties.*.description` 제거(`4,228 → 2,736` tok, **`-1,492` tok**) 및 핵심 사용 규칙만 `initialize` 시 1회 전달되는 `server.ts:20-28` `SERVER_INSTRUCTIONS`(`+~60` tok)로 이관, ② 런타임과 중복되는 JSON `default` 메타데이터 제거(`2,736 → 2,604` tok, **`-132` tok**), ③ `annotations`에서 MCP 스펙 기본값과 동일한 불리언 키(`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`)를 생략하고 `title` + 비기본 힌트만 유지(`2,604 → 2,540` tok, `5,197 B`, **`-64` tok**), ④ 최상위 6개 `tool.description` 간결화(`246 → 119` tok, **`-127` tok**) → **`2,413` tok (`4,753 B`)** 달성 (`@koff-pointer/core` `estimateTokens()` 실측 검증 완료).
   - `packages/mcp/src/__tests__/mcp-server.spec.ts:91-128`: `schemaTokens <= 4500`(`108`행) 및 strip 편법(`111-125`행) 제거 후 **실제 `toolsResult.tools` JSON 기준 `estimateTokens(...) <= 2500` 직접 단언**.
5. **우선순위 / 릴리스 티어**: **`P0`** · `Release 1.5 (v0.5.2)`
6. **측정 가능 성공 지표**:
   - `tools/list` JSON 실측 토큰: `4,228` tok → **`<= 2,500` tok** (압축 직후 **`2,413` tok / `4,753 B`**, **`-42.9%` / `-1,815` tok**)
   - 신규 `EXP-02`(`+5`)·`EXP-06`(`+16`)·`EXP-03`(`+52`) 스키마 슬롯 반영 후에도 **`2,486` tok (`4,879 B`) <= `2,500` tok** 유지
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `packages/mcp/src/tools.ts`, `server.ts`, `mcp-server.spec.ts` (네이티브 변경 0).
   - *리스크*: 소형 로컬 LLM(7B~14B)이 속성 설명 생략 시 enum/파라미터를 혼동할 우려 → `SERVER_INSTRUCTIONS`에 핵심 파라미터 1줄 요약(`mode="auto"`, `wait_for`, `op="windows"`, `rootRef`, `ocrMode`, `ocrRegion="x,y,w,h"`)을 배치하고, 추후 신규 필드 설명은 생략 또는 최소한으로 제한.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) **완전 복구(6도구·`<= 2,500` tok)** · (I2) Zero-SDK 유지 · (I3~I6) 무손상·완전 준수.
   - **토큰**: **`-1,815` tok (`-42.9%`)** 절감 (`SERVER_INSTRUCTIONS` `+~60` tok은 세션당 1회).
   - **보안**: `minimum`/`maximum`/`additionalProperties: false` 및 `annotations` 유효 힌트 유지로 스키마 검증 무손상.
   - **의존성**: `0개`.
   - **OS 패리티**: OS 무관(공통 MCP 계층).
   - **복잡도/유지보수**: 낮음(향후 PR에서 토큰 초과 시 CI가 자동 차단).

---

### `EXP-02`: 6-Tool 유지 다중 창 조회 (`pointer_lock(op: "windows")`) `[Dev #2 · PM #2]`

1. **ID / 제목 / 선행 연계**: **`EXP-02`** · Zero-Tool-Bloat Multi-Window Discovery in MCP · 선행: **`CONC-02b`** (`3bb2da4`에서 RPC/CLI `list_windows` 기구현).
2. **대상 페르소나**: AI 에이전트 빌더, 개발자, 파워유저, QA 엔지니어.
3. **구체 시나리오**:
   - *Before*: `Chrome` 창 2개(`PR 리뷰` vs `로컬 프리뷰`)가 열려 있을 때 MCP 에이전트는 `windowId` 목록을 얻을 수 없어 셸 도구로 `koff-pointer app windows`를 우회 호출하거나 `windowId` 없이 추측 스냅샷을 뜬다.
   - *After*: 에이전트가 `pointer_lock({ op: "windows", appName: "Google Chrome" })` 1회 호출로 `[{ windowId, title, bounds, isFocused }]`를 받아 각 창에 세션 락과 병렬 작업을 정확히 배정한다.
4. **제안 기능 / 아키텍처 / UX**:
   - `packages/mcp/src/tools.ts:576-637`: `pointer_lock.inputSchema.properties.op.enum`을 `['acquire', 'release', 'list', 'windows']`로 확장.
   - `execute`: `op === 'windows'`일 때 `appName` 필수 검증 후 기존 `await client.listWindows(appName)` (`packages/core/src/client.ts:318`) 호출 결과 반환.
   - `packages/mcp/src/__tests__/mcp-server.spec.ts`: `op: 'windows'` 정상 응답 및 `appName` 누락 오류 테스트 추가.
5. **우선순위 / 릴리스 티어**: **`P0`** · `Release 1.5 (v0.5.2)`
6. **측정 가능 성공 지표**:
   - MCP 내 다중 창 식별 성공률 **`100%`** (셸 우회 `0건`)
   - 스키마 추가 비용 **`+5` tok** (`2,413 → 2,418` tok, `4,763 B` 실측)
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `tools.ts` 5~10줄 + 테스트 1건. 데몬(`RpcRouter.swift:855`, `RpcRouter.cs:454`)과 `client.ts:318`은 이미 구현 완료.
   - *리스크*: `pointer_lock`의 `readOnlyHint`는 `acquire`/`release` 때문에 `false` 유지. `appName`을 빼먹을 수 있으므로 명시적 에러 메시지(`"appName is required for op='windows'"`) 반환.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) **6개 도구 고정** (`EXP-01` 포함 시에도 `2,418` tok `<= 2,500`) · (I2~I6) 100% 준수.
   - **토큰**: 스키마 **`+5` tok**, 런타임 다중 창 추측 스냅샷(`500~2,000` tok) 제거.
   - **보안**: 필요 시 `SafetyGuard.checkAppQueryAllowed` 연동으로 차단 앱 창 목록 노출 제어 가능.
   - **의존성**: `0개`.
   - **OS 패리티**: **100% 패리티** (`AXBridge.swift:520-544` & `UiaBridge.cs:470-510` 기구현).
   - **복잡도/유지보수**: 매우 낮음.

---

### `EXP-03`: Electron/Chromium `AXManualAccessibility` 활성화 & `< 5` 게이트 폐지 스코프드 OCR (`ocrMode` + `ocrRegion`) `[Dev #1 · PM #2]`

1. **ID / 제목 / 선행 연계**: **`EXP-03`** · Electron/WebView AX Activation & Unblocked Scoped OCR · 선행: **`TOKEN-01`**(완료), Windows 지원은 **`CONC-04`**(`v0.6.0`) 연계.
2. **대상 페르소나**: 개발자, QA 엔지니어, AI 에이전트 빌더.
3. **구체 시나리오**:
   - *Before*: VS Code, Slack, Figma, Chrome 캔버스 앱에서 `ocrFallback: true`로 스냅샷을 찍어도, 외곽 크롬 버튼이 5개 이상 잡혀 `AXBridge.swift:778` · `UiaBridge.cs:694`의 `results.count < 5` 게이트가 OCR을 침묵 스킵하고, Electron 웹뷰는 `AXManualAccessibility` 미설정으로 내부 DOM이 비어 있다.
   - *After*: macOS/Windows가 Chromium/Electron 웹뷰 접근성 트리를 자동 활성화하고, `ocrMode: "auto" | "force"`와 관심 영역 `ocrRegion`으로 외곽 버튼 수와 무관하게 필요한 캔버스/웹뷰 텍스트(`@v1..@vN`)만 빠르고 저렴하게 추출한다.
4. **제안 기능 / 아키텍처 / UX**:
   - **Electron/Chromium AX Wake (`axWake?: "off" | "auto" | "force"`, 기본 `"auto"` — 데몬/CLI/`BatchRecipe`/`KOFF_POINTER_AX_WAKE`/JSON-RPC 자동 제어 전용, MCP `tools.ts` 미노출로 `0` tok)**:
     - `AXBridge.swift`: `bundleId`가 알려진 Chromium/Electron 계열이거나 초기 스냅샷 `< 5`일 때 PID별 bounded LRU-64 캐시를 확인해 `AXManualAccessibility = true` 1회 설정. Chromium/Electron 렌더러 비동기 트리 초기화(`300–1500ms`)를 고려해 고정 `80ms` 대신 **유계 백오프 재시도(`150ms → 300ms → 600ms`, 상한 `1200ms`)**로 트리 안정화 확인; 대형 웹앱의 영구 Blink 렌더러 CPU 오버헤드를 막기 위해 대용량 DOM에서는 명시적 opt-in(`axWake: "force"` / `KOFF_POINTER_AX_WAKE`) 또는 `EXP-06` `rootRef`와 결합(`AXEnhancedUserInterface`는 `"force"` 전용).
     - `UiaBridge.cs`: `AutomationElement.FromHandle` 자체가 내부적으로 `WM_GETOBJECT(OBJID_CLIENT)`를 이미 전송하므로 중복 `WM_GETOBJECT` 호출 대신 `SendMessageTimeout(hwnd, WM_GETOBJECT, 0, OBJID_CLIENT, SMTO_ABORTIFHUNG, 250, ...)` 응답 및 `ObjectFromLresult` 상태, 그리고 UIPI(`ERROR_ACCESS_DENIED`)·렌더러 hang 진단에 집중해 1회 재탐색 및 명시적 진단 코드(`uia-wake-timeout` / `uia-uipi-denied`) 반환.
   - **`results.count < 5` 하드 게이트 폐지 & `ocrMode` + `ocrRegion`**:
     - `SnapshotOptions` (`schema.ts`, `Protocol.swift/.cs`)에 `ocrMode?: "off" | "auto" | "force"`(기존 `ocrFallback: true`는 `"auto"`로 하위 호환) 및 `ocrRegion?: BoundsDTO` 추가. **MCP `tools.ts` (`pointer_snapshot`)에는 `ocrMode` enum (`+35` tok)과 콤팩트 문자열 `ocrRegion: string` (`"x,y,w,h"`, `+17` tok → `execute`에서 `BoundsDTO`로 파싱; CLI/RPC/Studio는 `BoundsDTO` 객체도 수용)만 노출**해 스키마 총합 `2,500` tok을 엄수한다.
     - `"auto"` 발동 조건: `(elements < 5)` **또는** `(창 면적의 >= 50%를 차지하는 webarea/group/unknown 컨테이너 내 대화형 자식 < 3개)`. `"force"`는 조건 없이 항상 OCR 수행.
     - `VisionOcrBridge.swift:127-132` & `WindowsOcrBridge.cs` (`CONC-04`): `ocrRegion` 지정 시 ① 논리 좌표 `ocrRegion`을 `window.frame`과 교차 클램프(빈 교차 영역이면 `cgImage.cropping(to:)` `nil` → `"sc-capture-image-failed"` 대신 명시적 `"ocr-region-out-of-bounds"` 반환), ② `window.frame` 기준 상대 오프셋에 `CGFloat(filter.pointPixelScale)` (2x/3x Retina)를 곱해 `cgImage.cropping(to:)` 수행, ③ **`VisionCoordinateMapper.toGlobalCGBounds`에는 `window.frame`이 아니라 크롭된 글로벌 `CGRect`를 전달**해 정확한 글로벌 좌표 역매핑 보장. `"auto"` 미발동 시 `ocrSkipReason?: "not-needed-dense-ax"` 반환으로 침묵 실패 제거.
5. **우선순위 / 릴리스 티어**: **`P0`/`P1`** — macOS 구현·`< 5` 게이트 폐지·`axWake` **`v0.5.2` (`P0`)**, Windows Native OCR `ocrRegion` 연동 **`v0.6.0` (`P1`, `CONC-04` 병합)**
6. **측정 가능 성공 지표**:
   - Electron/Canvas 앱(VS Code, Figma, Chrome WebGL) 요소 인식 실패율 **`-80%` 이상 감소**
   - `ocrRegion` 적용 시 전체 창 OCR 대비 토큰·지연 **`50~70%` 절감**
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `AXBridge.swift`, `VisionOcrBridge.swift`, `UiaBridge.cs`, `WindowsOcrBridge.cs`, `Protocol.swift/.cs`, `schema.ts`, `tools.ts`.
   - *리스크*: 거대 웹 페이지에 `AXManualAccessibility`를 켜면 렌더러 CPU 급증 및 비동기 지연 발생 → 백오프 재시도(`<= 1200ms`), 기존 `visitCap` + `2.5s` deadline, `EXP-06` `rootRef`, `axWake` 비-MCP 자동/옵트인 제어로 폭주 방지.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) 6도구 고정, 압축 스키마 슬롯 내 수용(`+52` tok → 총 `2,486` tok) · (I2) 외부 의존성 0개 (`ApplicationServices`, `user32.dll` `SendMessageTimeout`) · (I3~I6) 준수 (`SafetyGuard` preflight + `PW_RENDERFULLCONTENT` 창 격리 선행).
   - **토큰**: MCP 스키마 **`+52` tok**(`ocrMode` `+35` + `ocrRegion` `"x,y,w,h"` `+17`; `axWake` `0` tok), `ocrRegion` 크롭 시 런타임 OCR 토큰 대폭 절감.
   - **보안**: `SafetyGuard` 프리플라이트 및 창 격리 캡처(`CONC-04`) 필수 준수.
   - **의존성**: `0개`.
   - **OS 패리티**: `v0.5.2` macOS/Windows `axWake`+게이트 폐지 선적용 → `v0.6.0` `CONC-04` 완료 시 OCR 100% 패리티.
   - **복잡도/유지보수**: 중상(PID 캐시, Retina DPI 크롭 역매핑 및 블라인드 웹뷰 휴리스틱 튜닝 필요).

---

### `EXP-04`: Zero-Toolchain 프리빌트/서명·공증 배포(`.app` TCC 안정화), 전역 `PATH` 연결 & `doctor --probe` / `onboard` 아하 위저드 `[PM #1 · Dev #1]`

1. **ID / 제목 / 선행 연계**: **`EXP-04`** · Zero-Toolchain Prebuilt Distribution, Global `PATH` Shim & Interactive `onboard` Wizard · 선행: **`SAFE-04`**(`v0.6.0` `doctor` 실권한/UIPI 진단 연계). *(현실적 구현성을 위해 `v0.5.2` Phase A와 `v0.6.0` Phase B로 2단계 분할)*
2. **대상 페르소나**: 개발자(첫 5분 평가자), 파워유저, QA 엔지니어, 자동화 실무자.
3. **구체 시나리오**:
   - *Before*: `install.sh`/`install.ps1`이 Swift/`.NET 8 SDK`를 요구하고 전역 `koff-pointer` 명령이 연결되지 않으며, `doctor.ts:153-155,181`이 `autoStart: false`로 데몬 미실행 시 macOS TCC 체크를 통째로 스킵한다. 또한 `doctor.ts:53-55`가 `defaultBin` 경로를 하드코딩해 `.app`/홈 바이너리를 인식하지 못하고, 재빌드할 때마다 raw Mach-O 바이너리 CDHash가 바뀌어 TCC가 풀린다.
   - *After*:
     - **Phase A (`v0.5.2`)**: `install.sh`/`install.ps1`가 체크섬(`.sha256`) 검증된 프리빌드 릴리스 번들을 우선 내려받고(`--from-source` 폴백 유지), `~/.local/bin/koff-pointer` / `%LOCALAPPDATA%\koff-pointer\bin\koff-pointer.cmd`를 연결한 뒤 `koff-pointer onboard`(`doctor --probe` + macOS TCC 딥링크 + 실행 중 MCP 호스트 재시작·호스트 앱별 TCC 안내 + `cursor demo` 2초 라이브 시연)를 실행한다.
     - **Phase B (`v0.6.0+`)**: macOS `KoffPointerDaemon.app` 번들(`CFBundleIdentifier = "com.koff-pointer.daemon"`, `LSUIElement = true`) + Developer ID 서명/공증(Universal `arm64+x64`) 및 Windows Self-Contained Single-File + Authenticode 서명 CI 파이프라인을 가동해 재설치/업데이트 시 TCC·SmartScreen 마찰을 제거한다.
4. **제안 기능 / 아키텍처 / UX**:
   - `scripts/install.sh`, `scripts/install.ps1`, `.github/workflows/release.yml`: GitHub Release 바이너리 다운로드 + SHA-256 검증 + 글로벌 `PATH` 심 연결(`--from-source` 보존).
   - `packages/core/src/daemon-launcher.ts:62-91` & **`packages/cli/src/doctor.ts:53-55` 동기화**: `resolveDaemonBinary()` 탐색 경로에 `KoffPointerDaemon.app/Contents/MacOS/koff-pointer-daemon` 및 `~/.koff-pointer/bin/...` 추가, 그리고 **`doctor.ts:53-55`의 하드코딩 `defaultBin`을 제거하고 반드시 `resolveDaemonBinary()`를 직접 호출**하도록 통일(그렇지 않으면 `.app`/프리빌트 설치 시 `doctor`가 `daemon-bin: fail` 오탐).
   - `packages/cli/src/doctor.ts`: 기본 `autoStart: false` CI 안전 계약은 유지하되 `--probe`(임시 데몬 기동 후 `perm-ax`/`perm-input`/`perm-screen` 실측)와 `--fix`(macOS `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility` 딥링크 안내 + `setup --apply`) 추가, `codesign -dv` / `Get-AuthenticodeSignature`로 ad-hoc 빌드 경고.
   - **터미널 vs GUI MCP 호스트 TCC 분리 명시**: `doctor --probe`가 검증하는 TCC 권한은 **현재 터미널 앱이 상속한 권한**이며 `Cursor`·`Claude Desktop` 등 GUI MCP 호스트의 TCC 권한과 분리됨을 명시하고, `setup.ts:243-325` (`detectSetupTargets`)에서 GUI 호스트가 감지되면 **해당 호스트 앱에도 Accessibility/Screen Recording 부여 및 호스트 재시작이 필요함**을 경고 출력한다.
   - `packages/cli/src/commands.ts`: `onboard` 커맨드 신설(비대화형 `!process.stdin.isTTY` 환경에서는 대기 없이 체크리스트만 출력).
5. **우선순위 / 릴리스 티어**: **`P0`** — Phase A (`PATH` + `doctor --probe` + `onboard` + 체크섬 아카이브) **`Release 1.5 (v0.5.2)`**, Phase B (`.app` 서명/공증 + Authenticode CI 시크릿) **`Release 2 (v0.6.0)`**
6. **측정 가능 성공 지표**:
   - **Time-to-First-Success (TTFS)**: `~10분` → **`<= 120초`** (`v0.6.0` 목표 **`<= 90초`**)
   - 클린 머신 설치 완주율 **`>= 95%`**, 첫 MCP 호출 시 권한 오류율 **`-70%` 이상 감소**
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `scripts/install.*`, `native/mac-core/build.sh`, `daemon-launcher.ts`, `doctor.ts`, `setup.ts`, `commands.ts`, CI 워크플로.
   - *리스크*: Apple Developer Program($99/년) 및 Windows Trusted Signing 인증서 시크릿 의존 → Phase A에서는 `ad-hoc + .app 번들 ID` 및 명확한 Gatekeeper/SmartScreen 복구 1줄 안내로 먼저 출시하고, Phase B에서 릴리스 태그 기반 CI 서명·공증을 활성화한다.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) MCP 영향 없음 · (I2) 소스 빌드 외부 의존성 0개 불변 · (I3~I6) 준수(TCC 권한은 항상 사용자가 OS 공식 UI로 부여).
   - **토큰**: `0 tok`.
   - **보안**: SHA-256 검증 + 서명/공증으로 공급망 변조·SmartScreen 리스크 축소; `--from-source`로 소스 검증 사용자 보장.
   - **의존성**: 런타임 `0개` (CI 릴리스 파이프라인에만 인증서 시크릿 의존).
   - **OS 패리티**: macOS `.app` 공증 ↔ Windows self-contained single-file Authenticode 대칭.
   - **복잡도/유지보수**: 상(크로스-OS 릴리스 아티팩트 및 인증서 갱신 운영 필요).

---

### `EXP-05`: 결정론적 앱/창 랭킹 매처 (`AppResolver`) & Windows UWP/MSIX `shell:AppsFolder` 런처 `[Dev #1]`

1. **ID / 제목 / 선행 연계**: **`EXP-05`** · Deterministic Ranked App/Window Resolver & Windows UWP/MSIX Launcher · 선행: **`CONC-02b`**(완료), **`SAFE-01`**(완료).
2. **대상 페르소나**: 개발자, 자동화 실무자, QA 엔지니어.
3. **구체 시나리오**:
   - *Before*: `UiaBridge.cs:330-366`가 `Process.GetProcesses()` 순회 순서에 의존해 Chrome/Electron 백그라운드 프로세스를 잡거나 `"Code"` 조회 시 타 앱 창 제목에 걸리며, `LaunchApp`(`308-328`)은 Windows Store/MSIX 앱(`AUMID`)을 열지 못한다. macOS `AXBridge.swift:401-424` (`matchesApp` `401`, `resolveTargetApp` `414-424`) 역시 정확 일치와 부분 일치를 가중치 없이 매칭한다.
   - *After*: 정확 일치(`bundleId`/`processName`) > `localizedName`/`MainWindowTitle` > 접두사 > 부분 일치 + 활성 여부 + 가시 창 면적 기반의 결정론적 점수로 1순위 대상을 선택하고, Windows UWP/MSIX 앱도 `SafetyGuard` 검증 하에 즉시 실행한다.
4. **제안 기능 / 아키텍처 / UX**:
   - `AXBridge.swift` & `UiaBridge.cs`: 순수 점수 함수 `scoreAppCandidate(query, identity, isActive, hasVisibleWindow, windowArea)` 도입 (`+1000` bundleId/processName exact → `+800` title/name exact → `+500` prefix → `+200` contains + 타이브레이커 `+50` active, `+40` visible window, `+0..20` 면적). Windows `ResolveTargetProcess`는 모든 후보 PID의 `EnumWindows` 가시 창 보유 여부를 검사해 실제 UI 창 소유 PID를 우선 선택.
   - **보안 경계 (`SafetyGuard` 랭킹 단일 승자 재사용 금지)**: `SafetyGuard.swift:101-116` (`checkAppQueryAllowed`)에서는 **절대 단일 승자 `AppResolver`를 재사용하지 않는다**(`"Code"` 또는 `"Pass"` 부분 일치 시 높은 점수의 무해한 앱이 차단 앱을 가릴 수 있음). `SafetyGuard`는 쿼리에 매칭되는 **모든 실행 앱 후보를 전수 평가해 하나라도 차단 규칙에 걸리면 즉시 거부(Fail-Closed)**한다.
   - `SafetyGuard.cs:145-156` & `UiaBridge.LaunchApp`: Store AUMID(`AgileBits.1Password_hash!App`, `1Password_hash!App`) 및 `shell:AppsFolder\...`가 `_`·`!` 구분자를 쓰므로 기존 `proc == rule || proc.StartsWith(rule + ".")`를 확장해 패키지 접두사(`_`/`!`/`.` 경계)와 추출 앱명을 모두 `SafetyGuard.CheckAppQueryAllowed`로 검사한다. 입력이 `!` 포함 또는 `shell:AppsFolder\` 접두사일 때 엄격한 AUMID 정규식(`^[A-Za-z0-9._-]+![A-Za-z0-9._-]+$`) 검증 후 순수 `[ComImport]` `IApplicationActivationManager` (`CLSID_ApplicationActivationManager`, `AllowUnsafeBlocks=false`)로 `ActivateApplication` 실행 및 PID 반환(`explorer.exe` 폴백도 검증된 AUMID만 허용해 `shell:` 인자 인젝션 차단).
5. **우선순위 / 릴리스 티어**: **`P0`/`P1`** (`AppResolver` 랭킹 **`v0.5.2` P0**, UWP `IApplicationActivationManager` **`v0.5.2`~`v0.6.0` P1**)
6. **측정 가능 성공 지표**:
   - 멀티프로세스 Electron/Chromium 앱 대상 창/프로세스 오매칭 **`0건`**
   - Windows Store/MSIX 주요 앱(Terminal, Sticky Notes, Paint 등) `launch_app` 성공률 **`100%`** (인터랙티브 세션)
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `AXBridge.swift`, `SafetyGuard.swift`, `SafetyGuard.cs`, `UiaBridge.cs`, `CoreTests.swift`, `KoffPointerWinTests/Program.cs`.
   - *리스크*: `IApplicationActivationManager`는 비대화형 Session 0/headless CI뿐 아니라 UAC 권한 상승 불일치(`E_ACCESSDENIED` / `0x80270254`)에서도 실패할 수 있음 → `Environment.UserInteractive == false` 시 `uwp-activation-requires-interactive-session`, `0x80270254` 시 `uwp-activation-elevation-mismatch`를 명확히 반환.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) 스키마 0 tok 추가 · (I2) `[ComImport]` + `EnumWindows`로 NuGet/SwiftPM 0개 및 `AllowUnsafeBlocks=false` 유지 · (I3~I6) 준수.
   - **토큰**: **`0 tok`**.
   - **보안**: `SafetyGuard` 전수 Fail-Closed + `_`/`!` AUMID 매칭 + 엄격 AUMID 정규식으로 차단 앱·인젝션 우회 차단.
   - **의존성**: `0개`.
   - **OS 패리티**: 양 OS 동일 랭킹 매처 + 각 OS 표준 앱 런칭(`NSWorkspace` ↔ `ShellExecute`/`IApplicationActivationManager`).
   - **복잡도/유지보수**: 중하(순수 점수 함수 및 `SafetyGuard` 전수 검사 단위 테스트 용이).

---

### `EXP-06`: `rootRef` 서브트리 스코핑 (`260`-cap 돌파, 7-튜플 캐시) & 시맨틱 `scroll_into_view` `[Dev #1 · Dev #2 · PM #2]`

1. **ID / 제목 / 선행 연계**: **`EXP-06`** · Subtree `rootRef` Scoping (`260`-Cap Breakthrough) & Semantic `scroll_into_view` · 선행: **`CONC-01`**, **`CONC-02b`**, **`TOKEN-01`**(모두 완료).
2. **대상 페르소나**: QA 엔지니어, 개발자, AI 에이전트 빌더.
3. **구체 시나리오**:
   - *Before*: `AXBridge.swift:692`와 `UiaBridge.cs:602`의 `elementCap = 260` 때문에 Chrome 북마크/사이드바·VS Code 탐색기·ERP 그리드 이후 하단 폼 요소가 통째로 잘린다. 또한 가상화 리스트의 화면 밖 항목을 보려면 좌표 추측 `scroll` + 전체 창 재스냅샷을 반복해야 한다.
   - *After*: 먼저 상위 컨테이너(`@e14` 패널/테이블)를 찾은 뒤 `pointer_snapshot(rootRef: "@e14")`로 해당 서브트리 내부만 최대 260개 깊게 스캔하고, `pointer_batch` 내에서 `scroll(ref: "@e22", dx: 0, dy: 0)`으로 요소를 시맨틱 스크롤(`AXScrollToVisible` / `ScrollItemPattern`)해 뷰포트 안으로 불러온다.
4. **제안 기능 / 아키텍처 / UX**:
   - **`rootRef` 서브트리 스냅샷 & `RefStore` 수명주기 보존**:
     - `RpcRequest` (`Protocol.swift/.cs`), `SnapshotOptionsSchema` (`schema.ts`), `tools.ts` (`pointer_snapshot`)에 `rootRef?: string` 추가(`+16` tok).
     - `AXBridge.snapshot` / `UiaBridge.Snapshot`: `refStore.target(for: rootRef, sessionId, appName, windowId)` 조회 성공 시 `rootEl`을 해당 요소로 치환; 실패 시 창 루트 폴백 없이 **`stale-ref` / `root-ref-not-found` Fail-Closed** (`@vN` OCR 타깃이면 `root-ref-not-ax` 반환).
     - **자기파괴(`replaceScope`) 방지 규약**: 현행 `AXBridge.swift:762-768` 및 `UiaBridge.cs:686`의 `refStore.replaceScope(...)`는 호출 시마다 `(sessionId, appName, windowId)`의 모든 `@eN`을 덮어쓰므로 `snapshot(rootRef: "@e14", mode: "auto")` 1회 호출 후 `@e14`가 소멸·재배정되어 2회차 `diff` 호출이 깨진다. 따라서 `rootRef`가 지정된 스냅샷은 **부모 `@eN` 앵커와 `rootRef` 엔트리를 보존(pinning)한 채 서브트리 참조를 스코프 네임스페이스(`@s1..@sN`)로 격리·병합**해 연속 `auto`/`diff` 재사용을 보장한다.
     - `packages/core/src/optimizer.ts:556-564`: `TokenTelemetryTracker.cacheKey`를 6-튜플 → **7-튜플(`${...}::${rootRef ?? ''}`)**로 확장해 루트 전환 시 `diff` 오염 차단 (`packages/cli/src/snapshot-cache.ts`도 동기화).
   - **시맨틱 `scroll_into_view` (`scroll` 기존 액션 슬롯 재사용 & 안전 가드)**:
     - 11개 액션 개수를 늘리지 않고, `scroll` 스텝에 유효한 `@eN` AX `ref`가 주어지고 `dx === 0 && dy === 0`일 때 **시맨틱 `scroll_into_view`**로 실행(macOS `AXScrollToVisible` 후 `bounds` 뷰포트 교차 검증, Windows `ScrollItemPattern.ScrollIntoView()`).
     - **검증 및 가드 정렬**: `BatchActionSchema` (`packages/core/src/schema.ts:352-360`)와 `RpcRouter.swift:387` / `RpcRouter.cs:371,790`은 `dx === 0 && dy === 0`을 무조건 거부하던 것을 **유효한 `ref`가 존재할 때만 허용**하도록 갱신하되, `@vN` OCR ref는 즉시 **`scroll-into-view-requires-ax`로 Fail-Closed** 거부한다. `AXScrollToVisible` 이후 `AXScrollArea` 휠 폴백 시에도 반드시 **`PreflightTargetAllowed` + `HumanTakeoverMonitor` + `ForegroundFocusGuard` Tier 2 가드**를 통과한다.
5. **우선순위 / 릴리스 티어**: **`P1`** · `Release 2 (v0.6.0)`
6. **측정 가능 성공 지표**:
   - 500+ 노드 복합 UI(VS Code, Chrome DevTools, 데이터 그리드) 내 깊은 요소 도달률 **`100%`**
   - 서브트리 스코핑 시 전체 창 스냅샷 대비 토큰 **`50~80%` 추가 절감**
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `Protocol.swift/.cs`, `RefStore.swift/.cs`, `AXBridge.swift`, `UiaBridge.cs`, `RpcRouter.swift/.cs`, `schema.ts`, `optimizer.ts`, `tools.ts`, `snapshot-cache.ts`.
   - *리스크*: 일부 macOS 앱의 `AXScrollToVisible`이 `kAXSuccess`를 반환하고도 스크롤하지 않을 수 있음 → 실행 후 `bounds` 뷰포트 교차 재검증 및 가드 적용 부모 `AXScrollArea` 휠 폴백.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) 6도구·11액션 유지, 스키마 **`+16` tok** (`2,418 → 2,434` tok) · (I2) 외부 의존성 0개 · (I3) 시맨틱 스크롤 우선 · (I4) `RefStore` 창 스코프 및 Fail-Closed 준수 · (I5) `optimizer.ts`/`schema.ts` 순수 JS 유지 · (I6) 양 OS 완전 패리티.
   - **토큰**: 스키마 **`+16` tok**, 런타임 관찰 토큰 `-50~80%` 절감.
   - **보안**: `rootRef` 타 창/세션 Fail-Closed + `AXScrollArea` 폴백 Tier 2 가드 준수.
   - **의존성**: `0개`.
   - **OS 패리티**: macOS(`AXScrollToVisible`) ↔ Windows(`ScrollItemPattern`) 완전 패리티.
   - **복잡도/유지보수**: 중(`@sN` 스코프 보존, 7-튜플 캐시 키, `scroll` `dx=0,dy=0` 검증 테스트 필요).

---

### `EXP-07`: Windows 프로세스 `PerMonitorV2` DPI 고정 & 한/영 IME-Safe `typeText` `[Dev #1 · PM #1 · PM #2]`

1. **ID / 제목 / 선행 연계**: **`EXP-07`** · Process-Wide `PerMonitorV2` DPI & IME/Web-Safe `typeText` Pipeline · 선행: **`SAFE-01`**, **`SAFE-02`**, **`CONC-03`**(모두 완료).
2. **대상 페르소나**: 파워유저, 자동화 실무자, 개발자, QA 엔지니어.
3. **구체 시나리오**:
   - *Before*: Windows `--headless` 또는 혼합 배율(100%+150%) 모니터 환경에서 `KoffPointerWinDaemon/Program.cs`가 `PerMonitorV2`를 프로세스 시작 시 설정하지 않고, `OverlayCompositor.cs`가 `SetHighDpiMode`(`279`행) 호출 전 생성자(`215`행)에서 `SystemInformation.VirtualScreen`을 조회하며 `--headless` 시 `Start()`가 `264`행에서 조기 복귀해 `SetHighDpiMode`가 아예 실행되지 않아 좌표 드리프트가 발생한다. 또한 React 웹 폼에 `SetValue`를 쓰면 화면엔 글자가 보이나 제출 시 값이 비고, 한글 IME 조합 중에 `KEYEVENTF_UNICODE`/`keyboardSetUnicodeString`을 쏘면 자모가 깨지거나 앞선 포커스 누락으로 엉뚱한 곳에 입력된다.
   - *After*: Windows 데몬이 프로세스 부트 시점부터 `PerMonitorV2`를 고정하고, `typeText`가 `ref` 사전 포커스 + Web/React readback 검증 + Unicode NFC 정규화 + 메인스레드 Carbon `TIS`/Win32 `IMM` 상태 보호 + STA 안전 마커 격리 클립보드 paste로 한/영·React 폼을 정확히 입력한다.
4. **제안 기능 / 아키텍처 / UX**:
   - **Windows 프로세스 `PerMonitorV2` 고정**:
     - `native/win-core/KoffPointerWinDaemon/Program.cs` `Main` 최상단에 `SetProcessDpiAwarenessContext(new IntPtr(-4))` (폴백 `SetProcessDpiAwareness(2)`) 호출 + `KoffPointerWinDaemon.csproj`에 `<ApplicationManifest>app.manifest</ApplicationManifest>` (`<dpiAwareness>PerMonitorV2</dpiAwareness>`) 추가 + `OverlayCompositor.cs:215,264,279` DPI 초기화 선행.
   - **IME-Safe & Web-Safe `typeText` (`inputStrategy?: "auto" | "semantic" | "keystroke" | "paste"`, 기본 `"auto"` — 데몬/CLI/`BatchRecipe`/env/JSON-RPC 자동 제어 전용, MCP `tools.ts` 미노출로 `0` tok)**:
     1. *선행 가드*: `ref` 지정 시 `SafetyGuard` 통과 후 **반드시 대상 요소 포커스(`focusTextInputIfApplicable` / `SetFocus`)** 선행. 보안 필드(`AXSecureTextField` / `IsPassword` / `IsSecureEventInputEnabled`)에서는 `allowSecureInput: true`여도 **절대 `paste` 금지**(클립보드 히스토리 유출 차단). 특히 Web/Electron `<input type="password">`가 샌드박스 렌더러나 무-`ref` 포커스 조회 실패로 `AXSecureTextField`/`IsPassword`를 노출하지 않는 경우가 있으므로, 보안 필드가 아니라고 확정되지 않은 웹 컨텍스트에서는 자동 `paste` 폴백을 억제하고 `KOFF_POINTER_DISABLE_PASTE=1` 킬스위치를 제공한다.
     2. *Semantic Readback*: 네이티브 컨트롤에서 `AXSetValue`/`ValuePattern.SetValue` 후 값을 다시 읽어 일치 검증(불일치 시 다음 전략 폴백). `Chrome_WidgetWin_1`/`AXWebArea` 하위 웹 입력은 React 제어 컴포넌트 호환을 위해 `"auto"`에서 `SetValue` 생략.
     3. *Keystroke + NFC + 메인스레드 IME 보호*: 입력 텍스트 NFC 정규화(`precomposedStringWithCanonicalMapping` / `NormalizationForm.FormC`); macOS `Carbon` HIToolbox `TISCopyCurrentKeyboardInputSource`/`TISSelectInputSource`는 macOS 14+ 백그라운드 스레드 호출 시 어설션 크래시(`_dispatch_assert_queue_fail`)를 유발하므로 **반드시 `DispatchQueue.main.sync` 마샬링 + `defer` 원본 입력기 복원**을 적용하고, Windows는 `imm32.dll` `ImmGetDefaultIMEWnd` 조합 상태를 보호한다.
     4. *Guarded Atomic Clipboard Paste* (비보안 비-ASCII/장문 또는 `inputStrategy: "paste"`): `ForegroundFocusGuard` 점유 하에 기존 클립보드 백업 → 격리 마커 부여(macOS `org.nspasteboard.TransientType` + `AutoGeneratedType`, Windows `ExcludeClipboardContentFromMonitorProcessing` + `CanIncludeInClipboardHistory = 0`) → `Cmd+V`/`Ctrl+V` 1회 전송 → Electron/Java/RDP 비동기 paste 지연(`50–200ms`) 레이스로 이전 사용자 클립보드 시크릿이 오입력되는 사고를 막기 위해 **`120–150ms` 안정화 대기 + `changeCount`/`GetClipboardSequenceNumber` 일치 확인 후에만 원본 복원**. Windows `NamedPipeServer`는 MTA 스레드에서 실행되므로 WinForms `Clipboard`(`ThreadStateException`) 대신 **STA 스레드 마샬링 또는 Win32 `OpenClipboard`/`SetClipboardData` + 지수 백오프 재시도**를 사용한다.
5. **우선순위 / 릴리스 티어**: **`P1`** · `Release 2 (v0.6.0)` *(단, `PerMonitorV2` 매니페스트/`Program.cs`/`OverlayCompositor.cs:215,264,279` 패치는 `v0.5.2`에 조기 반영 가능)*
6. **측정 가능 성공 지표**:
   - Windows 혼합 DPI(100%+150%) 다중 모니터 클릭/스냅샷 좌표 오차 **`<= 1px`**
   - React 웹 폼·한/영 혼용 문장(NFD 포함) 입력 정확도 **`>= 99%`**
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `KoffPointerWinDaemon/{Program.cs,app.manifest}`, `OverlayCompositor.cs`, `AXBridge.swift`, `UiaBridge.cs`, `Protocol.swift/.cs`, `schema.ts`.
   - *리스크*: 서드파티 클립보드 매니저가 마커를 무시하거나 비동기 앱이 `150ms` 이후 클립보드를 읽을 수 있음 → 보안/미확정 웹 필드 paste 억제 + `KOFF_POINTER_DISABLE_PASTE=1` + `changeCount`/시퀀스 번호 가드 + `DispatchQueue.main.sync` + STA/Win32 `OpenClipboard` 재시도 적용.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) **MCP 스키마 `0` tok** (`inputStrategy`는 데몬/CLI/`BatchRecipe`/JSON-RPC 자동 제어) · (I2) 기존 링크된 `Carbon` + Win32 `imm32.dll`/`user32.dll`로 외부 의존성 0개 · (I3) `ForegroundFocusGuard` 준수 · (I4) 보안 필드 paste 절대 금지 + 킬스위치로 로컬 보안 수호 · (I5~I6) 준수.
   - **토큰**: MCP 스키마 **`0 tok`** (`"auto"` 기본으로 런타임 추가 0).
   - **보안**: 클립보드 마커 격리 + 보안/미확정 웹 필드 paste 금지 + `120–150ms` 시퀀스 가드 + `KOFF_POINTER_DISABLE_PASTE=1` 필수.
   - **의존성**: `0개`.
   - **OS 패리티**: 양 OS 동일 파이프라인 + Windows `PerMonitorV2` 정렬.
   - **복잡도/유지보수**: 상(STA/Win32 클립보드 재시도, 메인스레드 `TIS*` 복원, IME 조합 테스트 필요).

---

### `EXP-08`: 표준 `ErrorTaxonomy`, `batch` 구조화 자가 복구 힌트 & `@koff-pointer/core` `createAgentSession` SDK `[Dev #2 · PM #1 · PM #2]`

1. **ID / 제목 / 선행 연계**: **`EXP-08`** · Structured `ErrorTaxonomy`, `batch` Self-Healing Hints & `createAgentSession` SDK · 선행: **`SAFE-01`**, **`SAFE-02`**, **`CONC-01`**(완료).
2. **대상 페르소나**: AI 에이전트 빌더, 개발자, QA 엔지니어.
3. **구체 시나리오**:
   - *Before*: `RefStore`가 실패 이유 없이 `nil`/`null`을 반환해 `RpcRouter.swift:255` · `RpcRouter.cs:282,709,733,757,781`이 `"missing coords/ref"`만 내고, `commands.ts:433-443` `app click`이 무조건 `interactiveOnly: true` 재스냅샷을 덮어쓰며, `@koff-pointer/core` 사용자가 `afterSnapshot` 최적화(`tools.ts:524-563`)와 `isHaltDetail` 중단을 매번 직접 조립해야 한다. 또한 `RpcRouter.swift:213`·`RpcRouter.cs:100`의 `isSafetyOrHumanHalt`는 `focus-locked-by-other-session`을 포함하지만 `tools.ts:57-66`의 `isHaltDetail`은 이를 누락해 중단 계약이 불일치한다.
   - *After*: 모든 비-중단 실패가 정확한 `errorCode` (`stale-ref`, `session-mismatch`, `window-mismatch`, `window-not-found`, `focus-locked-by-other-session`, `ocr-skipped-threshold` 등), `failedStepIndex`, `recoverable`, `recoveryHint`를 반환하고, `createAgentSession()` SDK가 영구 안전/인간 중단 시 재시도 0회로 즉시 예외를 던지며 일시적 경합/복구 가능한 실패만 명시적 한도 내에서 제어한다.
4. **제안 기능 / 아키텍처 / UX**:
   - **표준 `ErrorTaxonomy` & 중단 계약 단일화 (`schema.ts`, `RefStore.swift/.cs`, `RpcRouter.swift/.cs`, `tools.ts`)**:
     - `RefStore`에 `diagnoseRefMiss(ref, sessionId, appName, windowId)` 추가 → `stale-ref` | `session-mismatch` | `window-mismatch` 구분 반환 (단, 타 앱 창 제목/입력값 등 PII 절대 미포함).
     - `BatchStepResult` (`schema.ts:384-391`) & `BatchResult` (`412-420`)에 `failedStepIndex?`, `errorCode?`, `recoverable?`, `recoveryHint?` 추가.
     - **`focus-locked-by-other-session` 모순 해소 (단일 규칙 통일)**: 인간/보안 중단 5종(`paused-by-human`, `yielded-to-human`, `blocked-secure-field`, `blocked-secure-event-input`, `blocked-by-safety-guard*`)만 영구 중단 **`halted: true, recoverable: false, retryable: false`**로 고정한다. 반면 `focus-locked-by-other-session`은 `RpcRouter.swift:213`·`RpcRouter.cs:100`의 `isSafetyOrHumanHalt`에서 제외해 `tools.ts:57-66` (`isHaltDetail`)과 일치시키고, **`halted: false, recoverable: true, errorCode: "focus-locked-by-other-session", recoveryHint: "wait-or-yield"`**인 일시적 에이전트 간 경합으로 통일한다.
     - **`stopOnError: false` 불변 규칙**: 앞선 스텝에 `stale-ref` 등 `recoverable: true` 실패가 있었더라도 **임의의 스텝에서 `isHaltDetail` 안전/인간 중단이 1회라도 발생하면 최상위 `BatchResult`는 반드시 `halted: true, recoverable: false, retryable: false`로 강제**한다.
     - `commands.ts:433-443` `app click`: 기존 `RefStore` 조회 우선, explicit `--resnapshot` 또는 `stale-ref`일 때만 사용자 옵션(`--all`, `--window-id`, `--depth`) 보존 재스냅샷.
   - **`createAgentSession` Node SDK (`packages/core/src/agent.ts`, `.` export 전용)**:
     - `{ sessionId, appName, windowId?, skin? }` 컨텍스트 바인딩, `tools.ts:524-563`에 중복된 `optimizeAfterSnapshot()`의 `@koff-pointer/core` 승격, `runSafeBatch()` (`AgentHaltError` 시 재시도 0회 / `focus-locked-by-other-session`·`stale-ref` 등 `recoverable: true`일 때만 opt-in 백오프 및 `maxAutoRecoveries` `0..1`), `close()` 라이프사이클 정리.
     - **`packages/core/src/browser.ts` (`./browser` export)에는 `agent.ts`를 절대 포함하지 않아 `node:*` 0개 불변량(I5) 고수.**
5. **우선순위 / 릴리스 티어**: **`P1`** · `Release 2 (v0.6.0)`
6. **측정 가능 성공 지표**:
   - 불투명 `"missing coords/ref"` 실패 대비 자가 복구 1턴 성공률 **`>= 85%`**
   - `halted: true` 안전 중단 시 자동 재시도 발생 **`0건`**
   - `@koff-pointer/core/browser` 번들 내 `node:*` import **`0건`**
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `schema.ts`, `agent.ts`, `index.ts`, `tools.ts`, `commands.ts`, `RefStore.swift/.cs`, `RpcRouter.swift/.cs`.
   - *리스크*: `stopOnError: false` 조합이나 자가 복구 힌트가 잘못 구현되면 `SafetyGuard` 차단을 우회 재시도할 위험 → `isHaltDetail` 발생 시 스텝/최상위 모두 `halted: true, recoverable: false, retryable: false` 불변 단언 테스트로 차단.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) MCP 스키마 변경 0 tok · (I2) 외부 의존성 0개 · (I3~I4) `halted` 절대 불변 재시도 차단 · (I5) `./browser` vs `.` 엄격 분리 · (I6) 양 OS `RefStore`/`RpcRouter` 대칭 반영.
   - **토큰**: 실패 응답당 `+12~20` tok 증가하나 헛재시도 루프(`~1,500` tok) 방지.
   - **보안**: 에러 힌트에 입력 텍스트/패스워드/타 창 제목 비노출; `halted` 우회 원천 차단.
   - **의존성**: `0개`.
   - **OS 패리티**: macOS/Windows `RefStore`·`RpcRouter` 동일 코드 반환.
   - **복잡도/유지보수**: 중(`RefStore` 진단 및 11개 액션 에러 매핑).

---

### `EXP-09`: 파워유저 일일 통제 콘솔 — 전역 긴급 정지 단축키, Zero-Dep KO/EN i18n, 실시간 정지 원인 피드 `[PM #1 · Dev #1]`

1. **ID / 제목 / 선행 연계**: **`EXP-09`** · Power-User Daily Control Console (Global Panic Hotkey, Zero-Dep KO/EN i18n & Live Stall Feed) · 선행: **`SAFE-03`**(HUD + Studio 500ms Live Pause/Telemetry + 오프라인화 + macOS 문구 중립화) 확장, **`OPS-01`** 연계.
2. **대상 페르소나**: 파워유저, 개발자, QA 엔지니어.
3. **구체 시나리오**:
   - *Before*: `SAFE-03` 이후에도 Studio가 한국어 전용(`Toolbar.tsx`, `SkinInspector.tsx`, `PreviewStage.tsx`, `SessionDock.tsx`, `index.html`)으로 하드코딩되어 글로벌 사용자가 배제되며, 다른 앱 전체화면 중 Studio 탭을 찾아 Pause를 누르는 데 `3~5초`가 걸리고, 에이전트가 방금 왜 멈췄는지(`focus-locked`, `window-not-found`) 실시간 피드가 없다.
   - *After*: 어떤 앱 위에서도 `Cmd+Ctrl+Option+P` (macOS) / `Ctrl+Alt+Shift+P` (Windows) 1키로 `0.3초` 만에 전역 일시정지(단방향 래치)하고, 브라우저 언어 또는 토글로 Studio를 KO/EN + OS-어웨어(`macOS AX` / `Windows UIA`)로 사용하며, `/api/events` 실시간 피드에서 정지 원인을 보고 원클릭 복구한다.
4. **제안 기능 / 아키텍처 / UX**:
   - **OS 전역 긴급 정지 단축키 (`KOFF_POINTER_PANIC_HOTKEY`)**:
     - macOS `Carbon` `RegisterEventHotKey` (기본 **`Cmd+Ctrl+Option+P`** — VS Code/Cursor Command Palette 및 Chrome 인쇄와 충돌하는 `Cmd+Shift+P` 배제, 환경변수로 커스터마이즈/`=off` 가능).
     - Windows `user32.dll` `RegisterHotKey` (기본 `Ctrl+Alt+Shift+P`, **`OverlayCompositor._uiThread`의 `LayeredOverlayForm.WndProc`에서 `WM_HOTKEY` 수신**, `--headless` 모드 자동 비활성화 — `Program.Main` `shutdownEvent.Wait()`에는 메시지 루프가 없으므로 반드시 UI 스레드 HWND로 라우팅).
     - **단방향 일시정지 래치(One-Way Pause Latch)**: 더블탭 시 실수로 에이전트가 재개되는 위험을 없애기 위해 Panic 핫키는 항상 `SessionCoordinator.pauseAgents()` + HUD 점멸만 수행하며, 재개는 Studio/CLI/MCP 명시적 `resume`으로만 허용한다.
   - **Studio Zero-Dep KO/EN i18n & OS-어웨어 카피**: `apps/studio/src/i18n.ts` 순수 사전(`navigator.language` 자동 감지 + `Toolbar.tsx` `KO | EN` 스위치), `DaemonStatus.platform` 기반 용어 표기.
   - **실시간 정지/경합 피드 (`/api/events`)**: 데몬 `SessionCoordinator` 내 최근 50건 마스킹 이벤트 링 버퍼(`{ ts, sessionId, type, appName, windowId, errorCode }` — 입력 텍스트·창 제목 PII 미저장)를 `apps/studio/server.mjs` `/api/events`로 노출 + Studio `Unlock`/`Refresh`/`Resume` 버튼 제공.
5. **우선순위 / 릴리스 티어**: **`P1`** — KO/EN i18n & OS-어웨어 카피 **`v0.6.0` (`SAFE-03` 동시 병합)**, Panic Hotkey & `/api/events` 피드 **`v0.6.5`**
6. **측정 가능 성공 지표**:
   - **긴급 정지 MTTR**: `3~5초` → **`<= 0.3초`**
   - 영문 환경 사용자 Studio 세션 완주율 **`>= 80%`**, 정지 원인 파악 시간 **`< 10초`**
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `native/mac-core` (`Carbon`), `native/win-core` (`user32.dll` + `LayeredOverlayForm.WndProc`), `schema.ts` (`platform`, `recentEvents`), `apps/studio`.
   - *리스크*: 타 앱 단축키와 충돌 또는 더블탭 오재개 가능 → `Cmd+Ctrl+Option+P` 비충돌 기본값 + `KOFF_POINTER_PANIC_HOTKEY` 비활성/변경 + 단방향 Pause 래치 + `--headless` 등록 스킵으로 해결.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) Studio/CLI 채널 전용으로 MCP 6도구·토큰 영향 `0` · (I2) 이미 링크된 `Carbon`·`user32.dll` 및 순수 TS 사전으로 외부 의존성 `0` · (I3~I6) 준수.
   - **토큰**: **`0 tok`**.
   - **보안**: `recentEvents`에 입력 텍스트/화면 내용 저장 금지; 단방향 Pause 래치 및 Studio 루프백/Zod 검증 유지.
   - **의존성**: `0개`.
   - **OS 패리티**: macOS `RegisterEventHotKey` ↔ Windows `LayeredOverlayForm.WndProc` `RegisterHotKey` 완전 패리티.
   - **복잡도/유지보수**: 중(핫키 메시지 루프 및 headless 가드).

---

### `EXP-10`: 선언형 `BatchRecipe` 러너 (`koff-pointer run`), QA 값/상태 `assert` · JUnit/JSON 리포터 & `SafetyGuard` 마스킹 실패 증거 번들 `[PM #1 · PM #2 · Dev #2]`

1. **ID / 제목 / 선행 연계**: **`EXP-10`** · Declarative `BatchRecipe` Runner, QA Assertions, JUnit/JSON Reporter & Redacted Failure Evidence Bundle · 선행: **`TOKEN-02`**(완료), **`CONC-04`**, **`OPS-01`**, **`OPS-02`**.
2. **대상 페르소나**: 자동화 실무자, QA 엔지니어, AI 에이전트 빌더.
3. **구체 시나리오**:
   - *Before*: 반복 업무는 매번 LLM 세션을 열어 토큰을 태워야 하고 `@eN`은 재시작 후 바뀐다. QA 엔지니어는 `wait_for`로 값(`"6,120"`)/활성화(`enabled`)/개수를 단언할 수 없고, CI 종료 코드·JUnit XML·실패 증거 번들이 없어 PR 회귀 게이트로 쓸 수 없다.
   - *After*: `koff-pointer run workflow.koff-recipe.json --var date=2026-12-29 --reporter junit --junit-out artifacts/junit.xml --evidence-dir artifacts/fail` 1줄로, 정상 경로에서는 **LLM 토큰 0개**로 로컬 시맨틱 앵커(`queryTopKElements`)가 요소를 재바인딩하고 값/상태 `assert`까지 통과하며, 실패 시 exit code `1`(회귀) / `2`(안전·인프라 중단) + 마스킹된 증거 번들을 남긴다(UI 드리프트 시에만 AI 복구 컨텍스트 전달).
4. **제안 기능 / 아키텍처 / UX**:
   - **`BatchRecipeSchema` (`packages/core/src/schema.ts`, browser-safe)**:
     - `version: 1`, `name`, `appName`, `inputs` (`{ type, required, secret, default }`), `preconditions`, `steps` (`BatchAction` + 선택적 `anchor: { role?, query, windowId?, minScore? }` + `assert: { expectedValue?, valueContains?, expectedEnabled?, minCount?, maxCount?, interactiveOnly? }`).
     - **보안 치환 & 사후 검증 규칙**: `${var}` 치환은 **단일 패스(single-pass)로 오직 데이터 리프(`text`, `query`, `label`, `windowTitleHint`)에만 화이트리스트 허용**(`action`/`appName`/`modifiers` 제어 필드 치환 금지)하며, **치환 완료 직후 반드시 `BatchRecipeSchema`/`BatchActionSchema` 사후 Zod 검증을 재실행**해 길이 초과·제어문자 인젝션을 차단한다. `secret: true` 파라미터는 로그·트레이스·증거에서 `[REDACTED]` 마스킹한다.
   - **로컬 0-토큰 앵커 리졸버, 락 원자성 & 실패 증거 번들 (`packages/cli/src/recipe-runner.ts`)**:
     - **실행 락 & `"primary"` 정규화**: 레시피 실행 전체(또는 `anchor` 해석 + 액션 실행 구간)를 `client.lockApp` / `client.unlockApp`으로 감싸 `anchor` 해석과 클릭 사이 TOCTOU 창을 제거한다. 또한 `AXBridge.swift:1441`·`UiaBridge.cs:1357`이 미지원 모디파이어 문자열을 무시하므로 TS 러너가 RPC 전송 전 **`"primary"` 메타 키를 OS별 `"cmd"`(darwin) / `"ctrl"`(win32)로 정규화**한다.
     - `anchor` 지정 시 락 내부에서 로컬 `client.snapshot()` + `queryTopKElements()`로 바인딩하되 1위 점수가 `minScore` 미만이거나 1·2위 점수 차가 작으면 `ambiguous-anchor`로 Fail-Closed 중단.
     - CI 종료 코드: `0` 통과 / `1` 단언·스텝 실패 / `2` 안전·인간 개입(`halted`) 또는 데몬/권한 오류.
     - `--evidence-dir`: `packages/cli/src/snapshot-cache.ts` 패턴대로 **`lstatSync` 심볼릭 링크 차단 + `process.platform !== 'win32'` 가드 하에 POSIX `0600`/`O_NOFOLLOW` 적용** 후 ① `failure-snapshot.dsl.txt`(`AXSecureTextField`/`IsPassword` `[REDACTED]`), ② `failure-trace.jsonl`(`OPS-01` 마스킹), ③ `failure-report.json`(`failedStepIndex`, `errorCode`, OS/DPI 메타) 저장(스크린샷은 기본 `off`).
5. **우선순위 / 릴리스 티어**: **`P1`** · `Release 3 (v0.6.5)`
6. **측정 가능 성공 지표**:
   - 정형 반복 워크플로 실행 시 **LLM 토큰 `0` 달성 (`80%+` 비율)**, 앱 재시작 후 시맨틱 앵커 성공률 **`>= 90%`**
   - 활성 실무자/QA 레시피 재사용률 **`>= 50%`**
   - Mac/Win 헤드리스 CI QA 샘플 스위트 통과율 **`>= 98%` (Flake `<= 2%`)**
7. **기술적 실현 가능성 및 리스크**:
   - *범위*: `packages/core/src/schema.ts`, `packages/cli/src/{recipe-runner.ts,commands.ts}`, `apps/studio` 경량 Export/Replay 탭(선택).
   - *리스크*: 유사 버튼("저장" vs "다른 이름으로 저장") 오인 클릭 → `lockApp` 내 보수적 `minScore` + 1·2위 점수 마진 검사(`ambiguous-anchor` Fail-Closed); 템플릿 인젝션 → 제어 필드 치환 금지 + 치환 후 Zod 재검증; Windows 증거 파일 ACL → `process.platform !== 'win32'` 분기 + `lstatSync` 심볼릭 링크 거부.
8. **불변량 준수 및 5차원 트레이드오프**:
   - **6대 불변량**: (I1) MCP 도구 추가 **0개** (CLI/SDK 제공) · (I2) 외부 의존성 `0개` (기존 `zod` + `queryTopKElements` 재사용) · (I3~I4) `SafetyGuard` 마스킹 및 Fail-Closed 준수 · (I5) `BatchRecipeSchema`·`interpolateRecipe` 순수 JS로 `./browser` 순수성 유지 · (I6) TS 러너 `"primary"` → `"cmd"`/`"ctrl"` 매핑 + 기존 양 OS RPC 활용으로 100% 패리티.
   - **토큰**: MCP 스키마 **`0 tok`**, 반복 실행 LLM 관찰 토큰 **최대 `100%` 절감**.
   - **보안**: 단일 패스 데이터 리프 치환 + 사후 Zod 검증, `lockApp` TOCTOU 차단, `secret` 마스킹, `lstatSync` + `win32` 분기 `0600`/`O_NOFOLLOW`/스크린샷 기본 `off`.
   - **의존성**: `0개`.
   - **OS 패리티**: 100% 자동 패리티.
   - **복잡도/유지보수**: 중상(모호성 판정, JUnit XML 직렬화, 증거 번들 권한/마스킹 테스트 필요).

---

## 5. 통합 실행 로드맵 (`v0.5.2` → `v0.6.0` → `v0.6.5`), 6대 불변량·5차원 트레이드오프 총괄 매트릭스 및 CI 거버넌스 게이트

### 5.1 3단계 통합 릴리스 로드맵 (Candidate A 잔여 + `EXP-01`~`EXP-10`)

| 마일스톤 | 릴리스 테마 | 포함 후보 A 잔여 항목 | 포함 신규 기획 (`EXP-*`) | 핵심 출하 게이트 (Exit Criteria) |
| --- | --- | --- | --- | --- |
| **Release 1.5 (`v0.5.2`)** *(신뢰·해자 회복 패치)* | **MCP Schema Budget Recovery, Electron/OCR & Onboarding Unblock** | • **`OPS-03b`** *(문서 즉시 동기화: `docs/MCP.md`, `SKILL.md`, `llms.txt`, `PRODUCT_EVOLUTION_SPEC.md`)* | • **`EXP-01`**: 스키마 무손실 압축(`2,413` tok / `4,753 B`, CI 게이트 `<= 2,500`)<br>• **`EXP-02`**: `pointer_lock(op: "windows")` (`+5` tok)<br>• **`EXP-03` (Phase 1)**: Electron `AXManualAccessibility`/UIA Wake(`axWake` 비-MCP 자동) + `< 5` 게이트 폐지 + `ocrMode`/`ocrRegion` (`+52` tok)<br>• **`EXP-04` (Phase A)**: 체크섬 프리빌트 아카이브 + 전역 `PATH` + `doctor --probe` + `onboard`<br>• **`EXP-05`**: `AppResolver` 랭킹 매처 + `SafetyGuard` 전수 검사 *(UWP는 환경 따라 v0.5.2/0.6.0)* | • `tools/list` wire JSON **`<= 2,500` tok** (`2,486` tok 실측) 회복<br>• VS Code/Electron 스냅샷·OCR 정상 동작<br>• 클린 머신 온보딩 TTFS **`<= 120s`**<br>• 저장소 문서와 코드/버전 100% 일치 |
| **Release 2 (`v0.6.0`)** *(크로스-OS 헤드리스 & HITL 콘솔)* | **Headless CI Parity, Live HITL Console & Self-Healing Runtime** | • **`CONC-04`** *(Windows Native OCR + `FromPoint` + macOS `--headless`)*<br>• **`SAFE-03`** *(클릭-스루 HUD + Studio 500ms Live Console + 오프라인화)*<br>• **`SAFE-04`** *(`doctor` UIPI/OCR/오버라이드 진단)* | • **`EXP-03` (Phase 2)**: Windows OCR `ocrRegion` 패리티<br>• **`EXP-04` (Phase B)**: macOS `.app` 서명/공증 + Windows Authenticode<br>• **`EXP-06`**: `rootRef` 스코핑(7-튜플) + `scroll_into_view`<br>• **`EXP-07`**: `PerMonitorV2` DPI + IME-Safe `typeText`<br>• **`EXP-08`**: `ErrorTaxonomy` + `batch` 힌트 + `createAgentSession`<br>• **`EXP-09` (Phase 1)**: Studio KO/EN i18n & OS-어웨어 카피 | • macOS & Windows `HEADLESS=1` CI 스모크 통과<br>• Studio 500ms Live Pause/Telemetry 및 외부 CDN `0건`<br>• Mixed-DPI/한글/React 폼 입력 정확도 `>= 99%`<br>• `stale-ref` 자가 복구 및 `halted` 재시도 `0건` |
| **Release 3 (`v0.6.5`)** *(QA/CI & 일일 리텐션)* | **Deterministic QA/CI Runner, Panic Control & Benchmark Proof** | • **`OPS-01`** *(Redacted Action Trace & Studio 120Hz 리플레이)*<br>• **`OPS-02`** *(`benchmark --suite cross-os`)* | • **`EXP-09` (Phase 2)**: OS 전역 Panic 단축키 + `/api/events` 피드<br>• **`EXP-10`**: `BatchRecipe` 러너(`koff-pointer run`), 값/상태 `assert`, JUnit/JSON, 마스킹 실패 증거 번들 | • Mac/Win CI에서 실제 샘플 앱 E2E JUnit XML 생성<br>• 전역 Panic MTTR **`<= 0.3s`**<br>• 3-앱 크로스-OS 벤치마크 관찰 **`-95%+`** 유지 + 평문 유출 `0건` |

### 5.2 6대 불변량 & 5차원 트레이드오프 총괄 매트릭스 (`EXP-01` ~ `EXP-10`)

| 항목 ID | I1 (6도구·`<=2,500`tok) | I2 (0-외부의존성) | I3~I6 (비침습·보안·Browser순수·OS패리티) | 1. 토큰 영향 | 2. 보안 영향 | 3. 의존성 | 4. OS 패리티 | 5. 복잡도 |
| --- | :---: | :---: | :---: | --- | --- | :---: | :---: | :---: |
| **`EXP-01`** | **I1 완전 복구** | Pass | Pass | **`-1,815` tok (`2,413` / `4,753 B`)** | 스키마 제약(`additionalProperties: false`) 유지 | 0 | 완전 | 낮음 |
| **`EXP-02`** | **Pass (`+5` tok)** | Pass | Pass | `+5` tok (추측 스캔 제거) | `SafetyGuard` 연동 가능 | 0 | 완전 | 매우 낮음 |
| **`EXP-03`** | **Pass (`+52` tok)** | Pass | Pass | `+52` (`ocrMode` `+35`, `ocrRegion` `"x,y,w,h"` `+17`; `axWake` `0`) | 창 격리 캡처(`CONC-04`) | 0 | 단계적→완전 | 중상 |
| **`EXP-04`** | **Pass (`0` tok)** | Pass (소스 빌드) | Pass | `0` tok | SHA-256 + 서명/공증 | CI 시크릿만 | 기능 패리티 | 상(운영) |
| **`EXP-05`** | **Pass (`0` tok)** | Pass (`[ComImport]`) | Pass | `0` tok | `SafetyGuard` 전수 검사 + AUMID 정규식 | 0 | 완전 | 중하 |
| **`EXP-06`** | **Pass (`+16` tok)** | Pass | Pass (7-튜플·순수) | `+16` tok (`rootRef`), 서브트리 `-50~80%` | Fail-Closed + 휠 Tier 2 가드 | 0 | 완전 | 중 |
| **`EXP-07`** | **Pass (`0` tok)** | Pass (`Carbon`/Win32) | Pass | **`0` tok** (`inputStrategy` 비-MCP 자동) | 보안/미확정 웹 필드 paste 금지 + 킬스위치 | 0 | 완전 | 상 |
| **`EXP-08`** | **Pass (`0` tok)** | Pass | Pass (`./browser` 분리) | 실패시 `+12~20` tok (재시도 방지) | `halted` 우회 차단 (`stopOnError:false` 포함) | 0 | 완전 | 중 |
| **`EXP-09`** | **Pass (`0` tok)** | Pass (`Carbon`/Win32) | Pass | `0` tok | PII 미저장 링 버퍼 + 단방향 Pause 래치 | 0 | 완전 | 중 |
| **`EXP-10`** | **Pass (`0` tok)** | Pass | Pass (리프 치환만) | **반복 시 `0` tok (100% 절감)** | `secret` 마스킹 + `lockApp` + `0600` 증거 | 0 | 완전 | 중상 |

> **종합 스키마 예산 검증 (`EXP-01` ~ `EXP-10` 전체 적용 후, `packages/mcp/dist/tools.js` + `@koff-pointer/core` `estimateTokens()` 실측)**:
> - 기준(`4,228` tok / `9,987 B`) → 중첩 `properties.*.description` 제거(`-1,492` → `2,736` tok) → 중첩 `default` 제거(`-132` → `2,604` tok) → `annotations` MCP 기본값 불리언 생략(`-64` → `2,540` tok / `5,197 B`) → 최상위 6개 `description` 축약(`246 → 119`, `-127` tok) = **`EXP-01` 베이스 `2,413` tok (`4,753 B`, `additionalProperties: false` 유지)**.
> - 신규 MCP 파라미터 합산: `EXP-02` (`op += "windows"`, **`+5`** → `2,418` tok / `4,763 B`) + `EXP-06` (`rootRef: string`, **`+16`** → `2,434` tok / `4,791 B`) + `EXP-03` (`ocrMode` enum **`+35`** + `ocrRegion` `"x,y,w,h"` string **`+17`** = **`+52`**) + `EXP-07` (`inputStrategy` 비-MCP 자동 **`0`**) = **최종 `2,486` tok (`4,879 B`) <= `2,500` tok** (여유분 `+14` tok). `axWake`와 `inputStrategy`는 데몬/CLI/`BatchRecipe`/환경변수/JSON-RPC 자동 제어로 유지하고, `pointer_batch.afterSnapshot`에는 `ocrRegion`/`rootRef`를 중복 중첩하지 않아 I1(`<= 2,500` tok) 게이트를 확실히 통과한다.

### 5.3 측정 가능 제품·운영 KPI 및 4대 CI 거버넌스 게이트

#### (A) North-Star 성공 지표 (Zero-Telemetry 로컬/커뮤니티 기준)

| KPI 지표 | 현재 기준선 (`73a3346`) | `v0.5.2` / `v0.6.0` 목표 | `v0.6.5` 목표 | 측정 방식 |
| --- | --- | :---: | :---: | --- |
| **TTFS (Time-to-First-Success)** | ~8~15분 (툴체인·TCC 마찰) | **`<= 120초`** (`v0.5.2`) | **`<= 90초`** | 클린 VM `install` → `onboard` 실측 |
| **설치·연결 완주율** | ~45~55% 추정 | **`>= 85%`** (`v0.6.0`) | **`>= 92%`** | `doctor --probe` 전체 `OK` + 첫 MCP 성공 |
| **MCP `tools/list` 스키마 토큰** | **`4,228` tok** *(초과)* | **`<= 2,500` tok (6 tools)** | **`<= 2,500` tok** | `mcp-server.spec.ts` `estimateTokens()` |
| **멀티앱 관찰 토큰 절감률** | **`-95.1%`** (`7,703` vs `156,868`) | **`>= 93%` (`-95%` 유지)** | **`-95%+` (Mac & Win)** | `koff-pointer benchmark --suite cross-os` |
| **긴급 정지 MTTR (Panic Latency)** | ~3~5초 (탭 전환) | **`<= 1.0초`** (Studio 500ms) | **`<= 0.3초`** (전역 단축키) | 네이티브 핫키/Studio 계측 |
| **파워유저 D7 / W4 리텐션** | 기준선 미측정 | **D7 `>= 40%`** | **W4 `>= 25%`** | 로컬 옵트인 카운터/커뮤니티 조사 |
| **레시피 재사용률 & 0-토큰 비율** | `0%` (기능 부재) | — | 재사용 **`>= 50%`** / 0-tok **`>= 80%`** | `koff-pointer run` 로컬 실행 요약 |
| **크로스-OS QA CI 통과율** | 단위+스모크만 존재 | `HEADLESS=1` 듀얼-OS 스모크 | **E2E 통과 `>= 98%` (Flake `<= 2%`)** | `.github/workflows/ci.yml` JUnit 집계 |

#### (B) 4대 CI Pre-Merge 거버넌스 게이트

1. **Gate 1 — MCP Schema & Surface Gate (`mcp-server.spec.ts`)**: 도구 수 `=== 6` 및 실제 직렬화 `tools/list` JSON `estimateTokens(...) <= 2,500` 강제 (임의 strip 단언 금지).
2. **Gate 2 — Zero-Dependency & Browser-Pure Gate**: `native/mac-core/Package.swift` 외부 패키지 `0개`, `native/win-core/**/*.csproj` `<PackageReference>` `0개` & `AllowUnsafeBlocks=false`, `packages/core/src/{schema,physics,optimizer,browser}.ts` 내 `node:` import `0개` 정적 검증.
3. **Gate 3 — SafetyGuard & Masking Boundary Gate**: `SAFE-01` 프리플라이트, `SAFE-02` 4-state, `EXP-07` 보안 필드 paste 금지, `OPS-01`/`EXP-10` `[REDACTED]` 마스킹 및 `halted` 시 `retryable: false` 회귀 테스트 필수 통과.
4. **Gate 4 — Docs-to-Code Parity Check (`OPS-03b`)**: `package.json` 버전, 기본 `mode` (`auto`), 도구 수(`6`), 스킨 프리셋 수(`8`), 액션 수(`11`)가 `README.md`, `README.ko.md`, `docs/MCP.md`, `skills/koff-pointer/SKILL.md`, `llms.txt`와 일치하는지 CI에서 자동 검증.
