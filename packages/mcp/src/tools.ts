import {
  BatchActionSchema,
  resolveSkinPreset,
  SKIN_PRESETS,
  type KoffPointerClient,
  type SnapshotMode,
  type SnapshotOptimizer,
} from '@koff-pointer/core';

export interface McpToolContext {
  client: KoffPointerClient;
  optimizer: SnapshotOptimizer;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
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
    return Array.from(this.tools.values()).map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
  }

  async call(name: string, args: Record<string, unknown>, ctx: McpToolContext): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    return await tool.execute(args, ctx);
  }
}

export function createDefaultToolRegistry(): McpToolRegistry {
  const registry = new McpToolRegistry();

  registry.register({
    name: 'pointer_status',
    description:
      'Return 120Hz daemon status (v0.5.0), active virtual cursors, window locks, pause state, permissions, and token telemetry.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    execute: async (_args, { client, optimizer }) => {
      const status = await client.status();
      return { ...status, telemetry: optimizer.getTelemetry() };
    },
  });

  registry.register({
    name: 'pointer_skin',
    description:
      'Configure a session cursor skin (strict preset validation, shape, colors, size, trail, label, motion preset).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', default: 'default' },
        presetSkin: { type: 'string', enum: Object.keys(SKIN_PRESETS) },
        shape: { type: 'string', enum: ['arrow', 'glass', 'ring', 'dot', 'custom-svg'] },
        primaryColor: { type: 'string' },
        secondaryColor: { type: 'string' },
        size: { type: 'number', minimum: 16, maximum: 48 },
        trailLength: { type: 'integer', minimum: 0, maximum: 24 },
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
      'Inspect an app AX tree using BFS + viewport priority, 4-layer token reduction (compact, diff, auto, topk, raw), list folding, and optional on-device Vision OCR fallback.',
    inputSchema: {
      type: 'object',
      properties: {
        appName: {
          type: 'string',
          description: 'Localized app name, bundle name (e.g. Calculator), or bundleId.',
        },
        sessionId: { type: 'string', default: 'default' },
        mode: { type: 'string', enum: ['auto', 'compact', 'diff', 'topk', 'raw'], default: 'compact' },
        query: { type: 'string', description: 'Natural-language query for mode="topk".' },
        topK: { type: 'integer', minimum: 1, maximum: 50, default: 8 },
        interactiveOnly: { type: 'boolean', default: true },
        maxDepth: { type: 'integer', minimum: 1, maximum: 24, default: 8 },
        maxVisited: { type: 'integer', minimum: 50, maximum: 8000, default: 2000 },
        ocrFallback: { type: 'boolean', default: false },
        windowId: { type: 'string' },
      },
      required: ['appName'],
      additionalProperties: false,
    },
    execute: async (args, { client, optimizer }) => {
      const appName = String(args.appName ?? '');
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
      const mode = (typeof args.mode === 'string' ? args.mode : 'compact') as SnapshotMode;
      const interactiveOnly = args.interactiveOnly !== false;
      const maxDepth = typeof args.maxDepth === 'number' ? args.maxDepth : 8;
      const maxVisited = typeof args.maxVisited === 'number' ? args.maxVisited : 2000;
      const ocrFallback = Boolean(args.ocrFallback);
      const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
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
      const { optimization, telemetry } = optimizer.optimize({
        sessionId,
        appName: snap.appName,
        elements: snap.elements,
        mode,
        query,
        topK,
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
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', default: 'default' },
        appName: { type: 'string' },
        windowId: { type: 'string' },
        waitMs: { type: 'number', minimum: 0, maximum: 10000 },
        stopOnError: { type: 'boolean', default: true },
        actions: {
          type: 'array',
          minItems: 1,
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
              maxDepth: { type: 'integer', minimum: 1, maximum: 24 },
              label: { type: 'string' },
              preset: { type: 'string', enum: ['human', 'precise', 'swift', 'instant'] },
              mode: { type: 'string', enum: ['virtual', 'physical'] },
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
      const res = await client.batch({ sessionId, appName, windowId, waitMs, actions, stopOnError });
      const telemetry = optimizer.recordBatch(actions.length);
      return { ...res, telemetry };
    },
  });

  registry.register({
    name: 'pointer_lock',
    description:
      'Manage app-wide or window-scoped (app#windowId) mutual-exclusion locks with optional waitMs queue.',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['acquire', 'release', 'list'] },
        appName: { type: 'string' },
        windowId: { type: 'string' },
        sessionId: { type: 'string', default: 'default' },
        ttlSec: { type: 'number', default: 15 },
        waitMs: { type: 'number', minimum: 0, maximum: 10000, default: 0 },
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
    description: 'Run the live 120Hz virtual cursor demo tour (single or dual concurrent sessions).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', default: 'default' },
        multi: { type: 'boolean', default: false },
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
