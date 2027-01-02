import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canConnectSocket, KoffPointerClient, resolveDefaultSocketPath } from '@koff-pointer/core';
import { resignMacAppBundleIfIdentityPresent } from './permissions.js';
import { manageCliShim } from './setup.js';

export const DEFAULT_REPO_SLUG = 'kimjaewoo2233/koff-pointer';

export type UpdateChannel = 'stable' | 'edge';
export type InstallKind = 'release' | 'git';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleaseMetadata {
  tagName: string;
  version: string;
  htmlUrl?: string;
  body?: string;
  assets: GitHubReleaseAsset[];
}

export interface LocalVersionInfo {
  version: string;
  commit: string;
  branch: string;
  repoDir: string;
  installKind: InstallKind;
}

export interface CheckUpdateOptions {
  repoDir?: string;
  remote?: string;
  branch?: string;
  channel?: UpdateChannel;
  targetVersion?: string;
  skipFetch?: boolean;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  apiBaseUrl?: string;
  repoSlug?: string;
  token?: string;
  platform?: NodeJS.Platform;
  arch?: string;
}

export interface UpdateCheckReport {
  repoDir: string;
  installKind: InstallKind;
  channel: UpdateChannel;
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
  releaseUrl?: string;
  targetTag?: string;
  edgeAheadCommits?: number;
  releaseAssetName?: string;
  checksumVerified?: boolean;
}

export interface SelfUpdateOptions extends CheckUpdateOptions {
  checkOnly?: boolean;
  rebuild?: boolean;
  noSetup?: boolean;
  force?: boolean;
  preferBinary?: boolean;
  socketPath?: string;
  onProgress?: (message: string) => void;
  buildRunner?: (repoDir: string, noSetup: boolean, socketPath: string) => Promise<string[]>;
}

export interface SelfUpdateResult {
  mode: 'check' | 'noop' | 'updated';
  method: 'binary' | 'git-release' | 'git-edge' | 'none';
  updated: boolean;
  fromVersion: string;
  toVersion: string;
  fromCommit: string;
  toCommit: string;
  commitsApplied: number;
  stepsRun: string[];
  check: UpdateCheckReport;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const m = raw.trim().match(SEMVER_RE);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const ca = a.trim().replace(/^v/, '');
    const cb = b.trim().replace(/^v/, '');
    return ca === cb ? 0 : ca < cb ? -1 : 1;
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  // Release without prerelease > release with prerelease
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia) ? Number(ia) : null;
    const nb = /^\d+$/.test(ib) ? Number(ib) : null;
    if (na !== null && nb !== null) return na < nb ? -1 : 1;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Matches standard GNU/BSD format: "<64-hex>  <filename>" or "<64-hex> *<filename>"
    const m = trimmed.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const hash = m[1]!.toLowerCase();
    const rawName = m[2]!.trim();
    map.set(rawName, hash);
    map.set(path.basename(rawName), hash);
  }
  return map;
}

export function computeFileSha256(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
}

export function verifyFileSha256(filePath: string, expectedHex: string): boolean {
  const cleanExpected = expectedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanExpected)) return false;
  const actualHex = computeFileSha256(filePath);
  return crypto.timingSafeEqual(Buffer.from(actualHex, 'utf8'), Buffer.from(cleanExpected, 'utf8'));
}

export function resolveReleaseAssetName(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const cleanVer = version.trim().replace(/^v/, '');
  const normArch = arch === 'aarch64' ? 'arm64' : arch === 'x86_64' ? 'x64' : arch;
  if (platform === 'darwin') {
    if (normArch !== 'arm64' && normArch !== 'x64') {
      throw new Error(`Unsupported macOS architecture for prebuilt release: ${arch}`);
    }
    return `koff-pointer-v${cleanVer}-darwin-${normArch}.tar.gz`;
  }
  if (platform === 'win32') {
    if (normArch !== 'x64' && normArch !== 'arm64') {
      throw new Error(`Unsupported Windows architecture for prebuilt release: ${arch}`);
    }
    return `koff-pointer-v${cleanVer}-win32-${normArch}.zip`;
  }
  throw new Error(`Prebuilt releases are supported on macOS and Windows only (got ${platform}).`);
}

export async function fetchLatestReleaseMetadata(options: {
  apiBaseUrl?: string;
  repoSlug?: string;
  targetVersion?: string;
  token?: string;
  timeoutMs?: number;
} = {}): Promise<GitHubReleaseMetadata | null> {
  const apiBaseUrl = (
    options.apiBaseUrl ??
    process.env.KOFF_POINTER_RELEASE_API_URL ??
    'https://api.github.com'
  ).replace(/\/+$/, '');
  const repoSlug = options.repoSlug ?? process.env.KOFF_POINTER_REPO_SLUG ?? DEFAULT_REPO_SLUG;
  const targetClean = options.targetVersion?.trim().replace(/^v/, '');
  const endpoint = targetClean
    ? `${apiBaseUrl}/repos/${repoSlug}/releases/tags/v${targetClean}`
    : `${apiBaseUrl}/repos/${repoSlug}/releases/latest`;

  const headers: Record<string, string> = {
    'User-Agent': 'koff-pointer-updater',
    Accept: 'application/vnd.github+json',
  };
  const token = options.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 12_000);
  try {
    const res = await fetch(endpoint, { headers, signal: controller.signal });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`GitHub Releases API returned HTTP ${res.status} for ${endpoint}`);
    }
    const data = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      assets?: GitHubReleaseAsset[];
    };
    if (!data || typeof data.tag_name !== 'string') return null;
    return {
      tagName: data.tag_name,
      version: data.tag_name.replace(/^v/, ''),
      htmlUrl: data.html_url,
      body: data.body,
      assets: Array.isArray(data.assets) ? data.assets : [],
    };
  } finally {
    clearTimeout(timer);
  }
}

async function downloadFile(url: string, destPath: string, timeoutMs = 60_000): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'koff-pointer-updater' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Download failed (HTTP ${res.status}): ${url}`);
    }
    const arr = await res.arrayBuffer();
    fs.writeFileSync(destPath, Buffer.from(arr));
  } finally {
    clearTimeout(timer);
  }
}

function extractArchive(archivePath: string, destDir: string, platform: NodeJS.Platform): void {
  fs.mkdirSync(destDir, { recursive: true });
  if (platform === 'win32' || archivePath.toLowerCase().endsWith('.zip')) {
    const srcEsc = archivePath.replace(/'/g, "''");
    const dstEsc = destDir.replace(/'/g, "''");
    const psCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${srcEsc}', '${dstEsc}')`;
    const res = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if ((res.status ?? 1) !== 0) {
      throw new Error(`ZipFile.ExtractToDirectory failed: ${(res.stderr || res.stdout || '').trim()}`);
    }
    return;
  }
  const res = spawnSync('tar', ['-xzf', archivePath, '-C', destDir], {
    stdio: 'pipe',
    encoding: 'utf8',
  });
  if ((res.status ?? 1) !== 0) {
    throw new Error(`tar extract failed: ${(res.stderr || res.stdout || '').trim()}`);
  }
}

function runGit(
  repoDir: string,
  args: string[],
  timeoutMs = 20_000,
): { status: number; stdout: string; stderr: string } {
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

function readPackageVersion(pkgPath: string, fallback = '0.5.4'): string {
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

export function detectInstallKind(repoDir: string): InstallKind {
  if (fs.existsSync(path.join(repoDir, 'RELEASE.json'))) return 'release';
  if (fs.existsSync(path.join(repoDir, '.git'))) return 'git';
  return 'release';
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
  if (
    fs.existsSync(path.join(moduleRoot, 'package.json')) ||
    fs.existsSync(path.join(moduleRoot, 'RELEASE.json'))
  ) {
    return moduleRoot;
  }

  return env.KOFF_POINTER_HOME?.trim() || path.join(homeDir, '.koff-pointer');
}

export function readLocalVersionInfo(repoDir?: string): LocalVersionInfo {
  const resolved = resolveInstallRepoRoot({ repoDir });
  const installKind = detectInstallKind(resolved);
  let version = readPackageVersion(path.join(resolved, 'package.json'));
  let commit = 'unknown';
  let branch = installKind === 'release' ? 'release' : 'unknown';

  const relJsonPath = path.join(resolved, 'RELEASE.json');
  if (fs.existsSync(relJsonPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(relJsonPath, 'utf8')) as {
        version?: string;
        commit?: string;
        channel?: string;
      };
      if (meta.version) version = meta.version;
      if (meta.commit) commit = meta.commit;
      if (meta.channel) branch = meta.channel;
    } catch {
      // ignore
    }
  } else {
    const commitRes = runGit(resolved, ['rev-parse', '--short', 'HEAD'], 5_000);
    const branchRes = runGit(resolved, ['rev-parse', '--abbrev-ref', 'HEAD'], 5_000);
    if (commitRes.status === 0 && commitRes.stdout) commit = commitRes.stdout;
    if (branchRes.status === 0 && branchRes.stdout) branch = branchRes.stdout;
  }

  return { version, commit, branch, repoDir: resolved, installKind };
}

function summarizeReleaseBody(body?: string): string[] {
  if (!body) return [];
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('<!--'))
    .slice(0, 12);
}

function findLatestLocalSemverTag(repoDir: string): string | null {
  const res = runGit(repoDir, ['tag', '-l', 'v*'], 5_000);
  if (res.status !== 0 || !res.stdout) return null;
  const tags = res.stdout
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => parseSemver(t) !== null);
  if (tags.length === 0) return null;
  tags.sort((a, b) => compareSemver(b, a));
  return tags[0] ?? null;
}

export async function checkForUpdate(options: CheckUpdateOptions = {}): Promise<UpdateCheckReport> {
  const repoDir = resolveInstallRepoRoot(options);
  const installKind = detectInstallKind(repoDir);
  const channel: UpdateChannel = options.channel ?? 'stable';
  const remote = options.remote ?? 'origin';
  const branch = options.branch ?? 'main';
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;

  const localInfo = readLocalVersionInfo(repoDir);

  // Release (prebuilt binary) install path
  if (installKind === 'release' || (channel === 'stable' && !fs.existsSync(path.join(repoDir, '.git')))) {
    const release = await fetchLatestReleaseMetadata({
      apiBaseUrl: options.apiBaseUrl,
      repoSlug: options.repoSlug,
      targetVersion: options.targetVersion,
      token: options.token,
    });
    if (!release) {
      return {
        repoDir,
        installKind: 'release',
        channel,
        remote,
        branch,
        currentBranch: localInfo.branch,
        upToDate: true,
        currentVersion: localInfo.version,
        latestVersion: localInfo.version,
        currentCommit: localInfo.commit,
        latestCommit: localInfo.commit,
        commitsBehind: 0,
        commitsAhead: 0,
        dirty: false,
        dirtyFiles: [],
        changelog: [],
      };
    }

    const cmp = compareSemver(localInfo.version, release.version);
    const upToDate = options.targetVersion ? cmp === 0 : cmp >= 0;
    const assetName = resolveReleaseAssetName(release.version, platform, arch);

    return {
      repoDir,
      installKind: 'release',
      channel,
      remote,
      branch,
      currentBranch: localInfo.branch,
      upToDate,
      currentVersion: localInfo.version,
      latestVersion: release.version,
      currentCommit: localInfo.commit,
      latestCommit: release.tagName,
      commitsBehind: upToDate ? 0 : 1,
      commitsAhead: 0,
      dirty: false,
      dirtyFiles: [],
      changelog: summarizeReleaseBody(release.body),
      releaseUrl: release.htmlUrl,
      targetTag: release.tagName,
      releaseAssetName: assetName,
    };
  }

  // Git clone install path
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error(
      `No git repository or RELEASE.json found at ${repoDir}. Install with:\n  ${installHint(platform)}`,
    );
  }

  const branchRes = runGit(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD'], 5_000);
  const currentBranch = branchRes.status === 0 ? branchRes.stdout : 'unknown';
  const curShaRes = runGit(repoDir, ['rev-parse', '--short', 'HEAD'], 5_000);
  const currentCommit = curShaRes.status === 0 ? curShaRes.stdout : 'unknown';
  const dirtyRes = runGit(repoDir, ['status', '--porcelain', '--untracked-files=no'], 5_000);
  const dirtyFiles =
    dirtyRes.status === 0 && dirtyRes.stdout.length > 0
      ? dirtyRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
      : [];

  // Git stable channel: check GitHub Releases first, fall back to git SemVer tags
  if (channel === 'stable') {
    let release: GitHubReleaseMetadata | null = null;
    try {
      release = await fetchLatestReleaseMetadata({
        apiBaseUrl: options.apiBaseUrl,
        repoSlug: options.repoSlug,
        targetVersion: options.targetVersion,
        token: options.token,
        timeoutMs: 8_000,
      });
    } catch {
      release = null;
    }

    if (!options.skipFetch) {
      runGit(repoDir, ['fetch', remote, '--tags', '--quiet'], 20_000);
      runGit(repoDir, ['fetch', remote, branch, '--quiet'], 20_000);
    }

    let edgeAheadCommits = 0;
    const edgeBehindRes = runGit(repoDir, ['rev-list', '--count', `HEAD..${remote}/${branch}`], 5_000);
    if (edgeBehindRes.status === 0) edgeAheadCommits = Number(edgeBehindRes.stdout) || 0;

    const latestTag = release?.tagName ?? (options.targetVersion ? `v${options.targetVersion.replace(/^v/, '')}` : findLatestLocalSemverTag(repoDir));
    if (latestTag) {
      const latestVer = latestTag.replace(/^v/, '');
      const cmp = compareSemver(localInfo.version, latestVer);
      const upToDate = options.targetVersion ? cmp === 0 : cmp >= 0;
      const logRes = runGit(repoDir, ['log', '--oneline', '-n', '15', `HEAD..${latestTag}`], 5_000);
      const gitLog =
        logRes.status === 0 && logRes.stdout
          ? logRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
          : [];
      return {
        repoDir,
        installKind: 'git',
        channel: 'stable',
        remote,
        branch,
        currentBranch,
        upToDate,
        currentVersion: localInfo.version,
        latestVersion: latestVer,
        currentCommit,
        latestCommit: latestTag,
        commitsBehind: upToDate ? 0 : Math.max(1, gitLog.length),
        commitsAhead: 0,
        dirty: dirtyFiles.length > 0,
        dirtyFiles,
        changelog: release?.body ? summarizeReleaseBody(release.body) : gitLog,
        releaseUrl: release?.htmlUrl,
        targetTag: latestTag,
        edgeAheadCommits,
      };
    }

    // No SemVer tags or releases yet -> fall back cleanly to tracking remote branch
    const remoteRef = `${remote}/${branch}`;
    const latestShaRes = runGit(repoDir, ['rev-parse', '--short', remoteRef], 5_000);
    if (latestShaRes.status !== 0) {
      throw new Error(`Remote ref ${remoteRef} not found in ${repoDir}`);
    }
    const logRes = runGit(repoDir, ['log', '--oneline', '-n', '15', `HEAD..${remoteRef}`], 5_000);
    const changelog =
      logRes.status === 0 && logRes.stdout
        ? logRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
        : [];
    return {
      repoDir,
      installKind: 'git',
      channel: 'edge',
      remote,
      branch,
      currentBranch,
      upToDate: edgeAheadCommits === 0,
      currentVersion: localInfo.version,
      latestVersion: localInfo.version,
      currentCommit,
      latestCommit: latestShaRes.stdout,
      commitsBehind: edgeAheadCommits,
      commitsAhead: 0,
      dirty: dirtyFiles.length > 0,
      dirtyFiles,
      changelog,
    };
  }

  // Git edge channel (latest main branch commits)
  if (!options.skipFetch) {
    const fetchRes = runGit(repoDir, ['fetch', remote, branch, '--quiet'], 20_000);
    if (fetchRes.status !== 0) {
      throw new Error(
        `Failed to fetch ${remote}/${branch}: ${fetchRes.stderr || 'network or git error'}`,
      );
    }
  }

  const remoteRef = `${remote}/${branch}`;
  const latestShaRes = runGit(repoDir, ['rev-parse', '--short', remoteRef], 5_000);
  if (latestShaRes.status !== 0) {
    throw new Error(
      `Remote ref ${remoteRef} not found in ${repoDir}: ${latestShaRes.stderr || 'unknown ref'}`,
    );
  }
  const latestCommit = latestShaRes.stdout;

  let latestVersion = localInfo.version;
  const remotePkgRes = runGit(repoDir, ['show', `${remoteRef}:package.json`], 5_000);
  if (remotePkgRes.status === 0 && remotePkgRes.stdout) {
    try {
      const parsed = JSON.parse(remotePkgRes.stdout) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
        latestVersion = parsed.version.trim();
      }
    } catch {
      // keep local version fallback
    }
  }

  const behindRes = runGit(repoDir, ['rev-list', '--count', `HEAD..${remoteRef}`], 5_000);
  const commitsBehind = behindRes.status === 0 ? Number(behindRes.stdout) || 0 : 0;

  const aheadRes = runGit(repoDir, ['rev-list', '--count', `${remoteRef}..HEAD`], 5_000);
  const commitsAhead = aheadRes.status === 0 ? Number(aheadRes.stdout) || 0 : 0;

  const logRes = runGit(repoDir, ['log', '--oneline', '-n', '15', `HEAD..${remoteRef}`], 5_000);
  const changelog =
    logRes.status === 0 && logRes.stdout.length > 0
      ? logRes.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
      : [];

  return {
    repoDir,
    installKind: 'git',
    channel: 'edge',
    remote,
    branch,
    currentBranch,
    upToDate: commitsBehind === 0,
    currentVersion: localInfo.version,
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
  options: { shell?: boolean; label?: string; env?: NodeJS.ProcessEnv } = {},
): void {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8',
    shell: Boolean(options.shell),
    env: options.env ?? process.env,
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

async function performBinaryReleaseUpdate(
  installDir: string,
  check: UpdateCheckReport,
  options: SelfUpdateOptions,
  socketPath: string,
  platform: NodeJS.Platform,
  arch: string,
): Promise<SelfUpdateResult> {
  const onProgress = options.onProgress;
  const stepsRun: string[] = [];

  const release = await fetchLatestReleaseMetadata({
    apiBaseUrl: options.apiBaseUrl,
    repoSlug: options.repoSlug,
    targetVersion: options.targetVersion,
    token: options.token,
  });
  if (!release) {
    throw new Error(
      `Release not found on GitHub${options.targetVersion ? ` for v${options.targetVersion}` : ''}.`,
    );
  }

  const assetName = resolveReleaseAssetName(release.version, platform, arch);
  const archiveAsset = release.assets.find((a) => a.name === assetName);
  const sumsAsset = release.assets.find((a) => a.name === 'SHA256SUMS.txt');
  if (!archiveAsset) {
    throw new Error(
      `Prebuilt asset "${assetName}" not found in release ${release.tagName}. Try --edge or install from source.`,
    );
  }
  if (!sumsAsset) {
    throw new Error(
      `SHA256SUMS.txt not found in release ${release.tagName}. Aborting unverified download.`,
    );
  }

  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koff-pointer-dl-'));
  const parentDir = path.dirname(installDir);
  const stamp = `${Date.now()}-${process.pid}`;
  const stagingDir = path.join(parentDir, `.koff-pointer-staging-${stamp}`);
  const backupDir = path.join(parentDir, `.koff-pointer-backup-${stamp}`);
  let swapped = false;

  try {
    const sumsPath = path.join(dlDir, 'SHA256SUMS.txt');
    const archivePath = path.join(dlDir, assetName);

    onProgress?.(`Downloading SHA256SUMS.txt for ${release.tagName}...`);
    await downloadFile(sumsAsset.browser_download_url, sumsPath, 15_000);
    const sumsMap = parseSha256Sums(fs.readFileSync(sumsPath, 'utf8'));
    const expectedHash = sumsMap.get(assetName);
    if (!expectedHash) {
      throw new Error(`Checksum entry for "${assetName}" missing from SHA256SUMS.txt.`);
    }

    onProgress?.(`Downloading ${assetName}...`);
    await downloadFile(archiveAsset.browser_download_url, archivePath, 120_000);
    stepsRun.push('download');

    onProgress?.('Verifying SHA-256 checksum...');
    if (!verifyFileSha256(archivePath, expectedHash)) {
      throw new Error(`SHA-256 checksum mismatch for ${assetName}. Update aborted.`);
    }
    stepsRun.push('verify-sha256');

    onProgress?.('Extracting release bundle to staging directory...');
    extractArchive(archivePath, stagingDir, platform);
    const stagedCli = path.join(stagingDir, 'packages', 'cli', 'dist', 'cli.js');
    const stagedMcp = path.join(stagingDir, 'packages', 'mcp', 'dist', 'server.js');
    if (!fs.existsSync(stagedCli) || !fs.existsSync(stagedMcp)) {
      throw new Error('Extracted release bundle is incomplete (missing CLI or MCP entrypoint).');
    }
    if (platform === 'darwin') {
      const resigned = resignMacAppBundleIfIdentityPresent(stagingDir, options.env);
      if (resigned.signed) {
        onProgress?.(`Re-signed KoffPointer.app with "${resigned.identity}" to preserve TCC permissions.`);
        stepsRun.push('resign-app');
      }
    }
    stepsRun.push('extract');

    onProgress?.('Stopping running daemon before atomic swap...');
    await stopDaemonGracefully(socketPath);
    stepsRun.push('daemon-stop');

    if (fs.existsSync(installDir)) {
      fs.renameSync(installDir, backupDir);
    }
    fs.renameSync(stagingDir, installDir);
    swapped = true;
    stepsRun.push('atomic-swap');

    const cliEntry = path.join(installDir, 'packages', 'cli', 'dist', 'cli.js');
    // Always smoke-check the swapped CLI before deleting backupDir (even with --no-setup)
    runCommandChecked(process.execPath, [cliEntry, '--version'], os.tmpdir(), {
      label: 'cli --version smoke check',
      env: { ...(options.env ?? process.env), KOFF_POINTER_NO_UPDATE_CHECK: '1' },
    });
    stepsRun.push('smoke-check');

    if (!options.noSetup) {
      onProgress?.('Refreshing AI agent registrations (MCP + SKILL.md + CLI shim)...');
      runCommandChecked(process.execPath, [cliEntry, 'setup', '--apply', '--json'], installDir, {
        label: 'setup --apply',
      });
      stepsRun.push('setup-apply');
    }

    await stopDaemonGracefully(socketPath);
    stepsRun.push('daemon-refresh');

    if (fs.existsSync(backupDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }

    const afterInfo = readLocalVersionInfo(installDir);
    return {
      mode: 'updated',
      method: 'binary',
      updated: true,
      fromVersion: check.currentVersion,
      toVersion: afterInfo.version,
      fromCommit: check.currentCommit,
      toCommit: release.tagName,
      commitsApplied: 1,
      stepsRun,
      check: { ...check, checksumVerified: true },
    };
  } catch (err) {
    // Rollback on any failure after rename
    if (swapped) {
      try {
        if (fs.existsSync(installDir)) {
          fs.rmSync(installDir, { recursive: true, force: true });
        }
        if (fs.existsSync(backupDir)) {
          fs.renameSync(backupDir, installDir);
        }
      } catch {
        // leave backup intact if rollback itself fails
      }
    }
    throw err;
  } finally {
    fs.rmSync(dlDir, { recursive: true, force: true });
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}

export async function runSelfUpdate(options: SelfUpdateOptions = {}): Promise<SelfUpdateResult> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const socketPath = options.socketPath ?? resolveDefaultSocketPath({ platform });
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const onProgress = options.onProgress;

  onProgress?.('Checking for updates...');
  const check = await checkForUpdate({ ...options, platform, arch });

  if (options.checkOnly) {
    return {
      mode: 'check',
      method: 'none',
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

  // Binary release upgrade path
  if (check.installKind === 'release' || options.preferBinary) {
    if (check.upToDate && !options.rebuild && areArtifactsReady(check.repoDir, platform)) {
      if (!options.noSetup) {
        manageCliShim({ mode: 'apply', projectRoot: check.repoDir, homeDir, platform, env });
      }
      return {
        mode: 'noop',
        method: 'none',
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
    return performBinaryReleaseUpdate(check.repoDir, check, options, socketPath, platform, arch);
  }

  // Git clone update path
  if (!options.force) {
    if (check.channel === 'edge' && check.currentBranch !== check.branch) {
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
  if (check.upToDate && !options.rebuild && artifactsReady) {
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
      method: 'none',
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

  let method: SelfUpdateResult['method'] = check.channel === 'stable' && check.targetTag ? 'git-release' : 'git-edge';

  if (check.commitsBehind > 0 || (check.channel === 'stable' && check.targetTag && !check.upToDate)) {
    if (check.channel === 'stable' && check.targetTag) {
      onProgress?.(`Checking out stable release tag ${check.targetTag}...`);
      const coRes = runGit(check.repoDir, ['checkout', check.targetTag], 30_000);
      if (coRes.status !== 0) {
        throw new Error(`git checkout ${check.targetTag} failed: ${coRes.stderr || coRes.stdout}`);
      }
      stepsRun.push('git-checkout-tag');
    } else {
      onProgress?.(`Fast-forwarding ${check.commitsBehind} commit(s) from ${check.remote}/${check.branch}...`);
      const pullRes = runGit(check.repoDir, ['pull', '--ff-only', check.remote, check.branch], 30_000);
      if (pullRes.status !== 0) {
        throw new Error(
          `git pull --ff-only ${check.remote} ${check.branch} failed: ${pullRes.stderr || pullRes.stdout}`,
        );
      }
      stepsRun.push('git-pull');
      method = 'git-edge';
    }
  }

  const buildSteps = options.buildRunner
    ? await options.buildRunner(check.repoDir, Boolean(options.noSetup), socketPath)
    : await defaultBuildRunner(check.repoDir, Boolean(options.noSetup), socketPath, platform, onProgress);
  stepsRun.push(...buildSteps);

  const afterInfo = readLocalVersionInfo(check.repoDir);
  return {
    mode: 'updated',
    method,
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
