import type { DaemonStatus } from '@koff-pointer/core/browser';

interface ToolbarProps {
  connected: boolean;
  status: (DaemonStatus & { connected?: boolean }) | null;
  demoRunning: boolean;
  onRunDemo: (multi: boolean) => void;
}

export function Toolbar({ connected, status, demoRunning, onRunDemo }: ToolbarProps) {
  return (
    <header className="glass-toolbar z-30 flex h-[52px] shrink-0 items-center justify-between gap-3 px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <img
          src="/koff-pointer-icon.png"
          alt="koff-pointer"
          className="h-8 w-8 shrink-0 object-contain mix-blend-multiply brightness-[1.09] contrast-[1.06]"
        />
        <div className="flex items-baseline gap-2 truncate">
          <span className="text-[17px] font-semibold tracking-[-0.03em] text-[#0F172A]">
            koff-pointer
          </span>
          <span className="hidden text-[13px] font-medium text-[#64748B] sm:inline">
            Studio
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        <div className="hidden items-center gap-2 sm:flex">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{
              backgroundColor: connected ? 'var(--ok-dot)' : '#94A3B8',
            }}
            aria-hidden="true"
          />
          <span className="tabular text-[13px] text-[#475569]">
            {connected
              ? `${status?.refreshRateHz}Hz · ${status?.rssMb.toFixed(1)} MB`
              : '데몬 대기 중'}
          </span>
        </div>

        <span className="hidden h-4 w-px bg-[#0F172A]/12 sm:block" aria-hidden="true" />

        <button
          type="button"
          disabled={!connected || demoRunning}
          onClick={() => onRunDemo(true)}
          className="glass-btn hidden h-9 cursor-pointer items-center px-3 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-40 sm:inline-flex"
        >
          2개 동시 데모
        </button>

        <button
          type="button"
          disabled={!connected || demoRunning}
          onClick={() => onRunDemo(false)}
          className="btn-primary-ink inline-flex h-9 cursor-pointer items-center px-3.5 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-40"
        >
          내 화면 테스트
        </button>
      </div>
    </header>
  );
}
