import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KoffPointerClient, SnapshotOptimizer } from '@koff-pointer/core';
import { CliArgs, handleDaemon } from '../commands.js';
import { mergeMcpConfigJson, runSetup } from '../setup.js';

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

describe('setup --socket & daemon CLI', () => {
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

  it('rejects socket paths exceeding 103 UTF-8 bytes in runSetup', () => {
    const dir = makeTmpDir();
    const tooLong = `/tmp/${'a'.repeat(105)}.sock`;
    expect(() => runSetup({ homeDir: dir, socketPath: tooLong })).toThrow(/103/);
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
