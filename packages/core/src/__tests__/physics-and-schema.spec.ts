import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AxWakeModeSchema,
  BatchActionSchema,
  computeBatchTimeoutMs,
  computeFittsDurationMs,
  CursorSkinSchema,
  generateHumanPath,
  minimumJerk,
  OcrModeSchema,
  parseOcrRegion,
  resolveSkinPreset,
  SKIN_PRESETS,
  StudioBatchRequestSchema,
  StudioClickRequestSchema,
  StudioMoveRequestSchema,
  StudioSkinRequestSchema,
} from '../index.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('koff-pointer physics, skin presets & v0.4 schemas', () => {
  it('validates all 8 curated skin presets including emerald and obsidian', () => {
    const keys = Object.keys(SKIN_PRESETS) as Array<keyof typeof SKIN_PRESETS>;
    expect(keys.length).toBe(8);
    expect(keys).toContain('emerald');
    expect(keys).toContain('obsidian');
    for (const key of keys) {
      const parsed = CursorSkinSchema.parse(SKIN_PRESETS[key].skin);
      expect(parsed.size).toBeGreaterThanOrEqual(16);
      expect(parsed.size).toBeLessThanOrEqual(48);
      expect(parsed.trailLength).toBeGreaterThanOrEqual(0);
      expect(parsed.primaryColor).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  it('resolveSkinPreset defaults to amethyst, returns exact match, and rejects unknown names', () => {
    expect(resolveSkinPreset(undefined)).toBe(SKIN_PRESETS.amethyst);
    expect(resolveSkinPreset('emerald')).toBe(SKIN_PRESETS.emerald);
    expect(() => resolveSkinPreset('bogus-preset')).toThrow(/emerald/);
    expect(() => resolveSkinPreset('bogus-preset')).toThrow(/obsidian/);
  });

  it('validates expanded discriminatedUnion BatchActionSchema rules', () => {
    expect(BatchActionSchema.parse({ action: 'hover', ref: '@e1' }).action).toBe('hover');
    expect(BatchActionSchema.parse({ action: 'double_click', x: 10, y: 20 }).action).toBe('double_click');
    expect(BatchActionSchema.parse({ action: 'right_click', ref: '@e2' }).action).toBe('right_click');
    expect(BatchActionSchema.parse({ action: 'scroll', dy: -240, steps: 6 }).action).toBe('scroll');
    expect(
      BatchActionSchema.parse({ action: 'drag', fromX: 10, fromY: 10, toX: 200, toY: 200, steps: 12 }).action,
    ).toBe('drag');
    expect(
      BatchActionSchema.parse({ action: 'wait_for', query: '검색', state: 'present', timeoutMs: 2000 }).action,
    ).toBe('wait_for');
    expect(
      BatchActionSchema.parse({ action: 'wait_for', query: '검색', state: 'present', maxDepth: 18 }),
    ).toMatchObject({ action: 'wait_for', maxDepth: 18 });

    // Reject missing target or invalid partial coords
    expect(() => BatchActionSchema.parse({ action: 'click' })).toThrow();
    expect(() => BatchActionSchema.parse({ action: 'scroll', dx: 0, dy: 0 })).toThrow();
    expect(() => BatchActionSchema.parse({ action: 'scroll', dy: -100, x: 50 })).toThrow();
    expect(() => BatchActionSchema.parse({ action: 'drag', fromX: 10, fromY: 10 })).toThrow();
    expect(() => BatchActionSchema.parse({ action: 'wait_for', query: '검색', maxDepth: 30 })).toThrow();
    expect(() => BatchActionSchema.parse({ action: 'invalid' })).toThrow();
  });

  it('validates Studio HTTP request schemas for skin, move, click, and batch', () => {
    expect(
      StudioSkinRequestSchema.parse({ sessionId: 's1', skin: SKIN_PRESETS.emerald.skin }).sessionId,
    ).toBe('s1');
    expect(() =>
      StudioSkinRequestSchema.parse({ skin: { ...SKIN_PRESETS.emerald.skin, primaryColor: 'red', size: 99 } }),
    ).toThrow();

    expect(StudioMoveRequestSchema.parse({ x: 100, y: 200 })).toMatchObject({ x: 100, y: 200 });
    expect(() => StudioMoveRequestSchema.parse({ x: 'abc', y: 200 })).toThrow();

    expect(StudioClickRequestSchema.parse({ ref: '@e1' }).ref).toBe('@e1');
    expect(StudioClickRequestSchema.parse({ x: 10, y: 20 }).x).toBe(10);
    expect(() => StudioClickRequestSchema.parse({})).toThrow();

    expect(
      StudioBatchRequestSchema.parse({ actions: [{ action: 'wait', ms: 50 }] }).actions.length,
    ).toBe(1);
    expect(() => StudioBatchRequestSchema.parse({ actions: [] })).toThrow();
    expect(() =>
      StudioBatchRequestSchema.parse({ actions: [{ action: 'scroll', dx: 0, dy: 0 }] }),
    ).toThrow();
    expect(() =>
      StudioBatchRequestSchema.parse({ actions: [{ action: 'wait_for', maxDepth: 30 }] }),
    ).toThrow();
    expect(() =>
      StudioBatchRequestSchema.parse({
        actions: [{ action: 'wait', ms: 10 }],
        afterSnapshot: { mode: 'auto' },
      }),
    ).toThrow(/afterSnapshot requires appName/i);
    expect(
      StudioBatchRequestSchema.parse({
        appName: 'TextEdit',
        actions: [{ action: 'wait', ms: 10 }],
        afterSnapshot: { mode: 'auto' },
      }).afterSnapshot?.mode,
    ).toBe('auto');

    const baseTimeout = computeBatchTimeoutMs({
      actions: [{ action: 'wait', ms: 100 }, { action: 'wait', ms: 100 }, { action: 'wait', ms: 100 }],
    });
    const afterTimeout = computeBatchTimeoutMs({
      actions: [{ action: 'wait', ms: 100 }, { action: 'wait', ms: 100 }, { action: 'wait', ms: 100 }],
      afterSnapshot: { mode: 'auto' },
    });
    const ocrAfterTimeout = computeBatchTimeoutMs({
      actions: [{ action: 'wait', ms: 100 }, { action: 'wait', ms: 100 }, { action: 'wait', ms: 100 }],
      afterSnapshot: { mode: 'auto', ocrFallback: true },
    });
    expect(afterTimeout - baseTimeout).toBe(3000);
    expect(ocrAfterTimeout - baseTimeout).toBe(4000);
  });

  it('validates OcrModeSchema, AxWakeModeSchema, and parseOcrRegion', () => {
    expect(OcrModeSchema.parse('off')).toBe('off');
    expect(OcrModeSchema.parse('auto')).toBe('auto');
    expect(OcrModeSchema.parse('force')).toBe('force');
    expect(() => OcrModeSchema.parse('always')).toThrow();

    expect(AxWakeModeSchema.parse('auto')).toBe('auto');
    expect(AxWakeModeSchema.parse('force')).toBe('force');
    expect(AxWakeModeSchema.parse('off')).toBe('off');

    expect(parseOcrRegion('100, 200, 400, 300')).toEqual({
      x: 100,
      y: 200,
      width: 400,
      height: 300,
    });
    expect(parseOcrRegion('-1920, -45, 800, 600')).toEqual({
      x: -1920,
      y: -45,
      width: 800,
      height: 600,
    });
    expect(parseOcrRegion({ x: 10, y: 20, width: 30, height: 40 })).toEqual({
      x: 10,
      y: 20,
      width: 30,
      height: 40,
    });
    expect(() => parseOcrRegion('100,200,0,300')).toThrow();
    expect(() => parseOcrRegion('100,200,-10,300')).toThrow();
    expect(() => parseOcrRegion('100,200,300')).toThrow();
    expect(() => parseOcrRegion('100,abc,300,400')).toThrow();
  });

  it('keeps all package, CLI, MCP, and native daemon versions aligned to root package.json', () => {
    const pkgPaths = [
      'package.json',
      'packages/core/package.json',
      'packages/cli/package.json',
      'packages/mcp/package.json',
      'apps/studio/package.json',
    ];
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as {
      version: string;
    };
    const rootVersion = rootPkg.version;
    expect(rootVersion).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);

    for (const rel of pkgPaths) {
      const parsed = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8')) as {
        version: string;
      };
      expect(parsed.version, rel).toBe(rootVersion);
    }

    const mcpServer = fs.readFileSync(path.join(ROOT_DIR, 'packages/mcp/src/server.ts'), 'utf8');
    expect(mcpServer).toContain(`version: '${rootVersion}'`);

    const cli = fs.readFileSync(path.join(ROOT_DIR, 'packages/cli/src/cli.ts'), 'utf8');
    expect(cli).toContain(`koff-pointer v${rootVersion}`);

    const doctor = fs.readFileSync(path.join(ROOT_DIR, 'packages/cli/src/doctor.ts'), 'utf8');
    expect(doctor).toContain(`EXPECTED_VERSION = '${rootVersion}'`);

    const macRouter = fs.readFileSync(
      path.join(ROOT_DIR, 'native/mac-core/Sources/KoffPointerCore/RpcRouter.swift'),
      'utf8',
    );
    expect(macRouter).toContain(`KOFF_POINTER_DAEMON_VERSION = "${rootVersion}"`);

    const winRouter = fs.readFileSync(
      path.join(ROOT_DIR, 'native/win-core/KoffPointerWinCore/RpcRouter.cs'),
      'utf8',
    );
    expect(winRouter).toContain(`DaemonVersion = "${rootVersion}"`);

    const mcpTools = fs.readFileSync(path.join(ROOT_DIR, 'packages/mcp/src/tools.ts'), 'utf8');
    expect(mcpTools).toContain(`Return 120Hz daemon status (v${rootVersion})`);

    const agentsMd = fs.readFileSync(path.join(ROOT_DIR, 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain(`\`koff-pointer\` (\`v${rootVersion}\`)`);

    const skillMd = fs.readFileSync(path.join(ROOT_DIR, 'skills/koff-pointer/SKILL.md'), 'utf8');
    expect(skillMd).toContain(`# koff-pointer (v${rootVersion})`);
    expect(skillMd).toContain(`Daemon version (\`${rootVersion}\`)`);

    const llmsTxt = fs.readFileSync(path.join(ROOT_DIR, 'llms.txt'), 'utf8');
    expect(llmsTxt).toContain(`Daemon version (\`${rootVersion}\`)`);
  });

  it('minimum-jerk obeys boundary conditions and monotonicity', () => {
    expect(minimumJerk(0)).toBe(0);
    expect(minimumJerk(1)).toBe(1);
    expect(minimumJerk(0.5)).toBeCloseTo(0.5, 5);
    expect(minimumJerk(0.25)).toBeLessThan(minimumJerk(0.75));
  });

  it('Fitts law duration increases with distance and shrinks for larger targets', () => {
    const shortD = computeFittsDurationMs(120, 40, 'human');
    const longD = computeFittsDurationMs(900, 40, 'human');
    const smallTarget = computeFittsDurationMs(400, 20, 'human');
    const bigTarget = computeFittsDurationMs(400, 120, 'human');
    expect(longD).toBeGreaterThan(shortD);
    expect(smallTarget).toBeGreaterThan(bigTarget);
    expect(computeFittsDurationMs(500, 40, 'instant')).toBe(0);
  });

  it('generates a smooth curved human arc rather than a robotic straight line', () => {
    const start = { x: 100, y: 200 };
    const end = { x: 700, y: 200 };
    const pathPts = generateHumanPath(start, end, {
      preset: 'human',
      targetWidth: 44,
      fps: 120,
      curveSign: 1,
      phaseRad: 0,
    });
    expect(pathPts.length).toBeGreaterThan(20);
    expect(pathPts[0]?.x).toBeCloseTo(start.x, 1);
    expect(pathPts[pathPts.length - 1]?.x).toBeCloseTo(end.x, 1);
    expect(pathPts[pathPts.length - 1]?.y).toBeCloseTo(end.y, 1);

    const maxLateralDeviation = Math.max(...pathPts.map((pt) => Math.abs(pt.y - 200)));
    expect(maxLateralDeviation).toBeGreaterThan(15);
  });
});
