import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDoctor } from '../doctor.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-doc-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('koff-pointer doctor', () => {
  it('flags symlink socket path as fail on POSIX', async () => {
    const dir = makeTmpDir();
    const target = path.join(dir, 'real');
    fs.writeFileSync(target, '');
    const sock = path.join(dir, 'fake.sock');
    fs.symlinkSync(target, sock);

    const report = await runDoctor({
      platform: 'darwin',
      socketPath: sock,
      homeDir: dir,
      clientFactory: () => ({
        status: async () => {
          throw new Error('offline');
        },
      }),
    });
    expect(report.ok).toBe(false);
    const sockCheck = report.checks.find((c) => c.id === 'socket-file');
    expect(sockCheck?.status).toBe('fail');
    expect(sockCheck?.detail).toContain('symbolic link');
  });

  it('validates Windows Named Pipe mode without POSIX lstat checks', async () => {
    const dir = makeTmpDir();
    const pipe = '\\\\.\\pipe\\koff-pointer-test';
    const report = await runDoctor({
      platform: 'win32',
      socketPath: pipe,
      homeDir: dir,
      clientFactory: () => ({
        status: async () => ({
          daemonVersion: '0.5.0',
          socketPath: pipe,
          refreshRateHz: 120,
          accessibilityGranted: true,
          inputMonitoringGranted: true,
          screenRecordingGranted: true,
          rssMb: 42,
          screenWidth: 1920,
          screenHeight: 1080,
          displayCount: 1,
          activeCursorCount: 0,
          cursors: [],
        }),
      }),
    });
    const sockCheck = report.checks.find((c) => c.id === 'socket-file');
    expect(sockCheck?.status).toBe('ok');
    expect(sockCheck?.label).toBe('Named pipe security');
    const axCheck = report.checks.find((c) => c.id === 'perm-ax');
    expect(axCheck?.status).toBe('ok');
    expect(axCheck?.label).toBe('UI Automation availability');
  });

  it('warns about outdated v0.3 daemon omitting screenRecordingGranted & daemonVersion', async () => {
    const dir = makeTmpDir();
    const sock = path.join(dir, 'missing.sock');
    const report = await runDoctor({
      platform: 'darwin',
      socketPath: sock,
      homeDir: dir,
      clientFactory: () => ({
        status: async () => ({
          socketPath: sock,
          refreshRateHz: 120,
          accessibilityGranted: true,
          inputMonitoringGranted: true,
          rssMb: 48,
          screenWidth: 1512,
          screenHeight: 982,
          displayCount: 3,
          activeCursorCount: 0,
          cursors: [],
        }),
      }),
    });
    const verCheck = report.checks.find((c) => c.id === 'daemon-version');
    const scrCheck = report.checks.find((c) => c.id === 'perm-screen');
    expect(verCheck?.status).toBe('warn');
    expect(scrCheck?.status).toBe('warn');
    expect(scrCheck?.detail).toContain('outdated daemon');
  });
});
