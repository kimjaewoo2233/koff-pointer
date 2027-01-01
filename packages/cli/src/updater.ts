import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canConnectSocket, KoffPointerClient, resolveDefaultSocketPath } from '@koff-pointer/core';
import { manageCliShim } from './setup.js';

export interface LocalVersionInfo {
  version: string;
  commit: string;
  branch: string;
  repoDir: string;
}

export interface CheckUpdateOptions {
  repoDir?: string;
  remote?: string;
  branch?: string;
  skipFetch?: boolean;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}

export interface UpdateCheckReport {
  repoDir: string;
  remote: string;
  branch: string;
  currentBranch: string;
  upToDate: boolean;
  currentVersion: string;
  latestVersion: string;
  currentCommit: string;
  latestCommit: string;
  commitsBehind: number;
  commitsAhead: number;
  dirty: boolean;
  dirtyFiles: string[];
  changelog: string[];
}

export interface SelfUpdateOptions extends CheckUpdateOptions {
  checkOnly?: boolean;
  rebuild?: boolean;
  noSetup?: boolean;
  force?: boolean;
  socketPath?: string;
  platform?: NodeJS.Platform;
  onProgress?: (message: string) => void;
  buildRunner?: (repoDir: string, noSetup: boolean, socketPath: string) => Promise<string[]>;
}

export interface SelfUpdateResult {
  mode: 'check' | 'noop' | 'updated';
  updated: boolean;
  fromVersion: string;
  toVersion: string;
  fromCommit: string;
  toCommit: string;
  commitsApplied: number;
  stepsRun: string[];
  check: UpdateCheckReport;
}

function runGit(repoDir: string, args: string[], timeoutMs = 20_000): { status: number; stdout: string; stderr: string } {
  const res = spawnSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? res.error?.message ?? '').trim(),
  };
}

function readPackageVersion(pkgPath: string, fallback = '0.5.1'): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim().length > 0
      ? parsed.version.trim()
      : fallback;
  } catch {
    return fallback;
  }
}

function installHint(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? 'irm https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.ps1 | iex'
    : 'curl -fsSL https://raw.githubusercontent.com/kimjaewoo2233/koff-pointer/main/scripts/install.sh | bash';
}

export function resolveInstallRepoRoot(options?: {
  repoDir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  if (options?.repoDir) return path.resolve(options.repoDir);
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? os.homedir();

  const here = path.dirname(fileURLToPath(import.meta.url));
  const moduleRoot = path.resolve(here, '../../..');
  if (fs.existsSync(path.join(moduleRoot, 'package.json'))) {
    return moduleRoot;
  }

  return env.KOFF_POINTER_HOME?.trim() || path.join(homeDir, '.koff-pointer');
}

export function readLocalVersionInfo(repoDir?: string): LocalVersionInfo {
  const resolved = resolveInstallRepoRoot({ repoDir });
  const version = readPackageVersion(path.join(resolved, 'package.json'));
  const commitRes = runGit(resolved, ['rev-parse', '--short', 'HEAD'], 5_000);
  const branchRes = runGit(resolved, ['rev-parse', '--abbrev-ref', 'HEAD'], 5_000);
  return {
    version,
    commit: commitRes.status === 0 && commitRes.stdout ? commitRes.stdout : 'unknown',
    branch: branchRes.status === 0 && branchRes.stdout ? branchRes.stdout : 'unknown',
    repoDir: resolved,
  };
}

export async function checkForUpdate(options: CheckUpdateOptions = {}): Promise<UpdateCheckReport> {
  const repoDir = resolveInstallRepoRoot(options);
  const remote = options.remote ?? 'origin';
  const branch = options.branch ?? 'main';

  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error(
      `No git repository found at ${repoDir}. Install or re-install with:\n  ${installHint()}`,
    );
  }

  if (!options.skipFetch) {
    const fetchRes = runGit(repoDir, ['fetch', remote, branch, '--quiet'], 20_000);
    if (fetchRes.status !== 0) {
      throw new Error(
        `Failed to fetch ${remote}/${branch}: ${fetchRes.stderr || 'network or git error'}`,
      );
    }
  }

  const branchRes = runGit(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD'], 5_000);
  const currentBranch = branchRes.status === 0 ? branchRes.stdout : 'unknown';

  const curShaRes = runGit(repoDir, ['rev-parse', '--short', 'HEAD'], 5_000);
  const currentCommit = curShaRes.status === 0 ? curShaRes.stdout : 'unknown';

  const remoteRef = `${remote}/${branch}`;
  const latestShaRes = runGit(repoDir, ['rev-parse', '--short', remoteRef], 5_000);
  if (latestShaRes.status !== 0) {
    throw new Error(
      `Remote ref ${remoteRef} not found in ${repoDir}: ${latestShaRes.stderr || 'unknown ref'}`,
    );
  }
  const latestCommit = latestShaRes.stdout;

  const currentVersion = readPackageVersion(path.join(repoDir, 'package.json'));
  let latestVersion = currentVersion;
  const remotePkgRes = runGit(repoDir, ['show', `${remoteRef}:package.json`], 5_000);
  if (remotePkgRes.status === 0 && remotePkgRes.stdout) {
    try {
      const parsed = JSON.parse(remotePkgRes.stdout) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
        latestVersion = parsed.version.trim();
      }
    } catch {
      // keep currentVersion fallback
    }
  }

  const behindRes = runGit(repoDir, ['rev-list', '--count', `HEAD..${remoteRef}`], 5_000);
  const commitsBehind = behindRes.status === 0 ? Number(behindRes.stdout) || 0 : 0;

  const aheadRes = runGit(repoDir, ['rev-list', '--count', `${remoteRef}..HEAD`], 5_000);
  const commitsAhead = aheadRes.status === 0 ? Number(aheadRes.stdout) || 0 : 0;

  const dirtyRes = runGit(repoDir, ['status', '--porcelain', '--untracked-files=no'], 5_000);
  const dirtyFiles =
    dirtyRes.status === 0 && dirtyRes.stdout.length > 0
      ? dirtyRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
      : [];

  const logRes = runGit(repoDir, ['log', '--oneline', '-n', '15', `HEAD..${remoteRef}`], 5_000);
  const changelog =
    logRes.status === 0 && logRes.stdout.length > 0
      ? logRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
      : [];

  return {
    repoDir,
    remote,
    branch,
    currentBranch,
    upToDate: commitsBehind === 0,
    currentVersion,
    latestVersion,
    currentCommit,
    latestCommit,
    commitsBehind,
    commitsAhead,
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
    changelog,
  };
}

function areArtifactsReady(repoDir: string, platform: NodeJS.Platform): boolean {
  const daemonRel =
    platform === 'win32'
      ? path.join('native', 'win-core', 'bin', 'koff-pointer-daemon.exe')
      : path.join('native', 'mac-core', 'bin', 'koff-pointer-daemon');
  return (
    fs.existsSync(path.join(repoDir, daemonRel)) &&
    fs.existsSync(path.join(repoDir, 'packages', 'cli', 'dist', 'cli.js')) &&
    fs.existsSync(path.join(repoDir, 'packages', 'mcp', 'dist', 'server.js'))
  );
}

async function stopDaemonGracefully(socketPath: string): Promise<void> {
  if (!(await canConnectSocket(socketPath, 150))) return;
  const passive = new KoffPointerClient({ socketPath, autoStart: false });
  await passive.shutdown().catch(() => {});
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (!(await canConnectSocket(socketPath, 150))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function runCommandChecked(
  cmd: string,
  args: string[],
  cwd: string,
  options: { shell?: boolean; label?: string } = {},
): void {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8',
    shell: Boolean(options.shell),
  });
  if (res.error) {
    throw new Error(`${options.label ?? cmd} failed: ${res.error.message}`);
  }
  if ((res.status ?? 1) !== 0) {
    const detail = (res.stderr || res.stdout || '').trim();
    throw new Error(
      `${options.label ?? cmd} exited with code ${res.status ?? 1}${detail ? `:\n${detail}` : ''}`,
    );
  }
}

async function defaultBuildRunner(
  repoDir: string,
  noSetup: boolean,
  socketPath: string,
  platform: NodeJS.Platform,
  onProgress?: (msg: string) => void,
): Promise<string[]> {
  const steps: string[] = [];
  const useShell = platform === 'win32';

  onProgress?.('Installing workspace dependencies (pnpm install --frozen-lockfile)...');
  runCommandChecked('pnpm', ['install', '--frozen-lockfile'], repoDir, {
    shell: useShell,
    label: 'pnpm install --frozen-lockfile',
  });
  steps.push('pnpm-install');

  onProgress?.('Rebuilding native daemon (pnpm build:native)...');
  runCommandChecked('pnpm', ['build:native'], repoDir, {
    shell: useShell,
    label: 'pnpm build:native',
  });
  steps.push('build-native');

  onProgress?.('Rebuilding core, CLI, MCP server, and Studio (pnpm build)...');
  runCommandChecked('pnpm', ['build'], repoDir, {
    shell: useShell,
    label: 'pnpm build',
  });
  steps.push('build-ts');

  const cliEntry = path.join(repoDir, 'packages', 'cli', 'dist', 'cli.js');
  if (!noSetup) {
    onProgress?.('Updating AI agent registrations (MCP + SKILL.md + CLI shim)...');
    runCommandChecked(process.execPath, [cliEntry, 'setup', '--apply', '--json'], repoDir, {
      label: 'setup --apply',
    });
    steps.push('setup-apply');
  }

  onProgress?.('Stopping stale daemon so the new binary loads on next call...');
  await stopDaemonGracefully(socketPath);
  steps.push('daemon-refresh');

  return steps;
}

export async function runSelfUpdate(options: SelfUpdateOptions = {}): Promise<SelfUpdateResult> {
  const platform = options.platform ?? process.platform;
  const socketPath = options.socketPath ?? resolveDefaultSocketPath({ platform });
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const onProgress = options.onProgress;

  onProgress?.('Checking remote repository for updates...');
  const check = await checkForUpdate(options);

  if (options.checkOnly) {
    return {
      mode: 'check',
      updated: false,
      fromVersion: check.currentVersion,
      toVersion: check.latestVersion,
      fromCommit: check.currentCommit,
      toCommit: check.latestCommit,
      commitsApplied: 0,
      stepsRun: [],
      check,
    };
  }

  if (!options.force) {
    if (check.currentBranch !== check.branch) {
      throw new Error(
        `Current git branch is "${check.currentBranch}" (expected "${check.branch}"). Switch to ${check.branch} or pass --force.`,
      );
    }
    if (check.dirty) {
      throw new Error(
        `Uncommitted local changes detected in ${check.repoDir} (${check.dirtyFiles.length} file(s)). Commit or stash changes first, or pass --force.`,
      );
    }
    if (check.commitsAhead > 0 && check.commitsBehind > 0) {
      throw new Error(
        `Local branch has diverged (${check.commitsAhead} ahead, ${check.commitsBehind} behind). Rebase or reset manually.`,
      );
    }
  }

  const artifactsReady = areArtifactsReady(check.repoDir, platform);
  if (check.commitsBehind === 0 && !options.rebuild && artifactsReady) {
    if (!options.noSetup) {
      manageCliShim({
        mode: 'apply',
        projectRoot: check.repoDir,
        homeDir,
        platform,
        env,
      });
    }
    return {
      mode: 'noop',
      updated: false,
      fromVersion: check.currentVersion,
      toVersion: check.currentVersion,
      fromCommit: check.currentCommit,
      toCommit: check.currentCommit,
      commitsApplied: 0,
      stepsRun: [],
      check,
    };
  }

  const stepsRun: string[] = [];

  onProgress?.('Stopping running daemon before updating...');
  await stopDaemonGracefully(socketPath);
  stepsRun.push('daemon-stop');

  if (check.commitsBehind > 0) {
    onProgress?.(`Fast-forwarding ${check.commitsBehind} commit(s) from ${check.remote}/${check.branch}...`);
    const pullRes = runGit(check.repoDir, ['pull', '--ff-only', check.remote, check.branch], 30_000);
    if (pullRes.status !== 0) {
      throw new Error(
        `git pull --ff-only ${check.remote} ${check.branch} failed: ${pullRes.stderr || pullRes.stdout}`,
      );
    }
    stepsRun.push('git-pull');
  }

  const buildSteps = options.buildRunner
    ? await options.buildRunner(check.repoDir, Boolean(options.noSetup), socketPath)
    : await defaultBuildRunner(check.repoDir, Boolean(options.noSetup), socketPath, platform, onProgress);
  stepsRun.push(...buildSteps);

  const afterInfo = readLocalVersionInfo(check.repoDir);
  return {
    mode: 'updated',
    updated: true,
    fromVersion: check.currentVersion,
    toVersion: afterInfo.version,
    fromCommit: check.currentCommit,
    toCommit: afterInfo.commit,
    commitsApplied: check.commitsBehind,
    stepsRun,
    check,
  };
}
