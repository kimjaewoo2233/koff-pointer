import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveDefaultSocket() {
  const override = process.env.KOFF_POINTER_SOCKET?.trim();
  if (override) return override;
  if (process.platform === 'win32') {
    const rawUser = process.env.USERNAME || process.env.USER || os.userInfo().username || 'user';
    const safeUser = rawUser.replace(/[^A-Za-z0-9_.-]/g, '_') || 'user';
    return `\\\\.\\pipe\\koff-pointer-${safeUser}`;
  }
  return '/tmp/koff-pointer.sock';
}

function canConnectSocket(socketPath, timeoutMs = 150) {
  return new Promise((resolve) => {
    const sock = net.createConnection(socketPath);
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

async function stopRunningDaemonBestEffort(socketPath) {
  await new Promise((resolve) => {
    const sock = net.createConnection(socketPath);
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve();
    };
    const timer = setTimeout(finish, 800);
    sock.once('connect', () => {
      sock.write('{"id":"build-stop","cmd":"shutdown"}\n');
      setTimeout(finish, 80);
    });
    sock.once('error', finish);
  });

  // Poll until the daemon socket/pipe stops accepting connections (avoids Windows .exe lock races).
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (!(await canConnectSocket(socketPath, 150))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function run(command, args) {
  const res = spawnSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const activeSocket = resolveDefaultSocket();
await stopRunningDaemonBestEffort(activeSocket);

if (process.platform === 'darwin') {
  run('bash', [path.join('native', 'mac-core', 'build.sh')]);
} else if (process.platform === 'win32') {
  const projectPath = path.join(
    'native',
    'win-core',
    'KoffPointerWinDaemon',
    'KoffPointerWinDaemon.csproj',
  );
  const outDir = path.join('native', 'win-core', 'bin');
  run('dotnet', ['publish', projectPath, '-c', 'Release', '-o', outDir, '--nologo']);
  const exePath = path.join(rootDir, outDir, 'koff-pointer-daemon.exe');
  if (!fs.existsSync(exePath)) {
    process.stderr.write(`Expected Windows daemon binary not found: ${exePath}\n`);
    process.exit(1);
  }
  process.stdout.write(`Built ${exePath}\n`);
} else {
  process.stderr.write(
    `Unsupported platform "${process.platform}". Native daemon currently supports macOS (darwin) and Windows (win32).\n`,
  );
  process.exit(1);
}

await stopRunningDaemonBestEffort(activeSocket);
