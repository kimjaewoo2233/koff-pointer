import {
  AfterSnapshotOptionsSchema,
  BatchActionSchema,
  executeSelfHealingBatch,
  FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
  isHaltReason,
  resolveSkinPreset,
  SKIN_PRESETS,
  type KoffPointerClient,
  type SnapshotMode,
  type SnapshotOptimizer,
} from '@koff-pointer/core';

export { FORBID_PHYSICAL_FALLBACK_DIRECTIVE };

export interface McpToolContext {
  client: KoffPointerClient;
  optimizer: SnapshotOptimizer;
}

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  execute(args: Record<string, unknown>, ctx: McpToolContext): Promise<unknown>;
}

/** Self-describing Tool Registry eliminating schema/handler duplication. */
export class McpToolRegistry {
  private readonly tools = new Map<string, McpToolDefinition>();

  register(tool: McpToolDefinition): this {
    this.tools.set(tool.name, tool);
    return this;
  }

  list() {
    return Array.from(this.tools.values()).map(({ name, description, inputSchema, annotations }) => ({
      name,
      description,
      inputSchema,
      ...(annotations ? { annotations } : {}),
    }));
  }

  async call(name: string, args: Record<string, unknown>, ctx: McpToolContext): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    return await tool.execute(args, ctx);
  }
}

export function isHaltDetail(detail: unknown): detail is string {
  return isHaltReason(detail);
}

export function extractHaltReasonFromError(message: string): string | null {
  const m = message.match(
    /(paused-by-human|yielded-to-human|blocked-secure-field|blocked-secure-event-input|blocked-physical-mode-disabled|blocked-foreground-activation|blocked-target-warped-cursor|blocked-target-stole-focus|blocked-by-safety-guard[^\s"']*|non-intrusive-unsupported(?::[^\s"']*)?)/,
  );
  return m ? m[1] : null;
}

export function createDefaultToolRegistry(): McpToolRegistry {
  const registry = new McpToolRegistry();

  registry.register({
    name: 'pointer_status',
    description:
      'Return 120Hz daemon status (v0.5.3), active virtual cursors, window locks, pause state, OS permissions, and cumulative token telemetry.',
    annotations: {
      title: 'Get Daemon & Cursor Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        requestPermissions: {
          type: 'boolean',
          description:
            'On macOS, trigger native Accessibility registration prompt so the user only needs to flip 1 switch.',
        },
        requestOcrPermission: {
          type: 'boolean',
          description: 'On macOS, also request optional Screen Recording permission for Vision OCR.',
        },
      },
      additionalProperties: false,
    },
    execute: async (args, { client, optimizer }) => {
      let permissionPrompt: Record<string, unknown> | undefined;
      if (args.requestPermissions === true || args.requestOcrPermission === true) {
        permissionPrompt = await client.requestPermissions({
          promptAccessibility: args.requestPermissions !== false,
          promptScreenRecording: args.requestOcrPermission === true,
        });
      }
      const status = await client.status();
      return {
        ...status,
        ...(permissionPrompt ? { permissionPrompt } : {}),
        telemetry: optimizer.getTelemetry(),
      };
    },
  });

  registry.register({
    name: 'pointer_skin',
    description:
      'Configure a session virtual cursor skin (strict preset validation, shape, colors, size, trail length, label, and motion kinematics preset).',
    annotations: {
      title: 'Configure Virtual Cursor Skin',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          default: 'default',
          description: 'Session identifier owning this virtual cursor overlay.',
        },
        presetSkin: {
          type: 'string',
          enum: Object.keys(SKIN_PRESETS),
          description: 'Named skin preset (amethyst, liquid-glass, mint-coder, emerald, obsidian, solar-ring, cyber-dot, spark-star).',
        },
        shape: {
          type: 'string',
          enum: ['arrow', 'glass', 'ring', 'dot', 'custom-svg'],
          description: 'Cursor geometry shape rendered on the 120Hz overlay.',
        },
        primaryColor: {
          type: 'string',
          description: 'Primary hex color (e.g. #7C3AED).',
        },
        secondaryColor: {
          type: 'string',
          description: 'Secondary/accent hex color (e.g. #A855F7).',
        },
        size: {
          type: 'number',
          minimum: 16,
          maximum: 48,
          description: 'Cursor size in logical points (16..48).',
        },
        trailLength: {
          type: 'integer',
          minimum: 0,
          maximum: 24,
          description: 'Number of motion-trail samples rendered behind the cursor (0..24).',
        },
        label: {
          type: 'string',
          description: 'Short pill label displayed next to the virtual cursor.',
        },
        preset: {
          type: 'string',
          enum: ['human', 'precise', 'swift', 'instant'],
          description: 'Kinematics motion profile controlling easing, overshoot, and speed.',
        },
      },
      additionalProperties: false,
    },
    execute: async (args, { client }) => {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
      const presetArg = typeof args.presetSkin === 'string' ? args.presetSkin : undefined;
      const base = resolveSkinPreset(presetArg).skin;
      const skin = {
        ...base,
        ...(args.shape !== undefined ? { shape: args.shape as typeof base.shape } : {}),
        ...(args.primaryColor !== undefined ? { primaryColor: String(args.primaryColor) } : {}),
        ...(args.secondaryColor !== undefined ? { secondaryColor: String(args.secondaryColor) } : {}),
        ...(args.size !== undefined ? { size: Number(args.size) } : {}),
        ...(args.trailLength !== undefined ? { trailLength: Number(args.trailLength) } : {}),
        ...(args.label !== undefined ? { label: String(args.label) } : {}),
        ...(args.preset !== undefined ? { preset: args.preset as typeof base.preset } : {}),
      };
      return await client.setSkin(sessionId, skin);
    },
  });

  registry.register({
    name: 'pointer_snapshot',
    description:
      'Inspect an app AX/UIA tree using BFS + viewport priority, 4-layer token reduction (auto, compact, diff, topk, raw), list folding, and optional on-device macOS Vision OCR fallback.',
    annotations: {
      title: 'Inspect App UI Tree (Token-Optimized)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        appName: {
          type: 'string',
          description: 'Localized app name, bundle name (e.g. Calculator), or bundleId.',
        },
        sessionId: {
          type: 'string',
          default: 'default',
          description: 'Session identifier scoping cached @eN/@vN refs and diff baselines.',
        },
        mode: {
          type: 'string',
          enum: ['auto', 'compact', 'diff', 'topk', 'raw'],
          default: 'auto',
          description: 'Compression mode: auto (compact then diff), compact, diff, topk, or raw JSON.',
        },
        query: { type: 'string', description: 'Natural-language query for mode="topk".' },
        topK: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 8,
          description: 'Maximum ranked matches returned when mode="topk".',
        },
        interactiveOnly: {
          type: 'boolean',
          default: true,
          description: 'Keep only interactive controls when true; set false to include statictext outputs.',
        },
        maxDepth: {
          type: 'integer',
          minimum: 1,
          maximum: 24,
          default: 8,
          description: 'Maximum BFS traversal depth into the AX/UIA tree (1..24).',
        },
        maxVisited: {
          type: 'integer',
          minimum: 50,
          maximum: 8000,
          default: 2000,
          description: 'Safety cap on total visited AX/UIA nodes per snapshot.',
        },
        ocrFallback: {
          type: 'boolean',
          default: false,
          description: 'Enable on-device ScreenCaptureKit + Vision OCR on macOS to emit @v1..@vN refs for Canvas/Metal apps.',
        },
        windowId: {
          type: 'string',
          description: 'Optional target windowId to scope inspection when an app has multiple windows.',
        },
        viewportOnly: {
          type: 'boolean',
          default: false,
          description: 'Opt-in clipping to windowBounds (menuitem, ocr_text, and popup roles remain exempt).',
        },
      },
      required: ['appName'],
      additionalProperties: false,
    },
    execute: async (args, { client, optimizer }) => {
      const appName = String(args.appName ?? '');
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
      const mode = (typeof args.mode === 'string' ? args.mode : 'auto') as SnapshotMode;
      const interactiveOnly = args.interactiveOnly !== false;
      const maxDepth = typeof args.maxDepth === 'number' ? args.maxDepth : 8;
      const maxVisited = typeof args.maxVisited === 'number' ? args.maxVisited : 2000;
      const ocrFallback = Boolean(args.ocrFallback);
      const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
      const viewportOnly = Boolean(args.viewportOnly);
      const query = typeof args.query === 'string' ? args.query : '';
      const topK = typeof args.topK === 'number' ? args.topK : 8;

      const snap = await client.snapshot(appName, {
        sessionId,
        interactiveOnly,
        maxDepth,
        maxVisited,
        ocrFallback,
        windowId,
      });
      const resolvedWindowId = windowId ?? snap.windowId;
      const viewport =
        viewportOnly && interactiveOnly && mode !== 'topk' ? snap.windowBounds : undefined;
      const { optimization, telemetry } = optimizer.optimize({
        sessionId,
        appName: snap.appName,
        elements: snap.elements,
        mode,
        query,
        topK,
        viewport,
        windowId: resolvedWindowId,
        interactiveOnly,
        maxDepth,
        ocrFallback,
      });

      const stats = {
        rawTokens: optimization.rawTokens,
        optimizedTokens: optimization.optimizedTokens,
        savedTokens: optimization.savedTokens,
        savingsPct: optimization.savingsPct,
      };
      const meta = {
        ...(snap.windowId ? { windowId: snap.windowId } : {}),
        ocrFallbackUsed: Boolean(snap.ocrFallbackUsed),
        ocrCount: snap.ocrCount ?? 0,
        ...(snap.ocrError ? { ocrError: snap.ocrError } : {}),
      };

      if (optimization.effectiveMode === 'raw') {
        return {
          appName: snap.appName,
          mode: 'raw',
          count: snap.count,
          ...meta,
          elements: optimization.elements,
          optimization: stats,
          telemetry,
        };
      }

      if (optimization.effectiveMode === 'diff') {
        return {
          appName: snap.appName,
          mode: optimization.mode,
          count: snap.count,
          added: optimization.added,
          changed: optimization.changed,
          removed: optimization.removed,
          foldedCount: optimization.foldedCount ?? 0,
          ...meta,
          dsl: optimization.dsl,
          optimization: stats,
          telemetry,
        };
      }

      if (optimization.effectiveMode === 'topk') {
        return {
          appName: snap.appName,
          mode: 'topk',
          query: optimization.query,
          k: optimization.k,
          count: optimization.keptCount,
          ...meta,
          dsl: optimization.dsl,
          matches: (optimization.matches ?? []).map((m) => ({
            ref: m.ref,
            score: m.score,
            line: m.line,
          })),
          optimization: stats,
          telemetry,
        };
      }

      return {
        appName: snap.appName,
        mode: 'compact',
        count: optimization.keptCount,
        prunedCount: optimization.prunedCount,
        foldedCount: optimization.foldedCount ?? 0,
        ...meta,
        dsl: optimization.dsl,
        optimization: stats,
        telemetry,
      };
    },
  });

  registry.register({
    name: 'pointer_batch',
    description:
      'Execute an atomic multi-step sequence [move|hover|click|double_click|right_click|scroll|drag|type|key|wait|wait_for] in one round-trip with optional window-scoped lock.',
    annotations: {
      title: 'Execute Batched Desktop Actions',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          default: 'default',
          description: 'Session identifier owning the virtual cursor and ref cache.',
        },
        appName: {
          type: 'string',
          description: 'Optional target application name for scoping refs and auto-locking.',
        },
        windowId: {
          type: 'string',
          description: 'Optional target windowId for window-scoped mutual-exclusion locking (app#windowId).',
        },
        waitMs: {
          type: 'number',
          minimum: 0,
          maximum: 10000,
          description: 'Optional lock wait-queue timeout in milliseconds when another session holds the target.',
        },
        stopOnError: {
          type: 'boolean',
          default: true,
          description: 'Stop executing remaining steps immediately on first failure.',
        },
        afterSnapshot: {
          type: 'object',
          description: 'Optional lock-atomic post-batch snapshot (requires appName).',
          properties: {
            mode: { type: 'string', enum: ['auto', 'compact', 'diff', 'topk', 'raw'] },
            query: { type: 'string' },
            topK: { type: 'integer' },
            interactiveOnly: { type: 'boolean' },
            maxDepth: { type: 'integer' },
            ocrFallback: { type: 'boolean' },
            viewportOnly: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        actions: {
          type: 'array',
          minItems: 1,
          description: 'Ordered list of action objects to execute sequentially.',
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                description: 'Action verb to execute.',
                enum: [
                  'move',
                  'hover',
                  'click',
                  'double_click',
                  'right_click',
                  'scroll',
                  'drag',
                  'type',
                  'key',
                  'wait',
                  'wait_for',
                ],
              },
              x: { type: 'number', description: 'Screen X coordinate in logical points.' },
              y: { type: 'number', description: 'Screen Y coordinate in logical points.' },
              ref: { type: 'string', description: 'Snapshot target reference (e.g. @e7 or @v3).' },
              text: { type: 'string', description: 'Text string to type (blocked on secure password fields).' },
              key: { type: 'string', description: 'Key name (e.g. enter, tab, backspace, a..z, f1..f12).' },
              modifiers: {
                type: 'array',
                items: { type: 'string' },
                description: 'Modifier keys (e.g. ["cmd"] on macOS, ["ctrl"] on Windows, "shift", "alt").',
              },
              dx: { type: 'number', description: 'Horizontal scroll delta (dx=0,dy=0 with ref scrolls into view).' },
              dy: { type: 'number', description: 'Vertical scroll delta (negative scrolls down).' },
              fromX: { type: 'number', description: 'Drag start X coordinate.' },
              fromY: { type: 'number', description: 'Drag start Y coordinate.' },
              fromRef: { type: 'string', description: 'Drag start @eN/@vN target ref.' },
              toX: { type: 'number', description: 'Drag end X coordinate.' },
              toY: { type: 'number', description: 'Drag end Y coordinate.' },
              toRef: { type: 'string', description: 'Drag end @eN/@vN target ref.' },
              steps: { type: 'integer', description: 'Interpolation steps for smooth scroll/drag.' },
              appName: { type: 'string', description: 'Per-step application override.' },
              query: { type: 'string', description: 'Element name/value query for wait_for.' },
              role: { type: 'string', description: 'Element role filter for wait_for.' },
              state: {
                type: 'string',
                enum: ['present', 'absent', 'changed'],
                description: 'Condition to await in wait_for.',
              },
              timeoutMs: { type: 'number', description: 'Maximum wait_for duration in ms (100..15000).' },
              pollMs: { type: 'number', description: 'Polling interval in ms for wait_for (100..500).' },
              maxDepth: {
                type: 'integer',
                minimum: 1,
                maximum: 24,
                description: 'Optional AX/UIA traversal depth for wait_for (1..24).',
              },
              label: { type: 'string', description: 'Short label shown on the virtual cursor during this step.' },
              preset: {
                type: 'string',
                enum: ['human', 'precise', 'swift', 'instant'],
                description: 'Optional per-step motion profile override.',
              },
              mode: {
                type: 'string',
                enum: ['virtual', 'physical'],
                description: 'Use "virtual" non-intrusive mode; "physical" is disabled (blocked-physical-mode-disabled).',
              },
              ms: { type: 'number', description: 'Sleep duration in milliseconds for wait action (0..5000).' },
            },
            required: ['action'],
          },
        },
      },
      required: ['actions'],
      additionalProperties: false,
    },
    execute: async (args, { client, optimizer }) => {
      if (!Array.isArray(args.actions) || args.actions.length === 0) {
        throw new Error('actions must be a non-empty array');
      }
      const actions = args.actions.map((a) => BatchActionSchema.parse(a));
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
      const appName = typeof args.appName === 'string' ? args.appName : undefined;
      const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
      const waitMs = typeof args.waitMs === 'number' ? args.waitMs : undefined;
      const stopOnError = args.stopOnError !== false;
      const afterSnapshot =
        args.afterSnapshot !== undefined
          ? AfterSnapshotOptionsSchema.parse(args.afterSnapshot)
          : undefined;
      if (afterSnapshot && (!appName || !appName.trim())) {
        throw new Error('afterSnapshot requires appName');
      }

      const res = await executeSelfHealingBatch(client, optimizer, {
        sessionId,
        appName,
        windowId,
        waitMs,
        actions,
        stopOnError,
        ...(afterSnapshot ? { afterSnapshot } : {}),
        autoHeal: Boolean(appName),
      });
      const telemetry = optimizer.recordBatch(actions.length);
      const haltStep = Array.isArray(res.results)
        ? res.results.find((r) => !r.ok && isHaltDetail(r.detail))
        : undefined;

      let optimizedAfter: Record<string, unknown> | undefined;
      let latestTelemetry = telemetry;
      if (afterSnapshot && res.afterSnapshot && !res.afterSnapshot.error) {
        const aMode = (afterSnapshot.mode ?? 'auto') as SnapshotMode;
        const aInteractiveOnly = afterSnapshot.interactiveOnly !== false;
        const aMaxDepth = afterSnapshot.maxDepth ?? 8;
        const aOcrFallback = Boolean(afterSnapshot.ocrFallback);
        const aWindowId = windowId ?? res.afterSnapshot.windowId;
        const aViewport =
          afterSnapshot.viewportOnly && aInteractiveOnly && aMode !== 'topk'
            ? res.afterSnapshot.windowBounds
            : undefined;
        const { optimization, telemetry: nextTelemetry } = optimizer.optimize({
          sessionId,
          appName: res.afterSnapshot.appName,
          elements: res.afterSnapshot.elements,
          mode: aMode,
          query: afterSnapshot.query ?? '',
          topK: afterSnapshot.topK ?? 8,
          viewport: aViewport,
          windowId: aWindowId,
          interactiveOnly: aInteractiveOnly,
          maxDepth: aMaxDepth,
          ocrFallback: aOcrFallback,
        });
        latestTelemetry = nextTelemetry;
        optimizedAfter = {
          appName: res.afterSnapshot.appName,
          ...(res.afterSnapshot.windowId ? { windowId: res.afterSnapshot.windowId } : {}),
          mode: optimization.effectiveMode === 'diff' ? optimization.mode : optimization.effectiveMode,
          count: optimization.keptCount,
          dsl: optimization.dsl,
          optimization: {
            rawTokens: optimization.rawTokens,
            optimizedTokens: optimization.optimizedTokens,
            savedTokens: optimization.savedTokens,
            savingsPct: optimization.savingsPct,
          },
        };
      }

      const payload: Record<string, unknown> = {
        ...res,
        ...(optimizedAfter ? { afterSnapshot: optimizedAfter } : {}),
        telemetry: latestTelemetry,
      };
      if (haltStep) {
        return {
          ...payload,
          halted: true,
          haltReason: haltStep.detail,
          retryable: false,
          forbidPhysicalFallback: true,
          directive: FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
        };
      }
      return payload;
    },
  });

  registry.register({
    name: 'pointer_lock',
    description:
      'Acquire, release, or list app-wide or window-scoped (app#windowId) mutual-exclusion locks with an optional waitMs queue.',
    annotations: {
      title: 'Manage Window-Scoped Session Locks',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        op: {
          type: 'string',
          enum: ['acquire', 'release', 'list'],
          description: 'Lock operation to perform.',
        },
        appName: {
          type: 'string',
          description: 'Application name to lock or unlock (required for acquire).',
        },
        windowId: {
          type: 'string',
          description: 'Optional windowId to scope the lock to a single window instead of the whole app.',
        },
        sessionId: {
          type: 'string',
          default: 'default',
          description: 'Session identifier requesting or releasing the lock.',
        },
        ttlSec: {
          type: 'number',
          default: 15,
          description: 'Lock time-to-live in seconds before automatic expiration.',
        },
        waitMs: {
          type: 'number',
          minimum: 0,
          maximum: 10000,
          default: 0,
          description: 'Optional wait-queue timeout in milliseconds when acquiring a held lock.',
        },
      },
      required: ['op'],
      additionalProperties: false,
    },
    execute: async (args, { client }) => {
      const op = String(args.op ?? 'list');
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
      const appName = typeof args.appName === 'string' ? args.appName : undefined;
      const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
      const ttlSec = typeof args.ttlSec === 'number' ? args.ttlSec : 15;
      const waitMs = typeof args.waitMs === 'number' ? args.waitMs : 0;
      if (op === 'acquire') {
        if (!appName) throw new Error('appName is required for lock acquire');
        return await client.lockApp(appName, sessionId, ttlSec, { windowId, waitMs });
      }
      if (op === 'release') {
        return await client.unlockApp(appName, sessionId, windowId);
      }
      return await client.listLocks();
    },
  });

  registry.register({
    name: 'pointer_demo',
    description: 'Run the live 120Hz virtual cursor demo tour (single or dual concurrent sessions) without touching the physical mouse.',
    annotations: {
      title: 'Run Virtual Cursor Demo Tour',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          default: 'default',
          description: 'Session identifier used for the primary demo cursor.',
        },
        multi: {
          type: 'boolean',
          default: false,
          description: 'When true, animates two concurrent virtual cursors simultaneously.',
        },
      },
      additionalProperties: false,
    },
    execute: async (args, { client }) => {
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
      const multi = Boolean(args.multi);
      return await client.demoTour({ sessionId, multi });
    },
  });

  return registry;
}
