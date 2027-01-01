import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { manageCliShim } from '../setup.js';
import { checkForUpdate, runSelfUpdate } from '../updater.js';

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

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('global CLI shim & self-updater', () => {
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

  it('checkForUpdate detects up-to-date state and incoming commits from local bare remote', async () => {
    const { cloneDir, pusherDir } = setupLocalGitFixture();

    const initial = await checkForUpdate({ repoDir: cloneDir });
    expect(initial.upToDate).toBe(true);
    expect(initial.commitsBehind).toBe(0);
    expect(initial.currentVersion).toBe('0.5.1');

    fs.writeFileSync(path.join(pusherDir, 'package.json'), JSON.stringify({ name: 'koff-pointer', version: '0.6.0' }, null, 2));
    fs.writeFileSync(path.join(pusherDir, 'README.md'), 'updated\n');
    git(pusherDir, ['add', '.']);
    git(pusherDir, ['commit', '-m', 'feat: release v0.6.0']);
    git(pusherDir, ['push', 'origin', 'main']);

    const behind = await checkForUpdate({ repoDir: cloneDir });
    expect(behind.upToDate).toBe(false);
    expect(behind.commitsBehind).toBe(1);
    expect(behind.currentVersion).toBe('0.5.1');
    expect(behind.latestVersion).toBe('0.6.0');
    expect(behind.changelog[0]).toContain('feat: release v0.6.0');
  });

  it('runSelfUpdate blocks dirty working trees without --force and fast-forwards cleanly', async () => {
    const { cloneDir, pusherDir } = setupLocalGitFixture();

    fs.writeFileSync(path.join(pusherDir, 'package.json'), JSON.stringify({ name: 'koff-pointer', version: '0.6.0' }, null, 2));
    git(pusherDir, ['add', '.']);
    git(pusherDir, ['commit', '-m', 'feat: bump to 0.6.0']);
    git(pusherDir, ['push', 'origin', 'main']);

    // Dirty tracked file blocks update
    fs.writeFileSync(path.join(cloneDir, 'README.md'), 'local dirty edit\n');
    await expect(
      runSelfUpdate({
        repoDir: cloneDir,
        socketPath: path.join(makeTmpDir('kp-sock-'), 'offline.sock'),
        buildRunner: async () => ['mock-build'],
      }),
    ).rejects.toThrow(/Uncommitted local changes/);

    // Clean tracked file allows fast-forward update
    git(cloneDir, ['checkout', '--', 'README.md']);
    const beforeCommit = git(cloneDir, ['rev-parse', '--short', 'HEAD']);
    const res = await runSelfUpdate({
      repoDir: cloneDir,
      socketPath: path.join(makeTmpDir('kp-sock-'), 'offline.sock'),
      buildRunner: async () => ['mock-build'],
    });
    expect(res.mode).toBe('updated');
    expect(res.updated).toBe(true);
    expect(res.fromVersion).toBe('0.5.1');
    expect(res.toVersion).toBe('0.6.0');
    expect(res.fromCommit).toBe(beforeCommit);
    expect(res.toCommit).not.toBe(beforeCommit);
    expect(res.commitsApplied).toBe(1);
    expect(res.stepsRun).toEqual(['daemon-stop', 'git-pull', 'mock-build']);
  });
});
