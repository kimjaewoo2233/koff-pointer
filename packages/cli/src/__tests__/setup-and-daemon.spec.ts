import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KoffPointerClient, SnapshotOptimizer } from '@koff-pointer/core';
import { CliArgs, handleDaemon } from '../commands.js';
import {
  detectSetupTargets,
  mergeCodexConfigToml,
  mergeMcpConfigJson,
  runSetup,
} from '../setup.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-sd-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('setup (cross-platform MCP + Skill) & daemon CLI', () => {
  it('writes env.KOFF_POINTER_SOCKET only when socketPath is provided and stays idempotent', () => {
    const serverPath = '/abs/packages/mcp/dist/server.js';
    const customSock = '/Users/test/.koff-pointer/kp.sock';

    const withoutEnv = mergeMcpConfigJson(null, serverPath, false);
    const parsedNoEnv = JSON.parse(withoutEnv.nextJson);
    expect(parsedNoEnv.mcpServers['koff-pointer']).toEqual({
      command: 'node',
      args: [serverPath],
    });

    const withEnv = mergeMcpConfigJson(null, serverPath, false, customSock);
    expect(withEnv.changed).toBe(true);
    const parsedWithEnv = JSON.parse(withEnv.nextJson);
    expect(parsedWithEnv.mcpServers['koff-pointer']).toEqual({
      command: 'node',
      args: [serverPath],
      env: { KOFF_POINTER_SOCKET: customSock },
    });

    const rerun = mergeMcpConfigJson(withEnv.nextJson, serverPath, false, customSock);
    expect(rerun.changed).toBe(false);

    const removed = mergeMcpConfigJson(withEnv.nextJson, serverPath, true);
    expect(removed.changed).toBe(true);
    expect(JSON.parse(removed.nextJson).mcpServers['koff-pointer']).toBeUndefined();
  });

  it('merges Codex config.toml preserving existing sections and escaping Windows paths', () => {
    const existing = [
      'model = "gpt-5-codex"',
      '',
      '[mcp_servers.other]',
      'command = "echo"',
      '',
    ].join('\n');
    const winServer = 'C:\\Users\\kim\\koff-pointer\\packages\\mcp\\dist\\server.js';
    const winPipe = '\\\\.\\pipe\\koff-pointer-kim';

    const installed = mergeCodexConfigToml(existing, winServer, false, winPipe);
    expect(installed.changed).toBe(true);
    expect(installed.nextToml).toContain('[mcp_servers.other]');
    expect(installed.nextToml).toContain('[mcp_servers.koff-pointer]');
    expect(installed.nextToml).toContain(JSON.stringify(winServer));
    expect(installed.nextToml).toContain(JSON.stringify(winPipe));

    const idempotent = mergeCodexConfigToml(installed.nextToml, winServer, false, winPipe);
    expect(idempotent.changed).toBe(false);

    const uninstalled = mergeCodexConfigToml(installed.nextToml, winServer, true);
    expect(uninstalled.changed).toBe(true);
    expect(uninstalled.nextToml).toContain('model = "gpt-5-codex"');
    expect(uninstalled.nextToml).toContain('[mcp_servers.other]');
    expect(uninstalled.nextToml).not.toContain('mcp_servers.koff-pointer');
  });

  it('detects Windows Claude Desktop APPDATA path and installs MCP + Skill for group aliases', () => {
    const home = makeTmpDir();
    const appData = path.join(home, 'AppData', 'Roaming');
    fs.mkdirSync(path.join(appData, 'Claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });

    const targets = detectSetupTargets({ homeDir: home, platform: 'win32', env: { APPDATA: appData } });
    const desktop = targets.find((t) => t.id === 'claude-desktop');
    expect(desktop?.detected).toBe(true);
    expect(desktop?.configPath).toBe(path.join(appData, 'Claude', 'claude_desktop_config.json'));

    const res = runSetup({
      apply: true,
      homeDir: home,
      platform: 'win32',
      env: { APPDATA: appData },
      targets: ['claude-code', 'codex', 'antigravity'],
    });
    expect(res.targets.map((t) => t.id)).toEqual([
      'antigravity-mcp',
      'antigravity',
      'claude-code-mcp',
      'claude-code',
      'codex-mcp',
      'codex',
    ]);
    expect(fs.existsSync(path.join(home, '.gemini', 'config', 'mcp_config.json'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.gemini', 'config', 'skills', 'koff-pointer', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.claude.json'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.claude', 'skills', 'koff-pointer', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.codex', 'config.toml'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.codex', 'skills', 'koff-pointer', 'SKILL.md'))).toBe(true);
  });

  it('rejects socket paths exceeding 103 UTF-8 bytes on POSIX', () => {
    const dir = makeTmpDir();
    const tooLong = `/tmp/${'a'.repeat(105)}.sock`;
    expect(() => runSetup({ homeDir: dir, platform: 'darwin', socketPath: tooLong })).toThrow(/103/);
  });

  it('reports running:false and alreadyStopped:true on offline socket without spawning', async () => {
    const dir = makeTmpDir();
    const sock = path.join(dir, 'offline.sock');
    const client = new KoffPointerClient({ socketPath: sock, autoStart: false });
    const optimizer = new SnapshotOptimizer();

    const chunks: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;

    try {
      await handleDaemon(new CliArgs(['daemon', 'status']), { client, optimizer });
      const statusOut = JSON.parse(chunks.join(''));
      expect(statusOut).toEqual({ running: false, socketPath: sock });

      chunks.length = 0;
      await handleDaemon(new CliArgs(['daemon', 'stop']), { client, optimizer });
      const stopOut = JSON.parse(chunks.join(''));
      expect(stopOut).toEqual({ stopped: false, alreadyStopped: true, socketPath: sock });
    } finally {
      process.stdout.write = origWrite;
    }

    expect(fs.existsSync(sock)).toBe(false);
  });
});
