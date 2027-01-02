import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { estimateTokens, SnapshotOptimizer, type KoffPointerClient } from '@koff-pointer/core';
import { createMcpHandler, PROTOCOL_VERSION, SERVER_INFO } from '../server.js';
import { createDefaultToolRegistry, extractHaltReasonFromError, isHaltDetail } from '../tools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.resolve(__dirname, '../server.js');

function createMockClient(overrides: Partial<Record<string, unknown>> = {}): KoffPointerClient {
  const base = {
    status: async () => ({
      daemonVersion: '0.5.1',
      socketPath: '/tmp/mock.sock',
      refreshRateHz: 120,
      accessibilityGranted: true,
      inputMonitoringGranted: true,
      screenRecordingGranted: true,
      rssMb: 20,
      screenWidth: 1440,
      screenHeight: 900,
      activeCursorCount: 1,
      locks: [],
      paused: false,
      humanActive: false,
      cursors: [],
    }),
    setSkin: async (sessionId: string, skin: unknown) => ({ cursor: { sessionId, skin } }),
    snapshot: async (appName: string, opts: { windowId?: string } = {}) => ({
      appName,
      windowId: opts.windowId ?? 'w1',
      windowBounds: { x: 0, y: 0, width: 1000, height: 700 },
      count: 3,
      elements: [
        { ref: '@e1', role: 'button', name: 'Save', value: '', enabled: true, bounds: { x: 20, y: 20, width: 80, height: 32 } },
        { ref: '@e2', role: 'menuitem', name: 'Popup Menu', value: '', enabled: true, bounds: { x: 2400, y: 1800, width: 120, height: 28 } },
        { ref: '@e3', role: 'button', name: 'Offscreen', value: '', enabled: true, bounds: { x: 3000, y: 2000, width: 80, height: 32 } },
      ],
      ocrFallbackUsed: false,
      ocrCount: 0,
    }),
    batch: async (params: { sessionId: string; actions: Array<{ action: string }> }) => ({
      sessionId: params.sessionId,
      total: params.actions.length,
      succeeded: params.actions.length,
      failed: 0,
      totalMs: 12,
      results: params.actions.map((a, index) => ({ index, action: a.action, ok: true, detail: 'ok' })),
    }),
    lockApp: async (appName: string, sessionId: string) => ({
      acquired: true,
      appKey: appName.toLowerCase(),
      holder: sessionId,
      expiresAt: 100,
      renewed: false,
    }),
    unlockApp: async (appName?: string, sessionId = 'default', windowId = '') => ({
      releasedCount: 1,
      sessionId,
      appName: appName ?? '',
      windowId,
    }),
    listLocks: async () => ({ locks: [] }),
    listWindows: async (appName: string) => ({
      appName,
      windows: [
        { windowId: 'w1', title: `${appName} Main`, bounds: { x: 0, y: 0, width: 1200, height: 800 } },
        { windowId: 'w2', title: `${appName} Settings`, bounds: { x: 100, y: 100, width: 640, height: 480 } },
      ],
    }),
    demoTour: async (params: { sessionId: string; multi: boolean }) => ({
      completed: true,
      multi: params.multi,
      sessions: [],
    }),
    ...overrides,
  };
  return base as unknown as KoffPointerClient;
}

function makeHarness(clientOverrides: Partial<Record<string, unknown>> = {}) {
  const messages: Array<Record<string, unknown>> = [];
  const context = {
    client: createMockClient(clientOverrides),
    optimizer: new SnapshotOptimizer(),
  };
  const registry = createDefaultToolRegistry();
  const { handleRequest } = createMcpHandler(context, registry, (msg) => {
    messages.push(msg);
  });
  return { messages, handleRequest, context };
}

describe('@koff-pointer/mcp server & halt contract', () => {
  it('handles initialize, ping, and tools/list within 6-tool / 2500-token schema budget', async () => {
    const { messages, handleRequest } = makeHarness();
    await handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    await handleRequest({ jsonrpc: '2.0', id: 2, method: 'ping' });
    await handleRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' });

    const initResult = messages[0]?.result as Record<string, unknown>;
    assert.equal(initResult.protocolVersion, PROTOCOL_VERSION);
    assert.deepEqual(initResult.serverInfo, SERVER_INFO);
    assert.ok(typeof initResult.instructions === 'string' && initResult.instructions.includes('mode="auto"'));

    const toolsResult = messages[2]?.result as { tools: Array<{ name: string; annotations?: Record<string, unknown> }> };
    assert.equal(toolsResult.tools.length, 6);
    for (const tool of toolsResult.tools) {
      assert.ok(tool.annotations?.title, `Missing annotations.title on ${tool.name}`);
    }
    const schemaTokens = estimateTokens(JSON.stringify(toolsResult.tools));
    assert.ok(schemaTokens <= 2500, `Raw tools/list tokens exceeded 2,500 budget: ${schemaTokens}`);
  });

  it('pointer_snapshot defaults to auto (compact -> unchanged) with 6-tuple isolation & viewportOnly exemption', async () => {
    const { messages, handleRequest } = makeHarness();

    await handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'pointer_snapshot', arguments: { appName: 'Chrome', windowId: 'w1', viewportOnly: true } },
    });
    const first = JSON.parse(((messages[0]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(first.mode, 'compact');
    assert.ok(first.dsl.includes('Save'));
    assert.ok(first.dsl.includes('Popup Menu'));
    assert.ok(!first.dsl.includes('Offscreen'));

    await handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'pointer_snapshot', arguments: { appName: 'Chrome', windowId: 'w1', viewportOnly: true } },
    });
    const second = JSON.parse(((messages[1]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(second.mode, 'unchanged');
    assert.equal(second.dsl, '=unchanged');

    // Different windowId starts a fresh compact baseline
    await handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'pointer_snapshot', arguments: { appName: 'Chrome', windowId: 'w2' } },
    });
    const third = JSON.parse(((messages[2]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(third.mode, 'compact');
  });

  it('executes pointer_status, pointer_skin, pointer_lock, pointer_demo, and pointer_batch cleanly', async () => {
    const { messages, handleRequest } = makeHarness();
    const calls = [
      { name: 'pointer_status', arguments: {} },
      { name: 'pointer_skin', arguments: { sessionId: 'coder', presetSkin: 'mint-coder' } },
      { name: 'pointer_lock', arguments: { op: 'acquire', appName: 'Chrome', windowId: 'w1' } },
      { name: 'pointer_lock', arguments: { op: 'release', appName: 'Chrome', windowId: 'w1' } },
      { name: 'pointer_lock', arguments: { op: 'list' } },
      { name: 'pointer_demo', arguments: { sessionId: 'default', multi: true } },
      { name: 'pointer_batch', arguments: { appName: 'Chrome', actions: [{ action: 'wait', ms: 10 }] } },
    ];
    for (let i = 0; i < calls.length; i++) {
      await handleRequest({ jsonrpc: '2.0', id: i + 10, method: 'tools/call', params: calls[i] });
      const res = messages[i]?.result as { isError?: boolean };
      assert.equal(res.isError, undefined, `Call ${calls[i]!.name} unexpectedly errored`);
    }

    // Invalid skin preset returns isError
    await handleRequest({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'pointer_skin', arguments: { presetSkin: 'nonexistent' } },
    });
    assert.equal((messages.at(-1)?.result as { isError?: boolean }).isError, true);
  });

  it('supports lock-atomic batch afterSnapshot (auto compact -> unchanged) and wait_for matchedRef', async () => {
    const { messages, handleRequest } = makeHarness({
      batch: async (params: { sessionId: string; appName?: string; windowId?: string; actions: Array<{ action: string }> }) => ({
        sessionId: params.sessionId,
        total: params.actions.length,
        succeeded: params.actions.length,
        failed: 0,
        totalMs: 18,
        results: [
          {
            index: 0,
            action: 'wait_for',
            ok: true,
            detail: 'wait_for present in 50ms (1)',
            matchedRef: '@e1',
            matchedBounds: { x: 10, y: 10, width: 80, height: 30 },
          },
        ],
        afterSnapshot: {
          appName: params.appName ?? 'TextEdit',
          windowId: params.windowId ?? 'w1',
          windowBounds: { x: 0, y: 0, width: 600, height: 400 },
          count: 1,
          elements: [
            { ref: '@e1', role: 'button', name: 'Save', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 30 } },
          ],
        },
      }),
    });

    // Rejects afterSnapshot without appName
    await handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'pointer_batch',
        arguments: {
          actions: [{ action: 'wait_for', query: 'Save' }],
          afterSnapshot: { mode: 'auto' },
        },
      },
    });
    assert.equal((messages[0]?.result as { isError?: boolean }).isError, true);

    // First batch returns compact afterSnapshot + matchedRef
    await handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'pointer_batch',
        arguments: {
          sessionId: 'alpha',
          appName: 'TextEdit',
          windowId: 'w1',
          actions: [{ action: 'wait_for', query: 'Save' }],
          afterSnapshot: { mode: 'auto' },
        },
      },
    });
    const b1 = JSON.parse(((messages[1]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(b1.results[0].matchedRef, '@e1');
    assert.equal(b1.afterSnapshot.mode, 'compact');
    assert.ok(b1.afterSnapshot.dsl.includes('Save'));

    // Second batch returns =unchanged diff in 1 MCP call
    await handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'pointer_batch',
        arguments: {
          sessionId: 'alpha',
          appName: 'TextEdit',
          windowId: 'w1',
          actions: [{ action: 'wait_for', query: 'Save' }],
          afterSnapshot: { mode: 'auto' },
        },
      },
    });
    const b2 = JSON.parse(((messages[2]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(b2.afterSnapshot.mode, 'unchanged');
    assert.equal(b2.afterSnapshot.dsl, '=unchanged');
  });

  it('detects all halt reasons in both non-throwing batch payloads and thrown errors', async () => {
    const haltTokens = [
      'paused-by-human',
      'yielded-to-human',
      'blocked-secure-field',
      'blocked-secure-event-input',
      'blocked-by-safety-guard:1password',
      'blocked-physical-mode-disabled',
      'blocked-foreground-activation',
      'blocked-target-warped-cursor',
      'blocked-target-stole-focus',
      'non-intrusive-unsupported:drag',
      'non-intrusive-unsupported:click',
      'non-intrusive-unsupported:ocr-target',
      'non-intrusive-unsupported:missing-target-app',
    ];
    for (const token of haltTokens) {
      assert.equal(isHaltDetail(token), true, `Expected halt detail: ${token}`);
      assert.equal(extractHaltReasonFromError(`RPC failed: ${token}`), token);

      const { messages, handleRequest } = makeHarness({
        batch: async () => ({
          sessionId: 's1',
          total: 2,
          succeeded: 1,
          failed: 1,
          totalMs: 5,
          results: [
            { index: 0, action: 'wait', ok: true, detail: 'waited 10ms' },
            { index: 1, action: 'click', ok: false, detail: token },
          ],
        }),
      });
      await handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'pointer_batch', arguments: { actions: [{ action: 'wait', ms: 10 }, { action: 'click', ref: '@e1' }] } },
      });
      const res = messages[0]?.result as { isError?: boolean; content: Array<{ text: string }> };
      assert.equal(res.isError, true, `Batch halt should set isError for ${token}`);
      const body = JSON.parse(res.content[0]!.text);
      assert.equal(body.halted, true);
      assert.equal(body.haltReason, token);
      assert.equal(body.retryable, false);
      assert.equal(body.forbidPhysicalFallback, true);
      assert.ok(typeof body.directive === 'string' && body.directive.includes('agent-desktop'));
      assert.equal(body.results.length, 2, 'Preserve successful step logs');
    }

    const thrownHarness = makeHarness({
      snapshot: async () => {
        throw new Error('denied: blocked-by-safety-guard:keychain');
      },
    });
    await thrownHarness.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'pointer_snapshot', arguments: { appName: 'Keychain Access' } },
    });
    const errRes = thrownHarness.messages[0]?.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(errRes.isError, true);
    const errBody = JSON.parse(errRes.content[0]!.text);
    assert.equal(errBody.halted, true);
    assert.equal(errBody.haltReason, 'blocked-by-safety-guard:keychain');
    assert.equal(errBody.retryable, false);

    for (const r1Thrown of ['blocked-physical-mode-disabled', 'blocked-foreground-activation', 'non-intrusive-unsupported:drag']) {
      const r1Harness = makeHarness({
        batch: async () => {
          throw new Error(`rejected: ${r1Thrown}`);
        },
      });
      await r1Harness.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'pointer_batch', arguments: { actions: [{ action: 'wait', ms: 10 }] } },
      });
      const r1Res = r1Harness.messages[0]?.result as { isError?: boolean; content: Array<{ text: string }> };
      assert.equal(r1Res.isError, true);
      const r1Body = JSON.parse(r1Res.content[0]!.text);
      assert.equal(r1Body.halted, true);
      assert.equal(r1Body.haltReason, r1Thrown);
      assert.equal(r1Body.retryable, false);
    }
  });

  it('responds cleanly over live stdio child process pipe', async () => {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [SERVER_ENTRY], { stdio: ['pipe', 'pipe', 'pipe'] });
      let buf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) reject(new Error(`MCP exited with code ${code}`));
        else resolve(buf);
      });
      child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
      child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n');
      child.stdin.end();
    });
    const lines = stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].result.serverInfo.version, SERVER_INFO.version);
    assert.equal(lines[1].result.tools.length, 6);
  });

  it('responds cleanly when invoked through a symlink path (e.g. /tmp -> /private/tmp)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-mcp-sym-'));
    const symPath = path.join(tmpDir, 'server-link.js');
    try {
      try {
        fs.symlinkSync(SERVER_ENTRY, symPath, 'file');
      } catch (err) {
        if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'EPERM') {
          return;
        }
        throw err;
      }
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(process.execPath, [symPath], { stdio: ['pipe', 'pipe', 'pipe'] });
        let buf = '';
        child.stdout.on('data', (chunk) => {
          buf += chunk.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code !== 0) reject(new Error(`MCP via symlink exited with code ${code}`));
          else resolve(buf);
        });
        child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
        child.stdin.end();
      });
      const parsed = JSON.parse(stdout.trim());
      assert.equal(parsed.result.serverInfo.version, SERVER_INFO.version);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('pointer_batch auto-heals stale ref from cached pointer_snapshot once and returns healedSteps', async () => {
    let batchCalls = 0;
    let snapCalls = 0;
    const { messages, handleRequest } = makeHarness({
      snapshot: async (appName: string) => {
        snapCalls += 1;
        if (snapCalls === 1) {
          return {
            appName,
            windowId: 'w1',
            count: 1,
            elements: [
              { ref: '@e1', role: 'button', name: 'Apply', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 30 } },
            ],
          };
        }
        return {
          appName,
          windowId: 'w1',
          count: 1,
          elements: [
            { ref: '@e7', role: 'button', name: 'Apply', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 30 } },
          ],
        };
      },
      batch: async (params: { sessionId: string; actions: Array<{ action: string; ref?: string }> }) => {
        batchCalls += 1;
        if (batchCalls === 1) {
          return {
            sessionId: params.sessionId,
            total: 1,
            succeeded: 0,
            failed: 1,
            totalMs: 4,
            results: [{ index: 0, action: 'click', ok: false, detail: 'stale-ref' }],
          };
        }
        assert.equal(params.actions[0]?.ref, '@e7');
        return {
          sessionId: params.sessionId,
          total: 1,
          succeeded: 1,
          failed: 0,
          totalMs: 6,
          results: [{ index: 0, action: 'click', ok: true, detail: 'ax-ref' }],
        };
      },
    });

    await handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'pointer_snapshot', arguments: { appName: 'Settings', windowId: 'w1' } },
    });
    await handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'pointer_batch',
        arguments: { appName: 'Settings', windowId: 'w1', actions: [{ action: 'click', ref: '@e1' }] },
      },
    });

    const res = messages[1]?.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(res.isError, undefined);
    const body = JSON.parse(res.content[0]!.text);
    assert.equal(body.succeeded, 1);
    assert.equal(body.failed, 0);
    assert.equal(body.healedSteps[0].oldRef, '@e1');
    assert.equal(body.healedSteps[0].newRef, '@e7');
    assert.equal(batchCalls, 2);
    assert.equal(snapCalls, 2);
  });

  it('supports pointer_lock(op="windows") and pointer_snapshot rootRef/ocrMode/ocrRegion/axWake with 7-tuple isolation', async () => {
    const receivedOpts: Array<Record<string, unknown>> = [];
    const { messages, handleRequest } = makeHarness({
      snapshot: async (appName: string, opts: Record<string, unknown> = {}) => {
        receivedOpts.push(opts);
        const isSub = Boolean(opts.rootRef);
        return {
          appName,
          windowId: (opts.windowId as string | undefined) ?? 'w1',
          windowBounds: { x: 0, y: 0, width: 1000, height: 700 },
          ...(isSub ? { rootRef: opts.rootRef } : {}),
          count: 1,
          elements: [
            {
              ref: isSub ? '@s1' : '@e1',
              role: 'button',
              name: isSub ? 'Subtree Action' : 'Main Action',
              value: '',
              enabled: true,
              bounds: { x: 20, y: 20, width: 90, height: 32 },
            },
          ],
          ocrFallbackUsed: opts.ocrMode === 'force',
          ocrMode: (opts.ocrMode as string | undefined) ?? 'off',
          ocrCount: opts.ocrMode === 'force' ? 1 : 0,
          ...(opts.ocrMode === 'auto' ? { ocrSkipReason: 'not-needed-dense-ax' } : {}),
          axWakeStatus: opts.axWake === 'force' ? 'woken-materialized' : 'cached',
        };
      },
    });

    // 1. pointer_lock(op="windows") lists windows and fails when appName is missing
    await handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'pointer_lock', arguments: { op: 'windows', appName: 'Chrome' } },
    });
    const winBody = JSON.parse(((messages[0]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(winBody.appName, 'Chrome');
    assert.equal(winBody.windows.length, 2);
    assert.equal(winBody.windows[0].windowId, 'w1');

    await handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'pointer_lock', arguments: { op: 'windows' } },
    });
    assert.equal((messages[1]?.result as { isError?: boolean }).isError, true);

    // 2. pointer_snapshot parses ocrRegion="x,y,w,h", forwards rootRef/ocrMode/axWake, and returns metadata
    await handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'pointer_snapshot',
        arguments: {
          appName: 'Figma',
          rootRef: '@e14',
          ocrMode: 'force',
          ocrRegion: '100,200,400,300',
          axWake: 'force',
        },
      },
    });
    const snap1 = JSON.parse(((messages[2]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(snap1.mode, 'compact');
    assert.equal(snap1.rootRef, '@e14');
    assert.equal(snap1.ocrMode, 'force');
    assert.equal(snap1.axWakeStatus, 'woken-materialized');
    assert.ok(snap1.dsl.includes('@s1 btn'));
    assert.deepEqual(receivedOpts[0]?.ocrRegion, { x: 100, y: 200, width: 400, height: 300 });
    assert.equal(receivedOpts[0]?.rootRef, '@e14');
    assert.equal(receivedOpts[0]?.axWake, 'force');

    // 3. Repeat identical scoped call -> unchanged; different rootRef or ocrMode -> fresh compact
    await handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'pointer_snapshot',
        arguments: {
          appName: 'Figma',
          rootRef: '@e14',
          ocrMode: 'force',
          ocrRegion: '100,200,400,300',
        },
      },
    });
    const snap2 = JSON.parse(((messages[3]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(snap2.mode, 'unchanged');

    await handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'pointer_snapshot',
        arguments: { appName: 'Figma', rootRef: '@e20', ocrMode: 'auto' },
      },
    });
    const snap3 = JSON.parse(((messages[4]?.result as { content: Array<{ text: string }> }).content[0]!).text);
    assert.equal(snap3.mode, 'compact');
    assert.equal(snap3.ocrSkipReason, 'not-needed-dense-ax');

    // 4. Invalid ocrRegion fails closed
    await handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'pointer_snapshot',
        arguments: { appName: 'Figma', ocrRegion: 'bad,region' },
      },
    });
    assert.equal((messages[5]?.result as { isError?: boolean }).isError, true);
  });
});
