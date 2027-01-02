import { z } from 'zod';

export const DEFAULT_SOCKET_PATH = '/tmp/koff-pointer.sock';

export const MotionPresetSchema = z.enum(['human', 'precise', 'swift', 'instant']);
export type MotionPreset = z.infer<typeof MotionPresetSchema>;

export const CursorShapeSchema = z.enum([
  'arrow',
  'glass',
  'ring',
  'dot',
  'custom-svg',
]);
export type CursorShape = z.infer<typeof CursorShapeSchema>;

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);

export const CursorSkinSchema = z.object({
  shape: CursorShapeSchema.default('arrow'),
  primaryColor: HexColorSchema.default('#7C3AED'),
  secondaryColor: HexColorSchema.default('#A855F7'),
  strokeColor: HexColorSchema.default('#FFFFFF'),
  rippleColor: HexColorSchema.default('#C4B5FD'),
  size: z.number().min(16).max(48).default(26),
  trailLength: z.number().int().min(0).max(24).default(14),
  glowIntensity: z.number().min(0).max(1).default(0.42),
  label: z.string().max(40).default('koff-pointer'),
  showLabel: z.boolean().default(true),
  svgPath: z.string().max(600).optional(),
  preset: MotionPresetSchema.default('human'),
});

export type CursorSkin = z.infer<typeof CursorSkinSchema>;

export const SPARK_STAR_SVG_PATH =
  'M 14 1 C 15.2 8.2 19.8 12.8 27 14 C 19.8 15.2 15.2 19.8 14 27 C 12.8 19.8 8.2 15.2 1 14 C 8.2 12.8 12.8 8.2 14 1 Z';

export const SKIN_PRESETS = {
  amethyst: {
    name: 'Amethyst',
    description: '시그니처 보라 그라데이션 화살표',
    skin: CursorSkinSchema.parse({
      shape: 'arrow',
      primaryColor: '#7C3AED',
      secondaryColor: '#A855F7',
      strokeColor: '#FFFFFF',
      rippleColor: '#C4B5FD',
      size: 26,
      trailLength: 14,
      glowIntensity: 0.42,
      label: 'koff-pointer',
      showLabel: true,
      preset: 'human',
    }),
  },
  'liquid-glass': {
    name: 'Liquid Glass',
    description: '투명 크리스탈 광택 포인터',
    skin: CursorSkinSchema.parse({
      shape: 'glass',
      primaryColor: '#6366F1',
      secondaryColor: '#38BDF8',
      strokeColor: '#FFFFFF',
      rippleColor: '#BAE6FD',
      size: 28,
      trailLength: 16,
      glowIntensity: 0.52,
      label: 'glass',
      showLabel: true,
      preset: 'human',
    }),
  },
  'mint-coder': {
    name: 'Mint Coder',
    description: '코드 에이전트용 에메랄드 틴트',
    skin: CursorSkinSchema.parse({
      shape: 'arrow',
      primaryColor: '#10B981',
      secondaryColor: '#06B6D4',
      strokeColor: '#FFFFFF',
      rippleColor: '#6EE7B7',
      size: 25,
      trailLength: 12,
      glowIntensity: 0.4,
      label: 'coder',
      showLabel: true,
      preset: 'swift',
    }),
  },
  emerald: {
    name: 'Emerald',
    description: '선명한 에메랄드 글래스 포인터',
    skin: CursorSkinSchema.parse({
      shape: 'glass',
      primaryColor: '#059669',
      secondaryColor: '#34D399',
      strokeColor: '#FFFFFF',
      rippleColor: '#A7F3D0',
      size: 27,
      trailLength: 15,
      glowIntensity: 0.46,
      label: 'emerald',
      showLabel: true,
      preset: 'human',
    }),
  },
  obsidian: {
    name: 'Obsidian',
    description: '고대비 슬레이트 건축용 포인터',
    skin: CursorSkinSchema.parse({
      shape: 'arrow',
      primaryColor: '#0F172A',
      secondaryColor: '#475569',
      strokeColor: '#F8FAFC',
      rippleColor: '#94A3B8',
      size: 26,
      trailLength: 10,
      glowIntensity: 0.3,
      label: 'obsidian',
      showLabel: true,
      preset: 'precise',
    }),
  },
  'solar-ring': {
    name: 'Solar Ring',
    description: '타깃 집중형 코랄 포커스 링',
    skin: CursorSkinSchema.parse({
      shape: 'ring',
      primaryColor: '#F97316',
      secondaryColor: '#FB7185',
      strokeColor: '#FFFFFF',
      rippleColor: '#FDBA74',
      size: 26,
      trailLength: 10,
      glowIntensity: 0.48,
      label: 'focus',
      showLabel: true,
      preset: 'precise',
    }),
  },
  'cyber-dot': {
    name: 'Cyber Dot',
    description: '미니멀 시안 레이저 도트',
    skin: CursorSkinSchema.parse({
      shape: 'dot',
      primaryColor: '#0EA5E9',
      secondaryColor: '#67E8F9',
      strokeColor: '#FFFFFF',
      rippleColor: '#7DD3FC',
      size: 24,
      trailLength: 20,
      glowIntensity: 0.65,
      label: 'research',
      showLabel: true,
      preset: 'swift',
    }),
  },
  'spark-star': {
    name: 'Spark Star',
    description: '커스텀 SVG 4각 스파클 포인터',
    skin: CursorSkinSchema.parse({
      shape: 'custom-svg',
      primaryColor: '#EC4899',
      secondaryColor: '#8B5CF6',
      strokeColor: '#FFFFFF',
      rippleColor: '#F9A8D4',
      size: 28,
      trailLength: 16,
      glowIntensity: 0.6,
      label: 'spark',
      showLabel: true,
      svgPath: SPARK_STAR_SVG_PATH,
      preset: 'human',
    }),
  },
} as const;

export type SkinPresetKey = keyof typeof SKIN_PRESETS;

export function resolveSkinPreset(name?: string): (typeof SKIN_PRESETS)[SkinPresetKey] {
  if (name === undefined) {
    return SKIN_PRESETS.amethyst;
  }
  const key = name.trim();
  if (key in SKIN_PRESETS) {
    return SKIN_PRESETS[key as SkinPresetKey];
  }
  const valid = Object.keys(SKIN_PRESETS).join(', ');
  throw new Error(`Unknown skin preset "${name}". Valid presets: ${valid}`);
}

export interface CursorState {
  sessionId: string;
  x: number;
  y: number;
  visible: boolean;
  moving: boolean;
  pinned: boolean;
  skin: CursorSkin;
}

export interface WindowLock {
  appKey: string;
  sessionId: string;
  acquiredAt: number;
  expiresAt: number;
  ttlSec: number;
}

export interface LockAcquireResult {
  acquired: boolean;
  appKey: string;
  holder: string;
  expiresAt: number;
  renewed: boolean;
}

export interface AgentPauseState {
  paused: boolean;
  humanActive: boolean;
}

export const SemanticAnchorSchema = z.object({
  query: z.string().trim().min(1).max(160),
  role: z.string().trim().min(1).max(40).optional(),
  valueHint: z.string().max(120).optional(),
  nearBounds: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite().min(0).optional(),
      height: z.number().finite().min(0).optional(),
    })
    .optional(),
  minScore: z.number().finite().min(0).max(100).default(6),
  minMargin: z.number().finite().min(0).max(50).default(1.5),
});
export type SemanticAnchor = z.infer<typeof SemanticAnchorSchema>;

const BaseBatchFields = {
  label: z.string().max(40).optional(),
  preset: MotionPresetSchema.optional(),
  mode: z.enum(['virtual', 'physical']).optional(),
  appName: z.string().optional(),
};

const hasValidRef = (ref?: string): boolean => typeof ref === 'string' && ref.trim().length > 0;
const hasValidCoordPair = (x?: number, y?: number): boolean =>
  typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y);

const MoveActionSchema = z.object({
  action: z.literal('move'),
  x: z.number().finite(),
  y: z.number().finite(),
  ...BaseBatchFields,
});

const PointerTargetActionBase = {
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  ref: z.string().optional(),
  anchor: SemanticAnchorSchema.optional(),
  ...BaseBatchFields,
};

const ClickActionSchema = z.object({
  action: z.literal('click'),
  ...PointerTargetActionBase,
});

const HoverActionSchema = z.object({
  action: z.literal('hover'),
  ...PointerTargetActionBase,
});

const DoubleClickActionSchema = z.object({
  action: z.literal('double_click'),
  ...PointerTargetActionBase,
});

const RightClickActionSchema = z.object({
  action: z.literal('right_click'),
  ...PointerTargetActionBase,
});

const ScrollActionSchema = z.object({
  action: z.literal('scroll'),
  dx: z.number().finite().optional(),
  dy: z.number().finite().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  ref: z.string().optional(),
  anchor: SemanticAnchorSchema.optional(),
  steps: z.number().int().min(1).max(20).optional(),
  ...BaseBatchFields,
});

const DragActionSchema = z.object({
  action: z.literal('drag'),
  fromX: z.number().finite().optional(),
  fromY: z.number().finite().optional(),
  fromRef: z.string().optional(),
  toX: z.number().finite().optional(),
  toY: z.number().finite().optional(),
  toRef: z.string().optional(),
  steps: z.number().int().min(6).max(40).optional(),
  ...BaseBatchFields,
});

const TypeActionSchema = z.object({
  action: z.literal('type'),
  text: z.string(),
  ref: z.string().optional(),
  anchor: SemanticAnchorSchema.optional(),
  ...BaseBatchFields,
});

const KeyActionSchema = z.object({
  action: z.literal('key'),
  key: z.string().min(1),
  modifiers: z.array(z.string()).optional(),
  ...BaseBatchFields,
});

const WaitActionSchema = z.object({
  action: z.literal('wait'),
  ms: z.number().finite().min(0).max(5000).optional(),
  ...BaseBatchFields,
});

const WaitForActionSchema = z.object({
  action: z.literal('wait_for'),
  query: z.string().optional(),
  role: z.string().optional(),
  state: z.enum(['present', 'absent', 'changed']).optional(),
  timeoutMs: z.number().finite().min(100).max(15000).optional(),
  pollMs: z.number().finite().min(100).max(500).optional(),
  maxDepth: z.number().int().min(1).max(24).optional(),
  ...BaseBatchFields,
});

export const BatchActionSchema = z
  .discriminatedUnion('action', [
    MoveActionSchema,
    ClickActionSchema,
    HoverActionSchema,
    DoubleClickActionSchema,
    RightClickActionSchema,
    ScrollActionSchema,
    DragActionSchema,
    TypeActionSchema,
    KeyActionSchema,
    WaitActionSchema,
    WaitForActionSchema,
  ])
  .superRefine((val, ctx) => {
    if (
      val.action === 'click' ||
      val.action === 'hover' ||
      val.action === 'double_click' ||
      val.action === 'right_click'
    ) {
      if (!hasValidRef(val.ref) && !hasValidCoordPair(val.x, val.y) && val.anchor === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Action "${val.action}" requires either a valid ref, finite (x, y) coordinates, or semantic anchor.`,
        });
      }
    } else if (val.action === 'scroll') {
      const dx = val.dx ?? 0;
      const dy = val.dy ?? 0;
      if (dx === 0 && dy === 0 && !hasValidRef(val.ref) && val.anchor === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Action "scroll" requires a non-zero delta (dx or dy), or a valid ref/anchor for scroll_into_view.',
        });
      }
      const hasPartialXY = (val.x !== undefined) !== (val.y !== undefined);
      if (hasPartialXY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Action "scroll" cannot specify only one of x or y.',
        });
      }
    } else if (val.action === 'drag') {
      if (!hasValidRef(val.fromRef) && !hasValidCoordPair(val.fromX, val.fromY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Action "drag" requires either fromRef or finite (fromX, fromY).',
        });
      }
      if (!hasValidRef(val.toRef) && !hasValidCoordPair(val.toX, val.toY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Action "drag" requires either toRef or finite (toX, toY).',
        });
      }
    }
  });

export type BatchAction = z.infer<typeof BatchActionSchema>;

export interface BatchStepResult {
  index: number;
  action: string;
  ok: boolean;
  detail: string;
  matchedRef?: string;
  matchedBounds?: AxBounds;
}

export const AfterSnapshotOptionsSchema = z.object({
  mode: z.enum(['auto', 'compact', 'diff', 'topk', 'raw']).optional(),
  query: z.string().optional(),
  topK: z.number().int().min(1).max(50).optional(),
  interactiveOnly: z.boolean().optional(),
  maxDepth: z.number().int().min(1).max(24).optional(),
  maxVisited: z.number().int().min(50).max(8000).optional(),
  ocrFallback: z.boolean().optional(),
  viewportOnly: z.boolean().optional(),
});
export type AfterSnapshotOptions = z.infer<typeof AfterSnapshotOptionsSchema>;

export interface AppWindowInfo {
  windowId: string;
  title: string;
  bounds: AxBounds;
  isFocused?: boolean;
}

export interface HealedStepInfo {
  stepIndex: number;
  oldRef?: string;
  newRef: string;
  query: string;
  score: number;
  margin: number;
}

export interface HealingCandidate {
  ref: string;
  score: number;
  line: string;
  role: string;
  name: string;
}

export interface HealingContext {
  failedStepIndex: number;
  failedRef?: string;
  reason: string;
  query?: string;
  candidates: HealingCandidate[];
}

export interface BatchResult {
  sessionId: string;
  total: number;
  succeeded: number;
  failed: number;
  totalMs: number;
  results: BatchStepResult[];
  afterSnapshot?: SnapshotResult & { error?: string };
  healedSteps?: HealedStepInfo[];
  healingContext?: HealingContext;
}

export interface DaemonStatus {
  daemonVersion?: string;
  strictNonIntrusive?: boolean;
  nonIntrusivePolicyVersion?: number;
  daemonBinaryPath?: string;
  binaryFingerprint?: string;
  socketPath: string;
  refreshRateHz: number;
  accessibilityGranted: boolean;
  inputMonitoringGranted: boolean;
  screenRecordingGranted?: boolean;
  rssMb: number;
  screenWidth: number;
  screenHeight: number;
  displayCount?: number;
  activeCursorCount: number;
  locks?: WindowLock[];
  paused?: boolean;
  humanActive?: boolean;
  cursors: CursorState[];
}

export interface PermissionRequestResult {
  accessibilityGranted: boolean;
  screenRecordingGranted?: boolean;
  promptedAccessibility?: boolean;
  promptedScreenRecording?: boolean;
  bundleIdentifier?: string;
  bundlePath?: string;
}

export interface RunningApp {
  name: string;
  bundleId: string;
  pid: number;
  isActive: boolean;
}

export const OcrModeSchema = z.enum(['off', 'auto', 'force']);
export type OcrMode = z.infer<typeof OcrModeSchema>;

export const AxWakeModeSchema = z.enum(['off', 'auto', 'force']);
export type AxWakeMode = z.infer<typeof AxWakeModeSchema>;

export const AxBoundsSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});

export interface AxBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Parse `"x,y,w,h"` string or `{ x, y, width, height }` into validated `AxBounds`.
 * Rejects non-finite numbers or non-positive width/height.
 */
export function parseOcrRegion(input: string | AxBounds): AxBounds {
  if (typeof input === 'string') {
    const parts = input.split(',').map((s) => s.trim());
    if (parts.length !== 4 || parts.some((p) => p.length === 0)) {
      throw new Error(
        `Invalid ocrRegion "${input}". Expected "x,y,w,h" with 4 finite numbers and w,h > 0.`,
      );
    }
    const nums = parts.map((p) => Number(p));
    return AxBoundsSchema.parse({
      x: nums[0],
      y: nums[1],
      width: nums[2],
      height: nums[3],
    });
  }
  return AxBoundsSchema.parse(input);
}

export interface AxElement {
  ref: string;
  role: string;
  name: string;
  value: string;
  enabled: boolean;
  bounds?: AxBounds;
}

export interface SnapshotResult {
  appName: string;
  appPid?: number;
  windowId?: string;
  windowBounds?: AxBounds;
  rootRef?: string;
  count: number;
  elements: AxElement[];
  ocrFallbackUsed?: boolean;
  ocrMode?: OcrMode;
  ocrCount?: number;
  ocrError?: string;
  ocrSkipReason?: string;
  axWakeStatus?: string;
}

export interface WaitForResult {
  sessionId: string;
  satisfied: boolean;
  state: string;
  elapsedMs: number;
  matchedCount: number;
  reason: string;
  matchedRef?: string;
  matchedBounds?: AxBounds;
}

// Studio HTTP request validation schemas (browser-safe, shared with apps/studio/server.mjs)
export const StudioSkinRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
  skin: CursorSkinSchema,
});

export const StudioMoveRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
  x: z.number().finite(),
  y: z.number().finite(),
  label: z.string().max(40).optional(),
  preset: MotionPresetSchema.optional(),
  targetWidth: z.number().finite().min(1).max(2000).optional(),
});

export const StudioClickRequestSchema = z
  .object({
    sessionId: z.string().max(64).optional(),
    appName: z.string().optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    ref: z.string().optional(),
    label: z.string().max(40).optional(),
    preset: MotionPresetSchema.optional(),
    mode: z.enum(['virtual', 'physical']).optional(),
  })
  .superRefine((val, ctx) => {
    if (!hasValidRef(val.ref) && !hasValidCoordPair(val.x, val.y)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Studio click requires either a valid ref or finite (x, y) coordinates.',
      });
    }
  });

export const StudioHideRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
});

export const StudioDemoRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
  multi: z.boolean().optional(),
});

export const StudioSnapshotRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
  appName: z.string().trim().min(1),
  mode: z.enum(['auto', 'compact', 'diff', 'topk', 'raw']).optional(),
  query: z.string().optional(),
  topK: z.number().int().min(1).max(50).optional(),
  interactiveOnly: z.boolean().optional(),
  maxDepth: z.number().int().min(1).max(24).optional(),
  maxVisited: z.number().int().min(50).max(8000).optional(),
  ocrFallback: z.boolean().optional(),
  windowId: z.string().optional(),
  viewportOnly: z.boolean().optional(),
});

export const StudioAppClickRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
  appName: z.string().optional(),
  ref: z.string().trim().min(1),
  label: z.string().max(40).optional(),
});

export const StudioLockAcquireRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
  appName: z.string().trim().min(1),
  windowId: z.string().optional(),
  ttlSec: z.number().finite().min(1).max(300).optional(),
  waitMs: z.number().finite().min(0).max(10000).optional(),
});

export const StudioLockReleaseRequestSchema = z.object({
  sessionId: z.string().max(64).optional(),
  appName: z.string().optional(),
  windowId: z.string().optional(),
});

export const StudioBatchRequestSchema = z
  .object({
    sessionId: z.string().max(64).optional(),
    appName: z.string().optional(),
    windowId: z.string().optional(),
    waitMs: z.number().finite().min(0).max(10000).optional(),
    stopOnError: z.boolean().optional(),
    actions: z.array(BatchActionSchema).min(1),
    afterSnapshot: AfterSnapshotOptionsSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.afterSnapshot && (!val.appName || !val.appName.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'afterSnapshot requires appName',
      });
    }
  });
