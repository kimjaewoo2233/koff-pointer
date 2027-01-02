import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SOCKET_PATH, type DaemonStatus } from './schema.js';

export const REQUIRED_NON_INTRUSIVE_POLICY_VERSION = 2;

export interface EnsureDaemonOptions {
  daemonBin?: string;
  startupTimeoutMs?: number;
  verifyCurrent?: boolean;
}

export interface EnsureDaemonResult {
  started: boolean;
  restarted?: boolean;
  socketPath: string;
  binaryPath?: string;
}

const inflightStarts = new Map<string, Promise<EnsureDaemonResult>>();

export function computeBinaryFingerprint(filePath: string): string | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    return `${st.size}:${Math.floor(st.mtimeMs / 1000)}`;
  } catch {
    return null;
  }
}

function safeRealpath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isDaemonBinaryName(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  return base === 'koff-pointer-daemon' || base === 'koff-pointer-daemon.exe';
}

function sendSingleRpc(
  socketPath: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; data?: unknown } | null> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    let settled = false;

    const finish = (res: { ok: boolean; data?: unknown } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(res);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ id: 'launcher-probe', ...payload })}\n`);
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl === -1) return;
      try {
        const parsed = JSON.parse(buffer.slice(0, nl).trim()) as { ok?: boolean; data?: unknown };
        finish({ ok: Boolean(parsed.ok), data: parsed.data });
      } catch {
        finish(null);
      }
    });
    socket.once('error', () => finish(null));
  });
}

async function probeDaemonStatusOnce(socketPath: string, timeoutMs = 1200): Promise<DaemonStatus | null> {
  const res = await sendSingleRpc(socketPath, { cmd: 'status' }, timeoutMs);
  if (!res || !res.ok || !res.data || typeof res.data !== 'object') return null;
  return res.data as DaemonStatus;
}

async function sendShutdownOnce(socketPath: string, timeoutMs = 1000): Promise<boolean> {
  const res = await sendSingleRpc(socketPath, { cmd: 'shutdown' }, timeoutMs);
  return Boolean(res?.ok);
}

export function resolveDefaultSocketPath(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    username?: string;
  } = {},
): string {
  const env = options.env ?? process.env;
  const override = env.KOFF_POINTER_SOCKET?.trim();
  if (override) {
    return override;
  }

  const platform = options.platform ?? process.platform;
  if (platform === 'win32') {
    let user = options.username ?? env.USERNAME ?? env.USER ?? '';
    if (!user) {
      try {
        user = os.userInfo().username;
      } catch {
        user = 'user';
      }
    }
    const safeUser = user.replace(/[^A-Za-z0-9_.-]/g, '_') || 'user';
    return `\\\\.\\pipe\\koff-pointer-${safeUser}`;
  }

  return DEFAULT_SOCKET_PATH;
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Locate the compiled native `koff-pointer-daemon` executable for macOS or Windows.
 * Returns null if no executable binary is found.
 */
export function resolveDaemonBinary(
  customPath?: string,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    moduleDir?: string;
  } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const candidates: string[] = [];
  if (customPath) candidates.push(path.resolve(customPath));
  if (env.KOFF_POINTER_DAEMON_BIN) {
    candidates.push(path.resolve(env.KOFF_POINTER_DAEMON_BIN));
  }

  const moduleDir = options.moduleDir ?? path.dirname(fileURLToPath(import.meta.url));
  const relBinaries =
    platform === 'win32'
      ? [path.join('native', 'win-core', 'bin', 'koff-pointer-daemon.exe')]
      : [
          path.join('native', 'mac-core', 'bin', 'KoffPointer.app', 'Contents', 'MacOS', 'koff-pointer-daemon'),
          path.join('native', 'mac-core', 'bin', 'koff-pointer-daemon'),
        ];

  // Standalone release bundles place @koff-pointer/core at <root>/node_modules/@koff-pointer/core/dist (4 levels deep),
  // whereas monorepo builds live at <root>/packages/core/dist (3 levels deep).
  const isNodeModulesLayout = moduleDir.split(path.sep).includes('node_modules');
  const releaseRoot = path.resolve(moduleDir, '../../../..');
  const monorepoRoot = path.resolve(moduleDir, '../../..');
  const roots = isNodeModulesLayout
    ? [releaseRoot, monorepoRoot, cwd]
    : [monorepoRoot, releaseRoot, cwd];

  for (const root of roots) {
    for (const rel of relBinaries) {
      candidates.push(path.resolve(root, rel));
    }
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate, platform)) return candidate;
  }
  return null;
}

export interface SocketProbeResult {
  state: 'online' | 'offline' | 'denied';
  code?: string;
  message?: string;
}

/**
 * Probe Unix socket / Windows Named Pipe distinguishing permission denials (`EPERM`/`EACCES`)
 * from an offline or missing endpoint.
 */
export function probeSocketState(socketPath: string, timeoutMs = 250): Promise<SocketProbeResult> {
  return new Promise<SocketProbeResult>((resolve) => {
    const socket = net.createConnection(socketPath);
    let settled = false;

    const finish = (res: SocketProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(res);
    };

    const timer = setTimeout(() => finish({ state: 'offline', code: 'ETIMEDOUT' }), timeoutMs);
    socket.once('connect', () => finish({ state: 'online' }));
    socket.once('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES') {
        finish({ state: 'denied', code, message: err.message });
      } else {
        finish({ state: 'offline', code, message: err.message });
      }
    });
  });
}

/**
 * Fast Unix socket / Windows Named Pipe liveness probe without sending an RPC payload.
 */
export async function canConnectSocket(socketPath: string, timeoutMs = 250): Promise<boolean> {
  return (await probeSocketState(socketPath, timeoutMs)).state === 'online';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensure `koff-pointer-daemon` is running and listening on `socketPath`.
 * Deduplicates concurrent spawn attempts for the same socket/pipe path.
 */
export async function ensureDaemonRunning(
  socketPath: string,
  options: EnsureDaemonOptions = {},
): Promise<EnsureDaemonResult> {
  const inflightKey = `${socketPath}::${options.verifyCurrent ? 'verify' : 'basic'}`;
  const existing = inflightStarts.get(inflightKey);
  if (existing) return existing;

  const initiallyAlive = await canConnectSocket(socketPath);
  if (initiallyAlive && !options.verifyCurrent) {
    return { started: false, socketPath };
  }

  const task = (async (): Promise<EnsureDaemonResult> => {
    let restarted = false;
    const binaryPath = resolveDaemonBinary(options.daemonBin);

    if (initiallyAlive) {
      if (!options.verifyCurrent) {
        return { started: false, socketPath };
      }

      const status = await probeDaemonStatusOnce(socketPath);
      const policyOk =
        status?.strictNonIntrusive === true &&
        (status?.nonIntrusivePolicyVersion ?? 0) >= REQUIRED_NON_INTRUSIVE_POLICY_VERSION;
      const localFp = binaryPath ? computeBinaryFingerprint(binaryPath) : null;
      const fpMismatch = Boolean(
        binaryPath &&
          localFp &&
          status?.binaryFingerprint &&
          status.binaryFingerprint !== 'unknown' &&
          status.binaryFingerprint !== localFp,
      );
      const pathMismatch = Boolean(
        binaryPath &&
          status?.daemonBinaryPath &&
          isDaemonBinaryName(status.daemonBinaryPath) &&
          safeRealpath(binaryPath) !== safeRealpath(status.daemonBinaryPath),
      );

      if (policyOk && !fpMismatch && !pathMismatch) {
        return { started: false, socketPath };
      }

      restarted = true;
      await sendShutdownOnce(socketPath);
      const stopDeadline = Date.now() + 2000;
      while (Date.now() < stopDeadline) {
        if (!(await canConnectSocket(socketPath, 150))) break;
        await delay(50);
      }
    }

    if (!binaryPath) {
      throw new Error(
        "koff-pointer-daemon binary not found. Run 'pnpm build:native' first or set KOFF_POINTER_DAEMON_BIN.",
      );
    }

    let spawnError: Error | null = null;
    const child = spawn(binaryPath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: process.platform === 'win32',
      env: {
        ...process.env,
        KOFF_POINTER_SOCKET: socketPath,
      },
    });
    child.once('error', (err) => {
      spawnError = err instanceof Error ? err : new Error(String(err));
    });
    child.unref();

    const timeoutMs = options.startupTimeoutMs ?? 4500;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (await canConnectSocket(socketPath, 200)) {
        return { started: true, ...(restarted ? { restarted: true } : {}), socketPath, binaryPath };
      }
      await delay(50);
    }

    throw new Error(
      `Timed out waiting for koff-pointer-daemon to bind ${socketPath} after ${timeoutMs}ms.`,
    );
  })();

  inflightStarts.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inflightStarts.delete(inflightKey);
  }
}
