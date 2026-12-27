import type {
  AxElement,
  RunningApp,
  SnapshotMode,
  WindowLock,
} from '@koff-pointer/core/browser';
import type { SnapshotOptimization } from '../hooks/useStudioController';
import { AxInspectIcon, RefreshSharpIcon } from './ShapeIcons';

const OPT_MODES: Array<{ id: SnapshotMode; label: string }> = [
  { id: 'auto', label: '자동' },
  { id: 'compact', label: '압축 DSL' },
  { id: 'diff', label: '증분 Diff' },
  { id: 'topk', label: 'Top-K' },
  { id: 'raw', label: '원본' },
];

interface AxDrawerProps {
  activeSession: string;
  apps: RunningApp[];
  selectedApp: string;
  elements: AxElement[];
  loading: boolean;
  optMode: SnapshotMode;
  optQuery: string;
  optResult: SnapshotOptimization | null;
  view: 'elements' | 'dsl';
  locks: WindowLock[];
  onSelectApp: (app: string) => void;
  onSetOptMode: (mode: SnapshotMode) => void;
  onSetOptQuery: (query: string) => void;
  onSetView: (view: 'elements' | 'dsl') => void;
  onRefreshApps: () => void;
  onSnapshot: (overrideMode?: SnapshotMode) => void;
  onToggleLock: () => void;
  onBatchClickSample: () => void;
  onClickElement: (el: AxElement) => void;
  onClose: () => void;
}

export function AxDrawer({
  activeSession,
  apps,
  selectedApp,
  elements,
  loading,
  optMode,
  optQuery,
  optResult,
  view,
  locks,
  onSelectApp,
  onSetOptMode,
  onSetOptQuery,
  onSetView,
  onRefreshApps,
  onSnapshot,
  onToggleLock,
  onBatchClickSample,
  onClickElement,
  onClose,
}: AxDrawerProps) {
  const selectedKey = selectedApp.trim().toLowerCase();
  const matchesSelected = (l: WindowLock) =>
    l.appKey === selectedKey || l.appKey.startsWith(`${selectedKey}#`);
  const activeLock = selectedApp
    ? (locks.find((l) => matchesSelected(l) && l.sessionId === activeSession) ??
      locks.find(matchesSelected))
    : undefined;
  const ownedByMe = activeLock?.sessionId === activeSession;

  return (
    <div className="glass-drawer absolute inset-x-0 bottom-[46px] z-20 flex max-h-[64%] flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#0F172A]/10 px-4">
        <span className="inline-flex items-center gap-2 text-[14px] font-semibold text-[#0F172A]">
          <AxInspectIcon size={14} />
          <span>macOS 앱 AX 요소 테스트</span>
        </span>
        <div className="flex items-center gap-2">
          {selectedApp ? (
            <button
              type="button"
              onClick={onToggleLock}
              className={`control-segment h-8 cursor-pointer border px-2.5 text-[13px] ${
                activeLock
                  ? 'border-[#0F172A]/35 bg-[#0F172A]/8 font-medium text-[#0F172A]'
                  : 'border-[#0F172A]/12 text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {ownedByMe
                ? `잠금 해제 (${activeSession})`
                : activeLock
                  ? `잠김: ${activeLock.sessionId}`
                  : '잠금'}
            </button>
          ) : null}
          {elements.length >= 2 ? (
            <button
              type="button"
              disabled={loading}
              onClick={onBatchClickSample}
              className="glass-btn h-8 cursor-pointer px-2.5 text-[13px] font-medium disabled:opacity-40"
            >
              2개 배치 클릭
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="control-segment cursor-pointer px-2 py-1 text-[13px] font-medium text-[#475569] hover:text-[#0F172A]"
          >
            닫기
          </button>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#0F172A]/10 px-4 py-2.5">
        <select
          aria-label="대상 앱 선택"
          value={selectedApp}
          onChange={(e) => onSelectApp(e.target.value)}
          className="glass-field h-9 min-w-[150px] flex-1 px-2.5 text-[13px]"
        >
          {apps.map((a) => (
            <option key={a.pid} value={a.name}>
              {a.name} (pid {a.pid})
            </option>
          ))}
        </select>

        <div className="flex items-stretch divide-x divide-[#0F172A]/10 border border-[#0F172A]/12">
          {OPT_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onSetOptMode(m.id)}
              className={`control-segment h-9 cursor-pointer px-2.5 text-[13px] ${
                optMode === m.id
                  ? 'bg-[#0F172A] font-medium text-white'
                  : 'bg-white/75 text-[#475569] hover:bg-white hover:text-[#0F172A]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {optMode === 'topk' ? (
          <input
            type="text"
            value={optQuery}
            onChange={(e) => onSetOptQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSnapshot('topk');
            }}
            placeholder="검색 의도 입력"
            className="glass-field h-9 w-36 px-2.5 text-[13px]"
          />
        ) : null}

        <button
          type="button"
          onClick={onRefreshApps}
          className="glass-btn inline-flex h-9 cursor-pointer items-center gap-1.5 px-3 text-[13px] font-medium"
        >
          <RefreshSharpIcon size={13} />
          <span>새로고침</span>
        </button>
        <button
          type="button"
          disabled={loading || !selectedApp}
          onClick={() => onSnapshot()}
          className="btn-primary-ink inline-flex h-9 cursor-pointer items-center px-3.5 text-[13px] font-semibold disabled:opacity-40"
        >
          스냅샷
        </button>
      </div>

      {optResult ? (
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#0F172A]/10 bg-[#E9EEF4]/80 px-4 text-[13px]">
          <span className="tabular truncate text-[#334155]">
            원본 {optResult.rawTokens} tok → {optResult.mode} {optResult.optimizedTokens} tok (-{optResult.savingsPct}%) · {optResult.keptCount}개
            {optResult.prunedCount > 0 ? ` (제거 ${optResult.prunedCount})` : ''}
          </span>
          <div className="flex shrink-0 items-stretch divide-x divide-[#0F172A]/10 border border-[#0F172A]/14">
            <button
              type="button"
              onClick={() => onSetView('elements')}
              className={`control-segment h-7 cursor-pointer px-2.5 text-[13px] ${
                view === 'elements'
                  ? 'bg-[#0F172A] font-medium text-white'
                  : 'bg-white/80 text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              요소
            </button>
            <button
              type="button"
              onClick={() => onSetView('dsl')}
              className={`control-segment h-7 cursor-pointer px-2.5 text-[13px] ${
                view === 'dsl'
                  ? 'bg-[#0F172A] font-medium text-white'
                  : 'bg-white/80 text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              DSL
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex-1 overflow-y-auto bg-white/90">
        {view === 'dsl' && optResult ? (
          <pre className="font-code m-0 whitespace-pre-wrap px-4 py-3 text-[13px] leading-relaxed text-[#0F172A]">
            {optResult.dsl || '(결과 없음)'}
          </pre>
        ) : elements.length > 0 ? (
          <ul className="divide-y divide-[#0F172A]/8">
            {elements.slice(0, 50).map((el) => (
              <li key={el.ref}>
                <button
                  type="button"
                  onClick={() => onClickElement(el)}
                  className="control-segment flex h-9 w-full cursor-pointer items-center gap-3 px-4 text-left text-[13px] hover:bg-[#0F172A]/5"
                >
                  <span className="tabular w-12 shrink-0 font-medium text-[#475569]">
                    {el.ref}
                  </span>
                  <span className="w-24 shrink-0 truncate text-[#64748B]">
                    {el.role}
                  </span>
                  <span className="flex-1 truncate text-[#0F172A]">
                    {el.name || '(이름 없음)'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-6 text-center text-[13px] text-[#64748B]">
            실행 중인 앱을 선택하고 스냅샷을 누르면 토큰 압축 결과와 클릭 가능한 AX 요소가 표시됩니다.
          </p>
        )}
      </div>
    </div>
  );
}
