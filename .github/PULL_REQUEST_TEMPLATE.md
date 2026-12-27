## Summary
Briefly describe what changed and why.

## Area
- [ ] `native/mac-core` (Swift daemon)
- [ ] `packages/core` (schemas, physics, optimizer, client)
- [ ] `packages/cli`
- [ ] `packages/mcp`
- [ ] `apps/studio`
- [ ] Documentation

## Verification Checklist
- [ ] `pnpm build:native` succeeds with zero warnings
- [ ] `swift test --package-path native/mac-core` passes
- [ ] `pnpm build && pnpm typecheck && pnpm test` passes
- [ ] Documentation (`README.md`, `README.ko.md`, `docs/MCP.md`, `SPEC.md`, `SECURITY.md`, `skills/koff-pointer/SKILL.md`) updated if behavior changed
- [ ] Studio UI changes visually checked on desktop (`1280×800`) and mobile (`390×844`)
