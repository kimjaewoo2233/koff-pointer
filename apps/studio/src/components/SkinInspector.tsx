import {
  SKIN_PRESETS,
  SPARK_STAR_SVG_PATH,
  type CursorShape,
  type CursorSkin,
  type MotionPreset,
  type SkinPresetKey,
} from '@koff-pointer/core/browser';
import { CursorShapeIcon } from './ShapeIcons';

const SHAPE_OPTIONS: Array<{ id: CursorShape; label: string }> = [
  { id: 'arrow', label: '화살표' },
  { id: 'glass', label: '글래스' },
  { id: 'ring', label: '링' },
  { id: 'dot', label: '도트' },
  { id: 'custom-svg', label: 'SVG' },
];

const MOTION_OPTIONS: Array<{ id: MotionPreset; label: string; desc: string }> = [
  { id: 'human', label: '사람 손', desc: '자연스러운 곡선과 미세 감속 (Fitts, Minimum-Jerk)' },
  { id: 'precise', label: '정밀', desc: '오버슈트 없이 목표 지점에 정확히 수렴' },
  { id: 'swift', label: '고속', desc: '짧은 반응 시간의 민첩한 궤적' },
  { id: 'instant', label: '즉시', desc: '애니메이션 없이 즉시 위치 이동' },
];

const PRESET_KEYS = Object.keys(SKIN_PRESETS) as SkinPresetKey[];

interface SkinInspectorProps {
  activeSession: string;
  activeSkin: CursorSkin;
  connected: boolean;
  onUpdateSkin: (patch: Partial<CursorSkin>) => void;
  onApplyPreset: (key: SkinPresetKey) => void;
  onApplyNow: () => void;
}

export function SkinInspector({
  activeSession,
  activeSkin,
  connected,
  onUpdateSkin,
  onApplyPreset,
  onApplyNow,
}: SkinInspectorProps) {
  const activeMotion =
    MOTION_OPTIONS.find((m) => m.id === activeSkin.preset) ?? MOTION_OPTIONS[0]!;

  const sliderBackground = (pct: number) =>
    `linear-gradient(90deg, #0F172A ${pct}%, rgba(15, 23, 42, 0.16) ${pct}%)`;

  const sizePct = Math.round(((activeSkin.size - 16) / (48 - 16)) * 100);
  const trailPct = Math.round((activeSkin.trailLength / 24) * 100);
  const glowPct = Math.round(activeSkin.glowIntensity * 100);

  return (
    <aside className="glass-rail flex w-full shrink-0 flex-col border-t border-[#0F172A]/10 lg:w-[368px] lg:border-l lg:border-t-0">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[#0F172A]/10 px-4">
        <h1 className="text-[14px] font-semibold tracking-[-0.01em] text-[#0F172A]">
          커서 스킨
        </h1>
        <span className="tabular text-[13px] text-[#64748B]">{activeSession}</span>
      </div>

      <div className="flex-1 divide-y divide-[#0F172A]/10 overflow-y-auto">
        <section className="px-4 py-3">
          <h2 className="mb-2 text-[13px] font-semibold text-[#475569]">프리셋</h2>
          <div className="grid grid-cols-2 gap-px border border-[#0F172A]/10 bg-[#0F172A]/10">
            {PRESET_KEYS.map((key) => {
              const p = SKIN_PRESETS[key];
              const isMatch =
                activeSkin.shape === p.skin.shape &&
                activeSkin.primaryColor.toLowerCase() === p.skin.primaryColor.toLowerCase();
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onApplyPreset(key)}
                  className={`control-segment flex h-10 cursor-pointer items-center gap-2 px-2.5 text-left text-[13px] ${
                    isMatch
                      ? 'bg-white font-semibold text-[#0F172A] shadow-[inset_2px_0_0_#0F172A]'
                      : 'bg-white/55 text-[#475569] hover:bg-white/85 hover:text-[#0F172A]'
                  }`}
                >
                  <CursorShapeIcon
                    shape={p.skin.shape}
                    primaryColor={p.skin.primaryColor}
                    secondaryColor={p.skin.secondaryColor}
                    size={15}
                    className="shrink-0"
                  />
                  <span className="truncate">{p.name}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="px-4 py-3">
          <h2 className="mb-2 text-[13px] font-semibold text-[#475569]">모양</h2>
          <div className="grid grid-cols-5 divide-x divide-[#0F172A]/10 border border-[#0F172A]/12">
            {SHAPE_OPTIONS.map((opt) => {
              const active = activeSkin.shape === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onUpdateSkin({
                      shape: opt.id,
                      ...(opt.id === 'custom-svg' && !activeSkin.svgPath
                        ? { svgPath: SPARK_STAR_SVG_PATH }
                        : {}),
                    })
                  }
                  className={`control-segment flex h-11 cursor-pointer flex-col items-center justify-center gap-0.5 text-[13px] ${
                    active
                      ? 'bg-[#0F172A] font-medium text-white'
                      : 'bg-white/60 text-[#475569] hover:bg-white hover:text-[#0F172A]'
                  }`}
                >
                  <CursorShapeIcon shape={opt.id} size={13} />
                  <span className="leading-none">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {activeSkin.shape === 'custom-svg' ? (
            <textarea
              rows={2}
              value={activeSkin.svgPath ?? SPARK_STAR_SVG_PATH}
              onChange={(e) => onUpdateSkin({ svgPath: e.target.value })}
              placeholder="28x28 SVG path (M/L/C/Q/Z)"
              className="font-code glass-field mt-2 w-full px-2.5 py-1.5 text-[13px]"
            />
          ) : null}
        </section>

        <section className="px-4 py-3">
          <h2 className="mb-2 text-[13px] font-semibold text-[#475569]">움직임</h2>
          <div className="grid grid-cols-4 divide-x divide-[#0F172A]/10 border border-[#0F172A]/12">
            {MOTION_OPTIONS.map((opt) => {
              const active = activeSkin.preset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSkin({ preset: opt.id })}
                  className={`control-segment h-9 cursor-pointer text-[13px] ${
                    active
                      ? 'bg-[#0F172A] font-medium text-white'
                      : 'bg-white/60 text-[#475569] hover:bg-white hover:text-[#0F172A]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[13px] leading-snug text-[#64748B]">
            {activeMotion.desc}
          </p>
        </section>

        <section className="space-y-3 px-4 py-3">
          <h2 className="text-[13px] font-semibold text-[#475569]">스타일</h2>

          <div className="grid grid-cols-2 divide-x divide-[#0F172A]/10 border border-[#0F172A]/12">
            <label className="flex h-9 cursor-pointer items-center gap-2 bg-white/65 px-2.5">
              <span className="text-[13px] text-[#64748B]">메인</span>
              <input
                type="color"
                value={activeSkin.primaryColor}
                onChange={(e) => onUpdateSkin({ primaryColor: e.target.value })}
                className="glass-color-swatch h-4 w-4 shrink-0"
              />
              <span className="tabular ml-auto text-[13px] font-medium text-[#0F172A]">
                {activeSkin.primaryColor.toUpperCase()}
              </span>
            </label>

            <label className="flex h-9 cursor-pointer items-center gap-2 bg-white/65 px-2.5">
              <span className="text-[13px] text-[#64748B]">보조</span>
              <input
                type="color"
                value={activeSkin.secondaryColor}
                onChange={(e) => onUpdateSkin({ secondaryColor: e.target.value })}
                className="glass-color-swatch h-4 w-4 shrink-0"
              />
              <span className="tabular ml-auto text-[13px] font-medium text-[#0F172A]">
                {activeSkin.secondaryColor.toUpperCase()}
              </span>
            </label>
          </div>

          <div className="space-y-2.5">
            <label className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-[13px] text-[#475569]">크기</span>
              <input
                type="range"
                min={16}
                max={48}
                step={1}
                value={activeSkin.size}
                onChange={(e) => onUpdateSkin({ size: Number(e.target.value) })}
                className="studio-slider flex-1"
                style={{ background: sliderBackground(sizePct) }}
              />
              <span className="tabular w-11 shrink-0 text-right text-[13px] font-medium text-[#0F172A]">
                {activeSkin.size}px
              </span>
            </label>

            <label className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-[13px] text-[#475569]">꼬리 잔상</span>
              <input
                type="range"
                min={0}
                max={24}
                step={1}
                value={activeSkin.trailLength}
                onChange={(e) => onUpdateSkin({ trailLength: Number(e.target.value) })}
                className="studio-slider flex-1"
                style={{ background: sliderBackground(trailPct) }}
              />
              <span className="tabular w-11 shrink-0 text-right text-[13px] font-medium text-[#0F172A]">
                {activeSkin.trailLength}
              </span>
            </label>

            <label className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-[13px] text-[#475569]">글로우</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={glowPct}
                onChange={(e) => onUpdateSkin({ glowIntensity: Number(e.target.value) / 100 })}
                className="studio-slider flex-1"
                style={{ background: sliderBackground(glowPct) }}
              />
              <span className="tabular w-11 shrink-0 text-right text-[13px] font-medium text-[#0F172A]">
                {glowPct}%
              </span>
            </label>
          </div>

          <div className="flex divide-x divide-[#0F172A]/10 border border-[#0F172A]/12">
            <input
              type="text"
              value={activeSkin.label}
              maxLength={40}
              onChange={(e) => onUpdateSkin({ label: e.target.value })}
              placeholder="커서 라벨"
              className="h-9 flex-1 bg-white/75 px-2.5 text-[13px] text-[#0F172A] outline-none placeholder:text-[#64748B] focus:bg-white"
            />
            <label className="control-segment flex h-9 shrink-0 cursor-pointer items-center gap-1.5 bg-white/60 px-3 text-[13px] text-[#475569] hover:bg-white hover:text-[#0F172A]">
              <input
                type="checkbox"
                checked={activeSkin.showLabel}
                onChange={(e) => onUpdateSkin({ showLabel: e.target.checked })}
                className="studio-checkbox"
              />
              <span>표시</span>
            </label>
          </div>
        </section>
      </div>

      <div className="shrink-0 border-t border-[#0F172A]/10 p-3">
        <button
          type="button"
          disabled={!connected}
          onClick={onApplyNow}
          className="glass-btn h-10 w-full cursor-pointer text-[13px] font-semibold text-[#0F172A] disabled:cursor-not-allowed disabled:opacity-40"
        >
          실제 macOS 화면에 스킨 적용
        </button>
      </div>
    </aside>
  );
}
