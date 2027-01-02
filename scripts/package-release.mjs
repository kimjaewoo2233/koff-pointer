#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFlag(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx === -1 || idx + 1 >= process.argv.length) return fallback;
  return process.argv[idx + 1];
}

const targetPlatform = getFlag('--platform', process.platform);
const targetArch = getFlag('--arch', process.arch);
const outDir = path.resolve(rootDir, getFlag('--out-dir', 'dist-release'));

const normArch = targetArch === 'aarch64' ? 'arm64' : targetArch === 'x86_64' ? 'x64' : targetArch;
if (targetPlatform !== 'darwin' && targetPlatform !== 'win32') {
  throw new Error(`Unsupported target platform "${targetPlatform}". Expected darwin or win32.`);
}
if (normArch !== 'arm64' && normArch !== 'x64') {
  throw new Error(`Unsupported target arch "${targetArch}". Expected arm64 or x64.`);
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = rootPkg.version;
const ext = targetPlatform === 'win32' ? 'zip' : 'tar.gz';
const archiveName = `koff-pointer-v${version}-${targetPlatform}-${normArch}.${ext}`;
const archivePath = path.join(outDir, archiveName);

function readGitCommit() {
  const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  return res.status === 0 ? res.stdout.trim() : 'unknown';
}

function copyDirDereference(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, dereference: true });
}

function copyFileExact(src, dest, executable = false) {
  if (!fs.existsSync(src)) {
    throw new Error(`Required release file missing: ${src}`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  if (executable && process.platform !== 'win32') {
    fs.chmodSync(dest, 0o755);
  }
}

const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koff-pointer-release-'));

try {
  // Root metadata
  copyFileExact(path.join(rootDir, 'package.json'), path.join(stageDir, 'package.json'));
  const releaseMeta = {
    name: 'koff-pointer',
    version,
    commit: readGitCommit(),
    platform: targetPlatform,
    arch: normArch,
    channel: 'stable',
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(stageDir, 'RELEASE.json'), `${JSON.stringify(releaseMeta, null, 2)}\n`, 'utf8');

  // Native daemon binary
  if (targetPlatform === 'darwin') {
    const srcApp = path.join(rootDir, 'native', 'mac-core', 'bin', 'KoffPointer.app');
    const dstApp = path.join(stageDir, 'native', 'mac-core', 'bin', 'KoffPointer.app');
    const srcFlat = path.join(rootDir, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
    if (fs.existsSync(srcApp)) {
      copyDirDereference(srcApp, dstApp);
      const exePath = path.join(dstApp, 'Contents', 'MacOS', 'koff-pointer-daemon');
      if (process.platform !== 'win32') {
        fs.chmodSync(exePath, 0o755);
      }
      spawnSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'com.koff-pointer.daemon', dstApp], {
        stdio: 'ignore',
      });
      const symPath = path.join(stageDir, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
      if (fs.existsSync(symPath)) fs.unlinkSync(symPath);
      fs.symlinkSync('KoffPointer.app/Contents/MacOS/koff-pointer-daemon', symPath);
    } else {
      copyFileExact(srcFlat, path.join(stageDir, 'native', 'mac-core', 'bin', 'koff-pointer-daemon'), true);
    }
  } else {
    const winBinDir = path.join(rootDir, 'native', 'win-core', 'bin');
    const winExe = path.join(winBinDir, 'koff-pointer-daemon.exe');
    if (!fs.existsSync(winExe)) {
      throw new Error(`Expected Windows daemon binary not found: ${winExe}`);
    }
    copyDirDereference(winBinDir, path.join(stageDir, 'native', 'win-core', 'bin'));
    // Strip debug symbol files from release bundles
    for (const entry of fs.readdirSync(path.join(stageDir, 'native', 'win-core', 'bin'))) {
      if (entry.toLowerCase().endsWith('.pdb')) {
        fs.unlinkSync(path.join(stageDir, 'native', 'win-core', 'bin', entry));
      }
    }
  }

  // TypeScript workspace packages
  for (const pkg of ['core', 'cli', 'mcp']) {
    copyFileExact(
      path.join(rootDir, 'packages', pkg, 'package.json'),
      path.join(stageDir, 'packages', pkg, 'package.json'),
    );
    copyDirDereference(
      path.join(rootDir, 'packages', pkg, 'dist'),
      path.join(stageDir, 'packages', pkg, 'dist'),
    );
  }

  // Studio UI
  copyFileExact(
    path.join(rootDir, 'apps', 'studio', 'package.json'),
    path.join(stageDir, 'apps', 'studio', 'package.json'),
  );
  copyFileExact(
    path.join(rootDir, 'apps', 'studio', 'server.mjs'),
    path.join(stageDir, 'apps', 'studio', 'server.mjs'),
  );
  copyDirDereference(
    path.join(rootDir, 'apps', 'studio', 'dist'),
    path.join(stageDir, 'apps', 'studio', 'dist'),
  );

  // Agent SKILL.md
  copyFileExact(
    path.join(rootDir, 'skills', 'koff-pointer', 'SKILL.md'),
    path.join(stageDir, 'skills', 'koff-pointer', 'SKILL.md'),
  );

  // Standalone runtime node_modules (real directories, zero symlinks)
  copyFileExact(
    path.join(rootDir, 'packages', 'core', 'package.json'),
    path.join(stageDir, 'node_modules', '@koff-pointer', 'core', 'package.json'),
  );
  copyDirDereference(
    path.join(rootDir, 'packages', 'core', 'dist'),
    path.join(stageDir, 'node_modules', '@koff-pointer', 'core', 'dist'),
  );

  const req = createRequire(path.join(rootDir, 'packages', 'core', 'package.json'));
  const zodPkgJson = req.resolve('zod/package.json');
  const zodDir = path.dirname(zodPkgJson);
  copyDirDereference(zodDir, path.join(stageDir, 'node_modules', 'zod'));

  // Self-contained runtime smoke test outside the monorepo
  const stagedCli = path.join(stageDir, 'packages', 'cli', 'dist', 'cli.js');
  const smoke = spawnSync(process.execPath, [stagedCli, '--version'], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    env: { ...process.env, KOFF_POINTER_NO_UPDATE_CHECK: '1' },
  });
  if (smoke.status !== 0 || !smoke.stdout.includes(`v${version}`)) {
    throw new Error(
      `Staged bundle smoke check failed (status=${smoke.status}):\nstdout=${smoke.stdout}\nstderr=${smoke.stderr}`,
    );
  }
  process.stdout.write(`Smoke OK: ${smoke.stdout.trim()}\n`);

  // Verify standalone @koff-pointer/core resolves the bundled daemon inside stageDir (never cwd)
  const stagedCoreEntry = path.join(stageDir, 'node_modules', '@koff-pointer', 'core', 'dist', 'index.js');
  const resolveCheckScript = `
    import { pathToFileURL } from 'node:url';
    import * as fs from 'node:fs';
    import * as path from 'node:path';
    const mod = await import(pathToFileURL(process.argv[1]).href);
    const resolved = mod.resolveDaemonBinary(undefined, { platform: process.argv[2], cwd: process.argv[3], env: {} });
    const stageReal = fs.realpathSync(process.argv[4]);
    const resReal = resolved ? fs.realpathSync(resolved) : null;
    if (!resReal || !resReal.startsWith(stageReal + path.sep)) {
      console.error('Staged daemon resolution failed:', { resolved, stageReal });
      process.exit(1);
    }
    console.log(resolved);
  `;
  const daemonSmoke = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', resolveCheckScript, stagedCoreEntry, targetPlatform, os.tmpdir(), stageDir],
    { cwd: os.tmpdir(), encoding: 'utf8' },
  );
  if (daemonSmoke.status !== 0) {
    throw new Error(
      `Staged daemon resolution smoke check failed (status=${daemonSmoke.status}):\nstdout=${daemonSmoke.stdout}\nstderr=${daemonSmoke.stderr}`,
    );
  }
  process.stdout.write(`Daemon resolve OK: ${daemonSmoke.stdout.trim()}\n`);

  // Create archive
  fs.mkdirSync(outDir, { recursive: true });
  if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);

  if (targetPlatform === 'darwin') {
    const tarRes = spawnSync('tar', ['-czf', archivePath, '-C', stageDir, '.'], {
      stdio: 'inherit',
    });
    if (tarRes.status !== 0) {
      throw new Error(`tar failed with exit code ${tarRes.status}`);
    }
  } else {
    const srcEsc = stageDir.replace(/'/g, "''");
    const dstEsc = archivePath.replace(/'/g, "''");
    // Build zip explicitly with POSIX '/' entry separators for cross-platform unzip compatibility
    const psCmd = [
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `$root = (Get-Item -LiteralPath '${srcEsc}').FullName`,
      `$dst = '${dstEsc}'`,
      'if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }',
      '$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)',
      'try {',
      '  Get-ChildItem -LiteralPath $root -Recurse -File | ForEach-Object {',
      "    $rel = $_.FullName.Substring($root.Length).TrimStart('\\', '/').Replace('\\', '/')",
      '    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
      '  }',
      '} finally {',
      '  $zip.Dispose()',
      '}',
    ].join('; ');
    const zipRes = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], {
      stdio: 'inherit',
    });
    if (zipRes.status !== 0) {
      throw new Error(`ZipFile POSIX-entry packaging failed with exit code ${zipRes.status}`);
    }
  }

  // Write SHA-256 checksum sidecar
  const fileBuf = fs.readFileSync(archivePath);
  const sha256 = crypto.createHash('sha256').update(fileBuf).digest('hex');
  const shaPath = `${archivePath}.sha256`;
  fs.writeFileSync(shaPath, `${sha256}  ${archiveName}\n`, 'utf8');

  const sizeMb = (fileBuf.length / (1024 * 1024)).toFixed(2);
  process.stdout.write(`Packaged ${archivePath} (${sizeMb} MB)\n`);
  process.stdout.write(`SHA-256  ${sha256}\n`);
} finally {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
