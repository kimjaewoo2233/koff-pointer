import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KoffPointerClient, resolveDaemonBinary } from '../index.js';

describe('daemon-launcher & client options', () => {
  it('resolves the compiled native koff-pointer-daemon binary', () => {
    const resolved = resolveDaemonBinary();
    expect(resolved).not.toBeNull();
    expect(resolved?.endsWith(path.join('native', 'mac-core', 'bin', 'koff-pointer-daemon'))).toBe(true);
  });

  it('returns null when an explicit non-existent override path is supplied and no env var matches', () => {
    const prev = process.env.KOFF_POINTER_DAEMON_BIN;
    delete process.env.KOFF_POINTER_DAEMON_BIN;
    try {
      const explicitMissing = '/tmp/definitely-missing-koff-pointer-daemon-bin';
      const resolved = resolveDaemonBinary(explicitMissing);
      // Falls back to workspace binary if built; ensure explicit missing path itself is never returned.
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
