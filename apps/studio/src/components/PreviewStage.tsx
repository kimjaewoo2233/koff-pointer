import { useEffect, useRef } from 'react';
import {
  generateHumanPath,
  SPARK_STAR_SVG_PATH,
  type CursorSkin,
  type TrajectoryPoint,
} from '@koff-pointer/core/browser';

interface PreviewStageProps {
  skin: CursorSkin;
  sessionId: string;
  onTargetClick?: (normX: number, normY: number) => void;
}

interface Ripple {
  x: number;
  y: number;
  startedAt: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface MockLayout {
  card: Rect;
  headerH: number;
  input: Rect;
  button: Rect;
  toggle: Rect;
}

const ARROW_PATH =
  'M 1 1 L 1 22 L 6.6 17 L 10.8 25 L 14.2 23.2 L 10 15.2 L 17.4 14.8 Z';

function computeMockLayout(w: number, h: number): MockLayout {
  const cw = Math.min(440, Math.max(296, w - 48));
  const ch = 218;
  const cx = Math.round((w - cw) / 2);
  const cy = Math.round((h - ch) / 2 - 6);
  const headerH = 38;
  const padX = 24;
  const innerW = cw - padX * 2;
  const inputY = cy + headerH + 36;
  const inputH = 40;
  const rowY = inputY + inputH + 22;
  const rowH = 38;
  const gap = 12;
  const btnW = Math.round((innerW - gap) * 0.44);
  const togW = innerW - gap - btnW;

  return {
    card: { x: cx, y: cy, w: cw, h: ch },
    headerH,
    input: { x: cx + padX, y: inputY, w: innerW, h: inputH },
    button: { x: cx + padX, y: rowY, w: btnW, h: rowH },
    toggle: { x: cx + padX + btnW + gap, y: rowY, w: togW, h: rowH },
  };
}

function inside(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

function drawCursorShape(
  ctx: CanvasRenderingContext2D,
  skin: CursorSkin,
  x: number,
  y: number,
  scale: number,
) {
  const s = (skin.size / 26) * scale;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.shadowColor = 'rgba(15, 23, 42, 0.24)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 4;

  if (skin.shape === 'arrow' || skin.shape === 'glass') {
    const p = new Path2D(ARROW_PATH);
    const grad = ctx.createLinearGradient(0, 0, 18, 25);
    if (skin.shape === 'glass') {
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      grad.addColorStop(0.45, `${skin.primaryColor}88`);
      grad.addColorStop(1, `${skin.secondaryColor}d6`);
    } else {
      grad.addColorStop(0, skin.primaryColor);
      grad.addColorStop(1, skin.secondaryColor);
    }
    ctx.fillStyle = grad;
    ctx.fill(p);
    ctx.strokeStyle = skin.shape === 'glass' ? 'rgba(15, 23, 42, 0.42)' : 'rgba(15, 23, 42, 0.28)';
    ctx.lineWidth = skin.shape === 'glass' ? 1.5 : 1.35;
    ctx.lineJoin = 'miter';
    ctx.stroke(p);
    if (skin.shape === 'glass') {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(2.4, 3.8);
      ctx.lineTo(2.4, 18.2);
      ctx.stroke();
    }
  } else if (skin.shape === 'ring') {
    ctx.beginPath();
    ctx.arc(0, 0, 11, 0, Math.PI * 2);
    ctx.fillStyle = `${skin.primaryColor}26`;
    ctx.fill();
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.stroke();
    ctx.lineWidth = 1.9;
    ctx.strokeStyle = skin.primaryColor;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = skin.secondaryColor;
    ctx.fill();
  } else if (skin.shape === 'dot') {
    const grad = ctx.createRadialGradient(-2, -2, 0, 0, 0, 8);
    grad.addColorStop(0, skin.secondaryColor);
    grad.addColorStop(1, skin.primaryColor);
    ctx.beginPath();
    ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.stroke();
  } else {
    ctx.translate(-14, -14);
    try {
      const p = new Path2D(skin.svgPath?.trim() || SPARK_STAR_SVG_PATH);
      const grad = ctx.createLinearGradient(0, 0, 28, 28);
      grad.addColorStop(0, skin.primaryColor);
      grad.addColorStop(1, skin.secondaryColor);
      ctx.fillStyle = grad;
      ctx.fill(p);
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'miter';
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.32)';
      ctx.stroke(p);
    } catch {
      const p = new Path2D(SPARK_STAR_SVG_PATH);
      ctx.fillStyle = skin.primaryColor;
      ctx.fill(p);
    }
  }
  ctx.restore();
}

export function PreviewStage({ skin, sessionId, onTargetClick }: PreviewStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const skinRef = useRef<CursorSkin>(skin);
  skinRef.current = skin;

  const sizeRef = useRef<{ w: number; h: number; dpr: number }>({
    w: 840,
    h: 580,
    dpr: 1,
  });

  const stateRef = useRef<{
    initialized: boolean;
    x: number;
    y: number;
    scale: number;
    path: TrajectoryPoint[];
    moveStart: number;
    trail: Array<{ x: number; y: number }>;
    ripples: Ripple[];
    clickUntil: number;
    pendingTarget: { x: number; y: number } | null;
    inputFocused: boolean;
    buttonFlashUntil: number;
    autoSync: boolean;
    clickCount: number;
  }>({
    initialized: false,
    x: 240,
    y: 180,
    scale: 1,
    path: [],
    moveStart: 0,
    trail: [],
    ripples: [],
    clickUntil: 0,
    pendingTarget: null,
    inputFocused: false,
    buttonFlashUntil: 0,
    autoSync: true,
    clickCount: 0,
  });

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { w, h, dpr };
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);

      if (!stateRef.current.initialized) {
        const layout = computeMockLayout(w, h);
        stateRef.current.x = layout.card.x + 88;
        stateRef.current.y = layout.input.y + 18;
        stateRef.current.initialized = true;
      }
    };

    updateSize();
    let resizeRaf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(updateSize);
    });
    ro.observe(container);

    let raf = 0;

    const render = (now: number) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { w, h, dpr } = sizeRef.current;
      const st = stateRef.current;
      const s = skinRef.current;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Update trajectory
      if (st.path.length > 0) {
        const elapsed = now - st.moveStart;
        let pt = st.path[st.path.length - 1]!;
        let done = true;
        if (!reducedMotion) {
          for (const sample of st.path) {
            if (sample.tMs >= elapsed) {
              pt = sample;
              done = false;
              break;
            }
          }
        }
        st.x = pt.x;
        st.y = pt.y;
        if (!reducedMotion && s.trailLength > 0) {
          st.trail.push({ x: pt.x, y: pt.y });
          if (st.trail.length > s.trailLength) {
            st.trail.splice(0, st.trail.length - s.trailLength);
          }
        } else {
          st.trail = [];
        }
        if (done) {
          st.path = [];
          st.clickUntil = now + 110;
          st.scale = reducedMotion ? 1 : 0.84;
          if (!reducedMotion) {
            st.ripples.push({ x: pt.x, y: pt.y, startedAt: now });
          }

          const layout = computeMockLayout(w, h);
          const hit = st.pendingTarget ?? { x: pt.x, y: pt.y };
          st.pendingTarget = null;
          st.inputFocused = inside(layout.input, hit.x, hit.y);
          if (inside(layout.button, hit.x, hit.y)) {
            st.buttonFlashUntil = now + 240;
            st.clickCount += 1;
          }
          if (inside(layout.toggle, hit.x, hit.y)) {
            st.autoSync = !st.autoSync;
          }
        }
      } else if (st.trail.length > 0) {
        st.trail.shift();
      }

      if (now >= st.clickUntil) {
        st.scale += (1 - st.scale) * 0.25;
      }

      st.ripples = st.ripples.filter((r) => now - r.startedAt < 450);

      // Sunlit cool architectural silver-mist stage
      ctx.fillStyle = '#EEF2F7';
      ctx.fillRect(0, 0, w, h);

      const topLight = ctx.createRadialGradient(
        w * 0.16,
        h * 0.08,
        0,
        w * 0.16,
        h * 0.08,
        Math.max(w, h) * 0.72,
      );
      topLight.addColorStop(0, 'rgba(255, 255, 255, 0.84)');
      topLight.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = topLight;
      ctx.fillRect(0, 0, w, h);

      const bottomWash = ctx.createRadialGradient(
        w * 0.86,
        h * 0.92,
        0,
        w * 0.86,
        h * 0.92,
        Math.max(w, h) * 0.56,
      );
      bottomWash.addColorStop(0, 'rgba(203, 213, 225, 0.55)');
      bottomWash.addColorStop(1, 'rgba(203, 213, 225, 0)');
      ctx.fillStyle = bottomWash;
      ctx.fillRect(0, 0, w, h);

      // Crisp 32px architectural hairline grid
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let gx = 32; gx < w; gx += 32) {
        ctx.moveTo(gx + 0.5, 0);
        ctx.lineTo(gx + 0.5, h);
      }
      for (let gy = 32; gy < h; gy += 32) {
        ctx.moveTo(0, gy + 0.5);
        ctx.lineTo(w, gy + 0.5);
      }
      ctx.stroke();

      // Interactive frosted Liquid Glass macOS sandbox window
      const layout = computeMockLayout(w, h);
      const { card, headerH, input, button, toggle } = layout;

      ctx.save();
      ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 10;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fillRect(card.x, card.y, card.w, card.h);
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.13)';
      ctx.lineWidth = 1;
      ctx.strokeRect(card.x + 0.5, card.y + 0.5, card.w - 1, card.h - 1);

      // Top optical specular highlight
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(card.x + 1, card.y + 1, card.w - 2, 1);

      // Header strip
      ctx.fillStyle = 'rgba(248, 250, 252, 0.65)';
      ctx.fillRect(card.x + 1, card.y + 1, card.w - 2, headerH - 1);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.09)';
      ctx.beginPath();
      ctx.moveTo(card.x, card.y + headerH + 0.5);
      ctx.lineTo(card.x + card.w, card.y + headerH + 0.5);
      ctx.stroke();

      ctx.font = '500 13px "Plus Jakarta Sans", "Pretendard Variable", "Pretendard", -apple-system, sans-serif';
      ctx.fillStyle = '#475569';
      ctx.textBaseline = 'middle';
      ctx.fillText('koff-pointer sandbox', card.x + 16, card.y + headerH / 2 + 0.5);

      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
        ctx.fillRect(card.x + card.w - 20 - i * 11, card.y + headerH / 2 - 2.5, 5, 5);
      }

      // Field caption
      ctx.font = '500 13px "Plus Jakarta Sans", "Pretendard Variable", "Pretendard", -apple-system, sans-serif';
      ctx.fillStyle = '#64748B';
      ctx.fillText('명령 입력', input.x, input.y - 12);

      // Mock Target 1: Input box
      ctx.fillStyle = st.inputFocused ? '#FFFFFF' : 'rgba(248, 250, 252, 0.85)';
      ctx.fillRect(input.x, input.y, input.w, input.h);
      ctx.strokeStyle = st.inputFocused ? 'rgba(15, 23, 42, 0.45)' : 'rgba(15, 23, 42, 0.14)';
      ctx.strokeRect(input.x + 0.5, input.y + 0.5, input.w - 1, input.h - 1);

      ctx.font = '400 13.5px "Plus Jakarta Sans", "Pretendard Variable", "Pretendard", -apple-system, sans-serif';
      ctx.fillStyle = st.inputFocused ? '#0F172A' : '#64748B';
      ctx.fillText('검색 또는 명령 입력...', input.x + 12, input.y + input.h / 2 + 0.5);

      if (st.inputFocused && Math.floor(now / 520) % 2 === 0) {
        const textW = ctx.measureText('검색 또는 명령 입력...').width;
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(input.x + 16 + textW, input.y + 11, 1.5, input.h - 22);
      }

      // Mock Target 2: Action button (carbon ink)
      const flashing = now < st.buttonFlashUntil;
      const btnOffset = flashing ? 1 : 0;
      ctx.fillStyle = flashing ? '#1E293B' : '#0F172A';
      ctx.fillRect(button.x, button.y + btnOffset, button.w, button.h);
      ctx.font = '600 13px "Plus Jakarta Sans", "Pretendard Variable", "Pretendard", -apple-system, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      const btnLabel = st.clickCount > 0 ? `실행 확인 (${st.clickCount})` : '실행 확인';
      ctx.fillText(btnLabel, button.x + button.w / 2, button.y + btnOffset + button.h / 2 + 0.5);
      ctx.textAlign = 'left';

      // Mock Target 3: Auto-sync toggle strip
      ctx.fillStyle = st.autoSync ? 'rgba(15, 23, 42, 0.055)' : 'rgba(15, 23, 42, 0.02)';
      ctx.fillRect(toggle.x, toggle.y, toggle.w, toggle.h);
      ctx.strokeStyle = st.autoSync ? 'rgba(15, 23, 42, 0.22)' : 'rgba(15, 23, 42, 0.1)';
      ctx.strokeRect(toggle.x + 0.5, toggle.y + 0.5, toggle.w - 1, toggle.h - 1);

      ctx.font = '500 13px "Plus Jakarta Sans", "Pretendard Variable", "Pretendard", -apple-system, sans-serif';
      ctx.fillStyle = st.autoSync ? '#0F172A' : '#64748B';
      ctx.fillText('자동 동기화', toggle.x + 12, toggle.y + toggle.h / 2 + 0.5);

      const swW = 28;
      const swH = 14;
      const swX = toggle.x + toggle.w - swW - 10;
      const swY = toggle.y + Math.round((toggle.h - swH) / 2);
      ctx.fillStyle = st.autoSync ? '#0F172A' : 'rgba(15, 23, 42, 0.18)';
      ctx.fillRect(swX, swY, swW, swH);
      ctx.fillStyle = '#FFFFFF';
      const knobX = st.autoSync ? swX + swW - 12 : swX + 2;
      ctx.fillRect(knobX, swY + 2, 10, 10);

      ctx.restore();

      // Click ripples
      for (const r of st.ripples) {
        const p = Math.min(1, (now - r.startedAt) / 450);
        const eased = 1 - Math.pow(1 - p, 3);
        const radius = (8 + eased * 30) * (s.size / 26);
        const alpha = (1 - p) * 0.72;
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = `${s.primaryColor}${Math.round(alpha * 34)
          .toString(16)
          .padStart(2, '0')}`;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = `${s.primaryColor}${Math.round(alpha * 235)
          .toString(16)
          .padStart(2, '0')}`;
        ctx.stroke();
      }

      // Velocity trail
      if (s.trailLength > 0 && st.trail.length >= 2) {
        for (let i = 1; i < st.trail.length; i++) {
          const frac = i / st.trail.length;
          const a = st.trail[i - 1]!;
          const b = st.trail[i]!;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineCap = 'butt';
          ctx.lineWidth = Math.max(1.2, frac * 5 * (s.size / 26));
          ctx.strokeStyle = `${s.primaryColor}${Math.round(frac * 115)
            .toString(16)
            .padStart(2, '0')}`;
          ctx.stroke();
        }
      }

      // Subtle localized optical aura
      if (s.glowIntensity > 0.02) {
        const r = 28 * (s.size / 26);
        const grad = ctx.createRadialGradient(st.x + 6, st.y + 8, 0, st.x + 6, st.y + 8, r);
        grad.addColorStop(
          0,
          `${s.primaryColor}${Math.round(s.glowIntensity * 65)
            .toString(16)
            .padStart(2, '0')}`,
        );
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(st.x + 6, st.y + 8, r, 0, Math.PI * 2);
        ctx.fill();
      }

      drawCursorShape(ctx, s, st.x, st.y, st.scale);

      // Sharp frosted light-glass cursor label badge
      if (s.showLabel && s.label.trim()) {
        const label = s.label.trim();
        ctx.font = '500 13px "Plus Jakarta Sans", "Pretendard Variable", "Pretendard", -apple-system, sans-serif';
        const tw = ctx.measureText(label).width;
        const px = st.x + 18 * (s.size / 26);
        const py = st.y + 18 * (s.size / 26);
        const pw = tw + 24;
        const ph = 24;

        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
        ctx.shadowBlur = 8;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fillRect(px, py, pw, ph);
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(px + 1, py + 1, pw - 2, 1);

        ctx.fillStyle = s.primaryColor;
        ctx.fillRect(px + 7, py + ph / 2 - 2.5, 5, 5);

        ctx.fillStyle = '#0F172A';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px + 16, py + ph / 2 + 0.5);
        ctx.restore();
      }

      raf = requestAnimationFrame(render);
    };

    raf = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(resizeRaf);
      ro.disconnect();
    };
  }, []);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const st = stateRef.current;
    st.pendingTarget = { x, y };
    st.path = generateHumanPath(
      { x: st.x, y: st.y },
      { x, y },
      { preset: skinRef.current.preset, targetWidth: 44, fps: 120 },
    );
    st.moveStart = performance.now();
    onTargetClick?.(x / rect.width, y / rect.height);
  };

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#EEF2F7]">
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        className="block h-full w-full cursor-crosshair"
        aria-label={`${sessionId} 커서 물리 테스트 스테이지`}
      />
      <p className="pointer-events-none absolute bottom-3 left-4 text-[13px] text-[#64748B]">
        캔버스나 컨트롤을 클릭해 120Hz 이동 궤적을 확인하세요
      </p>
    </div>
  );
}
