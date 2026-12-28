#!/usr/bin/env node
import * as readline from 'node:readline';
import { KoffPointerClient, SnapshotOptimizer } from '@koff-pointer/core';
import { createDefaultToolRegistry, type McpToolContext } from './tools.js';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'koff-pointer-mcp', version: '0.5.0' };
const SERVER_INSTRUCTIONS = [
  'koff-pointer drives native macOS (AXUIElement + optional Vision OCR) and Windows (UIAutomation) desktop apps through 120Hz click-through virtual cursors without hijacking the physical OS pointer.',
  'Always prefer mode="auto" (compact on first scan, FNV-1a incremental diff thereafter) or mode="topk" with a concise query in pointer_snapshot to minimize context tokens.',
  'Pass interactiveOnly=false when you need to read non-interactive result text (e.g. Calculator displays).',
  'For Canvas/Metal apps on macOS (e.g. Blender), set ocrFallback=true to obtain @v1..@vN (ocr_text) refs processed strictly on device.',
  'Group sequential actions (move, hover, click, double_click, right_click, scroll, drag, type, key, wait, wait_for) into one pointer_batch call with appName (and optional windowId/waitMs).',
  'Use "cmd" modifier on macOS and "ctrl" modifier on Windows for standard shortcuts (t, w, a, c, v).',
  'Stop immediately and report to the user if any tool returns paused-by-human, yielded-to-human, or blocked-by-safety-guard.',
].join(' ');

const context: McpToolContext = {
  client: new KoffPointerClient(),
  optimizer: new SnapshotOptimizer(),
};
const registry = createDefaultToolRegistry();

function writeMessage(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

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
      sendResult(id, {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      });
    } catch (err) {
      sendResult(id, {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      });
    }
    return;
  }

  if (id !== null) {
    sendError(id, -32601, `Method not found: ${method}`);
  }
}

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
