import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { compareSemver } from './updater.js';

export const DEFAULT_UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_REPO_SLUG = 'kimjaewoo2233/koff-pointer';

export interface UpdateCacheEntry {
  checkedAt: number;
  latestVersion: string;
  releaseUrl?: string;
}

export interface UpdateNotice {
  currentVersion: string;
  latestVersion: string;
  releaseUrl?: string;
}

export interface UpdateNotifierOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  ttlMs?: number;
  nowMs?: number;
  apiBaseUrl?: string;
  repoSlug?: string;
}

export function resolveUpdateCachePath(options?: { homeDir?: string; env?: NodeJS.ProcessEnv }): string {
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? os.homedir();
  const baseDir = env.KOFF_POINTER_HOME?.trim() || path.join(homeDir, '.koff-pointer');
  return path.join(baseDir, 'update-check.json');
}

function readCacheEntry(cachePath: string): UpdateCacheEntry | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as Partial<UpdateCacheEntry>;
    if (typeof raw.checkedAt !== 'number' || typeof raw.latestVersion !== 'string') {
      return null;
    }
    return {
      checkedAt: raw.checkedAt,
      latestVersion: raw.latestVersion.replace(/^v/, ''),
      ...(typeof raw.releaseUrl === 'string' ? { releaseUrl: raw.releaseUrl } : {}),
    };
  } catch {
    return null;
  }
}

export function isUpdateCheckDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.KOFF_POINTER_NO_UPDATE_CHECK === '1' ||
    env.CI === 'true' ||
    env.CI === '1'
  );
}

/**
 * Pure synchronous cache read (<0.2ms). Never hits the network.
 */
export function readCachedUpdateNotice(
  currentVersion: string,
  options: UpdateNotifierOptions = {},
): UpdateNotice | null {
  if (isUpdateCheckDisabled(options.env)) return null;
  const cachePath = resolveUpdateCachePath(options);
  const entry = readCacheEntry(cachePath);
  if (!entry) return null;
  if (compareSemver(currentVersion, entry.latestVersion) < 0) {
    return {
      currentVersion: currentVersion.replace(/^v/, ''),
      latestVersion: entry.latestVersion,
      ...(entry.releaseUrl ? { releaseUrl: entry.releaseUrl } : {}),
    };
  }
  return null;
}

/**
 * Spawns a detached, non-blocking background fetch once every 24h to refresh the update cache.
 */
export function maybeTriggerBackgroundUpdateCheck(options: UpdateNotifierOptions = {}): boolean {
  const env = options.env ?? process.env;
  if (isUpdateCheckDisabled(env)) return false;

  const ttlMs = options.ttlMs ?? DEFAULT_UPDATE_CACHE_TTL_MS;
  const nowMs = options.nowMs ?? Date.now();
  const cachePath = resolveUpdateCachePath(options);
  const existing = readCacheEntry(cachePath);
  if (existing && nowMs - existing.checkedAt < ttlMs) {
    return false;
  }

  const apiBaseUrl = (
    options.apiBaseUrl ??
    env.KOFF_POINTER_RELEASE_API_URL ??
    'https://api.github.com'
  ).replace(/\/+$/, '');
  const repoSlug = options.repoSlug ?? env.KOFF_POINTER_REPO_SLUG ?? DEFAULT_REPO_SLUG;
  const url = `${apiBaseUrl}/repos/${repoSlug}/releases/latest`;

  // Detached tiny script: zero CLI latency, writes 0600 JSON cache, silently ignores network errors.
  const workerScript = `
const fs = require('node:fs');
const path = require('node:path');
const cachePath = ${JSON.stringify(cachePath)};
const url = ${JSON.stringify(url)};
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const headers = { 'User-Agent': 'koff-pointer-updater', 'Accept': 'application/vnd.github+json' };
if (token) headers['Authorization'] = 'Bearer ' + token;
const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), 3000);
fetch(url, { headers, signal: ctrl.signal })
  .then(async (res) => {
    let latestVersion = '';
    let releaseUrl = undefined;
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.tag_name === 'string') {
        latestVersion = data.tag_name.replace(/^v/, '');
      }
      if (data && typeof data.html_url === 'string') {
        releaseUrl = data.html_url;
      }
    }
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const payload = { checkedAt: Date.now(), latestVersion, ...(releaseUrl ? { releaseUrl } : {}) };
    const tmp = cachePath + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(payload) + '\\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, cachePath);
  })
  .catch(() => {})
  .finally(() => clearTimeout(timer));
`;

  try {
    const child = spawn(process.execPath, ['-e', workerScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: process.platform === 'win32',
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
