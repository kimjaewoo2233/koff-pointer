import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { compressSnapshot } from '@koff-pointer/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCacheFileName,
  loadCachedSnapshot,
  saveCachedSnapshot,
} from '../snapshot-cache.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-cache-test-'));
  fs.chmodSync(dir, 0o700);
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('CLI snapshot-cache', () => {
  it('round-trips Map entries atomically and isolates keys by socket & options', () => {
    const dir = makeTmpDir();
    const snap = compressSnapshot([
      { ref: '@e1', role: 'button', name: 'OK', value: '', enabled: true },
    ]);
    const keyA = {
      socketPath: '/tmp/a.sock',
      sessionId: 's1',
      appName: 'Calculator',
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: false,
    };
    const keyB = { ...keyA, socketPath: '/tmp/b.sock' };
    expect(buildCacheFileName(keyA)).not.toBe(buildCacheFileName(keyB));

    expect(saveCachedSnapshot(keyA, snap, { daemonVersion: '0.4.0', appPid: 123, cacheDir: dir })).toBe(true);
    const loaded = loadCachedSnapshot(keyA, { daemonVersion: '0.4.0', appPid: 123, cacheDir: dir });
    expect(loaded).not.toBeNull();
    expect(loaded?.treeHash).toBe(snap.treeHash);
    expect(loaded?.entries.get('@e1')?.element.name).toBe('OK');

    // Wrong socket, wrong version, or wrong PID returns null
    expect(loadCachedSnapshot(keyB, { daemonVersion: '0.4.0', appPid: 123, cacheDir: dir })).toBeNull();
    expect(loadCachedSnapshot(keyA, { daemonVersion: '0.3.0', appPid: 123, cacheDir: dir })).toBeNull();
    expect(loadCachedSnapshot(keyA, { daemonVersion: '0.4.0', appPid: 999, cacheDir: dir })).toBeNull();

    // 7-tuple isolation: rootRef, ocrMode, and ocrRegion produce distinct cache keys
    expect(buildCacheFileName({ ...keyA, rootRef: '@e14' })).not.toBe(buildCacheFileName(keyA));
    expect(buildCacheFileName({ ...keyA, rootRef: '@e14' })).not.toBe(
      buildCacheFileName({ ...keyA, rootRef: '@e20' }),
    );
    expect(buildCacheFileName({ ...keyA, ocrMode: 'auto' })).not.toBe(
      buildCacheFileName({ ...keyA, ocrMode: 'force' }),
    );
    expect(
      buildCacheFileName({ ...keyA, ocrMode: 'force', ocrRegion: '0,0,100,100' }),
    ).not.toBe(
      buildCacheFileName({ ...keyA, ocrMode: 'force', ocrRegion: '100,0,100,100' }),
    );
  });

  it('rejects expired cache entries and symlink cache directories', () => {
    const dir = makeTmpDir();
    const snap = compressSnapshot([
      { ref: '@e1', role: 'button', name: 'Save', value: '', enabled: true },
    ]);
    const key = {
      socketPath: '/tmp/c.sock',
      sessionId: 's1',
      appName: 'Notes',
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: false,
    };
    const now = Date.now();
    saveCachedSnapshot(key, snap, { daemonVersion: '0.4.0', cacheDir: dir, nowMs: now - 15 * 60 * 1000 });
    expect(loadCachedSnapshot(key, { daemonVersion: '0.4.0', cacheDir: dir, nowMs: now })).toBeNull();

    const symDir = path.join(makeTmpDir(), 'link-cache');
    fs.symlinkSync(dir, symDir, process.platform === 'win32' ? 'junction' : 'dir');
    expect(saveCachedSnapshot(key, snap, { daemonVersion: '0.4.0', cacheDir: symDir })).toBe(false);
    expect(loadCachedSnapshot(key, { daemonVersion: '0.4.0', cacheDir: symDir })).toBeNull();
  });
});
