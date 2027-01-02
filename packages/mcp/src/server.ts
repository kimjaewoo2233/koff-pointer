#!/usr/bin/env node
import * as fs from 'node:fs';
import * as readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KoffPointerClient, SnapshotOptimizer } from '@koff-pointer/core';
import {
  createDefaultToolRegistry,
  extractHaltReasonFromError,
  FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
  type McpToolContext,
  type McpToolRegistry,
} from './tools.js';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export const PROTOCOL_VERSION = '2024-11-05';
export const SERVER_INFO = { name: 'koff-pointer-mcp', version: '0.6.0' };
export const SERVER_INSTRUCTIONS = [
  'koff-pointer drives native macOS (AXUIElement + optional Vision OCR) and Windows (UIAutomation) desktop apps through 120Hz click-through virtual cursors without moving the physical OS pointer or stealing foreground focus.',
  'On both macOS and Windows, physical cursor fallback (mode="physical") and foreground activation are disabled; always pass appName (or @eN ref) for key, type, and coordinate actions—unsupported actions fail closed without physical fallback.',
  'Always prefer mode="auto" (compact on first scan, FNV-1a incremental diff thereafter; now the default) or mode="topk" with a concise query in pointer_snapshot to minimize context tokens.',
  'Pass interactiveOnly=false when you need to read non-interactive result text (e.g. Calculator displays).',
  'Use pointer_lock(op="windows", appName=...) to discover multi-window IDs, rootRef="@eN" to inspect a scoped subtree (@s1..@sN without evicting parent refs), and ocrMode="auto"|"force" with optional ocrRegion="x,y,w,h" for on-device macOS Vision OCR (@v1..@vN).',
  'Group sequential actions (move, hover, click, double_click, right_click, scroll, drag, type, key, wait, wait_for) into one pointer_batch call with appName (and optional windowId/waitMs); scroll with dx=0, dy=0 and @eN ref performs semantic scroll_into_view, and stale refs auto-heal once locally when cached.',
  'Use "cmd" modifier on macOS and "ctrl" modifier on Windows for standard shortcuts (t, w, a, c, v).',
  'Stop immediately and report to the user if any tool returns paused-by-human, yielded-to-human, blocked-secure-field, blocked-secure-event-input, blocked-physical-mode-disabled, blocked-foreground-activation, blocked-target-warped-cursor, non-intrusive-unsupported:*, or blocked-by-safety-guard. Never fall back to physical mouse/cursor tools (e.g. agent-desktop desktop_click/desktop_mouse_move, computer-use, pyautogui, cliclick) or focus-stealing scripts.',
].join(' ');

export function createMcpHandler(
  context: McpToolContext,
  registry: McpToolRegistry = createDefaultToolRegistry(),
  writeMessage: (msg: Record<string, unknown>) => void = (msg) => {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  },
) {
  function sendResult(id: string | number | null, result: unknown): void {
    writeMessage({ jsonrpc: '2.0', id, result });
  }

  function sendError(id: string | number | null, code: number, message: string): void {
    writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
  }

  async function handleRequest(msg: JsonRpcRequest): Promise<void> {
    const id = msg.id ?? null;
    const method = msg.method ?? '';

    if (method === 'notifications/initialized') return;

    if (method === 'initialize') {
      sendResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: registry.list() });
      return;
    }

    if (method === 'tools/call') {
      const params = msg.params ?? {};
      const toolName = String(params.name ?? '');
      const toolArgs = (
        params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      ) as Record<string, unknown>;
      try {
        const payload = await registry.call(toolName, toolArgs, context);
        const halted =
          payload !== null &&
          typeof payload === 'object' &&
          (payload as Record<string, unknown>).halted === true;
        sendResult(id, {
          ...(halted ? { isError: true } : {}),
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const haltReason = extractHaltReasonFromError(message);
        const text = haltReason
          ? JSON.stringify(
              {
                error: message,
                halted: true,
                haltReason,
                retryable: false,
                forbidPhysicalFallback: true,
                directive: FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
              },
              null,
              2,
            )
          : message;
        sendResult(id, {
          isError: true,
          content: [{ type: 'text', text }],
        });
      }
      return;
    }

    if (id !== null) {
      sendError(id, -32601, `Method not found: ${method}`);
    }
  }

  return { handleRequest, sendError };
}

function startStdioServer(): void {
  const context: McpToolContext = {
    client: new KoffPointerClient(),
    optimizer: new SnapshotOptimizer(),
  };
  const { handleRequest, sendError } = createMcpHandler(context);

  let requestQueue: Promise<void> = Promise.resolve();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest;
      requestQueue = requestQueue.then(() => handleRequest(parsed)).catch(() => {});
    } catch {
      sendError(null, -32700, 'Parse error');
    }
  });
}

export function isDirectEntrypoint(metaUrl: string, argv1: string | undefined): boolean {
  if (typeof argv1 !== 'string' || !argv1) return false;
  if (metaUrl === pathToFileURL(argv1).href) return true;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(argv1);
  } catch {
    return false;
  }
}

if (isDirectEntrypoint(import.meta.url, process.argv[1])) {
  startStdioServer();
}
