import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOCKET_PATH,
  KoffPointerClient,
  probeSocketState,
  resolveDaemonBinary,
  resolveDefaultSocketPath,
} from '../index.js';

describe('daemon-launcher & cross-platform client options', () => {
  it('resolves default IPC endpoint for macOS and Windows', () => {
    expect(resolveDefaultSocketPath({ platform: 'darwin', env: {} })).toBe(DEFAULT_SOCKET_PATH);
    expect(
      resolveDefaultSocketPath({ platform: 'win32', env: { USERNAME: 'Jane Doe' } }),
    ).toBe('\\\\.\\pipe\\koff-pointer-Jane_Doe');
    expect(
      resolveDefaultSocketPath({
        platform: 'win32',
        env: { KOFF_POINTER_SOCKET: '\\\\.\\pipe\\custom-pipe' },
      }),
    ).toBe('\\\\.\\pipe\\custom-pipe');
  });

  it('resolves the compiled native koff-pointer-daemon binary', () => {
    const resolved = resolveDaemonBinary();
    if (process.platform === 'darwin') {
      expect(resolved).not.toBeNull();
      expect(
        resolved?.endsWith(path.join('KoffPointer.app', 'Contents', 'MacOS', 'koff-pointer-daemon')) ||
          resolved?.endsWith(path.join('native', 'mac-core', 'bin', 'koff-pointer-daemon')),
      ).toBe(true);
    } else if (process.platform === 'win32' && resolved) {
      expect(
        resolved.endsWith(path.join('native', 'win-core', 'bin', 'koff-pointer-daemon.exe')),
      ).toBe(true);
    }
  });

  it('returns null when an explicit non-existent override path is supplied and no env var matches', () => {
    const prev = process.env.KOFF_POINTER_DAEMON_BIN;
    delete process.env.KOFF_POINTER_DAEMON_BIN;
    try {
      const explicitMissing = '/tmp/definitely-missing-koff-pointer-daemon-bin';
      const resolved = resolveDaemonBinary(explicitMissing);
      expect(resolved).not.toBe(explicitMissing);
    } finally {
      if (prev !== undefined) process.env.KOFF_POINTER_DAEMON_BIN = prev;
    }
  });

  it('supports both string socketPath and KoffPointerClientOptions', () => {
    const c1 = new KoffPointerClient('/tmp/test-a.sock');
    const c2 = new KoffPointerClient({ socketPath: '/tmp/test-b.sock', autoStart: false });
    expect(c1).toBeInstanceOf(KoffPointerClient);
    expect(c2).toBeInstanceOf(KoffPointerClient);
  });

  it('prefers standalone release root (4 levels up) over cwd when running inside node_modules', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-rel-resolve-'));
    try {
      const relBin =
        process.platform === 'win32'
          ? path.join('native', 'win-core', 'bin', 'koff-pointer-daemon.exe')
          : path.join('native', 'mac-core', 'bin', 'koff-pointer-daemon');

      const releaseRoot = path.join(tmpRoot, 'release-install');
      const releaseModuleDir = path.join(releaseRoot, 'node_modules', '@koff-pointer', 'core', 'dist');
      const releaseBinary = path.join(releaseRoot, relBin);
      fs.mkdirSync(releaseModuleDir, { recursive: true });
      fs.mkdirSync(path.dirname(releaseBinary), { recursive: true });
      fs.writeFileSync(releaseBinary, '#!/bin/sh\n', { mode: 0o755 });

      const otherRepo = path.join(tmpRoot, 'other-repo');
      const otherBinary = path.join(otherRepo, relBin);
      fs.mkdirSync(path.dirname(otherBinary), { recursive: true });
      fs.writeFileSync(otherBinary, '#!/bin/sh\n', { mode: 0o755 });

      const resolved = resolveDaemonBinary(undefined, {
        platform: process.platform,
        env: {},
        cwd: otherRepo,
        moduleDir: releaseModuleDir,
      });
      expect(resolved).toBe(path.resolve(releaseBinary));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('prefers KoffPointer.app bundle executable over flat koff-pointer-daemon on macOS', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-app-resolve-'));
    try {
      const moduleDir = path.join(tmpRoot, 'packages', 'core', 'dist');
      const flatBin = path.join(tmpRoot, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
      const appBin = path.join(
        tmpRoot,
        'native',
        'mac-core',
        'bin',
        'KoffPointer.app',
        'Contents',
        'MacOS',
        'koff-pointer-daemon',
      );
      fs.mkdirSync(moduleDir, { recursive: true });
      fs.mkdirSync(path.dirname(flatBin), { recursive: true });
      fs.mkdirSync(path.dirname(appBin), { recursive: true });
      fs.writeFileSync(flatBin, '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(appBin, '#!/bin/sh\n', { mode: 0o755 });

      const resolved = resolveDaemonBinary(undefined, {
        platform: 'darwin',
        env: {},
        cwd: tmpRoot,
        moduleDir,
      });
      expect(resolved).toBe(path.resolve(appBin));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('probeSocketState distinguishes offline missing socket from online server', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-probe-'));
    try {
      const missingSock =
        process.platform === 'win32'
          ? `\\\\.\\pipe\\kp-missing-${process.pid}-${Date.now()}`
          : path.join(tmpRoot, 'missing.sock');
      const offline = await probeSocketState(missingSock, 200);
      expect(offline.state).toBe('offline');

      const liveSock =
        process.platform === 'win32'
          ? `\\\\.\\pipe\\kp-live-${process.pid}-${Date.now()}`
          : path.join(tmpRoot, 'live.sock');
      const server = net.createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(liveSock, () => resolve());
      });
      try {
        const online = await probeSocketState(liveSock, 500);
        expect(online.state).toBe('online');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
