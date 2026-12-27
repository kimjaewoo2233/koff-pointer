import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SOCKET_PATH } from '@koff-pointer/core';

export interface SetupTarget {
  id: 'claude-desktop' | 'cursor' | 'claude-code' | 'antigravity' | 'codex';
  label: string;
  kind: 'mcp' | 'skill';
  configPath: string;
  detected: boolean;
}

export interface SetupActionReport {
  id: SetupTarget['id'];
  label: string;
  kind: SetupTarget['kind'];
  configPath: string;
  detected: boolean;
  action: 'install' | 'update' | 'remove' | 'noop' | 'skip';
  applied: boolean;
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
}

export interface RunSetupOptions {
  apply?: boolean;
  uninstall?: boolean;
  targets?: string[];
  socketPath?: string;
  homeDir?: string;
  projectRoot?: string;
}

const MAX_UNIX_SOCKET_PATH_BYTES = 103;

function normalizeSocketPathForMcp(rawPath: string | undefined, homeDir: string): string | undefined {
  if (!rawPath) return undefined;
  const trimmed = rawPath.trim();
  if (!trimmed) return undefined;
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

export function detectSetupTargets(options: { homeDir?: string } = {}): SetupTarget[] {
  const home = options.homeDir ?? os.homedir();

  const claudeDesktopPath = path.join(
    home,
    'Library',
    'Application Support',
    'Claude',
    'claude_desktop_config.json',
  );
  const cursorPath = path.join(home, '.cursor', 'mcp.json');
  const claudeCodeSkillPath = path.join(home, '.claude', 'skills', 'koff-pointer', 'SKILL.md');
  const antigravitySkillPath = path.join(
    home,
    '.gemini',
    'config',
    'skills',
    'koff-pointer',
    'SKILL.md',
  );
  const codexSkillPath = path.join(home, '.codex', 'skills', 'koff-pointer', 'SKILL.md');

  return [
    {
      id: 'claude-desktop',
      label: 'Claude Desktop (MCP)',
      kind: 'mcp',
      configPath: claudeDesktopPath,
      detected: fs.existsSync(path.dirname(claudeDesktopPath)),
    },
    {
      id: 'cursor',
      label: 'Cursor (MCP)',
      kind: 'mcp',
      configPath: cursorPath,
      detected: fs.existsSync(path.dirname(cursorPath)),
    },
    {
      id: 'claude-code',
      label: 'Claude Code (SKILL.md)',
      kind: 'skill',
      configPath: claudeCodeSkillPath,
      detected: fs.existsSync(path.join(home, '.claude')),
    },
    {
      id: 'antigravity',
      label: 'Antigravity (SKILL.md)',
      kind: 'skill',
      configPath: antigravitySkillPath,
      detected: fs.existsSync(path.join(home, '.gemini')),
    },
    {
      id: 'codex',
      label: 'Codex (SKILL.md)',
      kind: 'skill',
      configPath: codexSkillPath,
      detected: fs.existsSync(path.join(home, '.codex')),
    },
  ];
}

export function runSetup(options: RunSetupOptions = {}): SetupResult {
  const mode: SetupResult['mode'] = options.uninstall
    ? 'uninstall'
    : options.apply
      ? 'apply'
      : 'dry-run';

  const projectRoot = resolveProjectRoot(options.projectRoot);
  const daemonBinary = path.join(projectRoot, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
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
    (process.env.KOFF_POINTER_SOCKET && process.env.KOFF_POINTER_SOCKET !== DEFAULT_SOCKET_PATH
      ? process.env.KOFF_POINTER_SOCKET
      : undefined);
  const effectiveSocketPath = normalizeSocketPathForMcp(rawSocket, homeDir);

  const detectedTargets = detectSetupTargets({ homeDir });
  const reports: SetupActionReport[] = [];

  for (const target of detectedTargets) {
    if (allowSet && !allowSet.has(target.id)) {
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
      // Clean up empty koff-pointer skill folder if empty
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

  return { mode, readiness, targets: reports };
}
