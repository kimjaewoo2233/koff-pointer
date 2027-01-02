<p align="center">
  <img src="./apps/studio/public/koff-pointer-icon.png" alt="koff-pointer 아이콘" width="88" />
</p>

<h1 align="center">koff-pointer</h1>

<p align="center">
  <strong>120Hz 사람 손 물리 가상 커서</strong>, <strong>멀티 세션 커스텀 스킨</strong>, <strong>온디바이스 Vision OCR 폴백</strong>, <strong>복잡한 다중 앱 작업에서 약 20배 적은 토큰</strong>(증분 diff 최대 <strong>99.8%</strong> 절감)을 제공하는 오픈소스 <strong>크로스 플랫폼(macOS &amp; Windows)</strong> 데스크톱 에이전트 런타임입니다.
</p>

<p align="center">
  <a href="./README.md">English</a> | <strong>한국어</strong>
</p>

<p align="center">
  <a href="https://glama.ai/mcp/servers/kimjaewoo2233/koff-pointer"><img src="https://glama.ai/mcp/servers/kimjaewoo2233/koff-pointer/badges/score.svg" alt="Glama MCP Score" /></a>
  <a href="https://github.com/kimjaewoo2233/koff-pointer/actions/workflows/ci.yml"><img src="https://github.com/kimjaewoo2233/koff-pointer/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
</p>

<p align="center">
  <img src="./docs/assets/koff-hero-showcase.svg" alt="koff-pointer 120Hz 가상 커서 &amp; -95.1% 토큰 절감 쇼케이스" width="100%" />
</p>

---

## 왜 `koff-pointer`인가요?

기존의 헤드리스 데스크톱 에이전트는 화면에 커서가 보이지 않아 동작을 신뢰하기 어렵고, 사용자의 물리 마우스를 빼앗으며, 방대한 Accessibility JSON 트리를 매 턴 LLM에 보내 토큰을 낭비합니다. **`koff-pointer`는 이 세 가지를 동시에 해결합니다.**

- **보이는 120Hz 가상 커서 & 스포트라이트 하이라이트**: Fitts's Law, 5차 Minimum-Jerk 가감속, 비대칭 Cubic Bézier 곡선, 오버슈트, 감쇠 미세 떨림 및 `0.42s` 타깃 하이라이트 프레임을 디스플레이별 클릭 관통 오버레이(`.screenSaver` 레벨, `ignoresMouseEvents = true`)에 렌더링합니다.
- **물리 마우스 비침투 제어**: macOS `AXUIElement`(`kAXPressAction`/`kAXFocusedAttribute`)와 Windows `UIAutomation`(`InvokePattern`/`TogglePattern`/`SetFocus`)으로 직접 조작하며, 지원하지 않는 요소에만 좌표 저장/복원 `CGEvent` / `SendInput` 폴백을 사용합니다.
- **멀티 세션 스킨 & 윈도우 단위 락**: `8`종 프리셋(`resolveSkinPreset`) 기반 세션별 커서를 다중 모니터 위에 동시에 띄우고, TTL 기반 `app` / `app#windowId` 상호 배제 락과 `NSCondition` 대기 큐(`waitMs`), Human-Takeover 자동 양보 가드로 충돌을 방지합니다.
- **온디바이스 Vision OCR 하이브리드**: AX 트리가 빈약한 Canvas/Metal 앱(예: Blender)에서도 `ScreenCaptureKit` + Apple `Vision` OCR을 메모리 내에서만 수행해 `@v1..@vN`(`ocr_text`) 참조를 제공합니다(디스크 저장 없음).
- **4단계 토큰 절감 알고리즘 (v2)**: 비파괴 `lnk` 리스트 폴딩이 포함된 압축 DSL, `mode: "auto"` FNV-1a 증분 Diff, 한/영 의도 기반 Top-K 검색, 단일 왕복 11종 원자적 배치 실행으로 컨텍스트 비용을 대폭 줄입니다.
- **SafetyGuard & 외부 의존성 0개 네이티브 코어**: 기본 패스워드 매니저 차단, 비밀번호 입력 필드 마스킹, 선택형 마스킹 JSONL 감사 로그를 제공하며, **외부 네이티브 의존성 0개**로 빌드됩니다 — macOS는 SwiftPM(애플 시스템 프레임워크 8종), Windows는 `.NET 8`(`WinForms`, `WPF`, `UIAutomation`, NuGet 0개). MCP 서버(`@koff-pointer/mcp`) 역시 MCP SDK 없이 동작합니다.

---

## 실측 토큰 절감 벤치마크

### 1. 4단계 마이크로 벤치마크 (`Calculator` / `계산기`)

macOS 실환경 측정 결과 (`Calculator` / `계산기`, 상호작용 요소 25개, 질의 `"7"`):

| 방식 | 토큰 수 | 절감량 | 절감률 | 출력 예시 |
| --- | ---: | ---: | ---: | --- |
| 원본 AX JSON | `1,892` | `0` | `0%` | 전체 JSON 배열 |
| 1단계: 압축 DSL | `252` | `1,640` | **`86.7%`** | `@e5 btn "7" [-752,1382]` (`1`개 제거) |
| 2단계: Diff (1개 변경) | `16` | `1,877` | **`99.2%`** | `~ @e1 btn "삭제" ="01" [-752,1328]` |
| 2단계: Diff (변경 없음) | `3` | `1,889` | **`99.8%`** | `=unchanged` |
| 3단계: Top-K (`"7"`) | `56` | `1,836` | **`97.0%`** | `@e5 btn "7"` 1위 (`score: 26.5`) |
| 4단계: 원자적 배치 | `3`스텝 / `1`턴 | `2`턴 | **`3×` 턴 단축** | `move -> wait -> move` (`712ms`) |

> 참고: `Diff (1개 변경)`은 첫 요소의 값을 변경한 변이 원본(`1,893` tok → `16` tok, 절감 `1,877`) 기준입니다. 4단계 `batch`는 `benchmark`가 아닌 별도 `batch` 명령어 실측치입니다.

실행 중인 어떤 macOS 앱에서도 1~3단계를 직접 재현할 수 있습니다:

```bash
node packages/cli/dist/cli.js benchmark Calculator --query "7"
```

### 2. 실전 복합 워크플로우 비교 (vs. `agent-desktop v1.4.1`)

동일 macOS(3모니터)·동일 토큰 추정 기준(`estimateTokens`)으로 3개 이질적 앱 복합 시나리오를 직접 측정한 결과입니다:
- **Stage A (`Google Chrome`)**: GitHub Trending TypeScript 깊은 DOM(`depth 16`) → `"Date range"` 탐색 → 스크롤 diff → **`Leonxlnx/cinetic`** 드릴다운 및 복귀 (`wait_for`: `81ms`)
- **Stage B (`계산기`)**: 동시 2세션 락·충돌 검증 → **`(128 × 45) + 360 = 6,120`** 13스텝 단일 배치 → `=unchanged` 재확인 폴링
- **Stage C (`Blender 5.2.2 LTS`)**: Metal 3D UI — 순수 AX vs. 온디바이스 Vision OCR(**`@vN` `80`개**) 및 `@v8 "Modeling"` 탭 클릭

| 구간 | `agent-desktop` 기본 | `agent-desktop` 튜닝 (`-i --compact` + `find`) | `koff-pointer v0.4.0` | 절감률 (vs. 튜닝) |
| --- | ---: | ---: | ---: | ---: |
| MCP 스키마 + 가이드 (`tools/list`) | `18,001` (`75`개 도구) | `18,001` (`75`개 도구) | **`3,538`** (스키마 `2,181`, `6`개 도구) | **`-80.3%`** |
| Chrome 깊은 DOM (4개 체크포인트) | `251,577` | `148,992` | **`6,518`** (`2,276 → 57 → 1,408 → 2,777`) | **`-95.6%`** |
| 계산기 13스텝 배치 (3회 스캔) | `7,930` | `7,572` | **`258`** (`252 → 3 → 3`) | **`-96.6%`** |
| Blender Metal 3D UI (AX vs. OCR) | `383` *(창 노드 7개만)* | `304` *(창 노드 4개만)* | **`927`** *(**OCR `80`개**; Top-K `62`)* | **인식 불가 → 가능** |
| **관찰 토큰 총합 (8개 체크포인트)** | **`259,890`** | **`156,868`** | **`7,703`** | **`-95.1%` (`20.4×` 절감)** |
| **전체 합계 (초기 스키마 1회 포함)** | **`277,891`** | **`174,869`** | **`11,241`** | **`-93.6%` (`15.6×` 절감)** |

> 공정성 참고: 거대 Chromium DOM에서는 `agent-desktop`이 무제한 전체 트리(`552~1,228`노드)를 반환하고, `koff-pointer`는 뷰포트 우선 `260`개 상한 + 압축 DSL + FNV-1a 증분 `diff`를 함께 적용합니다. 잘림이 없는 `계산기`에서도 순수 포맷·diff만으로 **`90.0%~99.9%`** 절감되었고, Chrome 스캔 속도는 약 **`2.3×` 빨랐습니다**(`242~287ms` vs. `552~690ms`). 상세 수치와 트레이드오프는 [docs/BENCHMARK.md](./docs/BENCHMARK.md)를 참고하세요.

---

## 아키텍처

```text
[AI 에이전트: Claude / Cursor / Antigravity]       [Pointer Studio 웹 UI]
         │  CLI (`doctor`, `0600` 캐시) 또는 MCP         │  HTTP (/api/*)
         ▼                                               ▼
    packages/cli · packages/mcp               apps/studio/server.mjs
         └────────────────────────┬──────────────────────┘
                                  ▼
                    @koff-pointer/core (TypeScript)
      스킨(8) · 물리 엔진 · 옵티마이저 v2(auto/fold) · IPC 클라이언트
                                  │
                   AF_UNIX (`/tmp/koff-pointer.sock`, 0600)
                또는 Windows Named Pipe (`\\.\pipe\koff-pointer-<user>`, SID ACL)
                                  ▼
         ┌──────────────────────────────────────────────────┐
         │ macOS:   native/mac-core (Swift, 외부 의존성 0)  │
         │ Windows: native/win-core (.NET 8, NuGet 0)       │
         └──────────────────────────────────────────────────┘
       ├─ UnixSocketServer / NamedPipeServer (1MiB 상한 · 타임아웃)
       ├─ OverlayCompositor   (디스플레이별 / UpdateLayeredWindow)
       ├─ MotionPhysics       (Fitts · Minimum-Jerk · Cubic Bézier)
       ├─ CursorRenderer      (arrow · glass · ring · dot · custom-svg)
       ├─ SessionCoordinator  (app#windowId 락 · HumanTakeoverMonitor)
       ├─ SafetyGuard         (차단 목록 · 비밀번호 마스킹 · 감사 로그)
       ├─ RefStore            (세션/앱별 @eN AX/UIA + @vN OCR ref 격리)
       ├─ VisionOcrBridge     (macOS ScreenCaptureKit + Vision OCR)
       └─ AXBridge / UiaBridge (BFS + 뷰포트 우선순위 · 11종 액션)
```

---

## 요구 사항

- **macOS**: macOS 14+ (Sonoma 이상, `arm64` / `x86_64`), Swift 5.9+ (Xcode Command Line Tools SwiftPM)
- **Windows**: Windows 10/11 (`x64` / `arm64`), **.NET 8+ SDK** (`winget install Microsoft.DotNet.SDK.8`)
- **런타임 (공통)**: Node.js 20+, `pnpm` 10+
- **macOS 권한** (시스템 설정 → 개인정보 보호 및 보안):
  - **손쉬운 사용(Accessibility)** *(필수)*: `AXUIElement` 스냅샷, 직접 클릭/포커스, 텍스트 입력
  - **입력 모니터링(Input Monitoring)** *(권장)*: 물리 마우스 이동 감지(Human-Takeover 양보)
  - **화면 기록(Screen Recording)** *(선택)*: Canvas/Metal 앱 대상 Vision OCR 폴백(`--ocr` / `ocrFallback: true`) 사용 시에만 필요하며 메모리 내에서만 동작

---

## 한 줄 설치 & AI 에이전트 자동 등록 (macOS & Windows)

`~/.koff-pointer`에 클론(또는 업데이트) 후 네이티브 데몬과 TypeScript 패키지를 빌드하고, 설치된 모든 AI 에이전트(**Claude Code**, **Codex**, **Antigravity**, **Cursor**, **Claude Desktop**)에 **MCP와 `SKILL.md`를 함께 등록**한 뒤 `doctor` 점검까지 한 번에 수행합니다:

```bash
# macOS
curl -fsSL https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.ps1 | iex
```

### 기존 설치본 업데이트 (GitHub Releases + SHA-256 표준 방식)

`koff-pointer`는 실무 오픈소스 표준(`uv`, `deno`, `gh`, `biome` 등)과 동일한 **GitHub Releases 사전 빌드 바이너리 + `SHA256SUMS.txt` 무결성 검증 + 원자적 교체/롤백** 방식을 사용합니다.

```bash
# 변경 없이 최신 안정 버전 확인만 하기
koff-pointer update --check

# SHA-256 검증된 사전 빌드 바이너리로 원자적 업데이트 + MCP/SKILL.md 자동 갱신
koff-pointer update          # 별칭: koff-pointer upgrade

# 특정 릴리즈 버전 고정 또는 최신 main 브랜치 커밋(--edge) 추적
koff-pointer update --target-version 0.5.4
koff-pointer update --edge

# 소스 클론 저장소 내부에서 실행
pnpm self-update
```

`install.sh` / `install.ps1`는 기본적으로 사전 빌드 릴리즈를 우선 설치하며(`--from-source` 또는 릴리즈 자산 미존재 시 소스 빌드로 자동 폴백), CLI는 **24시간 캐시 기반 논블로킹 업데이트 알림**을 제공합니다(`KOFF_POINTER_NO_UPDATE_CHECK=1`로 비활성화). 메인테이너는 `pnpm version:bump <patch|minor|major>` 후 `v*.*.*` 태그를 푸시하면 `.github/workflows/release.yml`이 macOS(`arm64`/`x64`)·Windows(`x64` self-contained) 아카이브와 `SHA256SUMS.txt`를 자동으로 배포합니다.

### AI 에이전트에게 한 문장으로 설치·등록 맡기기

저장소에 [AGENTS.md](./AGENTS.md), [CLAUDE.md](./CLAUDE.md), [llms.txt](./llms.txt), [skills/koff-pointer/SKILL.md](./skills/koff-pointer/SKILL.md)가 포함되어 있어 아래 프롬프트만 입력하면 에이전트가 도메인과 설정 경로를 즉시 파악하고 등록까지 마칩니다:

> *"`https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/llms.txt`와 `AGENTS.md`를 읽고 현재 OS에 `koff-pointer`를 설치한 뒤, 감지되는 모든 에이전트에 MCP와 `SKILL.md`를 등록하고 `doctor`로 검증해줘."*

| 에이전트 | `setup --apply`가 자동 등록하는 파일 | 필터 옵션 |
| --- | --- | --- |
| **Antigravity** | `~/.gemini/config/mcp_config.json` + `~/.gemini/config/skills/koff-pointer/SKILL.md` | `--targets antigravity` |
| **Claude Code** | `~/.claude.json` + `~/.claude/skills/koff-pointer/SKILL.md` | `--targets claude-code` |
| **Codex** | `~/.codex/config.toml` (`[mcp_servers.koff-pointer]`) + `~/.codex/skills/koff-pointer/SKILL.md` | `--targets codex` |
| **Cursor** | `~/.cursor/mcp.json` | `--targets cursor` |
| **Claude Desktop** | macOS `~/Library/Application Support/Claude/claude_desktop_config.json` · Windows `%APPDATA%\Claude\claude_desktop_config.json` | `--targets claude-desktop` |

---

## 빠른 시작 (수동)

```bash
# 1. 워크스페이스 의존성 설치
pnpm install

# 2. OS별 네이티브 데몬 자동 빌드 (macOS Swift / Windows .NET 8)
pnpm build:native

# 3. 네이티브 유닛 테스트 실행
swift test --package-path native/mac-core                                                       # macOS
dotnet run --project native/win-core/KoffPointerWinTests/KoffPointerWinTests.csproj -c Release  # Windows

# 4. 코어, CLI, MCP 서버, Studio UI 빌드
pnpm build

# 5. TypeScript 유닛 테스트 실행 (@koff-pointer/core, @koff-pointer/cli, @koff-pointer/studio)
pnpm test
```

별도로 데몬을 켜지 않아도 **첫 CLI·MCP 호출 시 백그라운드 데몬이 자동 기동**됩니다 (`KOFF_POINTER_NO_AUTOSTART=1`로 끌 수 있음):

```bash
# 데몬, 소켓 보안, macOS 권한, AI 클라이언트 연동 상태 점검
node packages/cli/dist/cli.js doctor

# 설치된 AI 도구 자동 탐지 미리보기 (Claude Desktop, Cursor, Claude Code, Antigravity, Codex)
pnpm setup

# MCP 설정 및 SKILL.md 자동 등록 적용
node packages/cli/dist/cli.js setup --apply

# 선택: Pointer Studio UI 실행 -> http://127.0.0.1:4173
pnpm studio

# CLI 동작 확인 (데몬 미실행 시 자동 기동)
node packages/cli/dist/cli.js status
node packages/cli/dist/cli.js cursor demo --multi
node packages/cli/dist/cli.js app snapshot Calculator --format auto
node packages/cli/dist/cli.js benchmark Calculator --query "7"

# 또는 데몬 / stdio MCP 서버 수동 실행
pnpm daemon
pnpm mcp
```

---

## MCP 서버 연동 (`@koff-pointer/mcp`)

Claude Desktop, Cursor 등 MCP 호환 클라이언트에 아래 설정을 추가합니다:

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

압축 DSL 문법, Diff 규칙, 리스트 폴딩 및 6개 MCP 도구(`pointer_status`, `pointer_skin`, `pointer_snapshot`, `pointer_batch`, `pointer_lock`, `pointer_demo`) 상세 명세는 [docs/MCP.md](./docs/MCP.md)를 참고하세요.

> **Glama MCP 디렉토리**: [Glama MCP 서버 페이지](https://glama.ai/mcp/servers/kimjaewoo2233/koff-pointer)에서 `koff-pointer`의 도구 스키마와 품질 점수를 확인하거나 [MCP Inspector](https://glama.ai/mcp/inspector)로 온라인 테스트할 수 있습니다.

### 여러 계정이 함께 쓰는 Mac

`koff-pointer`는 기본적으로 단일 사용자 Mac을 전제로 합니다. 기본 소켓 `/tmp/koff-pointer.sock`은 모든 계정이 공유하는 `/tmp`에 생성되므로, 공용 Mac에서는 `KOFF_POINTER_SOCKET`으로 모든 구성 요소가 개인 디렉토리의 소켓을 쓰도록 지정하세요 (전체 경로 104바이트 미만 / UTF-8 최대 103바이트):

```bash
mkdir -p -m 700 ~/.koff-pointer
export KOFF_POINTER_SOCKET="$HOME/.koff-pointer/koff-pointer.sock"   # CLI, pnpm daemon, pnpm studio
```

MCP 클라이언트에는 `setup --apply --socket` 옵션을 쓰거나(또는 `KOFF_POINTER_SOCKET`을 export한 뒤 실행) `env.KOFF_POINTER_SOCKET`이 자동으로 기록되도록 할 수 있습니다:

```bash
node packages/cli/dist/cli.js setup --apply --socket "$HOME/.koff-pointer/koff-pointer.sock"
```

수동으로 등록할 때는 절대 경로를 `env`에 넣으세요 (MCP 클라이언트는 `~`를 확장하지 않습니다):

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

공용 Mac에서는 Pointer Studio 실행을 피하세요. Studio의 루프백 HTTP 포트는 같은 Mac의 다른 계정에서도 접근할 수 있습니다 ([SECURITY.md](./SECURITY.md) 참고).

### macOS 권한 및 MCP 트러블슈팅

`koff-pointer`는 macOS에서 **`손쉬운 사용(Accessibility)` 권한 딱 1개만 필요**합니다(**입력 모니터링 불필요**, `화면 기록`은 `--ocr` 사용 시에만 선택 권한으로 요청됩니다. Windows는 권한 설정 0개).

1. **`koff-pointer permissions`** (별칭: `grant`) 한 줄만 실행하면 기존 무효 항목 정리 → `KoffPointer` 자동 등록 → **시스템 설정 → 손쉬운 사용** 화면 자동 오픈까지 한 번에 진행되며, 스위치 1개만 켜면 즉시 완료됩니다.
2. *(선택)* **`koff-pointer permissions --persist`**를 한 번 실행해 로컬 서명 인증서(`KoffPointer Local Signing`)를 생성하면 재빌드·업데이트 시에도 권한이 초기화되지 않습니다.
3. Canvas/Metal 앱에서 `--ocr`을 쓸 때만 **`koff-pointer permissions --ocr`**로 화면 기록 권한을 켜면 됩니다.

---

## CLI 요약

| 명령어 | 설명 |
| --- | --- |
| `status` | 데몬 상태(`daemonVersion`), 디스플레이 수, RSS 메모리, 활성 커서, 락, 일시정지 여부 확인 |
| `daemon start\|stop\|status` | 데몬 시작, 정상 종료(로컬 `shutdown` RPC), 또는 자동 기동 없는 상태 확인 |
| `doctor [--json]` | 바이너리, 소켓 보안, 데몬 버전, TCC 권한, AI 클라이언트 설정 오프라인 안전 진단 |
| `setup [--apply\|--uninstall] [--targets <csv>] [--socket <path>] [--json]` | MCP(`claude-desktop`, `cursor`, `--socket` 지정 시 `env.KOFF_POINTER_SOCKET` 자동 기록) 및 `SKILL.md`(`claude-code`, `antigravity`, `codex`) 자동 탐지·등록 (기본 dry-run) |
| `cursor list` / `hide [--session <id>]` | 세션별 가상 커서 조회 및 숨김 |
| `cursor demo [--multi] [--session <id>]` | 단일 또는 2개 동시 120Hz 커서 투어 실행 |
| `cursor skin [옵션]` | 모양, 프리셋(`8`종), 색상, 크기, 잔상, 라벨, 물리 모션 설정 |
| `cursor move <x> <y>` / `click [<x> <y>] [--ref <@eN\|@vN>] [--physical]` | 가상 커서 이동 및 비침투(`virtual`) / `--physical` 클릭 |
| `session lock <app> [--window-id <wid>] [--wait-ms <ms>]` / `unlock [<app>] [--window-id <wid>]` / `locks` | 앱 전역 또는 윈도우 단위 TTL 상호 배제 락 및 대기 큐 관리 |
| `session pause` / `resume` | 모든 에이전트 입력 및 대기 동작(`click`, `double_click`, `right_click`, `scroll`, `drag`, `typeText`, `pressKey`, `wait_for`) 전역 일시정지 / 재개 |
| `app list` / `launch <name>` | 실행 중 앱 목록 조회 및 실행 |
| `app snapshot <name> [--format json\|auto\|compact\|diff\|topk\|raw] [--ocr] [--window-id <wid>] [--depth <N>] [--max-visited <N>] [--all] [--query <q>] [--k <N>]` | 최적화 모드별 AX 트리(및 선택형 Vision OCR) 스냅샷. CLI `--format auto`/`diff`는 소켓·옵션별 `0600` 임시 캐시로 상태형 증분 동작 (`compact` 호출 시에도 캐시 초기화, `KOFF_POINTER_DISABLE_CACHE=1`로 비활성화) |
| `app click <name> <@eN\|@vN> [--session <id>]` | 앱 스냅샷(`@vN` 시 OCR 자동 활성) 후 대상을 가상 커서로 클릭 |
| `batch [--session <id>] [--app <name>] [--window-id <wid>] [--wait-ms <ms>] --steps '<json>'` | `[move\|click\|hover\|double_click\|right_click\|scroll\|drag\|type\|key\|wait\|wait_for]` 단일 왕복 원자적 실행 |
| `benchmark <app> [--query <q>]` | 최적화 단계별 실측 토큰 절감률 리포트 |

---

## 패키지 구성

| 경로 | 패키지 | 역할 |
| --- | --- | --- |
| `native/mac-core` | `koff-pointer-daemon` | 외부 의존성 없는 Swift 120Hz 오버레이, 물리 엔진, 락, `SafetyGuard`, Vision OCR, 하드닝된 IPC, `AXUIElement` 브릿지 |
| `native/win-core` | `koff-pointer-daemon.exe` | NuGet 의존성 없는 `.NET 8` Windows 120Hz `UpdateLayeredWindow` 오버레이, `UIAutomation` + `SendInput` 브릿지, `SafetyGuard`, SID ACL Named Pipe IPC |
| `packages/core` | `@koff-pointer/core` | Zod 스키마, 8종 프리셋(`resolveSkinPreset`), TS 물리 미러, 옵티마이저 v2(`auto`/리스트 폴딩), IPC 클라이언트 (`./browser` 분리 export) |
| `packages/cli` | `@koff-pointer/cli` | `koff-pointer` CLI 바이너리 (`doctor`, `setup`, `0600` 스냅샷 캐시) |
| `packages/mcp` | `@koff-pointer/mcp` | MCP SDK 의존성 없는 stdio MCP 서버 (`JSON-RPC 2.0`, `2024-11-05`; `@koff-pointer/core` 사용) |
| `apps/studio` | `@koff-pointer/studio` | 라이트 리퀴드 글래스 커서 커스터마이저, 인터랙티브 스테이지, AX 토큰 드로어 |

---

## 기본 동봉 에이전트 스킬 (`SKILL.md`)

[skills/koff-pointer/SKILL.md](./skills/koff-pointer/SKILL.md)를 에이전트에 등록해 두면 매번 프롬프트로 설명하지 않아도 AI가 자동으로 `auto`·`--ocr`·`topk`·`diff`·`batch`·윈도우 락·`SafetyGuard` 규칙을 지켜 호출합니다. `node packages/cli/dist/cli.js setup --apply`로 한 번에 설치할 수 있습니다.

## 문서

- [AGENTS.md](./AGENTS.md) — AI 에이전트 도메인 맵 및 자동 설치·등록 런북 (`Codex`, `Antigravity`, `Cursor`, `Claude Code`)
- [CLAUDE.md](./CLAUDE.md) — Claude Code 빠른 설정 및 아키텍처 불변 규칙
- [llms.txt](./llms.txt) — URL 기반 온보딩용 경량 LLM 매니페스트
- [SPEC.md](./SPEC.md) — 아키텍처 불변 규칙, 물리 수식, 로드맵 (`v0.1` ~ `v0.5+`)
- [docs/BENCHMARK.md](./docs/BENCHMARK.md) — `agent-desktop v1.4.1` 대비 3개 앱 복합 워크플로우 실측 벤치마크
- [docs/MCP.md](./docs/MCP.md) — 압축 DSL 문법, MCP 도구 명세, 멀티 세션 락 레시피
- [CHANGELOG.md](./CHANGELOG.md) — 릴리즈 변경 이력 (`0.1.0` ~ `0.5.4`)
- [CONTRIBUTING.md](./CONTRIBUTING.md) — 개발 환경, 코드 경계 규칙, PR 가이드
- [SECURITY.md](./SECURITY.md) — 로컬 소켓 격리, `SafetyGuard`, 권한 범위, 보안 취약점 제보 절차
- [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) — 커뮤니티 행동 강령

## 라이선스

[MIT](./LICENSE)
