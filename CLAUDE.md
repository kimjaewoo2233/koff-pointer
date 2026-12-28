# CLAUDE.md — `koff-pointer` Guide for Claude Code

Read [AGENTS.md](./AGENTS.md) for the complete cross-platform architecture, domain map, and token-frugal desktop operating rules.

## Quick Setup & Registration for Claude Code

```bash
# Install deps, compile native daemon (Swift on macOS / .NET 8 on Windows), build TS packages
pnpm install --frozen-lockfile && pnpm build:native && pnpm build

# Register MCP server + SKILL.md into Claude Code (and any other detected agents)
node packages/cli/dist/cli.js setup --apply --targets claude-code

# Verify daemon, IPC security, and permissions
node packages/cli/dist/cli.js doctor
```

Alternative manual registration using the Claude Code CLI:
```bash
claude mcp add -s user koff-pointer -- node /absolute/path/to/koff-pointer/packages/mcp/dist/server.js
```

## Key Files
- `skills/koff-pointer/SKILL.md` — Agent skill installed to `~/.claude/skills/koff-pointer/SKILL.md`
- `docs/MCP.md` — Compact DSL grammar, 6 MCP tools, multi-session locking recipes
- `docs/BENCHMARK.md` — Live 3-app benchmark vs. `agent-desktop v1.4.1` (`-95.1%` observation tokens)
- `SPEC.md` — Architecture invariants & roadmap (`v0.1` ~ `v0.5+`)
- `SECURITY.md` — Local Unix socket / Windows Named Pipe ACLs, `SafetyGuard`, audit logging

## Build & Test Commands
- macOS: `pnpm build:native && swift test --package-path native/mac-core && pnpm build && pnpm typecheck && pnpm test`
- Windows: `pnpm build:native && dotnet run --project native/win-core/KoffPointerWinTests -c Release && pnpm build && pnpm typecheck && pnpm test`
- Graceful daemon stop: `node packages/cli/dist/cli.js daemon stop`

## Invariants
- Zero external dependencies in `native/mac-core` (Swift) and `native/win-core` (`.NET 8`).
- Browser-safe `@koff-pointer/core/browser` export (`schema.ts`, `physics.ts`, `optimizer.ts` must stay free of Node built-ins).
- Never bypass `SafetyGuard`, weaken socket/pipe ACLs, or bind Studio to non-loopback hosts.
