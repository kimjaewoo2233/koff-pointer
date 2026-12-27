import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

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

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Locate the compiled native Swift `koff-pointer-daemon` executable.
 * Returns null if no executable binary is found.
 */
export function resolveDaemonBinary(customPath?: string): string | null {
  const candidates: string[] = [];
  if (customPath) candidates.push(path.resolve(customPath));
  if (process.env.KOFF_POINTER_DAEMON_BIN) {
    candidates.push(path.resolve(process.env.KOFF_POINTER_DAEMON_BIN));
  }

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(
    path.resolve(moduleDir, '../../../native/mac-core/bin/koff-pointer-daemon'),
    path.resolve(process.cwd(), 'native/mac-core/bin/koff-pointer-daemon'),
  );

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Fast Unix socket liveness probe without sending an RPC payload.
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
 * Deduplicates concurrent spawn attempts for the same socket path.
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
      env: {
        ...process.env,
        KOFF_POINTER_SOCKET: socketPath,
      },
    });
    child.unref();

    const timeoutMs = options.startupTimeoutMs ?? 3500;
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
