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
