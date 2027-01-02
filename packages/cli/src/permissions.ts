import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KoffPointerClient,
  probeSocketState,
  resolveDefaultSocketPath,
  type DaemonStatus,
  type PermissionRequestResult,
} from '@koff-pointer/core';

export const KOFF_BUNDLE_ID = 'com.koff-pointer.daemon';
export const LOCAL_CERT_NAME = 'KoffPointer Local Signing';

const CODESIGN_IDENTITY_PRIORITY = [
  LOCAL_CERT_NAME,
  'Developer ID Application',
  'Apple Development',
];

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type ExecCommandFn = (cmd: string, args: string[]) => CommandResult;

function defaultExec(cmd: string, args: string[]): CommandResult {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    stdio: 'pipe',
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? res.error?.message ?? '',
  };
}

export function resolveProjectRoot(override?: string): string {
  if (override) return path.resolve(override);
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../..');
}

export function resolveMacAppBundlePath(installRoot: string): string {
  return path.join(installRoot, 'native', 'mac-core', 'bin', 'KoffPointer.app');
}

export function detectLocalCodesignIdentity(
  env: NodeJS.ProcessEnv = process.env,
  execFn: ExecCommandFn = defaultExec,
): string | null {
  const override = env.KOFF_POINTER_CODESIGN_IDENTITY?.trim();
  if (override) return override;

  const res = execFn('security', ['find-identity', '-v', '-p', 'codesigning']);
  if (res.status !== 0 || !res.stdout) return null;

  const lines = res.stdout.split('\n');
  for (const needle of CODESIGN_IDENTITY_PRIORITY) {
    for (const line of lines) {
      if (!line.includes(needle)) continue;
      const match = line.match(/"([^"]+)"/);
      if (match?.[1]) return match[1];
    }
  }
  return null;
}

export function resignMacAppBundleIfIdentityPresent(
  installRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  execFn: ExecCommandFn = defaultExec,
): { signed: boolean; identity?: string; appPath?: string } {
  const appPath = resolveMacAppBundlePath(installRoot);
  if (!fs.existsSync(appPath)) return { signed: false };

  const identity = detectLocalCodesignIdentity(env, execFn);
  if (!identity) return { signed: false, appPath };

  const res = execFn('codesign', [
    '--force',
    '--deep',
    '--sign',
    identity,
    '--identifier',
    KOFF_BUNDLE_ID,
    appPath,
  ]);
  if (res.status !== 0) {
    return { signed: false, identity, appPath };
  }
  return { signed: true, identity, appPath };
}

export interface SetupCertResult {
  created: boolean;
  identity: string;
  keychain: string;
  resigned: boolean;
}

/**
 * Create a persistent local self-signed code-signing identity (`KoffPointer Local Signing`)
 * in the user's login keychain so macOS TCC Accessibility grants survive rebuilds and updates.
 */
export function setupLocalCodesignCertificate(
  projectRoot: string,
  options: {
    homeDir?: string;
    execFn?: ExecCommandFn;
  } = {},
): SetupCertResult {
  const execFn = options.execFn ?? defaultExec;
  const homeDir = options.homeDir ?? os.homedir();
  const keychain = path.join(homeDir, 'Library', 'Keychains', 'login.keychain-db');

  const existing = detectLocalCodesignIdentity({}, execFn);
  if (existing === LOCAL_CERT_NAME) {
    const resigned = resignMacAppBundleIfIdentityPresent(
      projectRoot,
      { KOFF_POINTER_CODESIGN_IDENTITY: LOCAL_CERT_NAME },
      execFn,
    );
    return { created: false, identity: LOCAL_CERT_NAME, keychain, resigned: resigned.signed };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koff-cert-'));
  fs.chmodSync(tmpDir, 0o700);
  try {
    const cfgPath = path.join(tmpDir, 'openssl.cnf');
    const keyPath = path.join(tmpDir, 'key.pem');
    const certPath = path.join(tmpDir, 'cert.pem');
    const p12Path = path.join(tmpDir, 'cert.p12');
    const pass = crypto.randomBytes(16).toString('hex');

    const opensslCfg = [
      '[req]',
      'distinguished_name = req_dn',
      'x509_extensions = v3_codesign',
      'prompt = no',
      '',
      '[req_dn]',
      `CN = ${LOCAL_CERT_NAME}`,
      '',
      '[v3_codesign]',
      'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = critical, codeSigning',
      'basicConstraints = critical, CA:false',
      '',
    ].join('\n');
    fs.writeFileSync(cfgPath, opensslCfg, { mode: 0o600 });

    const reqRes = execFn('/usr/bin/openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '3650',
      '-nodes',
      '-config',
      cfgPath,
    ]);
    if (reqRes.status !== 0) {
      throw new Error(`Failed to generate local signing certificate: ${(reqRes.stderr || reqRes.stdout).trim()}`);
    }

    const p12Res = execFn('/usr/bin/openssl', [
      'pkcs12',
      '-export',
      '-out',
      p12Path,
      '-inkey',
      keyPath,
      '-in',
      certPath,
      '-passout',
      `pass:${pass}`,
      '-name',
      LOCAL_CERT_NAME,
    ]);
    if (p12Res.status !== 0) {
      throw new Error(`Failed to export PKCS#12 identity: ${(p12Res.stderr || p12Res.stdout).trim()}`);
    }

    const importRes = execFn('security', [
      'import',
      p12Path,
      '-k',
      keychain,
      '-P',
      pass,
      '-T',
      '/usr/bin/codesign',
    ]);
    if (importRes.status !== 0) {
      throw new Error(`Failed to import signing identity into login keychain: ${(importRes.stderr || importRes.stdout).trim()}`);
    }

    const trustRes = execFn('security', [
      'add-trusted-cert',
      '-d',
      '-r',
      'trustRoot',
      '-p',
      'codeSign',
      '-k',
      keychain,
      certPath,
    ]);
    if (trustRes.status !== 0) {
      throw new Error(
        `Failed to trust "${LOCAL_CERT_NAME}" for code signing (you can approve it in Keychain Access if prompted): ${(trustRes.stderr || trustRes.stdout).trim()}`,
      );
    }

    const resigned = resignMacAppBundleIfIdentityPresent(
      projectRoot,
      { KOFF_POINTER_CODESIGN_IDENTITY: LOCAL_CERT_NAME },
      execFn,
    );
    return { created: true, identity: LOCAL_CERT_NAME, keychain, resigned: resigned.signed };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export interface PermissionsClientLike {
  status(): Promise<DaemonStatus>;
  shutdown(): Promise<unknown>;
  requestPermissions(params?: {
    promptAccessibility?: boolean;
    promptScreenRecording?: boolean;
  }): Promise<PermissionRequestResult>;
}

export interface RunPermissionsOptions {
  ocr?: boolean;
  reset?: boolean;
  persist?: boolean;
  noOpen?: boolean;
  noWait?: boolean;
  timeoutSec?: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  socketPath?: string;
  projectRoot?: string;
  homeDir?: string;
  client?: PermissionsClientLike;
  execFn?: ExecCommandFn;
  pollIntervalMs?: number;
  onProgress?: (msg: string) => void;
}

export interface RunPermissionsResult {
  ok: boolean;
  platform: NodeJS.Platform;
  alreadyGranted: boolean;
  pending?: boolean;
  timedOut?: boolean;
  accessibilityGranted: boolean;
  screenRecordingGranted: boolean;
  prompted?: boolean;
  openedSettingsPane?: string;
  bundleIdentifier?: string;
  bundlePath?: string;
  cert?: SetupCertResult;
}

async function waitForDaemonStop(socketPath: string, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const probe = await probeSocketState(socketPath, 120);
    if (probe.state === 'offline') return;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

export async function runPermissionsWizard(
  options: RunPermissionsOptions = {},
): Promise<RunPermissionsResult> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execFn = options.execFn ?? defaultExec;
  const projectRoot = resolveProjectRoot(options.projectRoot);
  const socketPath = options.socketPath ?? resolveDefaultSocketPath({ platform, env });

  if (platform === 'win32') {
    return {
      ok: true,
      platform: 'win32',
      alreadyGranted: true,
      accessibilityGranted: true,
      screenRecordingGranted: true,
    };
  }

  const client = options.client ?? new KoffPointerClient({ socketPath });
  let certResult: SetupCertResult | undefined;

  if (options.persist) {
    options.onProgress?.(`Setting up persistent local signing identity ("${LOCAL_CERT_NAME}")...`);
    certResult = setupLocalCodesignCertificate(projectRoot, {
      homeDir: options.homeDir,
      execFn,
    });
    await client.shutdown().catch(() => {});
    await waitForDaemonStop(socketPath);
  }

  let initial = await client.status();
  const needsAx = !initial.accessibilityGranted || Boolean(options.reset);
  const needsOcr = Boolean(options.ocr) && !initial.screenRecordingGranted;

  if (!needsAx && !needsOcr) {
    return {
      ok: true,
      platform,
      alreadyGranted: true,
      accessibilityGranted: initial.accessibilityGranted,
      screenRecordingGranted: Boolean(initial.screenRecordingGranted),
      ...(certResult ? { cert: certResult } : {}),
    };
  }

  // Clear stale ad-hoc cdhash ghost entries before re-registering KoffPointer
  if (needsAx) {
    options.onProgress?.('Clearing any stale Accessibility entry for KoffPointer...');
    await client.shutdown().catch(() => {});
    await waitForDaemonStop(socketPath);
    execFn('tccutil', ['reset', 'Accessibility', KOFF_BUNDLE_ID]);
  }

  const promptRes = await client.requestPermissions({
    promptAccessibility: needsAx,
    promptScreenRecording: Boolean(options.ocr) && !initial.screenRecordingGranted,
  });

  const suppressOpen = options.noOpen || env.KOFF_POINTER_NO_TCC_PROMPT === '1';
  let openedSettingsPane: string | undefined;
  if (!suppressOpen) {
    const pane = !promptRes.accessibilityGranted
      ? 'Privacy_Accessibility'
      : options.ocr && !promptRes.screenRecordingGranted
        ? 'Privacy_ScreenCapture'
        : undefined;
    if (pane) {
      execFn('open', [`x-apple.systempreferences:com.apple.preference.security?${pane}`]);
      openedSettingsPane = pane;
    }
  }

  if (options.noWait) {
    return {
      ok: false,
      platform,
      alreadyGranted: false,
      pending: true,
      accessibilityGranted: promptRes.accessibilityGranted,
      screenRecordingGranted: Boolean(promptRes.screenRecordingGranted),
      prompted: Boolean(promptRes.promptedAccessibility || promptRes.promptedScreenRecording),
      openedSettingsPane,
      bundleIdentifier: promptRes.bundleIdentifier,
      bundlePath: promptRes.bundlePath,
      ...(certResult ? { cert: certResult } : {}),
    };
  }

  const timeoutMs = (options.timeoutSec ?? 90) * 1000;
  const pollIntervalMs = options.pollIntervalMs ?? 800;
  const deadline = Date.now() + timeoutMs;

  options.onProgress?.('Waiting for you to toggle KoffPointer ON in System Settings...');
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    initial = await client.status().catch(() => initial);
    const axDone = initial.accessibilityGranted;
    const ocrDone = !options.ocr || Boolean(initial.screenRecordingGranted);
    if (axDone && ocrDone) {
      return {
        ok: true,
        platform,
        alreadyGranted: false,
        accessibilityGranted: true,
        screenRecordingGranted: Boolean(initial.screenRecordingGranted),
        prompted: Boolean(promptRes.promptedAccessibility || promptRes.promptedScreenRecording),
        openedSettingsPane,
        bundleIdentifier: promptRes.bundleIdentifier,
        bundlePath: promptRes.bundlePath,
        ...(certResult ? { cert: certResult } : {}),
      };
    }
  }

  return {
    ok: false,
    platform,
    alreadyGranted: false,
    timedOut: true,
    accessibilityGranted: initial.accessibilityGranted,
    screenRecordingGranted: Boolean(initial.screenRecordingGranted),
    prompted: Boolean(promptRes.promptedAccessibility || promptRes.promptedScreenRecording),
    openedSettingsPane,
    bundleIdentifier: promptRes.bundleIdentifier,
    bundlePath: promptRes.bundlePath,
    ...(certResult ? { cert: certResult } : {}),
  };
}
