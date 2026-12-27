import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SOCKET_PATH, KoffPointerClient, type DaemonStatus } from '@koff-pointer/core';
import { detectSetupTargets } from './setup.js';

export type DoctorSeverity = 'ok' | 'warn' | 'fail';

export interface DoctorCheckItem {
  id: string;
  label: string;
  status: DoctorSeverity;
  detail: string;
  fixHint?: string;
}

export interface DoctorReport {
  ok: boolean;
  hasWarnings: boolean;
  expectedVersion: string;
  socketPath: string;
  checks: DoctorCheckItem[];
}

export interface RunDoctorOptions {
  socketPath?: string;
  projectRoot?: string;
  homeDir?: string;
  expectedVersion?: string;
  clientFactory?: (socketPath: string) => Pick<KoffPointerClient, 'status'>;
}

const EXPECTED_VERSION = '0.4.0';

function resolveProjectRoot(override?: string): string {
  if (override) return path.resolve(override);
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../..');
}

export async function runDoctor(options: RunDoctorOptions = {}): Promise<DoctorReport> {
  const socketPath =
    options.socketPath ?? process.env.KOFF_POINTER_SOCKET ?? DEFAULT_SOCKET_PATH;
  const projectRoot = resolveProjectRoot(options.projectRoot);
  const expectedVersion = options.expectedVersion ?? EXPECTED_VERSION;
  const checks: DoctorCheckItem[] = [];

  // 1. Daemon binary
  const daemonBin =
    process.env.KOFF_POINTER_DAEMON_BIN ??
    path.join(projectRoot, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
  if (fs.existsSync(daemonBin)) {
    checks.push({ id: 'daemon-bin', label: 'Daemon binary', status: 'ok', detail: daemonBin });
  } else {
    checks.push({
      id: 'daemon-bin',
      label: 'Daemon binary',
      status: 'fail',
      detail: `missing (${daemonBin})`,
      fixHint: 'Run: pnpm build:native',
    });
  }

  // 2. Socket lstat safety check
  let socketPresent = false;
  let socketSafe = false;
  try {
    const st = fs.lstatSync(socketPath);
    if (st.isSymbolicLink()) {
      checks.push({
        id: 'socket-file',
        label: 'Unix socket security',
        status: 'fail',
        detail: `${socketPath} is a symbolic link`,
        fixHint: `Remove symlink and restart daemon: rm "${socketPath}"`,
      });
    } else if (!st.isSocket()) {
      checks.push({
        id: 'socket-file',
        label: 'Unix socket security',
        status: 'fail',
        detail: `${socketPath} exists but is not a Unix socket`,
        fixHint: `Remove invalid file and restart daemon: rm "${socketPath}"`,
      });
    } else if (process.getuid && st.uid !== process.getuid()) {
      checks.push({
        id: 'socket-file',
        label: 'Unix socket security',
        status: 'fail',
        detail: `${socketPath} owned by uid ${st.uid} (expected ${process.getuid()})`,
        fixHint: 'Use a private socket path via KOFF_POINTER_SOCKET',
      });
    } else if ((st.mode & 0o777) !== 0o600) {
      checks.push({
        id: 'socket-file',
        label: 'Unix socket security',
        status: 'fail',
        detail: `${socketPath} permissions ${(st.mode & 0o777).toString(8)} (expected 600)`,
        fixHint: `Tighten permissions or restart daemon: chmod 600 "${socketPath}"`,
      });
    } else {
      socketPresent = true;
      socketSafe = true;
      checks.push({
        id: 'socket-file',
        label: 'Unix socket security',
        status: 'ok',
        detail: `${socketPath} (0600, owned by current user)`,
      });
    }
  } catch {
    checks.push({
      id: 'socket-file',
      label: 'Unix socket security',
      status: 'warn',
      detail: `${socketPath} not present (daemon offline)`,
      fixHint: 'Start daemon or run: koff-pointer status',
    });
  }

  // 3. Live daemon probe (strictly autoStart: false)
  let status: DaemonStatus | null = null;
  const client = options.clientFactory
    ? options.clientFactory(socketPath)
    : new KoffPointerClient({ socketPath, autoStart: false });

  try {
    status = await client.status();
    checks.push({
      id: 'daemon-rpc',
      label: 'Daemon RPC status',
      status: 'ok',
      detail: `online (${status.refreshRateHz}Hz, ${status.displayCount ?? 1} displays, ${status.screenWidth}x${status.screenHeight}, ${status.rssMb}MB RSS)`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: string })?.code;
    const isStale = socketPresent && (code === 'ECONNREFUSED' || msg.includes('ECONNREFUSED'));
    checks.push({
      id: 'daemon-rpc',
      label: 'Daemon RPC status',
      status: isStale ? 'fail' : socketSafe ? 'fail' : 'warn',
      detail: isStale ? `stale socket (daemon dead) at ${socketPath}` : msg,
      fixHint: isStale
        ? `rm "${socketPath}" && koff-pointer status`
        : 'Start daemon: pnpm daemon',
    });
  }

  // 4. Version & macOS TCC permissions
  if (status) {
    if (!status.daemonVersion) {
      checks.push({
        id: 'daemon-version',
        label: 'Daemon version',
        status: 'warn',
        detail: `outdated daemon (missing daemonVersion, expected ${expectedVersion})`,
        fixHint: 'Rebuild and restart: pnpm build:native && restart koff-pointer-daemon',
      });
    } else if (status.daemonVersion !== expectedVersion) {
      checks.push({
        id: 'daemon-version',
        label: 'Daemon version',
        status: 'warn',
        detail: `version mismatch: daemon=${status.daemonVersion}, expected=${expectedVersion}`,
        fixHint: 'Rebuild and restart: pnpm build:native && restart koff-pointer-daemon',
      });
    } else {
      checks.push({
        id: 'daemon-version',
        label: 'Daemon version',
        status: 'ok',
        detail: status.daemonVersion,
      });
    }

    checks.push({
      id: 'perm-ax',
      label: 'Accessibility permission',
      status: status.accessibilityGranted ? 'ok' : 'fail',
      detail: status.accessibilityGranted ? 'granted' : 'not granted',
      ...(status.accessibilityGranted
        ? {}
        : { fixHint: 'System Settings → Privacy & Security → Accessibility → enable terminal/daemon' }),
    });
    checks.push({
      id: 'perm-input',
      label: 'Input Monitoring permission',
      status: status.inputMonitoringGranted ? 'ok' : 'warn',
      detail: status.inputMonitoringGranted ? 'granted' : 'not granted',
      ...(status.inputMonitoringGranted
        ? {}
        : { fixHint: 'System Settings → Privacy & Security → Input Monitoring → enable terminal/daemon' }),
    });

    if (status.screenRecordingGranted === undefined) {
      checks.push({
        id: 'perm-screen',
        label: 'Screen Recording permission (OCR)',
        status: 'warn',
        detail: 'warn: outdated daemon (screenRecordingGranted unavailable)',
        fixHint: 'Rebuild and restart koff-pointer-daemon (v0.4.0+)',
      });
    } else {
      checks.push({
        id: 'perm-screen',
        label: 'Screen Recording permission (OCR)',
        status: status.screenRecordingGranted ? 'ok' : 'warn',
        detail: status.screenRecordingGranted ? 'granted' : 'not granted (Vision OCR disabled)',
        ...(status.screenRecordingGranted
          ? {}
          : {
              fixHint:
                'System Settings → Privacy & Security → Screen Recording → enable daemon, then restart daemon',
            }),
      });
    }
  }

  // 5. MCP server & SKILL.md readiness
  const mcpServer = path.join(projectRoot, 'packages', 'mcp', 'dist', 'server.js');
  const skillFile = path.join(projectRoot, 'skills', 'koff-pointer', 'SKILL.md');
  checks.push({
    id: 'mcp-server',
    label: 'MCP server build',
    status: fs.existsSync(mcpServer) ? 'ok' : 'fail',
    detail: fs.existsSync(mcpServer) ? mcpServer : `missing (${mcpServer})`,
    ...(fs.existsSync(mcpServer) ? {} : { fixHint: 'Run: pnpm build' }),
  });
  checks.push({
    id: 'skill-bundle',
    label: 'Agent SKILL.md bundle',
    status: fs.existsSync(skillFile) ? 'ok' : 'warn',
    detail: fs.existsSync(skillFile) ? skillFile : `missing (${skillFile})`,
  });

  // 6. AI Client config installation status (check actual entry presence)
  const targets = detectSetupTargets({ homeDir: options.homeDir });
  for (const t of targets) {
    if (!t.detected) continue;
    let installed = false;
    try {
      if (fs.existsSync(t.configPath)) {
        const raw = fs.readFileSync(t.configPath, 'utf8');
        installed = t.kind === 'mcp' ? raw.includes('"koff-pointer"') : raw.length > 0;
      }
    } catch {
      installed = false;
    }
    checks.push({
      id: `client-${t.id}`,
      label: t.label,
      status: installed ? 'ok' : 'warn',
      detail: installed ? `configured (${t.configPath})` : `detected, not configured (${t.configPath})`,
      ...(installed ? {} : { fixHint: `koff-pointer setup --apply --targets ${t.id}` }),
    });
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarnings = checks.some((c) => c.status === 'warn');
  return {
    ok: !hasFail,
    hasWarnings,
    expectedVersion,
    socketPath,
    checks,
  };
}
