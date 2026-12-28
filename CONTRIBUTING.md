# Contributing to `koff-pointer`

Thank you for contributing to `koff-pointer`! This guide covers local setup, architectural invariants, and our pull request checklist.

## Prerequisites

- macOS 14+ (Sonoma or newer) with Xcode Command Line Tools (Swift 5.9+ / SwiftPM), OR Windows 10/11 with **.NET 8+ SDK**
- Node.js 20+ and `pnpm` 10+
- Accessibility permission granted to your terminal app for live AX testing

## Local Setup

```bash
# Install dependencies across all workspaces
pnpm install

# Build zero-dependency Swift daemon
pnpm build:native

# Run Swift native unit tests
swift test --package-path native/mac-core

# Build TypeScript packages & Studio UI
pnpm build

# Typecheck all packages
pnpm typecheck

# Run unit tests
pnpm test
```

Running the full stack locally:

```bash
# Terminal 1
pnpm daemon

# Terminal 2 (http://127.0.0.1:4173)
pnpm studio

# Terminal 3
node packages/cli/dist/cli.js status
```

## Architecture Invariants

Please preserve these invariants in every PR:

1. **Zero external native dependencies**: `native/mac-core` must compile solely against built-in macOS frameworks, and `native/win-core` must compile solely against built-in `.NET 8` Windows frameworks (zero NuGet `<PackageReference>` entries).
2. **Browser-safe `@koff-pointer/core/browser` export**: Keep `packages/core/src/schema.ts`, `physics.ts`, and `optimizer.ts` strictly free of Node built-ins (`node:net`, `node:fs`, `node:crypto`, etc.) so Vite bundles `apps/studio` cleanly with zero warnings.
3. **Physical mouse untouched by default**: Default actions use `AXUIElementPerformAction(kAXPressAction)` and overlay rendering. Any `CGEvent` fallback must save and restore the user's physical cursor position and respect `HumanTakeoverMonitor`.
4. **Zero-warning native and web builds**: `bash native/mac-core/build.sh`, `pnpm typecheck`, and `pnpm build` should complete with zero errors and zero warnings.
5. **Security boundary**: Never weaken `/tmp/koff-pointer.sock` (`lstat` checks, serialized `umask 0077` + `chmod 0600`), `UnixSocketServer` framing/timeout/symlink protections, `SafetyGuard` deny-list/redaction defaults, loopback-only `apps/studio/server.mjs` binding, or strict CORS checks (`Access-Control-Allow-Origin: *` is forbidden).

## Code Style & Testing

- **TypeScript**: Strict mode enabled; prefer explicit Zod schemas for new RPC inputs. Add Vitest tests under `packages/core/src/__tests__/` and `packages/cli/src/__tests__/` for optimizer, schema, kinematics, doctor, or cache changes.
- **Swift**: Protect shared state accessed across IPC and main display queues with `NSLock`, and keep shutdown signal handling async-signal-safe via `DispatchSourceSignal`. Keep the 120Hz timer idle-stopping invariant intact so background CPU stays near 0%. Add XCTests under `native/mac-core/Tests/KoffPointerCoreTests/`.
- **Studio UI**: Maintain crisp `0px` structural corners, `>= 13px` readable body text, `tabular-nums` for dynamic readouts, explicit CSS transition properties, and `prefers-reduced-motion` support. Verify both desktop (`1280×800`) and mobile (`390×844`) viewports visually when editing `apps/studio`.

## Pull Request Checklist

- [ ] `pnpm build:native` compiles cleanly on macOS with zero warnings
- [ ] `swift test --package-path native/mac-core` passes
- [ ] `pnpm build && pnpm typecheck && pnpm test` passes
- [ ] New CLI / MCP / RPC flags are documented in `README.md` or `docs/MCP.md`
- [ ] UI changes include desktop & mobile verification notes or screenshots
- [ ] No socket files, binaries (`native/mac-core/bin/`), or secrets are committed

## Community Standards

Participation is governed by our [Code of Conduct](./CODE_OF_CONDUCT.md).
