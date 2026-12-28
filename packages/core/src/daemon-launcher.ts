import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SOCKET_PATH } from './schema.js';

export interface EnsureDaemonOptions {
  daemonBin?: string;
  startupTimeoutMs?: number;
}

export interface EnsureDaemonResult {
  started: boolean;
  socketPath: string;
  binaryPath?: string;
}

const inflightStarts = new Map<string, Promise<EnsureDaemonResult>>();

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

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const relBinary =
    platform === 'win32'
      ? path.join('native', 'win-core', 'bin', 'koff-pointer-daemon.exe')
      : path.join('native', 'mac-core', 'bin', 'koff-pointer-daemon');

  candidates.push(
    path.resolve(moduleDir, '../../..', relBinary),
    path.resolve(cwd, relBinary),
  );

  for (const candidate of candidates) {
    if (isExecutableFile(candidate, platform)) return candidate;
  }
  return null;
}

/**
 * Fast Unix socket / Windows Named Pipe liveness probe without sending an RPC payload.
 */
export function canConnectSocket(socketPath: string, timeoutMs = 250): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection(socketPath);
    let settled = false;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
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
  if (await canConnectSocket(socketPath)) {
    return { started: false, socketPath };
  }

  const existing = inflightStarts.get(socketPath);
  if (existing) return existing;

  const task = (async (): Promise<EnsureDaemonResult> => {
    if (await canConnectSocket(socketPath)) {
      return { started: false, socketPath };
    }

    const binaryPath = resolveDaemonBinary(options.daemonBin);
    if (!binaryPath) {
      throw new Error(
        "koff-pointer-daemon binary not found. Run 'pnpm build:native' first or set KOFF_POINTER_DAEMON_BIN.",
      );
    }

    const child = spawn(binaryPath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: process.platform === 'win32',
      env: {
        ...process.env,
        KOFF_POINTER_SOCKET: socketPath,
      },
    });
    child.unref();

    const timeoutMs = options.startupTimeoutMs ?? 4500;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (await canConnectSocket(socketPath, 200)) {
        return { started: true, socketPath, binaryPath };
      }
      await delay(50);
    }

    throw new Error(
      `Timed out waiting for koff-pointer-daemon to bind ${socketPath} after ${timeoutMs}ms.`,
    );
  })();

  inflightStarts.set(socketPath, task);
  try {
    return await task;
  } finally {
    inflightStarts.delete(socketPath);
  }
}
