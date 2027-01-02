import * as net from 'node:net';
import {
  canConnectSocket,
  computeBinaryFingerprint,
  ensureDaemonRunning,
  resolveDaemonBinary,
  resolveDefaultSocketPath,
  type EnsureDaemonResult,
} from './daemon-launcher.js';
import {
  type AfterSnapshotOptions,
  type AgentPauseState,
  type AppWindowInfo,
  type AxBounds,
  type AxWakeMode,
  type BatchAction,
  type BatchResult,
  type CursorSkin,
  type CursorState,
  type DaemonStatus,
  type LockAcquireResult,
  type MotionPreset,
  type OcrMode,
  type RunningApp,
  type SnapshotResult,
  type WaitForResult,
  type WindowLock,
} from './schema.js';

export function computeBatchTimeoutMs(params: {
  actions: BatchAction[];
  waitMs?: number;
  afterSnapshot?: AfterSnapshotOptions;
}): number {
  const sumWaitMs = params.actions.reduce(
    (acc, a) => acc + (a.action === 'wait' ? (a.ms ?? 100) : 0),
    0,
  );
  const sumWaitForMs = params.actions.reduce(
    (acc, a) => acc + (a.action === 'wait_for' ? (a.timeoutMs ?? 5000) : 0),
    0,
  );
  const lockWaitMs = params.waitMs ?? 0;
  const afterBudgetMs = params.afterSnapshot
    ? params.afterSnapshot.ocrFallback
      ? 4000
      : 3000
    : 0;
  return Math.max(
    12_000,
    params.actions.length * 4000 + sumWaitMs + sumWaitForMs + lockWaitMs + afterBudgetMs + 3000,
  );
}

interface RpcEnvelope<T> {
  id?: string;
  ok: boolean;
  error?: string;
  data?: T;
}

export interface KoffPointerClientOptions {
  socketPath?: string;
  autoStart?: boolean;
  daemonBin?: string;
}

function isSocketUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  return code === 'ENOENT' || code === 'ECONNREFUSED';
}

export class KoffPointerClient {
  private readonly socketPath: string;
  private readonly autoStart: boolean;
  private readonly daemonBin?: string;
  private static readonly VERIFY_TTL_MS = 5_000;
  private reqCounter = 0;
  private verifiedDaemonCurrent = false;
  private lastVerifiedAt = 0;
  private lastKnownDiskFingerprint: string | null = null;

  constructor(options?: string | KoffPointerClientOptions) {
    if (typeof options === 'string') {
      this.socketPath = options;
      this.autoStart = process.env.KOFF_POINTER_NO_AUTOSTART !== '1';
      this.daemonBin = undefined;
    } else {
      this.socketPath = options?.socketPath ?? resolveDefaultSocketPath();
      this.autoStart =
        options?.autoStart ?? process.env.KOFF_POINTER_NO_AUTOSTART !== '1';
      this.daemonBin = options?.daemonBin;
    }
  }

  getSocketPath(): string {
    return this.socketPath;
  }

  ensureDaemon(): Promise<EnsureDaemonResult> {
    return ensureDaemonRunning(this.socketPath, { daemonBin: this.daemonBin });
  }

  private callOnce<T>(payload: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
    const id = `req-${++this.reqCounter}`;
    return new Promise<T>((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      let buffer = '';
      let settled = false;

      const finish = (err?: Error, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(value as T);
      };

      const timer = setTimeout(() => {
        finish(new Error(`koff-pointer daemon timeout (${this.socketPath})`));
      }, timeoutMs);

      socket.on('connect', () => {
        socket.write(`${JSON.stringify({ id, ...payload })}\n`);
      });

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const nl = buffer.indexOf('\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl).trim();
        try {
          const parsed = JSON.parse(line) as RpcEnvelope<T>;
          if (!parsed.ok) {
            finish(new Error(parsed.error ?? 'Daemon RPC error'));
          } else {
            finish(undefined, parsed.data as T);
          }
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });

      socket.on('error', (err) => {
        const wrapped = new Error(
          `koff-pointer daemon unavailable at ${this.socketPath}: ${err.message}`,
        ) as Error & { code?: string };
        wrapped.code = (err as NodeJS.ErrnoException).code;
        finish(wrapped);
      });
    });
  }

  private shouldVerifyDaemon(): boolean {
    if (!this.verifiedDaemonCurrent) return true;
    const now = Date.now();
    if (now - this.lastVerifiedAt < KoffPointerClient.VERIFY_TTL_MS) return false;
    this.lastVerifiedAt = now;
    const bin = resolveDaemonBinary(this.daemonBin);
    const fp = bin ? computeBinaryFingerprint(bin) : null;
    if (fp && fp !== this.lastKnownDiskFingerprint) {
      return true;
    }
    return false;
  }

  private async call<T>(payload: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
    if (this.autoStart && payload.cmd !== 'shutdown' && this.shouldVerifyDaemon()) {
      try {
        const ensured = await ensureDaemonRunning(this.socketPath, {
          daemonBin: this.daemonBin,
          verifyCurrent: true,
        });
        const bin = ensured.binaryPath ?? resolveDaemonBinary(this.daemonBin);
        this.lastKnownDiskFingerprint = bin ? computeBinaryFingerprint(bin) : null;
        this.verifiedDaemonCurrent = true;
        this.lastVerifiedAt = Date.now();
      } catch (verifyErr) {
        this.verifiedDaemonCurrent = false;
        // Only fall back to callOnce if no native binary exists on disk AND a custom/mock daemon is still listening (e.g. Linux/test mock socket).
        // Never swallow a shutdown/respawn failure or throw a resolved RPC payload!
        if (!resolveDaemonBinary(this.daemonBin) && (await canConnectSocket(this.socketPath, 150))) {
          return await this.callOnce<T>(payload, timeoutMs);
        }
        throw verifyErr;
      }
    }
    try {
      return await this.callOnce<T>(payload, timeoutMs);
    } catch (err) {
      if (this.autoStart && isSocketUnavailableError(err)) {
        const ensured = await ensureDaemonRunning(this.socketPath, {
          daemonBin: this.daemonBin,
          verifyCurrent: true,
        });
        const bin = ensured.binaryPath ?? resolveDaemonBinary(this.daemonBin);
        this.lastKnownDiskFingerprint = bin ? computeBinaryFingerprint(bin) : null;
        this.verifiedDaemonCurrent = true;
        this.lastVerifiedAt = Date.now();
        return await this.callOnce<T>(payload, timeoutMs);
      }
      throw err;
    }
  }

  status(): Promise<DaemonStatus> {
    return this.call<DaemonStatus>({ cmd: 'status' }, 2500);
  }

  /** Ask the running daemon to register itself with macOS TCC prompts (no-op on Windows). */
  requestPermissions(params: {
    promptAccessibility?: boolean;
    promptScreenRecording?: boolean;
  } = {}): Promise<{
    accessibilityGranted: boolean;
    screenRecordingGranted?: boolean;
    promptedAccessibility?: boolean;
    promptedScreenRecording?: boolean;
    bundleIdentifier?: string;
    bundlePath?: string;
  }> {
    return this.call(
      {
        cmd: 'request_permissions',
        promptAccessibility: params.promptAccessibility ?? true,
        promptScreenRecording: params.promptScreenRecording ?? false,
      },
      5000,
    );
  }

  /** Request graceful daemon shutdown without ever auto-starting a stopped daemon. */
  shutdown(): Promise<{ stopping: boolean; socketPath: string }> {
    return this.callOnce<{ stopping: boolean; socketPath: string }>({ cmd: 'shutdown' }, 2500);
  }

  listCursors(): Promise<{ cursors: CursorState[] }> {
    return this.call<{ cursors: CursorState[] }>({ cmd: 'list_cursors' }, 2500);
  }

  setSkin(sessionId: string, skin: CursorSkin): Promise<{ cursor: CursorState }> {
    return this.call<{ cursor: CursorState }>({ cmd: 'set_skin', sessionId, skin });
  }

  showCursor(params: {
    sessionId?: string;
    x?: number;
    y?: number;
    label?: string;
    pinned?: boolean;
  }): Promise<{ cursor: CursorState }> {
    return this.call<{ cursor: CursorState }>({ cmd: 'show_cursor', ...params });
  }

  hideCursor(sessionId?: string): Promise<{ hidden: boolean; sessionId: string }> {
    return this.call<{ hidden: boolean; sessionId: string }>({ cmd: 'hide_cursor', sessionId });
  }

  move(params: {
    sessionId?: string;
    x: number;
    y: number;
    targetWidth?: number;
    preset?: MotionPreset;
    label?: string;
  }): Promise<{ sessionId: string; x: number; y: number }> {
    return this.call<{ sessionId: string; x: number; y: number }>({ cmd: 'move', ...params });
  }

  hover(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    x?: number;
    y?: number;
    ref?: string;
    targetWidth?: number;
    preset?: MotionPreset;
    label?: string;
  }): Promise<{ sessionId: string; x: number; y: number; hovered: boolean }> {
    return this.call({ cmd: 'hover', ...params });
  }

  click(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    x?: number;
    y?: number;
    ref?: string;
    targetWidth?: number;
    preset?: MotionPreset;
    label?: string;
    mode?: 'virtual' | 'physical';
  }): Promise<{ sessionId: string; x: number; y: number; clicked: boolean; method: string }> {
    return this.call({ cmd: 'click', ...params });
  }

  doubleClick(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    x?: number;
    y?: number;
    ref?: string;
    preset?: MotionPreset;
    label?: string;
    mode?: 'virtual' | 'physical';
  }): Promise<{ sessionId: string; x: number; y: number; clicked: boolean; method: string }> {
    return this.call({ cmd: 'double_click', ...params });
  }

  rightClick(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    x?: number;
    y?: number;
    ref?: string;
    preset?: MotionPreset;
    label?: string;
    mode?: 'virtual' | 'physical';
  }): Promise<{ sessionId: string; x: number; y: number; clicked: boolean; method: string }> {
    return this.call({ cmd: 'right_click', ...params });
  }

  scroll(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    x?: number;
    y?: number;
    ref?: string;
    dx?: number;
    dy?: number;
    steps?: number;
    preset?: MotionPreset;
    label?: string;
    mode?: 'virtual' | 'physical';
  }): Promise<{ sessionId: string; scrolled: boolean; detail: string }> {
    return this.call({ cmd: 'scroll', ...params });
  }

  drag(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    fromX?: number;
    fromY?: number;
    fromRef?: string;
    toX?: number;
    toY?: number;
    toRef?: string;
    steps?: number;
    preset?: MotionPreset;
    label?: string;
    mode?: 'virtual' | 'physical';
  }): Promise<{ sessionId: string; dragged: boolean; detail: string }> {
    return this.call({ cmd: 'drag', ...params });
  }

  waitFor(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    query?: string;
    role?: string;
    state?: 'present' | 'absent' | 'changed';
    timeoutMs?: number;
    pollMs?: number;
    maxDepth?: number;
  }): Promise<WaitForResult> {
    const timeoutMs = params.timeoutMs ?? 5000;
    return this.call<WaitForResult>({ cmd: 'wait_for', ...params }, timeoutMs + 2500);
  }

  demoTour(params: {
    sessionId?: string;
    multi?: boolean;
  } = {}): Promise<{ completed: boolean; multi: boolean; sessions: CursorState[] }> {
    return this.call({ cmd: 'demo_tour', ...params }, 12_000);
  }

  listApps(): Promise<{ apps: RunningApp[] }> {
    return this.call<{ apps: RunningApp[] }>({ cmd: 'list_apps' }, 4000);
  }

  listWindows(appName: string): Promise<{ appName: string; windows: AppWindowInfo[] }> {
    return this.call<{ appName: string; windows: AppWindowInfo[] }>(
      { cmd: 'list_windows', appName },
      4000,
    );
  }

  launchApp(appName: string, activate?: boolean): Promise<{ launched: boolean; appName: string }> {
    return this.call(
      {
        cmd: 'launch_app',
        appName,
        ...(activate !== undefined ? { activate } : {}),
      },
      8000,
    );
  }

  snapshot(
    appName: string,
    options: {
      sessionId?: string;
      maxDepth?: number;
      maxVisited?: number;
      interactiveOnly?: boolean;
      ocrFallback?: boolean;
      ocrMode?: OcrMode;
      ocrRegion?: AxBounds;
      rootRef?: string;
      axWake?: AxWakeMode;
      windowId?: string;
    } = {},
  ): Promise<SnapshotResult> {
    const usesOcr =
      Boolean(options.ocrFallback) ||
      options.ocrMode === 'auto' ||
      options.ocrMode === 'force' ||
      Boolean(options.ocrRegion);
    const timeoutMs = usesOcr ? 12_000 : 8000;
    return this.call<SnapshotResult>(
      { cmd: 'snapshot', appName, ...options },
      timeoutMs,
    );
  }

  typeText(
    text: string,
    ref?: string,
    sessionId = 'default',
    appName?: string,
    windowId?: string,
  ): Promise<{ typed: boolean; reason?: string }> {
    return this.call({ cmd: 'type_text', text, ref, sessionId, appName, windowId });
  }

  pressKey(
    key: string,
    modifiers: string[] = [],
    sessionId = 'default',
    appName?: string,
    windowId?: string,
  ): Promise<{ pressed: boolean; reason?: string }> {
    return this.call({ cmd: 'press_key', key, modifiers, sessionId, appName, windowId });
  }

  lockApp(
    appName: string,
    sessionId = 'default',
    ttlSec = 15,
    options: { windowId?: string; waitMs?: number } = {},
  ): Promise<LockAcquireResult> {
    const waitMs = options.waitMs ?? 0;
    return this.call<LockAcquireResult>(
      { cmd: 'lock_app', appName, sessionId, ttlSec, windowId: options.windowId, waitMs },
      Math.max(10_000, waitMs + 2500),
    );
  }

  unlockApp(
    appName?: string,
    sessionId = 'default',
    windowId?: string,
  ): Promise<{ releasedCount: number; sessionId: string; appName: string; windowId: string }> {
    return this.call({ cmd: 'unlock_app', appName, sessionId, windowId });
  }

  listLocks(): Promise<{ locks: WindowLock[] }> {
    return this.call<{ locks: WindowLock[] }>({ cmd: 'list_locks' });
  }

  pauseAgents(): Promise<AgentPauseState> {
    return this.call<AgentPauseState>({ cmd: 'pause_agents' });
  }

  resumeAgents(): Promise<AgentPauseState> {
    return this.call<AgentPauseState>({ cmd: 'resume_agents' });
  }

  batch(params: {
    sessionId?: string;
    appName?: string;
    windowId?: string;
    waitMs?: number;
    actions: BatchAction[];
    stopOnError?: boolean;
    afterSnapshot?: AfterSnapshotOptions;
  }): Promise<BatchResult> {
    const timeoutMs = computeBatchTimeoutMs(params);
    return this.call<BatchResult>({ cmd: 'batch', ...params }, timeoutMs);
  }
}
