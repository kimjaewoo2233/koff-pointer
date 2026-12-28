import assert from 'node:assert/strict';
import * as http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { SKIN_PRESETS } from '@koff-pointer/core';
import { createStudioServer } from './server.mjs';

function request(port, { method = 'GET', path = '/', headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          Host: `127.0.0.1:${port}`,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-json response
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

describe('Studio HTTP server security & Zod validation', () => {
  let server;
  let port;

  const mockClient = {
    status: async () => ({ daemonVersion: '0.5.1', cursors: [] }),
    listCursors: async () => ({ cursors: [] }),
    setSkin: async (sessionId, skin) => ({ cursor: { sessionId, skin } }),
    move: async (params) => ({ sessionId: params.sessionId, x: params.x, y: params.y }),
    click: async (params) => ({ sessionId: params.sessionId, clicked: true, method: 'ax-ref' }),
    hideCursor: async (sessionId) => ({ hidden: true, sessionId: sessionId ?? 'all' }),
    demoTour: async () => ({ completed: true, multi: false, sessions: [] }),
    listApps: async () => ({ apps: [] }),
    snapshot: async (appName, opts = {}) => ({
      appName,
      windowId: opts.windowId ?? 'w1',
      windowBounds: { x: 0, y: 0, width: 1000, height: 700 },
      count: 1,
      elements: [{ ref: '@e1', role: 'button', name: 'OK', value: '', enabled: true, bounds: { x: 10, y: 10, width: 60, height: 30 } }],
    }),
    listLocks: async () => ({ locks: [] }),
    lockApp: async (appName, sessionId) => ({ acquired: true, appKey: appName, holder: sessionId, expiresAt: 0, renewed: false }),
    unlockApp: async (appName, sessionId) => ({ releasedCount: 1, sessionId, appName: appName ?? '', windowId: '' }),
    batch: async (params) => ({
      sessionId: params.sessionId,
      total: params.actions.length,
      succeeded: params.actions.length,
      failed: 0,
      totalMs: 1,
      results: [],
    }),
    pauseAgents: async () => ({ paused: true, humanActive: false }),
    resumeAgents: async () => ({ paused: false, humanActive: false }),
  };

  before(async () => {
    const created = createStudioServer({ host: '127.0.0.1', port: 0, client: mockClient });
    server = created.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('rejects non-loopback bind host (0.0.0.0) fail-fast', () => {
    assert.throws(
      () => createStudioServer({ host: '0.0.0.0', port: 0, client: mockClient }),
      /loopback/i,
    );
  });

  it('validates POST /api/cursor/skin with Zod', async () => {
    const bad = await request(port, {
      method: 'POST',
      path: '/api/cursor/skin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skin: { ...SKIN_PRESETS.emerald.skin, primaryColor: 'not-a-hex', size: 99 } }),
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json?.ok, false);

    const good = await request(port, {
      method: 'POST',
      path: '/api/cursor/skin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'demo', skin: SKIN_PRESETS.emerald.skin }),
    });
    assert.equal(good.status, 200);
    assert.equal(good.json?.ok, true);
    assert.equal(good.json?.cursor?.sessionId, 'demo');
  });

  it('validates POST /api/batch with BatchActionSchema', async () => {
    const empty = await request(port, {
      method: 'POST',
      path: '/api/batch',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions: [] }),
    });
    assert.equal(empty.status, 400);

    const badScroll = await request(port, {
      method: 'POST',
      path: '/api/batch',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions: [{ action: 'scroll', dx: 0, dy: 0 }] }),
    });
    assert.equal(badScroll.status, 400);

    const badWaitFor = await request(port, {
      method: 'POST',
      path: '/api/batch',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions: [{ action: 'wait_for', maxDepth: 30 }] }),
    });
    assert.equal(badWaitFor.status, 400);

    const good = await request(port, {
      method: 'POST',
      path: '/api/batch',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 's1', actions: [{ action: 'wait', ms: 50 }] }),
    });
    assert.equal(good.status, 200);
    assert.equal(good.json?.succeeded, 1);
  });

  it('rejects non-numeric coordinates on POST /api/cursor/move', async () => {
    const bad = await request(port, {
      method: 'POST',
      path: '/api/cursor/move',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ x: 'abc', y: 200 }),
    });
    assert.equal(bad.status, 400);
  });

  it('defaults POST /api/apps/snapshot to auto mode and isolates windowId baselines', async () => {
    const r1 = await request(port, {
      method: 'POST',
      path: '/api/apps/snapshot',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'st1', appName: 'Demo', windowId: 'w1' }),
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.json?.optimization?.mode, 'compact');

    const r2 = await request(port, {
      method: 'POST',
      path: '/api/apps/snapshot',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'st1', appName: 'Demo', windowId: 'w1' }),
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.json?.optimization?.mode, 'unchanged');

    const r3 = await request(port, {
      method: 'POST',
      path: '/api/apps/snapshot',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'st1', appName: 'Demo', windowId: 'w2' }),
    });
    assert.equal(r3.status, 200);
    assert.equal(r3.json?.optimization?.mode, 'compact');
  });

  it('blocks evil Host header, disallowed Origin, non-JSON Content-Type, and oversized bodies', async () => {
    const evilHost = await request(port, {
      method: 'GET',
      path: '/api/status',
      headers: { Host: 'evil.example.com:4173' },
    });
    assert.equal(evilHost.status, 403);

    const evilOrigin = await request(port, {
      method: 'GET',
      path: '/api/status',
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(evilOrigin.status, 403);
    assert.equal(evilOrigin.headers['access-control-allow-origin'], undefined);

    const badMime = await request(port, {
      method: 'POST',
      path: '/api/batch',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"actions":[]}',
    });
    assert.equal(badMime.status, 415);

    const tooLarge = await request(port, {
      method: 'POST',
      path: '/api/batch',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(70_000) }),
    });
    assert.equal(tooLarge.status, 413);
  });
});
