import { describe, expect, it } from 'vitest';
import {
  KOFF_BUNDLE_ID,
  LOCAL_CERT_NAME,
  detectLocalCodesignIdentity,
  runPermissionsWizard,
  type ExecCommandFn,
  type PermissionsClientLike,
} from '../permissions.js';

function makeMockExec(calls: Array<{ cmd: string; args: string[] }>, stdoutMap: Record<string, string> = {}): ExecCommandFn {
  return (cmd, args) => {
    calls.push({ cmd, args });
    const key = `${cmd} ${args.join(' ')}`;
    return { status: 0, stdout: stdoutMap[key] ?? '', stderr: '' };
  };
}

describe('permissions wizard & local signing identity detection', () => {
  it('returns immediate ok on Windows without invoking OS commands', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const res = await runPermissionsWizard({
      platform: 'win32',
      execFn: makeMockExec(calls),
    });
    expect(res.ok).toBe(true);
    expect(res.alreadyGranted).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('short-circuits on macOS when Accessibility is already granted (OCR optional)', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    let promptCalls = 0;
    const client: PermissionsClientLike = {
      status: async () => ({
        socketPath: '/tmp/mock.sock',
        refreshRateHz: 120,
        accessibilityGranted: true,
        inputMonitoringGranted: false,
        screenRecordingGranted: false,
        rssMb: 20,
        screenWidth: 1440,
        screenHeight: 900,
        activeCursorCount: 0,
        cursors: [],
      }),
      shutdown: async () => ({}),
      requestPermissions: async () => {
        promptCalls += 1;
        return { accessibilityGranted: true, screenRecordingGranted: false };
      },
    };

    const res = await runPermissionsWizard({
      platform: 'darwin',
      socketPath: '/tmp/nonexistent-kp-perm-test.sock',
      client,
      execFn: makeMockExec(calls),
    });
    expect(res.ok).toBe(true);
    expect(res.alreadyGranted).toBe(true);
    expect(promptCalls).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('resets stale Accessibility TCC, triggers native prompt, opens System Settings, and resolves once toggled', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    let statusChecks = 0;
    const client: PermissionsClientLike = {
      status: async () => {
        statusChecks += 1;
        return {
          socketPath: '/tmp/mock.sock',
          refreshRateHz: 120,
          accessibilityGranted: statusChecks >= 3,
          inputMonitoringGranted: false,
          screenRecordingGranted: false,
          rssMb: 20,
          screenWidth: 1440,
          screenHeight: 900,
          activeCursorCount: 0,
          cursors: [],
        };
      },
      shutdown: async () => ({}),
      requestPermissions: async () => ({
        accessibilityGranted: false,
        screenRecordingGranted: false,
        promptedAccessibility: true,
        promptedScreenRecording: false,
        bundleIdentifier: KOFF_BUNDLE_ID,
      }),
    };

    const res = await runPermissionsWizard({
      platform: 'darwin',
      socketPath: '/tmp/nonexistent-kp-perm-test.sock',
      env: {},
      client,
      execFn: makeMockExec(calls),
      pollIntervalMs: 5,
      timeoutSec: 2,
    });
    expect(res.ok).toBe(true);
    expect(res.alreadyGranted).toBe(false);
    expect(res.openedSettingsPane).toBe('Privacy_Accessibility');
    expect(calls.some((c) => c.cmd === 'tccutil' && c.args.includes(KOFF_BUNDLE_ID))).toBe(true);
    expect(calls.some((c) => c.cmd === 'open' && c.args[0]?.includes('Privacy_Accessibility'))).toBe(true);
  });

  it('returns pending cleanly in --no-wait mode', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const client: PermissionsClientLike = {
      status: async () => ({
        socketPath: '/tmp/mock.sock',
        refreshRateHz: 120,
        accessibilityGranted: false,
        inputMonitoringGranted: false,
        screenRecordingGranted: false,
        rssMb: 20,
        screenWidth: 1440,
        screenHeight: 900,
        activeCursorCount: 0,
        cursors: [],
      }),
      shutdown: async () => ({}),
      requestPermissions: async () => ({
        accessibilityGranted: false,
        screenRecordingGranted: false,
        promptedAccessibility: true,
        bundleIdentifier: KOFF_BUNDLE_ID,
      }),
    };

    const res = await runPermissionsWizard({
      platform: 'darwin',
      socketPath: '/tmp/nonexistent-kp-perm-test.sock',
      env: {},
      noWait: true,
      client,
      execFn: makeMockExec(calls),
    });
    expect(res.ok).toBe(false);
    expect(res.pending).toBe(true);
    expect(res.openedSettingsPane).toBe('Privacy_Accessibility');
  });

  it('prioritizes KoffPointer Local Signing over Developer ID and Apple Development', () => {
    const sample = [
      '  1) AAAA "Apple Development: Dev (XYZ)"',
      '  2) BBBB "Developer ID Application: Org (ABC)"',
      `  3) CCCC "${LOCAL_CERT_NAME}"`,
    ].join('\n');
    const execFn = makeMockExec([], { 'security find-identity -v -p codesigning': sample });
    expect(detectLocalCodesignIdentity({}, execFn)).toBe(LOCAL_CERT_NAME);

    const noLocal = sample.split('\n').slice(0, 2).join('\n');
    const execFn2 = makeMockExec([], { 'security find-identity -v -p codesigning': noLocal });
    expect(detectLocalCodesignIdentity({}, execFn2)).toBe('Developer ID Application: Org (ABC)');
  });
});
