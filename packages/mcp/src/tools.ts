import {
  AfterSnapshotOptionsSchema,
  AxWakeModeSchema,
  BatchActionSchema,
  executeSelfHealingBatch,
  FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
  isHaltReason,
  OcrModeSchema,
  parseOcrRegion,
  resolveSkinPreset,
  SKIN_PRESETS,
  type AxBounds,
  type AxWakeMode,
  type KoffPointerClient,
  type OcrMode,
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
      'Return 120Hz daemon status (v0.6.0), cursors, locks, permissions, and telemetry.',
    annotations: {
      title: 'Daemon & Cursor Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        requestPermissions: { type: 'boolean' },
        requestOcrPermission: { type: 'boolean' },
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
      'Set session virtual cursor skin (size 16-48, trailLength 0-24, hex colors, motion preset).',
    annotations: {
      title: 'Set Cursor Skin',
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        presetSkin: { type: 'string', enum: Object.keys(SKIN_PRESETS) },
        shape: { type: 'string', enum: ['arrow', 'glass', 'ring', 'dot', 'custom-svg'] },
        primaryColor: { type: 'string' },
        secondaryColor: { type: 'string' },
        size: { type: 'number' },
        trailLength: { type: 'integer' },
        label: { type: 'string' },
        preset: { type: 'string', enum: ['human', 'precise', 'swift', 'instant'] },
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
      'Inspect app AX/UIA tree (mode=auto: compact->diff). Supports rootRef (@sN), ocrMode, ocrRegion="x,y,w,h" (@vN), axWake.',
    annotations: {
      title: 'Inspect App UI Tree',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        appName: { type: 'string' },
        sessionId: { type: 'string' },
        mode: { type: 'string', enum: ['auto', 'compact', 'diff', 'topk', 'raw'] },
        query: { type: 'string' },
        topK: { type: 'integer' },
        interactiveOnly: { type: 'boolean' },
        maxDepth: { type: 'integer' },
        maxVisited: { type: 'integer' },
        ocrFallback: { type: 'boolean' },
        ocrMode: { type: 'string', enum: ['off', 'auto', 'force'] },
        ocrRegion: { type: 'string' },
        rootRef: { type: 'string' },
        axWake: { type: 'string', enum: ['off', 'auto', 'force'] },
        windowId: { type: 'string' },
        viewportOnly: { type: 'boolean' },
      },
      required: ['appName'],
      additionalProperties: false,
    },
    execute: async (args, { client, optimizer }) => {
      const appName = String(args.appName ?? '');
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
      const mode = (typeof args.mode === 'string' ? args.mode : 'auto') as SnapshotMode;
      const interactiveOnly = args.interactiveOnly !== false;
      const explicitMaxDepth =
        typeof args.maxDepth === 'number'
          ? Math.max(1, Math.min(24, Math.trunc(args.maxDepth)))
          : undefined;
      const maxDepth = explicitMaxDepth ?? 8;
      const maxVisited = typeof args.maxVisited === 'number' ? Math.max(50, Math.min(8000, Math.trunc(args.maxVisited))) : 2000;
      const ocrFallback = Boolean(args.ocrFallback);
      const ocrMode: OcrMode | undefined =
        args.ocrMode !== undefined ? OcrModeSchema.parse(args.ocrMode) : undefined;
      const ocrRegion: AxBounds | undefined =
        args.ocrRegion !== undefined
          ? parseOcrRegion(args.ocrRegion as string | AxBounds)
          : undefined;
      const rootRef =
        typeof args.rootRef === 'string' && args.rootRef.trim().length > 0
          ? args.rootRef.trim()
          : undefined;
      const axWake: AxWakeMode | undefined =
        args.axWake !== undefined ? AxWakeModeSchema.parse(args.axWake) : undefined;
      const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
      const viewportOnly = Boolean(args.viewportOnly);
      const query = typeof args.query === 'string' ? args.query : '';
      const topK = typeof args.topK === 'number' ? Math.max(1, Math.min(50, Math.trunc(args.topK))) : 8;

      const snap = await client.snapshot(appName, {
        sessionId,
        interactiveOnly,
        ...(explicitMaxDepth !== undefined ? { maxDepth: explicitMaxDepth } : {}),
        maxVisited,
        ocrFallback,
        ...(ocrMode ? { ocrMode } : {}),
        ...(ocrRegion ? { ocrRegion } : {}),
        ...(rootRef ? { rootRef } : {}),
        ...(axWake ? { axWake } : {}),
        windowId,
      });
      const resolvedWindowId = windowId ?? snap.windowId;
      const effectiveOcrMode =
        snap.ocrMode ?? ocrMode ?? (ocrRegion ? 'force' : ocrFallback ? 'auto' : 'off');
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
        ocrMode: effectiveOcrMode,
        ocrRegion,
        rootRef,
      });

      const stats = {
        rawTokens: optimization.rawTokens,
        optimizedTokens: optimization.optimizedTokens,
        savedTokens: optimization.savedTokens,
        savingsPct: optimization.savingsPct,
      };
      const meta = {
        ...(snap.windowId ? { windowId: snap.windowId } : {}),
        ...(snap.rootRef || rootRef ? { rootRef: snap.rootRef ?? rootRef } : {}),
        ocrFallbackUsed: Boolean(snap.ocrFallbackUsed),
        ...(snap.ocrMode || ocrMode ? { ocrMode: snap.ocrMode ?? ocrMode } : {}),
        ocrCount: snap.ocrCount ?? 0,
        ...(snap.ocrSkipReason ? { ocrSkipReason: snap.ocrSkipReason } : {}),
        ...(snap.ocrError ? { ocrError: snap.ocrError } : {}),
        ...(snap.axWakeStatus ? { axWakeStatus: snap.axWakeStatus } : {}),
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
      'Execute atomic actions in one turn with optional window lock and afterSnapshot (requires appName).',
    annotations: {
      title: 'Batch Desktop Actions',
    },
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        appName: { type: 'string' },
        windowId: { type: 'string' },
        waitMs: { type: 'number' },
        stopOnError: { type: 'boolean' },
        afterSnapshot: {
          type: 'object',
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
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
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
              x: { type: 'number' },
              y: { type: 'number' },
              ref: { type: 'string' },
              text: { type: 'string' },
              key: { type: 'string' },
              modifiers: { type: 'array', items: { type: 'string' } },
              dx: { type: 'number' },
              dy: { type: 'number' },
              fromX: { type: 'number' },
              fromY: { type: 'number' },
              fromRef: { type: 'string' },
              toX: { type: 'number' },
              toY: { type: 'number' },
              toRef: { type: 'string' },
              steps: { type: 'integer' },
              appName: { type: 'string' },
              query: { type: 'string' },
              role: { type: 'string' },
              state: { type: 'string', enum: ['present', 'absent', 'changed'] },
              timeoutMs: { type: 'number' },
              pollMs: { type: 'number' },
              maxDepth: { type: 'integer' },
              label: { type: 'string' },
              preset: { type: 'string', enum: ['human', 'precise', 'swift', 'instant'] },
              ms: { type: 'number' },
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
      'Manage app/window locks (acquire/release/list) or list app windows (op="windows").',
    annotations: {
      title: 'Window Locks & List',
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['acquire', 'release', 'list', 'windows'] },
        appName: { type: 'string' },
        windowId: { type: 'string' },
        sessionId: { type: 'string' },
        ttlSec: { type: 'number' },
        waitMs: { type: 'number' },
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
      if (op === 'windows') {
        if (!appName || !appName.trim()) throw new Error('appName is required for op="windows"');
        return await client.listWindows(appName.trim());
      }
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
    description: 'Run 120Hz virtual cursor demo tour (single or multi=true).',
    annotations: {
      title: 'Virtual Cursor Demo',
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        multi: { type: 'boolean' },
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
