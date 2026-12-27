import type { CursorSkin } from '@koff-pointer/core/browser';
import {
  AxInspectIcon,
  ChevronSharpIcon,
  EyeOffSharpIcon,
  PlusSharpIcon,
} from './ShapeIcons';

interface SessionDockProps {
  sessions: string[];
  activeSession: string;
  skins: Record<string, CursorSkin>;
  newSessionName: string;
  syncRealScreen: boolean;
  axOpen: boolean;
  onSelectSession: (sid: string) => void;
  onNewSessionNameChange: (name: string) => void;
  onAddSession: () => void;
  onHideSession: () => void;
  onToggleSync: (checked: boolean) => void;
  onToggleAxDrawer: () => void;
}

export function SessionDock({
  sessions,
  activeSession,
  skins,
  newSessionName,
  syncRealScreen,
  axOpen,
  onSelectSession,
  onNewSessionNameChange,
  onAddSession,
  onHideSession,
  onToggleSync,
  onToggleAxDrawer,
}: SessionDockProps) {
  return (
    <div className="glass-dock flex min-h-[46px] shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2 lg:h-[46px] lg:flex-nowrap lg:py-0">
      <div className="flex shrink-0 items-center gap-2">
        <div className="flex items-stretch divide-x divide-[#0F172A]/10 border border-[#0F172A]/12">
          {sessions.map((sid) => {
            const active = activeSession === sid;
            const sColor = skins[sid]?.primaryColor ?? '#0F172A';
            return (
              <button
                key={sid}
                type="button"
                onClick={() => onSelectSession(sid)}
                className={`control-segment inline-flex h-8 cursor-pointer items-center gap-2 px-2.5 text-[13px] ${
                  active
                    ? 'border-t-2 border-t-[#0F172A] bg-white font-semibold text-[#0F172A]'
                    : 'bg-white/45 text-[#475569] hover:bg-white/80 hover:text-[#0F172A]'
                }`}
              >
                <span
                  className="h-1.5 w-1.5 shrink-0"
                  style={{ backgroundColor: sColor }}
                  aria-hidden="true"
                />
                <span>{sid}</span>
              </button>
            );
          })}
        </div>

        <div className="hidden items-stretch divide-x divide-[#0F172A]/10 border border-[#0F172A]/12 sm:flex">
          <input
            type="text"
            value={newSessionName}
            onChange={(e) => onNewSessionNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onAddSession();
            }}
            placeholder="새 세션"
            className="h-8 w-20 bg-white/75 px-2 text-[13px] text-[#0F172A] outline-none placeholder:text-[#64748B] focus:bg-white"
          />
          <button
            type="button"
            aria-label="세션 커서 추가"
            onClick={onAddSession}
            className="control-segment inline-flex h-8 w-8 cursor-pointer items-center justify-center bg-white/60 text-[#475569] hover:bg-white hover:text-[#0F172A]"
          >
            <PlusSharpIcon size={14} />
          </button>
        </div>

        <button
          type="button"
          onClick={onHideSession}
          title="현재 세션 커서 숨기기"
          className="glass-btn inline-flex h-8 cursor-pointer items-center gap-1.5 px-2.5 text-[13px] text-[#475569] hover:text-[#0F172A]"
        >
          <EyeOffSharpIcon size={13} />
          <span className="hidden md:inline">숨김</span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <label className="hidden cursor-pointer items-center gap-1.5 text-[13px] text-[#475569] hover:text-[#0F172A] sm:flex">
          <input
            type="checkbox"
            checked={syncRealScreen}
            onChange={(e) => onToggleSync(e.target.checked)}
            className="studio-checkbox"
          />
          <span>실제 화면 반영</span>
        </label>

        <button
          type="button"
          onClick={onToggleAxDrawer}
          className={`control-segment inline-flex h-8 cursor-pointer items-center gap-1.5 border px-2.5 text-[13px] ${
            axOpen
              ? 'border-[#0F172A] bg-[#0F172A] font-medium text-white'
              : 'border-[#0F172A]/14 bg-white/70 text-[#0F172A] hover:bg-white'
          }`}
        >
          <AxInspectIcon size={13} />
          <span>AX 테스트</span>
          <ChevronSharpIcon size={12} open={axOpen} />
        </button>
      </div>
    </div>
  );
}
