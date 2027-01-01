import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDaemonRunning, KoffPointerClient } from '../index.js';

interface RecordedRequest {
  id: string;
  cmd: string;
  [key: string]: unknown;
}

const cleanupPaths: string[] = [];
const openServers: net.Server[] = [];

function makeTestIpcEndpoint(prefix: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\${prefix}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  cleanupPaths.push(dir);
  return path.join(dir, 'd.sock');
}

async function startMockDaemon(): Promise<{
  socketPath: string;
  requests: RecordedRequest[];
}> {
  const socketPath = makeTestIpcEndpoint('kp-core');
  const requests: RecordedRequest[] = [];

  const server = net.createServer((conn) => {
    let buf = '';
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const parsed = JSON.parse(line) as RecordedRequest;
          requests.push(parsed);
          conn.write(
            `${JSON.stringify({
              id: parsed.id,
              ok: true,
              data: {
                launched: true,
                appName: parsed.appName ?? '',
                pressed: true,
              },
            })}\n`,
          );
        }
        nl = buf.indexOf('\n');
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  openServers.push(server);

  return { socketPath, requests };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (cleanupPaths.length > 0) {
    fs.rmSync(cleanupPaths.pop()!, { recursive: true, force: true });
  }
});

describe('KoffPointerClient non-intrusive RPC contract', () => {
  it('omits activate when launchApp(appName) uses default, and sends explicit activate when provided', async () => {
    const { socketPath, requests } = await startMockDaemon();
    const client = new KoffPointerClient({ socketPath, autoStart: false });

    const resDefault = await client.launchApp('TextEdit');
    expect(resDefault.launched).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.cmd).toBe('launch_app');
    expect(requests[0]?.appName).toBe('TextEdit');
    expect('activate' in requests[0]!).toBe(false);

    const resBg = await client.launchApp('TextEdit', false);
    expect(resBg.launched).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.cmd).toBe('launch_app');
    expect(requests[1]?.appName).toBe('TextEdit');
    expect(requests[1]?.activate).toBe(false);

    const resFg = await client.launchApp('TextEdit', true);
    expect(resFg.launched).toBe(true);
    expect(requests).toHaveLength(3);
    expect(requests[2]?.activate).toBe(true);
  });

  it('includes appName and windowId in press_key RPC payload when supplied', async () => {
    const { socketPath, requests } = await startMockDaemon();
    const client = new KoffPointerClient({ socketPath, autoStart: false });

    const resScoped = await client.pressKey('return', ['cmd'], 's1', 'TextEdit', 'w1');
    expect(resScoped.pressed).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      cmd: 'press_key',
      key: 'return',
      modifiers: ['cmd'],
      sessionId: 's1',
      appName: 'TextEdit',
      windowId: 'w1',
    });

    await client.pressKey('escape', [], 's2');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.cmd).toBe('press_key');
    expect(requests[1]?.key).toBe('escape');
    expect(requests[1]?.sessionId).toBe('s2');
    expect('appName' in requests[1]!).toBe(false);
    expect('windowId' in requests[1]!).toBe(false);
  });

  it('ensureDaemonRunning(verifyCurrent: true) shuts down an outdated daemon before respawning', async () => {
    const socketPath = makeTestIpcEndpoint('kp-hotswap');
    const seenCmds: string[] = [];
    const server = net.createServer((conn) => {
      let buf = '';
      conn.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const parsed = JSON.parse(buf.slice(0, nl).trim()) as RecordedRequest;
          buf = buf.slice(nl + 1);
          seenCmds.push(parsed.cmd);
          if (parsed.cmd === 'status') {
            conn.write(
              `${JSON.stringify({
                id: parsed.id,
                ok: true,
                data: {
                  daemonVersion: '0.5.1',
                  socketPath,
                  // Missing strictNonIntrusive / nonIntrusivePolicyVersion -> outdated!
                },
              })}\n`,
            );
          } else if (parsed.cmd === 'shutdown') {
            conn.end(`${JSON.stringify({ id: parsed.id, ok: true, data: { stopping: true } })}\n`);
            server.close();
          }
          nl = buf.indexOf('\n');
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolve());
    });
    openServers.push(server);

    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-fakebin-'));
    cleanupPaths.push(binDir);
    let fakeBin: string;
    if (process.platform === 'win32') {
      fakeBin = path.join(binDir, 'noop-daemon.exe');
      fs.writeFileSync(fakeBin, 'not-a-valid-pe');
    } else {
      fakeBin = path.join(binDir, 'noop-daemon.sh');
      fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      fs.chmodSync(fakeBin, 0o755);
    }

    // Use a real dummy executable so resolveDaemonBinary(fakeBin) never falls back to a compiled native binary.
    await expect(
      ensureDaemonRunning(socketPath, {
        daemonBin: fakeBin,
        startupTimeoutMs: 250,
        verifyCurrent: true,
      }),
    ).rejects.toThrow();

    expect(seenCmds).toContain('status');
    expect(seenCmds).toContain('shutdown');
  });

  it('KoffPointerClient rejects with an Error (not a resolved object) when pre-v2 respawn fails', async () => {
    const socketPath = makeTestIpcEndpoint('kp-client-hotswap');
    const seenCmds: string[] = [];
    const server = net.createServer((conn) => {
      let buf = '';
      conn.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const parsed = JSON.parse(buf.slice(0, nl).trim()) as RecordedRequest;
          buf = buf.slice(nl + 1);
          seenCmds.push(parsed.cmd);
          if (parsed.cmd === 'status') {
            conn.write(
              `${JSON.stringify({
                id: parsed.id,
                ok: true,
                data: {
                  daemonVersion: '0.5.1',
                  socketPath,
                },
              })}\n`,
            );
          } else if (parsed.cmd === 'shutdown') {
            conn.end(`${JSON.stringify({ id: parsed.id, ok: true, data: { stopping: true } })}\n`);
            server.close();
          }
          nl = buf.indexOf('\n');
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolve());
    });
    openServers.push(server);

    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-fakebin2-'));
    cleanupPaths.push(binDir);
    let fakeBin: string;
    if (process.platform === 'win32') {
      fakeBin = path.join(binDir, 'noop-daemon.exe');
      fs.writeFileSync(fakeBin, 'not-a-valid-pe');
    } else {
      fakeBin = path.join(binDir, 'noop-daemon.sh');
      fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      fs.chmodSync(fakeBin, 0o755);
    }

    const client = new KoffPointerClient({ socketPath, daemonBin: fakeBin, autoStart: true });
    let caught: unknown;
    try {
      await client.status();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(seenCmds).toContain('status');
    expect(seenCmds).toContain('shutdown');
  });

  it('KoffPointerClient resolves cleanly against a compliant v2 mock socket', async () => {
    const socketPath = makeTestIpcEndpoint('kp-client-v2');
    const server = net.createServer((conn) => {
      let buf = '';
      conn.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const parsed = JSON.parse(buf.slice(0, nl).trim()) as RecordedRequest;
          buf = buf.slice(nl + 1);
          if (parsed.cmd === 'status') {
            conn.write(
              `${JSON.stringify({
                id: parsed.id,
                ok: true,
                data: {
                  daemonVersion: '0.5.1',
                  strictNonIntrusive: true,
                  nonIntrusivePolicyVersion: 2,
                  socketPath,
                  refreshRateHz: 120,
                  accessibilityGranted: true,
                  inputMonitoringGranted: true,
                  rssMb: 12,
                  screenWidth: 1440,
                  screenHeight: 900,
                  activeCursorCount: 0,
                  cursors: [],
                },
              })}\n`,
            );
          }
          nl = buf.indexOf('\n');
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolve());
    });
    openServers.push(server);

    const client = new KoffPointerClient({ socketPath, autoStart: true });
    const status = await client.status();
    expect(status.strictNonIntrusive).toBe(true);
    expect(status.nonIntrusivePolicyVersion).toBe(2);
  });
});
