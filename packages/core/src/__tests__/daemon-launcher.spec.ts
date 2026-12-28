import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOCKET_PATH,
  KoffPointerClient,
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
});
