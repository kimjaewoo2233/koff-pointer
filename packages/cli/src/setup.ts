import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SOCKET_PATH } from '@koff-pointer/core';

export type SetupTargetId =
  | 'claude-desktop'
  | 'cursor'
  | 'antigravity-mcp'
  | 'antigravity'
  | 'claude-code-mcp'
  | 'claude-code'
  | 'codex-mcp'
  | 'codex';

export type SetupTargetGroup =
  | 'claude-desktop'
  | 'cursor'
  | 'antigravity'
  | 'claude-code'
  | 'codex';

export interface SetupTarget {
  id: SetupTargetId;
  group: SetupTargetGroup;
  label: string;
  kind: 'mcp' | 'mcp-toml' | 'skill';
  configPath: string;
  detected: boolean;
}

export interface SetupActionReport {
  id: SetupTargetId;
  group: SetupTargetGroup;
  label: string;
  kind: SetupTarget['kind'];
  configPath: string;
  detected: boolean;
  action: 'install' | 'update' | 'remove' | 'noop' | 'skip';
  applied: boolean;
  message: string;
}

export interface CliShimReport {
  shimDir: string;
  shimPath: string;
  cmdShimPath?: string;
  action: 'install' | 'update' | 'remove' | 'noop' | 'skip';
  applied: boolean;
  inPath: boolean;
  message: string;
}

export interface SetupResult {
  mode: 'dry-run' | 'apply' | 'uninstall';
  readiness: {
    daemonBinary: string;
    daemonReady: boolean;
    mcpServer: string;
    mcpReady: boolean;
    skillFile: string;
    skillReady: boolean;
  };
  targets: SetupActionReport[];
  cliShim?: CliShimReport;
}

export interface RunSetupOptions {
  apply?: boolean;
  uninstall?: boolean;
  targets?: string[];
  socketPath?: string;
  homeDir?: string;
  projectRoot?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

const MAX_UNIX_SOCKET_PATH_BYTES = 103;
const MAX_WINDOWS_PIPE_CHARS = 256;

function normalizeSocketPathForMcp(
  rawPath: string | undefined,
  homeDir: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (!rawPath) return undefined;
  const trimmed = rawPath.trim();
  if (!trimmed) return undefined;

  if (platform === 'win32' || trimmed.startsWith('\\\\.\\pipe\\')) {
    if (!trimmed.startsWith('\\\\.\\pipe\\') || trimmed.length <= '\\\\.\\pipe\\'.length) {
      throw new Error(`Windows pipe path must start with \\\\.\\pipe\\: ${trimmed}`);
    }
    if (trimmed.length > MAX_WINDOWS_PIPE_CHARS) {
      throw new Error(
        `Windows pipe path exceeds limit (${trimmed.length} > ${MAX_WINDOWS_PIPE_CHARS} chars): ${trimmed}`,
      );
    }
    return trimmed;
  }

  const expanded = trimmed.startsWith('~/') ? path.join(homeDir, trimmed.slice(2)) : trimmed;
  const byteLen = Buffer.byteLength(expanded, 'utf8');
  if (byteLen > MAX_UNIX_SOCKET_PATH_BYTES) {
    throw new Error(
      `Socket path exceeds macOS AF_UNIX limit (${byteLen} > ${MAX_UNIX_SOCKET_PATH_BYTES} UTF-8 bytes): ${expanded}`,
    );
  }
  return expanded;
}

function resolveProjectRoot(override?: string): string {
  if (override) return path.resolve(override);
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../..');
}

export function mergeMcpConfigJson(
  existingRaw: string | null,
  serverScriptPath: string,
  uninstall: boolean,
  socketPath?: string,
): { changed: boolean; nextJson: string } {
  let root: Record<string, unknown> = {};
  if (existingRaw !== null && existingRaw.trim().length > 0) {
    const parsed = JSON.parse(existingRaw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Existing MCP config must be a JSON object');
    }
    root = parsed as Record<string, unknown>;
  }

  const serversRaw = root.mcpServers;
  if (serversRaw !== undefined && (!serversRaw || typeof serversRaw !== 'object' || Array.isArray(serversRaw))) {
    throw new Error('Existing "mcpServers" field must be a JSON object');
  }
  const servers: Record<string, unknown> = { ...((serversRaw as Record<string, unknown>) ?? {}) };

  if (uninstall) {
    if (!('koff-pointer' in servers)) {
      return { changed: false, nextJson: `${JSON.stringify(root, null, 2)}\n` };
    }
    delete servers['koff-pointer'];
    const nextRoot = { ...root, mcpServers: servers };
    return { changed: true, nextJson: `${JSON.stringify(nextRoot, null, 2)}\n` };
  }

  const desired = socketPath
    ? {
        command: 'node',
        args: [serverScriptPath],
        env: { KOFF_POINTER_SOCKET: socketPath },
      }
    : { command: 'node', args: [serverScriptPath] };

  const current = servers['koff-pointer'];
  const same =
    current !== undefined && JSON.stringify(current) === JSON.stringify(desired);
  servers['koff-pointer'] = desired;
  const nextRoot = { ...root, mcpServers: servers };
  return { changed: !same, nextJson: `${JSON.stringify(nextRoot, null, 2)}\n` };
}

function buildCodexTomlBlock(serverScriptPath: string, socketPath?: string): string {
  const lines = [
    '[mcp_servers.koff-pointer]',
    'command = "node"',
    `args = [${JSON.stringify(serverScriptPath)}]`,
  ];
  if (socketPath) {
    lines.push('');
    lines.push('[mcp_servers.koff-pointer.env]');
    lines.push(`KOFF_POINTER_SOCKET = ${JSON.stringify(socketPath)}`);
  }
  return lines.join('\n');
}

function stripCodexKoffPointerSections(raw: string): { hadSection: boolean; stripped: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const kept: string[] = [];
  let skip = false;
  let hadSection = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const headerMatch = /^\[([^\[\]]+)\]$/.exec(trimmed);
    if (headerMatch) {
      const header = headerMatch[1]!.trim();
      const isKoff =
        header === 'mcp_servers.koff-pointer' ||
        header === 'mcp_servers."koff-pointer"' ||
        header.startsWith('mcp_servers.koff-pointer.') ||
        header.startsWith('mcp_servers."koff-pointer".');
      if (isKoff) {
        hadSection = true;
        skip = true;
        continue;
      }
      skip = false;
    }
    if (!skip) {
      kept.push(line);
    }
  }

  const joined = kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
  return { hadSection, stripped: joined.length > 0 ? `${joined}\n` : '' };
}

/**
 * Surgically insert, update, or remove `[mcp_servers.koff-pointer]` in Codex `config.toml`
 * without disturbing any existing sections or comments. Uses JSON.stringify for Windows-safe escaping.
 */
export function mergeCodexConfigToml(
  existingRaw: string | null,
  serverScriptPath: string,
  uninstall: boolean,
  socketPath?: string,
): { changed: boolean; nextToml: string } {
  const current = existingRaw ?? '';
  const { hadSection, stripped } = stripCodexKoffPointerSections(current);

  if (uninstall) {
    if (!hadSection) {
      return { changed: false, nextToml: current };
    }
    return { changed: true, nextToml: stripped };
  }

  const block = buildCodexTomlBlock(serverScriptPath, socketPath);
  const nextToml =
    stripped.length > 0 ? `${stripped.trimEnd()}\n\n${block}\n` : `${block}\n`;

  const currentNorm = current.replace(/\r\n/g, '\n');
  const nextNorm = nextToml.replace(/\r\n/g, '\n');
  const sameBlock =
    hadSection &&
    currentNorm.includes(block) &&
    stripCodexKoffPointerSections(currentNorm).stripped === stripped &&
    currentNorm.trim() === nextNorm.trim();

  if (sameBlock) {
    return { changed: false, nextToml: current };
  }
  return { changed: true, nextToml };
}

export function detectSetupTargets(
  options: {
    homeDir?: string;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): SetupTarget[] {
  const home = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  const claudeDesktopPath =
    platform === 'win32'
      ? path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
      : path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  const cursorPath = path.join(home, '.cursor', 'mcp.json');
  const antigravityMcpPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  const antigravitySkillPath = path.join(home, '.gemini', 'config', 'skills', 'koff-pointer', 'SKILL.md');
  const claudeCodeMcpPath = path.join(home, '.claude.json');
  const claudeCodeSkillPath = path.join(home, '.claude', 'skills', 'koff-pointer', 'SKILL.md');
  const codexMcpPath = path.join(home, '.codex', 'config.toml');
  const codexSkillPath = path.join(home, '.codex', 'skills', 'koff-pointer', 'SKILL.md');

  const hasClaude = fs.existsSync(path.join(home, '.claude')) || fs.existsSync(claudeCodeMcpPath);
  const hasGemini = fs.existsSync(path.join(home, '.gemini'));
  const hasCodex = fs.existsSync(path.join(home, '.codex'));

  return [
    {
      id: 'claude-desktop',
      group: 'claude-desktop',
      label: 'Claude Desktop (MCP)',
      kind: 'mcp',
      configPath: claudeDesktopPath,
      detected: fs.existsSync(path.dirname(claudeDesktopPath)),
    },
    {
      id: 'cursor',
      group: 'cursor',
      label: 'Cursor (MCP)',
      kind: 'mcp',
      configPath: cursorPath,
      detected: fs.existsSync(path.dirname(cursorPath)),
    },
    {
      id: 'antigravity-mcp',
      group: 'antigravity',
      label: 'Antigravity (MCP)',
      kind: 'mcp',
      configPath: antigravityMcpPath,
      detected: hasGemini,
    },
    {
      id: 'antigravity',
      group: 'antigravity',
      label: 'Antigravity (SKILL.md)',
      kind: 'skill',
      configPath: antigravitySkillPath,
      detected: hasGemini,
    },
    {
      id: 'claude-code-mcp',
      group: 'claude-code',
      label: 'Claude Code (MCP)',
      kind: 'mcp',
      configPath: claudeCodeMcpPath,
      detected: hasClaude,
    },
    {
      id: 'claude-code',
      group: 'claude-code',
      label: 'Claude Code (SKILL.md)',
      kind: 'skill',
      configPath: claudeCodeSkillPath,
      detected: hasClaude,
    },
    {
      id: 'codex-mcp',
      group: 'codex',
      label: 'Codex (MCP)',
      kind: 'mcp-toml',
      configPath: codexMcpPath,
      detected: hasCodex,
    },
    {
      id: 'codex',
      group: 'codex',
      label: 'Codex (SKILL.md)',
      kind: 'skill',
      configPath: codexSkillPath,
      detected: hasCodex,
    },
  ];
}

const CLI_SHIM_MARKER = 'managed-by: koff-pointer';

function isDirInPath(dirPath: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  const rawPath = env.PATH ?? env.Path ?? '';
  if (!rawPath) return false;
  const sep = platform === 'win32' ? ';' : ':';
  const normalizedTarget = path.resolve(dirPath).replace(/[\\/]+$/, '');
  return rawPath
    .split(sep)
    .map((entry) => entry.trim().replace(/^"|"$/g, '').replace(/[\\/]+$/, ''))
    .filter(Boolean)
    .some((entry) =>
      platform === 'win32'
        ? entry.toLowerCase() === normalizedTarget.toLowerCase()
        : entry === normalizedTarget,
    );
}

function buildPosixShimContent(cliJsPath: string): string {
  const escaped = cliJsPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `#!/usr/bin/env bash\n# ${CLI_SHIM_MARKER}\nexec node "${escaped}" "$@"\n`;
}

function buildWindowsCmdShimContent(cliJsPath: string): string {
  return `@echo off\r\nREM ${CLI_SHIM_MARKER}\r\nnode "${cliJsPath}" %*\r\n`;
}

export function manageCliShim(options: {
  mode: 'dry-run' | 'apply' | 'uninstall';
  projectRoot: string;
  homeDir: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}): CliShimReport {
  const { mode, projectRoot, homeDir, platform, env } = options;
  const shimDir = path.join(homeDir, '.local', 'bin');
  const cliJsPath = path.join(projectRoot, 'packages', 'cli', 'dist', 'cli.js');
  const shimPath = path.join(shimDir, 'koff-pointer');
  const cmdShimPath = platform === 'win32' ? path.join(shimDir, 'koff-pointer.cmd') : undefined;
  const inPath = isDirInPath(shimDir, env, platform);

  const files: Array<{ filePath: string; content: string; executable: boolean }> = [
    { filePath: shimPath, content: buildPosixShimContent(cliJsPath), executable: platform !== 'win32' },
  ];
  if (cmdShimPath) {
    files.push({ filePath: cmdShimPath, content: buildWindowsCmdShimContent(cliJsPath), executable: false });
  }

  for (const f of files) {
    if (fs.existsSync(f.filePath)) {
      const existing = fs.readFileSync(f.filePath, 'utf8');
      if (!existing.includes(CLI_SHIM_MARKER)) {
        return {
          shimDir,
          shimPath,
          ...(cmdShimPath ? { cmdShimPath } : {}),
          action: 'skip',
          applied: false,
          inPath,
          message: `existing file at ${f.filePath} is not managed by koff-pointer`,
        };
      }
    }
  }

  if (mode === 'uninstall') {
    const existingFiles = files.filter((f) => fs.existsSync(f.filePath));
    if (existingFiles.length === 0) {
      return {
        shimDir,
        shimPath,
        ...(cmdShimPath ? { cmdShimPath } : {}),
        action: 'noop',
        applied: false,
        inPath,
        message: 'already absent',
      };
    }
    for (const f of existingFiles) {
      fs.unlinkSync(f.filePath);
    }
    return {
      shimDir,
      shimPath,
      ...(cmdShimPath ? { cmdShimPath } : {}),
      action: 'remove',
      applied: true,
      inPath,
      message: 'removed managed CLI shim',
    };
  }

  if (!fs.existsSync(cliJsPath)) {
    return {
      shimDir,
      shimPath,
      ...(cmdShimPath ? { cmdShimPath } : {}),
      action: 'skip',
      applied: false,
      inPath,
      message: 'built CLI entrypoint packages/cli/dist/cli.js not found',
    };
  }

  const anyExists = files.some((f) => fs.existsSync(f.filePath));
  const allMatch = files.every((f) => fs.existsSync(f.filePath) && fs.readFileSync(f.filePath, 'utf8') === f.content);
  if (allMatch) {
    return {
      shimDir,
      shimPath,
      ...(cmdShimPath ? { cmdShimPath } : {}),
      action: 'noop',
      applied: false,
      inPath,
      message: 'already up to date',
    };
  }

  const action: CliShimReport['action'] = anyExists ? 'update' : 'install';
  let applied = false;
  if (mode === 'apply') {
    fs.mkdirSync(shimDir, { recursive: true });
    for (const f of files) {
      if (f.executable) {
        fs.writeFileSync(f.filePath, f.content, { encoding: 'utf8', mode: 0o755 });
        fs.chmodSync(f.filePath, 0o755);
      } else {
        fs.writeFileSync(f.filePath, f.content, 'utf8');
      }
    }
    applied = true;
  }

  const past = action === 'update' ? 'updated' : 'installed';
  return {
    shimDir,
    shimPath,
    ...(cmdShimPath ? { cmdShimPath } : {}),
    action,
    applied,
    inPath,
    message: mode === 'dry-run' ? `would ${action} global CLI shim` : `${past} global CLI shim`,
  };
}

export function runSetup(options: RunSetupOptions = {}): SetupResult {
  const mode: SetupResult['mode'] = options.uninstall
    ? 'uninstall'
    : options.apply
      ? 'apply'
      : 'dry-run';

  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const projectRoot = resolveProjectRoot(options.projectRoot);
  const daemonBinary =
    platform === 'win32'
      ? path.join(projectRoot, 'native', 'win-core', 'bin', 'koff-pointer-daemon.exe')
      : path.join(projectRoot, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
  const mcpServer = path.join(projectRoot, 'packages', 'mcp', 'dist', 'server.js');
  const skillFile = path.join(projectRoot, 'skills', 'koff-pointer', 'SKILL.md');

  const readiness = {
    daemonBinary,
    daemonReady: fs.existsSync(daemonBinary),
    mcpServer,
    mcpReady: fs.existsSync(mcpServer),
    skillFile,
    skillReady: fs.existsSync(skillFile),
  };

  const allowSet =
    options.targets && options.targets.length > 0
      ? new Set(options.targets.map((t) => t.trim().toLowerCase()).filter(Boolean))
      : null;

  const homeDir = options.homeDir ?? os.homedir();
  const rawSocket =
    options.socketPath ??
    (env.KOFF_POINTER_SOCKET && env.KOFF_POINTER_SOCKET !== DEFAULT_SOCKET_PATH
      ? env.KOFF_POINTER_SOCKET
      : undefined);
  const effectiveSocketPath = normalizeSocketPathForMcp(rawSocket, homeDir, platform);

  const detectedTargets = detectSetupTargets({ homeDir, platform, env });
  const reports: SetupActionReport[] = [];

  for (const target of detectedTargets) {
    if (allowSet && !allowSet.has(target.id) && !allowSet.has(target.group)) {
      continue;
    }

    if (!target.detected && !allowSet) {
      reports.push({
        ...target,
        action: 'skip',
        applied: false,
        message: 'not detected',
      });
      continue;
    }

    if (target.kind === 'mcp') {
      const existingRaw = fs.existsSync(target.configPath)
        ? fs.readFileSync(target.configPath, 'utf8')
        : null;
      const merged = mergeMcpConfigJson(
        existingRaw,
        mcpServer,
        mode === 'uninstall',
        effectiveSocketPath,
      );

      if (!merged.changed) {
        reports.push({
          ...target,
          action: 'noop',
          applied: false,
          message: mode === 'uninstall' ? 'already absent' : 'already up to date',
        });
        continue;
      }

      const action: SetupActionReport['action'] =
        mode === 'uninstall'
          ? 'remove'
          : existingRaw === null
            ? 'install'
            : 'update';

      let applied = false;
      if (mode === 'apply' || mode === 'uninstall') {
        fs.mkdirSync(path.dirname(target.configPath), { recursive: true });
        fs.writeFileSync(target.configPath, merged.nextJson, 'utf8');
        applied = true;
      }

      const past =
        action === 'install' ? 'installed' : action === 'update' ? 'updated' : 'removed';
      reports.push({
        ...target,
        action,
        applied,
        message:
          mode === 'dry-run'
            ? `would ${action} mcpServers["koff-pointer"]`
            : `${past} mcpServers["koff-pointer"]`,
      });
      continue;
    }

    if (target.kind === 'mcp-toml') {
      const existingRaw = fs.existsSync(target.configPath)
        ? fs.readFileSync(target.configPath, 'utf8')
        : null;
      const merged = mergeCodexConfigToml(
        existingRaw,
        mcpServer,
        mode === 'uninstall',
        effectiveSocketPath,
      );

      if (!merged.changed) {
        reports.push({
          ...target,
          action: 'noop',
          applied: false,
          message: mode === 'uninstall' ? 'already absent' : 'already up to date',
        });
        continue;
      }

      const action: SetupActionReport['action'] =
        mode === 'uninstall'
          ? 'remove'
          : existingRaw === null
            ? 'install'
            : 'update';

      let applied = false;
      if (mode === 'apply' || mode === 'uninstall') {
        fs.mkdirSync(path.dirname(target.configPath), { recursive: true });
        fs.writeFileSync(target.configPath, merged.nextToml, 'utf8');
        applied = true;
      }

      const past =
        action === 'install' ? 'installed' : action === 'update' ? 'updated' : 'removed';
      reports.push({
        ...target,
        action,
        applied,
        message:
          mode === 'dry-run'
            ? `would ${action} [mcp_servers.koff-pointer]`
            : `${past} [mcp_servers.koff-pointer]`,
      });
      continue;
    }

    // Skill target
    if (mode === 'uninstall') {
      const exists = fs.existsSync(target.configPath);
      if (!exists) {
        reports.push({
          ...target,
          action: 'noop',
          applied: false,
          message: 'already absent',
        });
        continue;
      }
      fs.unlinkSync(target.configPath);
      const dir = path.dirname(target.configPath);
      try {
        if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch {
        // ignore
      }
      reports.push({
        ...target,
        action: 'remove',
        applied: true,
        message: 'removed SKILL.md',
      });
      continue;
    }

    if (!readiness.skillReady) {
      reports.push({
        ...target,
        action: 'skip',
        applied: false,
        message: 'source skills/koff-pointer/SKILL.md not found',
      });
      continue;
    }

    const src = fs.readFileSync(skillFile, 'utf8');
    const exists = fs.existsSync(target.configPath);
    const current = exists ? fs.readFileSync(target.configPath, 'utf8') : null;
    if (current === src) {
      reports.push({
        ...target,
        action: 'noop',
        applied: false,
        message: 'already up to date',
      });
      continue;
    }

    const action: SetupActionReport['action'] = exists ? 'update' : 'install';
    let applied = false;
    if (mode === 'apply') {
      fs.mkdirSync(path.dirname(target.configPath), { recursive: true });
      fs.writeFileSync(target.configPath, src, 'utf8');
      applied = true;
    }

    const past = action === 'update' ? 'updated' : 'installed';
    reports.push({
      ...target,
      action,
      applied,
      message: mode === 'dry-run' ? `would ${action} SKILL.md` : `${past} SKILL.md`,
    });
  }

  const cliShim =
    allowSet && mode === 'uninstall'
      ? undefined
      : manageCliShim({ mode, projectRoot, homeDir, platform, env });

  return { mode, readiness, targets: reports, ...(cliShim ? { cliShim } : {}) };
}
