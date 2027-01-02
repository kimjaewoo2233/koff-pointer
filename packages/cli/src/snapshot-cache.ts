import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CompressedEntry, CompressedSnapshot } from '@koff-pointer/core';

export interface SnapshotCacheKeyInput {
  socketPath: string;
  sessionId: string;
  appName: string;
  windowId?: string;
  interactiveOnly: boolean;
  maxDepth: number;
  ocrFallback: boolean;
  ocrMode?: string;
  ocrRegion?: string;
  rootRef?: string;
}

interface SerializedSnapshotRecord {
  version: 1;
  savedAt: number;
  daemonVersion: string;
  appPid?: number;
  snapshot: {
    dsl: string;
    treeHash: string;
    rawCount: number;
    keptCount: number;
    prunedCount: number;
    foldedCount: number;
    rawTokens: number;
    optimizedTokens: number;
    savedTokens: number;
    savingsPct: number;
    entries: Array<[string, CompressedEntry]>;
  };
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const PRUNE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PRUNE_MAX_FILES = 64;

export function defaultCacheDir(): string {
  if (process.platform === 'win32') {
    let user = process.env.USERNAME ?? '';
    if (!user) {
      try {
        user = os.userInfo().username;
      } catch {
        user = 'user';
      }
    }
    const safeUser = user.replace(/[^A-Za-z0-9_.-]/g, '_') || 'user';
    return path.join(os.tmpdir(), `koff-pointer-cache-${safeUser}`);
  }
  const uid = process.getuid?.();
  return path.join(os.tmpdir(), `koff-pointer-cache-${uid ?? 'user'}`);
}

export function isCacheDisabled(): boolean {
  return process.env.KOFF_POINTER_DISABLE_CACHE === '1';
}

export function buildCacheFileName(input: SnapshotCacheKeyInput): string {
  const ocrMode =
    input.ocrMode?.trim().toLowerCase() || (input.ocrFallback ? 'auto' : 'off');
  const ocrRegion = input.ocrRegion?.trim() ?? '';
  const ocr = ocrRegion ? `${ocrMode}@${ocrRegion}` : ocrMode;
  const rootRef = input.rootRef?.trim() ?? '';
  const raw = JSON.stringify([
    input.socketPath,
    input.sessionId,
    input.appName.trim().toLowerCase(),
    input.windowId ?? '',
    input.interactiveOnly,
    input.maxDepth,
    ocr,
    rootRef,
  ]);
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return `${hash}.json`;
}

function ensureSafeCacheDir(dir: string): boolean {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  if (process.platform !== 'win32') {
    if (process.getuid && st.uid !== process.getuid()) return false;
    if ((st.mode & 0o077) !== 0) {
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        return false;
      }
      const recheck = fs.lstatSync(dir);
      if ((recheck.mode & 0o077) !== 0) return false;
    }
  }
  return true;
}

function pruneCacheDir(dir: string, nowMs: number): void {
  try {
    const names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
    const stats: Array<{ file: string; mtimeMs: number }> = [];
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink() || !st.isFile()) {
          fs.unlinkSync(full);
          continue;
        }
        if (nowMs - st.mtimeMs > PRUNE_MAX_AGE_MS) {
          fs.unlinkSync(full);
          continue;
        }
        stats.push({ file: full, mtimeMs: st.mtimeMs });
      } catch {
        // ignore individual file errors
      }
    }
    if (stats.length > PRUNE_MAX_FILES) {
      stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const excess = stats.length - PRUNE_MAX_FILES;
      for (let i = 0; i < excess; i++) {
        try {
          fs.unlinkSync(stats[i]!.file);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore pruning errors
  }
}

export function loadCachedSnapshot(
  input: SnapshotCacheKeyInput,
  expect: { daemonVersion?: string; appPid?: number; cacheDir?: string; nowMs?: number } = {},
): CompressedSnapshot | null {
  if (isCacheDisabled()) return null;
  const dir = expect.cacheDir ?? defaultCacheDir();
  const nowMs = expect.nowMs ?? Date.now();
  try {
    if (!fs.existsSync(dir) || !ensureSafeCacheDir(dir)) return null;
    const file = path.join(dir, buildCacheFileName(input));
    const fileStat = fs.lstatSync(file);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return null;
    const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(file, readFlags);
    let raw = '';
    try {
      raw = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    const parsed = JSON.parse(raw) as SerializedSnapshotRecord;
    if (parsed.version !== 1) return null;
    if (nowMs - parsed.savedAt > CACHE_TTL_MS) return null;
    if (expect.daemonVersion && parsed.daemonVersion !== expect.daemonVersion) return null;
    if (
      expect.appPid !== undefined &&
      parsed.appPid !== undefined &&
      parsed.appPid !== expect.appPid
    ) {
      return null;
    }
    const s = parsed.snapshot;
    return {
      dsl: s.dsl,
      treeHash: s.treeHash,
      rawCount: s.rawCount,
      keptCount: s.keptCount,
      prunedCount: s.prunedCount,
      foldedCount: s.foldedCount ?? 0,
      rawTokens: s.rawTokens,
      optimizedTokens: s.optimizedTokens,
      savedTokens: s.savedTokens,
      savingsPct: s.savingsPct,
      entries: new Map(s.entries),
    };
  } catch {
    return null;
  }
}

export function saveCachedSnapshot(
  input: SnapshotCacheKeyInput,
  snapshot: CompressedSnapshot,
  meta: { daemonVersion: string; appPid?: number; cacheDir?: string; nowMs?: number },
): boolean {
  if (isCacheDisabled()) return false;
  const dir = meta.cacheDir ?? defaultCacheDir();
  const nowMs = meta.nowMs ?? Date.now();
  try {
    if (!ensureSafeCacheDir(dir)) return false;
    const finalPath = path.join(dir, buildCacheFileName(input));
    const tmpPath = path.join(
      dir,
      `.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
    );
    const record: SerializedSnapshotRecord = {
      version: 1,
      savedAt: nowMs,
      daemonVersion: meta.daemonVersion,
      appPid: meta.appPid,
      snapshot: {
        dsl: snapshot.dsl,
        treeHash: snapshot.treeHash,
        rawCount: snapshot.rawCount,
        keptCount: snapshot.keptCount,
        prunedCount: snapshot.prunedCount,
        foldedCount: snapshot.foldedCount,
        rawTokens: snapshot.rawTokens,
        optimizedTokens: snapshot.optimizedTokens,
        savedTokens: snapshot.savedTokens,
        savingsPct: snapshot.savingsPct,
        entries: Array.from(snapshot.entries.entries()),
      },
    };
    const payload = JSON.stringify(record);
    const writeFlags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(tmpPath, writeFlags, 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, finalPath);
    pruneCacheDir(dir, nowMs);
    return true;
  } catch {
    return false;
  }
}
