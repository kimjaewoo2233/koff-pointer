# Security Policy

Because `koff-pointer` interacts with macOS Accessibility APIs, optional Screen Recording APIs, and displays system-level overlays, local access isolation, least-privilege defaults, and explicit user control are core design priorities.

## Security Model

1. **Hardened Local IPC (macOS Unix Socket `0600` & Windows Named Pipe SID ACL)**
   - **Windows**: `koff-pointer-daemon.exe` creates a Named Pipe (`\\.\pipe\koff-pointer-<username>`) with a `PipeSecurity` ACL granting `FullControl` exclusively to the current user's Windows SID (`WindowsIdentity.GetCurrent().User`), enforces single-instance ownership via a local mutex, and shares the same `1 MiB` frame cap, `30s`/`5s` timeouts, and `32`-client concurrency limit.
   - `koff-pointer-daemon` creates its `AF_UNIX` stream socket (default `/tmp/koff-pointer.sock`) inside a mutex-serialized `umask(0o077)` section, verifies ownership and `S_IFSOCK` type via `lstat`, enforces `chmod 0600`, and records `(st_dev, st_ino)` so failures and shutdowns only unlink the socket this process bound.
   - Startup refuses existing symlinks, regular files, directories, sockets owned by other users, or live daemons (`EADDRINUSE` via non-blocking `connect()` probe) without overwriting or unlinking them. Dead stale sockets owned by the current UID are safely cleaned and rebound.
   - Accepted client sockets enforce `FD_CLOEXEC`, `SO_NOSIGPIPE`, a `1 MiB` per-line NDJSON frame limit (`maxLineBytes`), read/write timeouts (`30s` / `5s`), and a bounded concurrent client limit (`32` active connections, non-blocking busy rejection).
   - Graceful shutdown is exposed exclusively over the `0600` local socket via the `shutdown` RPC (`koff-pointer daemon stop`), flushing queued audit entries before exit.
   - No remote TCP listener is opened by the native daemon.
   - The default path lives in the world-shared `/tmp`. On shared multi-user Macs, another account could pre-create that path and block the daemon socket. Set `KOFF_POINTER_SOCKET` to a path inside a private `0700` directory (e.g., `~/.koff-pointer/koff-pointer.sock`, keeping the full path under 104 bytes / max 103 UTF-8 bytes) for the daemon, CLI, MCP server, and Studio. See README → *Shared (multi-user) Macs*.

2. **Loopback-Only Studio Server with Strict Host, Origin, Body, and Zod Validation**
   - `apps/studio/server.mjs` validates `KOFF_POINTER_STUDIO_HOST` fail-fast (allowing only `127.0.0.1`, `localhost`, or `::1`; non-loopback values such as `0.0.0.0` throw on startup) and validates the HTTP `Origin` header on all `/api/*` and `OPTIONS` requests (allowing only loopback origins on the active port and dev port `4174`). Cross-origin requests from arbitrary browser tabs receive `403 Forbidden` with no `Access-Control-Allow-Origin` header.
   - Every `POST /api/*` request body is validated at runtime against shared `@koff-pointer/core` Zod schemas (`StudioSkinRequestSchema`, `StudioBatchRequestSchema`, etc.), returning `400 Bad Request` on malformed payloads before touching the daemon.
   - Every request (API and static) must carry a loopback `Host` header (`127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>`), blocking DNS-rebinding attacks that would otherwise read same-origin `GET /api/*` responses.
   - `POST /api/*` requests must use `Content-Type: application/json` (`415` otherwise), which blocks HTML form / `text/plain` CSRF and forces CORS preflight for cross-origin scripts. Request bodies are capped at `64 KB` (`413` otherwise).
   - Static asset serving enforces a `DIST_DIR + path.sep` prefix check, regular-file check (`isFile()`), and `X-Content-Type-Options: nosniff`.
   - Studio assumes a **single-user Mac**: the loopback TCP port is reachable by other local OS accounts, unlike the `0600` daemon socket. Do not run Studio on shared multi-user machines, and do not expose Studio or the daemon socket on untrusted networks without authentication and TLS termination.

3. **Non-Invasive Actions & Human-Takeover Guard**
   - Default click operations run semantically via `AXUIElementPerformAction(kAXPressAction)` or `kAXFocusedAttribute` rather than stealing physical cursor control.
   - `HumanTakeoverMonitor` resets its pointer baseline whenever the 120Hz timer wakes from idle (avoiding false positives), suppresses false triggers during synthetic input via a ref-counted guard, and yields `CGEvent` fallbacks (`yielded-to-human`) while the human is actively moving the pointer.
   - Users or operators can immediately halt all agent input and wait actions (`click`, `double_click`, `right_click`, `scroll`, `drag`, `typeText`, `pressKey`, and `wait_for`) with:
     ```bash
     node packages/cli/dist/cli.js session pause
     ```

4. **SafetyGuard, Secure Input Protection & Redacted Audit Log**
   - **Default deny list**: Password managers (`1Password`, `Keychain Access`, `Passwords`, `Bitwarden`, `LastPass`) are denied by default across snapshot, OCR, and input boundaries with dot-boundary bundle-ID matching. Extend via `KOFF_POINTER_DENY_APPS` (override defaults only explicitly with `KOFF_POINTER_DENY_OVERRIDE=1`).
   - **Secure field protection**: Elements with role or subrole `AXSecureTextField` have values redacted as `[REDACTED]`, and automated input is blocked whenever a field is secure or `IsSecureEventInputEnabled()` is active (opt in only explicitly with `KOFF_POINTER_ALLOW_SECURE_INPUT=1`).
   - **Redacted JSONL audit log**: Setting `KOFF_POINTER_AUDIT_LOG` writes `0600` JSONL logs on a serial queue using POSIX `realpath()` on the parent directory, `O_NOFOLLOW_ANY` on the leaf file, `fchmod 0600`, and `10 MB` `fstat` rotation. Typed text is always masked as `[REDACTED:<N> chars]`. Queued entries are flushed on `SIGINT`/`SIGTERM` before exit.
   - **CLI snapshot cache**: Stateful CLI `--format auto` / `--format diff` caching (`packages/cli/src/snapshot-cache.ts`) writes atomic `0600` temp files guarded by `O_NOFOLLOW`. Disable with `KOFF_POINTER_DISABLE_CACHE=1`.

5. **No Analytics Telemetry / Strictly On-Device Processing**
   - `koff-pointer` sends zero analytics, zero crash dumps, and zero screen or AX tree data to external servers. All token telemetry is computed strictly in memory on the local host.
   - Optional Vision OCR (`--ocr` / `ocrFallback: true`) uses Apple `ScreenCaptureKit` + `Vision` strictly in memory with zero disk writes and zero external uploads.
   - Note: `apps/studio/index.html` loads `Plus Jakarta Sans` and `JetBrains Mono` stylesheets from Google Fonts when online; offline usage falls back cleanly to system fonts.

6. **macOS Permissions Scope**
   - **Accessibility** (required): Query AX trees and perform press/focus/value actions.
   - **Input Monitoring** (recommended): Used solely to read passive pointer position deltas for Human-Takeover yield; no keystroke logging or event recording is performed.
   - **Screen Recording** (optional): Required only when invoking Vision OCR fallback (`--ocr` / `ocrFallback: true`) on Canvas/Metal apps. Gated by `CGPreflightScreenCaptureAccess()` and never writes frames to disk.

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.5.x` | Yes |
| `0.4.x` | Security fixes only |
| `<= 0.3.x` | Upgrade to `0.5.x` |

## Reporting a Vulnerability

Please **do not** disclose security vulnerabilities in public GitHub issues.

Report issues privately through GitHub **Security Advisories** (Repository → Security → *Report a vulnerability*) with:

- Affected version and macOS version
- Minimal reproduction steps or proof of concept
- Impact assessment (e.g., local privilege boundary, unintended click/key execution, path traversal)

We aim to acknowledge reports within **72 hours** and share a remediation plan or patch timeline promptly after reproduction.
