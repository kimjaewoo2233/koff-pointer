import { execFileSync, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { manageCliShim } from '../setup.js';
import { readCachedUpdateNotice, resolveUpdateCachePath } from '../update-notifier.js';
import {
  checkForUpdate,
  compareSemver,
  parseSha256Sums,
  resolveReleaseAssetName,
  runSelfUpdate,
} from '../updater.js';

const tempDirs: string[] = [];
function makeTmpDir(prefix = 'kp-upd-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function setupLocalGitFixture(): {
  bareRemote: string;
  cloneDir: string;
  pusherDir: string;
} {
  const root = makeTmpDir('kp-git-');
  const bareRemote = path.join(root, 'remote.git');
  const seedDir = path.join(root, 'seed');
  const cloneDir = path.join(root, 'clone');
  const pusherDir = path.join(root, 'pusher');

  fs.mkdirSync(bareRemote);
  git(bareRemote, ['init', '--bare', '-b', 'main']);

  fs.mkdirSync(seedDir);
  git(seedDir, ['init', '-b', 'main']);
  git(seedDir, ['config', 'user.email', 'test@example.com']);
  git(seedDir, ['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(seedDir, 'package.json'), JSON.stringify({ name: 'koff-pointer', version: '0.5.1' }, null, 2));
  fs.writeFileSync(path.join(seedDir, 'README.md'), 'initial\n');
  git(seedDir, ['add', '.']);
  git(seedDir, ['commit', '-m', 'chore: initial commit']);
  git(seedDir, ['remote', 'add', 'origin', bareRemote]);
  git(seedDir, ['push', '-u', 'origin', 'main']);

  git(root, ['clone', bareRemote, cloneDir]);
  git(cloneDir, ['config', 'user.email', 'test@example.com']);
  git(cloneDir, ['config', 'user.name', 'Test User']);

  git(root, ['clone', bareRemote, pusherDir]);
  git(pusherDir, ['config', 'user.email', 'test@example.com']);
  git(pusherDir, ['config', 'user.name', 'Test User']);

  return { bareRemote, cloneDir, pusherDir };
}

function createReleaseArchive(stageDir: string, archivePath: string, version: string, platform: NodeJS.Platform): Buffer {
  fs.mkdirSync(path.join(stageDir, 'packages', 'cli', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(stageDir, 'packages', 'mcp', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify({ name: 'koff-pointer', version }, null, 2));
  fs.writeFileSync(
    path.join(stageDir, 'RELEASE.json'),
    JSON.stringify({ name: 'koff-pointer', version, commit: `v${version}`, platform, channel: 'stable' }, null, 2),
  );
  fs.writeFileSync(
    path.join(stageDir, 'packages', 'cli', 'dist', 'cli.js'),
    `process.stdout.write('koff-pointer v${version}\\n');\n`,
  );
  fs.writeFileSync(path.join(stageDir, 'packages', 'mcp', 'dist', 'server.js'), '// mcp v' + version + '\n');

  if (platform === 'win32') {
    const srcEsc = stageDir.replace(/'/g, "''");
    const dstEsc = archivePath.replace(/'/g, "''");
    const psCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; if (Test-Path -LiteralPath '${dstEsc}') { Remove-Item -LiteralPath '${dstEsc}' -Force }; [System.IO.Compression.ZipFile]::CreateFromDirectory('${srcEsc}', '${dstEsc}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`;
    const res = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`ZipFile.CreateFromDirectory failed: ${res.stderr}`);
  } else {
    const res = spawnSync('tar', ['-czf', archivePath, '-C', stageDir, '.'], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`tar failed: ${res.stderr}`);
  }
  return fs.readFileSync(archivePath);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('global CLI shim, SemVer, GitHub Releases SHA-256 updater & notifier', () => {
  it('compares SemVer versions accurately including prereleases', () => {
    expect(compareSemver('0.5.1', '0.5.1')).toBe(0);
    expect(compareSemver('v0.5.1', '0.5.2')).toBe(-1);
    expect(compareSemver('0.5.2', '0.6.0')).toBe(-1);
    expect(compareSemver('0.6.0', '1.0.0')).toBe(-1);
    expect(compareSemver('0.6.0-rc.1', '0.6.0')).toBe(-1);
    expect(compareSemver('0.6.0-rc.2', '0.6.0-rc.10')).toBe(-1);
    expect(compareSemver('1.0.0', '0.9.9')).toBe(1);
    expect(resolveReleaseAssetName('v0.6.0', 'darwin', 'arm64')).toBe('koff-pointer-v0.6.0-darwin-arm64.tar.gz');
    expect(resolveReleaseAssetName('0.6.0', 'win32', 'x64')).toBe('koff-pointer-v0.6.0-win32-x64.zip');
  });

  it('readCachedUpdateNotice surfaces newer cached versions and ignores current/disabled state', () => {
    const homeDir = makeTmpDir('kp-notice-');
    const cachePath = resolveUpdateCachePath({ homeDir, env: {} });
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(
      cachePath,
      JSON.stringify({ checkedAt: Date.now(), latestVersion: '0.6.0', releaseUrl: 'https://example.com/r' }),
    );

    const notice = readCachedUpdateNotice('0.5.1', { homeDir, env: {} });
    expect(notice?.latestVersion).toBe('0.6.0');
    expect(readCachedUpdateNotice('0.6.0', { homeDir, env: {} })).toBeNull();
    expect(readCachedUpdateNotice('0.5.1', { homeDir, env: { KOFF_POINTER_NO_UPDATE_CHECK: '1' } })).toBeNull();

    const parsedSums = parseSha256Sums(
      `${'a'.repeat(64)}  koff-pointer-v0.6.0-darwin-arm64.tar.gz\n${'b'.repeat(64)} *dist/koff-pointer-v0.6.0-win32-x64.zip\n`,
    );
    expect(parsedSums.get('koff-pointer-v0.6.0-darwin-arm64.tar.gz')).toBe('a'.repeat(64));
    expect(parsedSums.get('koff-pointer-v0.6.0-win32-x64.zip')).toBe('b'.repeat(64));
  });

  it('rejects tampered SHA-256 archives fail-closed and atomically swaps valid releases', async () => {
    const platform: NodeJS.Platform = process.platform === 'win32' ? 'win32' : 'darwin';
    const arch = process.arch === 'x64' ? 'x64' : 'arm64';
    const workRoot = makeTmpDir('kp-rel-');
    const installDir = path.join(workRoot, 'koff-pointer');
    const stageDir = path.join(workRoot, 'stage-060');
    const assetName = resolveReleaseAssetName('0.6.0', platform, arch);
    const archivePath = path.join(workRoot, assetName);

    // Seed existing v0.5.1 release install
    fs.mkdirSync(path.join(installDir, 'packages', 'cli', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'package.json'), JSON.stringify({ name: 'koff-pointer', version: '0.5.1' }));
    fs.writeFileSync(
      path.join(installDir, 'RELEASE.json'),
      JSON.stringify({ name: 'koff-pointer', version: '0.5.1', commit: 'v0.5.1', platform, channel: 'stable' }),
    );
    fs.writeFileSync(path.join(installDir, 'packages', 'cli', 'dist', 'cli.js'), '// v0.5.1\n');

    const archiveBuf = createReleaseArchive(stageDir, archivePath, '0.6.0', platform);
    const validSha = crypto.createHash('sha256').update(archiveBuf).digest('hex');
    let serveTampered = true;

    const server = http.createServer((req, res) => {
      const addr = server.address();
      const base = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';
      if (req.url === '/repos/test/koff-pointer/releases/latest') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            tag_name: 'v0.6.0',
            html_url: `${base}/releases/v0.6.0`,
            body: 'Release v0.6.0 notes',
            assets: [
              { name: assetName, browser_download_url: `${base}/dl/${assetName}` },
              { name: 'SHA256SUMS.txt', browser_download_url: `${base}/dl/SHA256SUMS.txt` },
            ],
          }),
        );
        return;
      }
      if (req.url === '/dl/SHA256SUMS.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`${serveTampered ? '0'.repeat(64) : validSha}  ${assetName}\n`);
        return;
      }
      if (req.url === `/dl/${assetName}`) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(archiveBuf);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const apiBaseUrl = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';

    try {
      const offlineSock = path.join(makeTmpDir('kp-relsock-'), 'offline.sock');

      // 1) Tampered checksum must fail closed and leave existing v0.5.1 untouched
      await expect(
        runSelfUpdate({
          repoDir: installDir,
          apiBaseUrl,
          repoSlug: 'test/koff-pointer',
          platform,
          arch,
          noSetup: true,
          socketPath: offlineSock,
        }),
      ).rejects.toThrow(/SHA-256 checksum mismatch/);
      expect(JSON.parse(fs.readFileSync(path.join(installDir, 'RELEASE.json'), 'utf8')).version).toBe('0.5.1');

      // 2) Valid checksum upgrades atomically to v0.6.0
      serveTampered = false;
      const upgraded = await runSelfUpdate({
        repoDir: installDir,
        apiBaseUrl,
        repoSlug: 'test/koff-pointer',
        platform,
        arch,
        noSetup: true,
        socketPath: offlineSock,
      });
      expect(upgraded.mode).toBe('updated');
      expect(upgraded.method).toBe('binary');
      expect(upgraded.fromVersion).toBe('0.5.1');
      expect(upgraded.toVersion).toBe('0.6.0');
      expect(upgraded.check.checksumVerified).toBe(true);
      expect(upgraded.stepsRun).toContain('smoke-check');
      expect(JSON.parse(fs.readFileSync(path.join(installDir, 'RELEASE.json'), 'utf8')).version).toBe('0.6.0');

      // 3) Valid checksum but corrupt CLI must fail smoke check and roll back even with --no-setup
      const badStageDir = makeTmpDir('kp-relbad-');
      const badAssetName = resolveReleaseAssetName('0.6.1', platform, arch);
      const badArchivePath = path.join(workRoot, badAssetName);
      createReleaseArchive(badStageDir, badArchivePath, '0.6.1', platform);
      fs.writeFileSync(
        path.join(badStageDir, 'packages', 'cli', 'dist', 'cli.js'),
        "process.stderr.write('CORRUPT_CLI_BOOM\\n'); process.exit(1);\n",
      );
      if (platform === 'win32') {
        const srcEsc = badStageDir.replace(/'/g, "''");
        const dstEsc = badArchivePath.replace(/'/g, "''");
        const psCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; if (Test-Path -LiteralPath '${dstEsc}') { Remove-Item -LiteralPath '${dstEsc}' -Force }; [System.IO.Compression.ZipFile]::CreateFromDirectory('${srcEsc}', '${dstEsc}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`;
        spawnSync('powershell', ['-NoProfile', '-Command', psCmd], { encoding: 'utf8' });
      } else {
        spawnSync('tar', ['-czf', badArchivePath, '-C', badStageDir, '.'], { encoding: 'utf8' });
      }
      const badBuf = fs.readFileSync(badArchivePath);
      const badSha = crypto.createHash('sha256').update(badBuf).digest('hex');

      const badServer = http.createServer((req, res) => {
        const bAddr = badServer.address();
        const bBase = typeof bAddr === 'object' && bAddr ? `http://127.0.0.1:${bAddr.port}` : '';
        if (req.url === '/repos/test/koff-pointer/releases/latest') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              tag_name: 'v0.6.1',
              html_url: `${bBase}/releases/v0.6.1`,
              assets: [
                { name: badAssetName, browser_download_url: `${bBase}/dl/${badAssetName}` },
                { name: 'SHA256SUMS.txt', browser_download_url: `${bBase}/dl/SHA256SUMS.txt` },
              ],
            }),
          );
          return;
        }
        if (req.url === '/dl/SHA256SUMS.txt') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`${badSha}  ${badAssetName}\n`);
          return;
        }
        if (req.url === `/dl/${badAssetName}`) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(badBuf);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => badServer.listen(0, '127.0.0.1', () => resolve()));
      const bAddr = badServer.address();
      const badApiBaseUrl = typeof bAddr === 'object' && bAddr ? `http://127.0.0.1:${bAddr.port}` : '';
      try {
        await expect(
          runSelfUpdate({
            repoDir: installDir,
            apiBaseUrl: badApiBaseUrl,
            repoSlug: 'test/koff-pointer',
            platform,
            arch,
            noSetup: true,
            socketPath: offlineSock,
          }),
        ).rejects.toThrow(/CORRUPT_CLI_BOOM/);
        expect(JSON.parse(fs.readFileSync(path.join(installDir, 'RELEASE.json'), 'utf8')).version).toBe('0.6.0');
        expect(fs.readFileSync(path.join(installDir, 'packages', 'cli', 'dist', 'cli.js'), 'utf8')).toContain('koff-pointer v0.6.0');
      } finally {
        await new Promise<void>((resolve) => badServer.close(() => resolve()));
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);

  it('manageCliShim installs, stays idempotent, preserves unmanaged files, and uninstalls cleanly', () => {
    const homeDir = makeTmpDir('kp-shim-home-');
    const projectRoot = makeTmpDir('kp-shim-proj-');
    const cliDist = path.join(projectRoot, 'packages', 'cli', 'dist');
    fs.mkdirSync(cliDist, { recursive: true });
    fs.writeFileSync(path.join(cliDist, 'cli.js'), '// mock cli\n');

    const installed = manageCliShim({
      mode: 'apply',
      projectRoot,
      homeDir,
      platform: process.platform,
      env: { PATH: `${path.sep}usr${path.sep}bin${path.delimiter}${path.join(homeDir, '.local', 'bin')}` },
    });
    expect(installed.action).toBe('install');
    expect(installed.applied).toBe(true);
    expect(installed.inPath).toBe(true);
    expect(fs.existsSync(installed.shimPath)).toBe(true);
    expect(fs.readFileSync(installed.shimPath, 'utf8')).toContain('managed-by: koff-pointer');

    const rerun = manageCliShim({
      mode: 'apply',
      projectRoot,
      homeDir,
      platform: 'darwin',
      env: { PATH: '/usr/bin' },
    });
    expect(rerun.action).toBe('noop');
    expect(rerun.inPath).toBe(false);

    const winHome = makeTmpDir('kp-shim-win-');
    const winInstall = manageCliShim({
      mode: 'apply',
      projectRoot,
      homeDir: winHome,
      platform: 'win32',
      env: { Path: path.join(winHome, '.local', 'bin') },
    });
    expect(winInstall.action).toBe('install');
    expect(winInstall.cmdShimPath).toBeDefined();
    expect(winInstall.inPath).toBe(true);
    expect(fs.existsSync(winInstall.cmdShimPath!)).toBe(true);
    expect(fs.readFileSync(winInstall.cmdShimPath!, 'utf8')).toContain('managed-by: koff-pointer');

    const removed = manageCliShim({
      mode: 'uninstall',
      projectRoot,
      homeDir,
      platform: 'darwin',
      env: {},
    });
    expect(removed.action).toBe('remove');
    expect(removed.applied).toBe(true);
    expect(fs.existsSync(installed.shimPath)).toBe(false);

    // Unmanaged file must NEVER be overwritten or deleted
    const unmanagedHome = makeTmpDir('kp-shim-unmanaged-');
    const unmanagedBin = path.join(unmanagedHome, '.local', 'bin');
    fs.mkdirSync(unmanagedBin, { recursive: true });
    const unmanagedPath = path.join(unmanagedBin, 'koff-pointer');
    fs.writeFileSync(unmanagedPath, '#!/bin/sh\necho custom-user-script\n');

    const skipped = manageCliShim({
      mode: 'apply',
      projectRoot,
      homeDir: unmanagedHome,
      platform: 'darwin',
      env: {},
    });
    expect(skipped.action).toBe('skip');
    expect(skipped.applied).toBe(false);
    expect(fs.readFileSync(unmanagedPath, 'utf8')).toContain('custom-user-script');
  });

  it('edge git channel detects incoming commits, blocks dirty trees, and fast-forwards cleanly', async () => {
    const { cloneDir, pusherDir } = setupLocalGitFixture();

    const initial = await checkForUpdate({ repoDir: cloneDir, channel: 'edge' });
    expect(initial.upToDate).toBe(true);
    expect(initial.commitsBehind).toBe(0);
    expect(initial.currentVersion).toBe('0.5.1');

    fs.writeFileSync(path.join(pusherDir, 'package.json'), JSON.stringify({ name: 'koff-pointer', version: '0.6.0' }, null, 2));
    fs.writeFileSync(path.join(pusherDir, 'README.md'), 'updated\n');
    git(pusherDir, ['add', '.']);
    git(pusherDir, ['commit', '-m', 'feat: release v0.6.0']);
    git(pusherDir, ['push', 'origin', 'main']);

    const behind = await checkForUpdate({ repoDir: cloneDir, channel: 'edge' });
    expect(behind.upToDate).toBe(false);
    expect(behind.commitsBehind).toBe(1);
    expect(behind.currentVersion).toBe('0.5.1');
    expect(behind.latestVersion).toBe('0.6.0');
    expect(behind.changelog[0]).toContain('feat: release v0.6.0');

    // Dirty tracked file blocks update
    fs.writeFileSync(path.join(cloneDir, 'README.md'), 'local dirty edit\n');
    await expect(
      runSelfUpdate({
        repoDir: cloneDir,
        channel: 'edge',
        socketPath: path.join(makeTmpDir('kp-sock-'), 'offline.sock'),
        buildRunner: async () => ['mock-build'],
      }),
    ).rejects.toThrow(/Uncommitted local changes/);

    // Clean tracked file allows fast-forward update
    git(cloneDir, ['checkout', '--', 'README.md']);
    const beforeCommit = git(cloneDir, ['rev-parse', '--short', 'HEAD']);
    const res = await runSelfUpdate({
      repoDir: cloneDir,
      channel: 'edge',
      socketPath: path.join(makeTmpDir('kp-sock-'), 'offline.sock'),
      buildRunner: async () => ['mock-build'],
    });
    expect(res.mode).toBe('updated');
    expect(res.method).toBe('git-edge');
    expect(res.updated).toBe(true);
    expect(res.fromVersion).toBe('0.5.1');
    expect(res.toVersion).toBe('0.6.0');
    expect(res.fromCommit).toBe(beforeCommit);
    expect(res.toCommit).not.toBe(beforeCommit);
    expect(res.commitsApplied).toBe(1);
    expect(res.stepsRun).toEqual(['daemon-stop', 'git-pull', 'mock-build']);
  }, 20_000);
});
