import type { MotionPreset } from './schema.js';

export interface Point2D {
  x: number;
  y: number;
}

export interface TrajectoryPoint {
  x: number;
  y: number;
  tMs: number;
}

export interface MotionProfile {
  baseMs: number;
  fittsSlopeMs: number;
  minMs: number;
  maxMs: number;
  curveRatio: number;
  overshootPx: number;
  tremorAmp: number;
}

export const MOTION_PROFILES: Record<MotionPreset, MotionProfile> = {
  human: {
    baseMs: 115,
    fittsSlopeMs: 105,
    minMs: 170,
    maxMs: 680,
    curveRatio: 0.16,
    overshootPx: 3.5,
    tremorAmp: 0.38,
  },
  precise: {
    baseMs: 135,
    fittsSlopeMs: 120,
    minMs: 220,
    maxMs: 760,
    curveRatio: 0.08,
    overshootPx: 0,
    tremorAmp: 0.12,
  },
  swift: {
    baseMs: 65,
    fittsSlopeMs: 58,
    minMs: 95,
    maxMs: 320,
    curveRatio: 0.11,
    overshootPx: 1.0,
    tremorAmp: 0.08,
  },
  instant: {
    baseMs: 0,
    fittsSlopeMs: 0,
    minMs: 0,
    maxMs: 0,
    curveRatio: 0,
    overshootPx: 0,
    tremorAmp: 0,
  },
};

export function minimumJerk(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  const u2 = u * u;
  const u3 = u2 * u;
  return u3 * (10 - 15 * u + 6 * u2);
}

export function computeFittsDurationMs(
  distancePx: number,
  targetWidthPx: number,
  preset: MotionPreset,
): number {
  if (preset === 'instant' || distancePx < 1.5) return 0;
  const p = MOTION_PROFILES[preset];
  const effectiveW = Math.max(12, targetWidthPx);
  const raw = p.baseMs + p.fittsSlopeMs * Math.log2(1 + distancePx / effectiveW);
  return Math.max(p.minMs, Math.min(p.maxMs, raw));
}

export function generateHumanPath(
  start: Point2D,
  end: Point2D,
  options: {
    preset?: MotionPreset;
    targetWidth?: number;
    fps?: number;
    curveSign?: 1 | -1;
    phaseRad?: number;
  } = {},
): TrajectoryPoint[] {
  const preset = options.preset ?? 'human';
  if (preset === 'instant') {
    return [{ x: end.x, y: end.y, tMs: 0 }];
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1.5) {
    return [{ x: end.x, y: end.y, tMs: 0 }];
  }

  const p = MOTION_PROFILES[preset];
  const durationMs = computeFittsDurationMs(dist, options.targetWidth ?? 44, preset);
  const fps = options.fps ?? 120;
  const steps = Math.max(8, Math.ceil((durationMs / 1000) * fps));

  const ux = dx / dist;
  const uy = dy / dist;
  const nx = -uy;
  const ny = ux;
  const sign = options.curveSign ?? (Math.random() > 0.5 ? 1 : -1);
  const arcOffset = Math.min(110, dist * p.curveRatio) * sign;

  const c1x = start.x + dx * 0.27 + nx * arcOffset * 0.85;
  const c1y = start.y + dy * 0.27 + ny * arcOffset * 0.85;
  const c2x = start.x + dx * 0.72 + nx * arcOffset * 0.42;
  const c2y = start.y + dy * 0.72 + ny * arcOffset * 0.42;

  const overshootScale =
    dist > 70 && p.overshootPx > 0 ? Math.min(p.overshootPx, dist * 0.025) : 0;
  const phase = options.phaseRad ?? 0;

  const out: TrajectoryPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const linear = i / steps;
    if (i === steps) {
      out.push({ x: end.x, y: end.y, tMs: durationMs });
      continue;
    }

    const t = minimumJerk(linear);
    const u = 1 - t;
    const uu = u * u;
    const uuu = uu * u;
    const tt = t * t;
    const ttt = tt * t;

    let x = uuu * start.x + 3 * uu * t * c1x + 3 * u * tt * c2x + ttt * end.x;
    let y = uuu * start.y + 3 * uu * t * c1y + 3 * u * tt * c2y + ttt * end.y;

    if (overshootScale > 0 && linear > 0.5) {
      const tail = (linear - 0.5) / 0.5;
      const s = Math.sin(tail * Math.PI);
      const bump = s * s * (1 - tail * 0.35) * overshootScale;
      x += ux * bump;
      y += uy * bump;
    }

    if (p.tremorAmp > 0) {
      const s = Math.sin(linear * Math.PI);
      const env = s * s * (1 - linear * 0.55);
      const wave = Math.sin(linear * Math.PI * 2 + phase) * p.tremorAmp * env;
      x += nx * wave;
      y += ny * wave;
    }

    out.push({ x, y, tMs: linear * durationMs });
  }
  return out;
}
