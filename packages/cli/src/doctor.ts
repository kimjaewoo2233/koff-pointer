import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeBinaryFingerprint,
  KoffPointerClient,
  REQUIRED_NON_INTRUSIVE_POLICY_VERSION,
  resolveDefaultSocketPath,
  type DaemonStatus,
} from '@koff-pointer/core';
import { detectSetupTargets } from './setup.js';
import { checkForUpdate } from './updater.js';

const CONFLICTING_PHYSICAL_MCP_NAMES = [
  'agent-desktop',
  'computer-use',
  'pyautogui',
  'desktop-commander',
  'nut-js',
] as const;

function safeRealpath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isDaemonExecutableName(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  return base === 'koff-pointer-daemon' || base === 'koff-pointer-daemon.exe';
}

function configReferencesServerPath(raw: string, serverPath: string): boolean {
  if (raw.includes(serverPath)) return true;
  const jsonEscaped = JSON.stringify(serverPath).slice(1, -1);
  if (raw.includes(jsonEscaped)) return true;
  const posix = serverPath.replace(/\\/g, '/');
  return raw.includes(posix);
}

function detectConflictingPhysicalMcpNames(raw: string, kind: 'mcp' | 'mcp-toml'): string[] {
  const found: string[] = [];
  if (kind === 'mcp') {
    try {
      const parsed = JSON.parse(raw) as { mcpServers?: Record<string, unknown> };
      const entries = Object.entries(parsed?.mcpServers ?? {});
      for (const name of CONFLICTING_PHYSICAL_MCP_NAMES) {
        const hit = entries.find(([k]) => k.toLowerCase() === name);
        if (!hit) continue;
        const cfg = hit[1];
        if (cfg && typeof cfg === 'object') {
          const rec = cfg as Record<string, unknown>;
          if (rec.disabled === true || rec.enabled === false) continue;
        }
        found.push(name);
      }
      return found;
    } catch {
      // fall through to comment-stripped substring check
    }
  }
  const activeLines = raw
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('#') && !trimmed.startsWith('//');
    })
    .join('\n')
    .toLowerCase();
  for (const name of CONFLICTING_PHYSICAL_MCP_NAMES) {
    if (
      activeLines.includes(`"${name}"`) ||
      activeLines.includes(`[mcp_servers.${name}]`) ||
      activeLines.includes(`[mcp_servers."${name}"]`)
    ) {
      found.push(name);
    }
  }
  return found;
}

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
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  expectedVersion?: string;
  checkUpdate?: boolean;
  clientFactory?: (socketPath: string) => Pick<KoffPointerClient, 'status'>;
}

const EXPECTED_VERSION = '0.5.2';

function resolveProjectRoot(override?: string): string {
  if (override) return path.resolve(override);
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../..');
}

export async function runDoctor(options: RunDoctorOptions = {}): Promise<DoctorReport> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const isWindows = platform === 'win32';
  const socketPath =
    options.socketPath ?? resolveDefaultSocketPath({ platform, env });
  const projectRoot = resolveProjectRoot(options.projectRoot);
  const expectedVersion = options.expectedVersion ?? EXPECTED_VERSION;
  const checks: DoctorCheckItem[] = [];

  // 1. Daemon binary
  const defaultBin = isWindows
    ? path.join(projectRoot, 'native', 'win-core', 'bin', 'koff-pointer-daemon.exe')
    : path.join(projectRoot, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
  const daemonBin = env.KOFF_POINTER_DAEMON_BIN ?? defaultBin;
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

  // 2. IPC endpoint security check (Unix socket on POSIX, Named Pipe on Windows)
  let socketPresent = false;
  let socketSafe = false;
  if (isWindows) {
    if (socketPath.startsWith('\\\\.\\pipe\\') && socketPath.length > '\\\\.\\pipe\\'.length) {
      socketSafe = true;
      checks.push({
        id: 'socket-file',
        label: 'Named pipe security',
        status: 'ok',
        detail: `${socketPath} (CurrentUser SID ACL enforced by daemon)`,
      });
    } else {
      checks.push({
        id: 'socket-file',
        label: 'Named pipe security',
        status: 'fail',
        detail: `invalid Windows named pipe path: ${socketPath}`,
        fixHint: 'Use a path starting with \\\\.\\pipe\\ or unset KOFF_POINTER_SOCKET',
      });
    }
  } else {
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
      status: isStale ? 'fail' : !isWindows && socketSafe ? 'fail' : 'warn',
      detail: isStale ? `stale socket (daemon dead) at ${socketPath}` : msg,
      fixHint: isStale
        ? `rm "${socketPath}" && koff-pointer status`
        : 'Start daemon: pnpm daemon',
    });
  }

  // 4. Version & OS Accessibility/Permission checks
  if (status) {
    if (!status.daemonVersion) {
      checks.push({
        id: 'daemon-version',
        label: 'Daemon version',
        status: 'warn',
        detail: `outdated daemon (missing daemonVersion, expected ${expectedVersion})`,
        fixHint: 'Rebuild and restart: pnpm build:native && node packages/cli/dist/cli.js daemon stop && pnpm daemon',
      });
    } else if (status.daemonVersion !== expectedVersion) {
      checks.push({
        id: 'daemon-version',
        label: 'Daemon version',
        status: 'warn',
        detail: `version mismatch: daemon=${status.daemonVersion}, expected=${expectedVersion}`,
        fixHint: 'Rebuild and restart: pnpm build:native && node packages/cli/dist/cli.js daemon stop && pnpm daemon',
      });
    } else {
      checks.push({
        id: 'daemon-version',
        label: 'Daemon version',
        status: 'ok',
        detail: status.daemonVersion,
      });
    }

    const policyOk =
      status.strictNonIntrusive === true &&
      (status.nonIntrusivePolicyVersion ?? 0) >= REQUIRED_NON_INTRUSIVE_POLICY_VERSION;
    checks.push({
      id: 'daemon-nonintrusive',
      label: 'Strict non-intrusive policy',
      status: policyOk ? 'ok' : 'warn',
      detail: policyOk
        ? `strict non-intrusive v${status.nonIntrusivePolicyVersion} (fingerprint=${status.binaryFingerprint ?? 'n/a'})`
        : `running daemon predates strict non-intrusive v${REQUIRED_NON_INTRUSIVE_POLICY_VERSION} policy`,
      ...(policyOk
        ? {}
        : {
            fixHint: 'Restart daemon: node packages/cli/dist/cli.js daemon stop && node packages/cli/dist/cli.js status',
          }),
    });

    if (
      status.daemonBinaryPath &&
      isDaemonExecutableName(status.daemonBinaryPath) &&
      fs.existsSync(daemonBin) &&
      safeRealpath(daemonBin) !== safeRealpath(status.daemonBinaryPath)
    ) {
      checks.push({
        id: 'daemon-path-mismatch',
        label: 'Daemon binary path',
        status: 'warn',
        detail: `running daemon is from another path (${status.daemonBinaryPath} != ${daemonBin})`,
        fixHint: 'Restart daemon from this installation: node packages/cli/dist/cli.js daemon stop && node packages/cli/dist/cli.js status',
      });
    }

    if (
      fs.existsSync(daemonBin) &&
      status.binaryFingerprint &&
      status.binaryFingerprint !== 'unknown'
    ) {
      const diskFp = computeBinaryFingerprint(daemonBin);
      if (diskFp && diskFp !== status.binaryFingerprint) {
        checks.push({
          id: 'daemon-fingerprint-mismatch',
          label: 'Daemon binary fingerprint',
          status: 'warn',
          detail: `running daemon fingerprint (${status.binaryFingerprint}) differs from disk binary (${diskFp})`,
          fixHint: 'Restart daemon to load rebuilt binary: node packages/cli/dist/cli.js daemon stop && node packages/cli/dist/cli.js status',
        });
      }
    }

    checks.push({
      id: 'perm-ax',
      label: isWindows ? 'UI Automation availability' : 'Accessibility permission',
      status: status.accessibilityGranted ? 'ok' : 'fail',
      detail: status.accessibilityGranted ? 'granted' : 'not granted',
      ...(status.accessibilityGranted
        ? {}
        : {
            fixHint: isWindows
              ? 'Run inside an interactive Windows desktop session (not Session 0)'
              : 'System Settings → Privacy & Security → Accessibility → enable terminal/daemon',
          }),
    });
    checks.push({
      id: 'perm-input',
      label: isWindows ? 'Cursor delta monitoring' : 'Input Monitoring permission',
      status: status.inputMonitoringGranted ? 'ok' : 'warn',
      detail: status.inputMonitoringGranted ? 'granted' : 'not granted',
      ...(status.inputMonitoringGranted
        ? {}
        : {
            fixHint: isWindows
              ? 'Ensure interactive desktop access for GetCursorPos'
              : 'System Settings → Privacy & Security → Input Monitoring → enable terminal/daemon',
          }),
    });

    if (status.screenRecordingGranted === undefined) {
      checks.push({
        id: 'perm-screen',
        label: isWindows ? 'OCR availability' : 'Screen Recording permission (OCR)',
        status: 'warn',
        detail: 'warn: outdated daemon (screenRecordingGranted unavailable)',
        fixHint: 'Rebuild and restart koff-pointer-daemon',
      });
    } else {
      checks.push({
        id: 'perm-screen',
        label: isWindows ? 'OCR availability' : 'Screen Recording permission (OCR)',
        status: status.screenRecordingGranted ? 'ok' : 'warn',
        detail: status.screenRecordingGranted
          ? 'granted'
          : 'not granted (Vision OCR disabled)',
        ...(status.screenRecordingGranted
          ? {}
          : {
              fixHint: isWindows
                ? 'Enable Windows Media OCR language pack if OCR fallback is needed'
                : 'System Settings → Privacy & Security → Screen Recording → enable daemon, then restart daemon',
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
  const targets = detectSetupTargets({ homeDir: options.homeDir, platform, env });
  for (const t of targets) {
    if (!t.detected) continue;
    let installed = false;
    let raw = '';
    try {
      if (fs.existsSync(t.configPath)) {
        raw = fs.readFileSync(t.configPath, 'utf8');
        if (t.kind === 'mcp') {
          installed = raw.includes('"koff-pointer"');
        } else if (t.kind === 'mcp-toml') {
          installed = raw.includes('[mcp_servers.koff-pointer]') || raw.includes('[mcp_servers."koff-pointer"]');
        } else {
          installed = raw.length > 0;
        }
      }
    } catch {
      installed = false;
    }
    checks.push({
      id: `client-${t.id}`,
      label: t.label,
      status: installed ? 'ok' : 'warn',
      detail: installed ? `configured (${t.configPath})` : `detected, not configured (${t.configPath})`,
      ...(installed ? {} : { fixHint: `node packages/cli/dist/cli.js setup --apply --targets ${t.group}` }),
    });

    if (raw && (t.kind === 'mcp' || t.kind === 'mcp-toml')) {
      if (installed && !configReferencesServerPath(raw, mcpServer)) {
        checks.push({
          id: `client-path-${t.id}`,
          label: `${t.label} path`,
          status: 'warn',
          detail: `points to a different koff-pointer installation (expected ${mcpServer})`,
          fixHint: `node packages/cli/dist/cli.js setup --apply --targets ${t.group}`,
        });
      }

      const conflicts = detectConflictingPhysicalMcpNames(raw, t.kind);
      if (conflicts.length > 0) {
        checks.push({
          id: `conflict-mcp-${t.id}`,
          label: `${t.label} conflict`,
          status: 'warn',
          detail: `co-registered physical-cursor MCP tool(s) detected: ${conflicts.join(', ')}`,
          fixHint: 'Disable or restrict physical mouse MCP tools so agents cannot fall back to moving your real cursor',
        });
      }
    }
  }

  if (options.checkUpdate) {
    try {
      const upd = await checkForUpdate({ repoDir: projectRoot });
      checks.push({
        id: 'remote-update',
        label: 'Remote update check',
        status: upd.upToDate ? 'ok' : 'warn',
        detail: upd.upToDate
          ? `up to date (v${upd.currentVersion}, ${upd.currentCommit})`
          : `update available: v${upd.currentVersion} (${upd.currentCommit}) -> v${upd.latestVersion} (${upd.latestCommit}), ${upd.commitsBehind} commit(s) behind`,
        ...(upd.upToDate
          ? {}
          : { fixHint: 'Run: koff-pointer update (or pnpm self-update)' }),
      });
    } catch (err) {
      checks.push({
        id: 'remote-update',
        label: 'Remote update check',
        status: 'warn',
        detail: `failed to check remote updates: ${err instanceof Error ? err.message : String(err)}`,
        fixHint: 'Run: koff-pointer update --check',
      });
    }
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
