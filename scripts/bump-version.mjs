#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targetArg = args.find((a) => !a.startsWith('--'));

if (!targetArg || args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    'Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z[-prerelease]> [--dry-run]\n',
  );
  process.exit(targetArg ? 0 : 1);
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function computeNextVersion(current, spec) {
  const m = current.match(SEMVER_RE);
  if (!m) {
    throw new Error(`Current root package.json version is not valid SemVer: "${current}"`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (spec === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (spec === 'minor') return `${major}.${minor + 1}.0`;
  if (spec === 'major') return `${major + 1}.0.0`;
  const cleaned = spec.replace(/^v/, '');
  if (!SEMVER_RE.test(cleaned)) {
    throw new Error(`Invalid version target "${spec}". Expected patch, minor, major, or X.Y.Z[-pre].`);
  }
  return cleaned;
}

const rootPkgPath = path.join(rootDir, 'package.json');
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
const currentVersion = rootPkg.version;
const nextVersion = computeNextVersion(currentVersion, targetArg);

if (currentVersion === nextVersion) {
  process.stdout.write(`Version is already ${currentVersion}. Nothing to do.\n`);
  process.exit(0);
}

const pkgFiles = [
  'package.json',
  'packages/core/package.json',
  'packages/cli/package.json',
  'packages/mcp/package.json',
  'apps/studio/package.json',
];

const textReplacements = [
  {
    rel: 'packages/mcp/src/server.ts',
    pattern: /version: '[^']+'/,
    replacement: `version: '${nextVersion}'`,
  },
  {
    rel: 'packages/mcp/src/tools.ts',
    pattern: /Return 120Hz daemon status \(v[^)]+\)/,
    replacement: `Return 120Hz daemon status (v${nextVersion})`,
  },
  {
    rel: 'packages/cli/src/cli.ts',
    pattern: /koff-pointer v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/,
    replacement: `koff-pointer v${nextVersion}`,
  },
  {
    rel: 'packages/cli/src/doctor.ts',
    pattern: /const EXPECTED_VERSION = '[^']+';/,
    replacement: `const EXPECTED_VERSION = '${nextVersion}';`,
  },
  {
    rel: 'packages/cli/src/commands.ts',
    pattern: /\?\? '\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?'\s*\n\s*: '\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?';/,
    replacement: `?? '${nextVersion}'\n        : '${nextVersion}';`,
  },
  {
    rel: 'packages/cli/src/updater.ts',
    pattern: /function readPackageVersion\(pkgPath: string, fallback = '[^']+'\)/,
    replacement: `function readPackageVersion(pkgPath: string, fallback = '${nextVersion}')`,
  },
  {
    rel: 'native/mac-core/Sources/KoffPointerCore/RpcRouter.swift',
    pattern: /public let KOFF_POINTER_DAEMON_VERSION = "[^"]+"/,
    replacement: `public let KOFF_POINTER_DAEMON_VERSION = "${nextVersion}"`,
  },
  {
    rel: 'native/win-core/KoffPointerWinCore/RpcRouter.cs',
    pattern: /public const string DaemonVersion = "[^"]+";/,
    replacement: `public const string DaemonVersion = "${nextVersion}";`,
  },
  {
    rel: 'AGENTS.md',
    pattern: /`koff-pointer` \(`v[^`]+`\)/,
    replacement: `\`koff-pointer\` (\`v${nextVersion}\`)`,
  },
  {
    rel: 'skills/koff-pointer/SKILL.md',
    pattern: /# koff-pointer \(v[^)]+\)/,
    replacement: `# koff-pointer (v${nextVersion})`,
  },
  {
    rel: 'skills/koff-pointer/SKILL.md',
    pattern: /Daemon version \(`[^`]+`\)/,
    replacement: `Daemon version (\`${nextVersion}\`)`,
  },
];

const planned = [];

for (const rel of pkgFiles) {
  const full = path.join(rootDir, rel);
  const raw = fs.readFileSync(full, 'utf8');
  const next = raw.replace(
    new RegExp(`("version"\\s*:\\s*")${currentVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(")`),
    `$1${nextVersion}$2`,
  );
  if (next === raw) {
    throw new Error(`Could not locate version "${currentVersion}" in ${rel}`);
  }
  planned.push({ rel, full, next });
}

for (const item of textReplacements) {
  const full = path.join(rootDir, item.rel);
  const raw = fs.readFileSync(full, 'utf8');
  if (!item.pattern.test(raw)) {
    throw new Error(`Pattern ${item.pattern} did not match in ${item.rel}`);
  }
  const next = raw.replace(item.pattern, item.replacement);
  planned.push({ rel: item.rel, full, next });
}

process.stdout.write(
  `${dryRun ? '[dry-run] ' : ''}Bumping koff-pointer version: ${currentVersion} -> ${nextVersion}\n`,
);
for (const entry of planned) {
  process.stdout.write(`  - ${entry.rel}\n`);
  if (!dryRun) {
    fs.writeFileSync(entry.full, entry.next, 'utf8');
  }
}

process.stdout.write(`\nNext steps to publish GitHub Release v${nextVersion}:\n`);
process.stdout.write(`  git add -A && git commit -m "chore(release): v${nextVersion}"\n`);
process.stdout.write(`  git tag v${nextVersion}\n`);
process.stdout.write(`  git push origin main --tags\n`);
