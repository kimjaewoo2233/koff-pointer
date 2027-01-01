import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  BatchActionSchema,
  compressSnapshot,
  createAnchorFromElement,
  executeSelfHealingBatch,
  isHaltReason,
  resolveSemanticAnchor,
  SnapshotOptimizer,
  type AxElement,
  type KoffPointerClient,
} from '../index.js';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('semantic anchors, scroll_into_view schema & self-healing batch', () => {
  it('allows scroll_into_view with ref/anchor and still rejects dx=0,dy=0 with no target', () => {
    expect(BatchActionSchema.parse({ action: 'scroll', ref: '@e5', dx: 0, dy: 0 }).action).toBe('scroll');
    expect(
      BatchActionSchema.parse({ action: 'scroll', anchor: { query: 'Footer' }, dx: 0, dy: 0 }).action,
    ).toBe('scroll');
    expect(
      BatchActionSchema.parse({ action: 'click', anchor: { query: 'Save', role: 'button' } }).action,
    ).toBe('click');
    expect(() => BatchActionSchema.parse({ action: 'scroll', dx: 0, dy: 0 })).toThrow();
    expect(() => BatchActionSchema.parse({ action: 'click' })).toThrow();
  });

  it('keeps browser-safe core modules free of node:* imports', () => {
    for (const file of ['schema.ts', 'physics.ts', 'optimizer.ts', 'browser.ts']) {
      const text = fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
      expect(text, `${file} must not import node:`).not.toMatch(/from\s+['"]node:/);
    }
    const browserEntry = fs.readFileSync(path.join(SRC_DIR, 'browser.ts'), 'utf8');
    expect(browserEntry).not.toContain('healing');
  });

  it('createAnchorFromElement excludes securetextfield and ocr_text', () => {
    expect(
      createAnchorFromElement({ ref: '@e1', role: 'securetextfield', name: 'Password', value: '[REDACTED]', enabled: true }),
    ).toBeNull();
    expect(
      createAnchorFromElement({ ref: '@v1', role: 'ocr_text', name: 'Modeling', value: '', enabled: true }),
    ).toBeNull();
    const anchor = createAnchorFromElement({
      ref: '@e2',
      role: 'button',
      name: 'Save Changes',
      value: '',
      enabled: true,
      bounds: { x: 10, y: 20, width: 100, height: 32 },
    });
    expect(anchor).toMatchObject({ query: 'Save Changes', role: 'button', minScore: 6, minMargin: 1.5 });
  });

  it('resolveSemanticAnchor enforces exact match, proximity tie-break, ambiguity & security exclusions', () => {
    const elements: AxElement[] = [
      { ref: '@e1', role: 'button', name: 'Save', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 30 } },
      { ref: '@e2', role: 'button', name: 'Save As', value: '', enabled: true, bounds: { x: 500, y: 400, width: 80, height: 30 } },
      { ref: '@e3', role: 'securetextfield', name: 'Secret', value: '[REDACTED]', enabled: true, bounds: { x: 20, y: 20, width: 100, height: 24 } },
      { ref: '@v1', role: 'ocr_text', name: 'Secret', value: '', enabled: true, bounds: { x: 20, y: 20, width: 100, height: 24 } },
    ];

    const matched = resolveSemanticAnchor(elements, { query: 'Save', role: 'button', minScore: 6, minMargin: 1.5 });
    expect(matched.matched).toBe(true);
    expect(matched.ref).toBe('@e1');

    // Never binds to securetextfield or ocr_text
    const secRes = resolveSemanticAnchor(elements, { query: 'Secret', minScore: 6, minMargin: 1.5 });
    expect(secRes.matched).toBe(false);
    expect(secRes.reason).toBe('below-min-score');
    expect(secRes.candidates.every((c) => c.role !== 'securetextfield' && c.role !== 'ocr_text')).toBe(true);

    const onlyExcluded = resolveSemanticAnchor(elements.slice(2), { query: 'Secret', minScore: 6, minMargin: 1.5 });
    expect(onlyExcluded.matched).toBe(false);
    expect(onlyExcluded.reason).toBe('no-elements');

    // Ambiguous duplicate buttons (distinct positions, no nearBounds tie-breaker) fail closed
    const dupes: AxElement[] = [
      { ref: '@e1', role: 'button', name: 'Delete', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 30 } },
      { ref: '@e2', role: 'button', name: 'Delete', value: '', enabled: true, bounds: { x: 10, y: 80, width: 80, height: 30 } },
    ];
    const amb = resolveSemanticAnchor(dupes, { query: 'Delete', role: 'button', minScore: 6, minMargin: 1.5 });
    expect(amb.matched).toBe(false);
    expect(amb.reason).toBe('ambiguous-anchor');
    expect(amb.candidates.length).toBeLessThanOrEqual(3);

    // Spatial proximity breaks tie when nearBounds uniquely matches one control
    const spaced: AxElement[] = [
      { ref: '@e1', role: 'button', name: 'Delete', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 30 } },
      { ref: '@e2', role: 'button', name: 'Delete', value: '', enabled: true, bounds: { x: 800, y: 600, width: 80, height: 30 } },
    ];
    const prox = resolveSemanticAnchor(spaced, {
      query: 'Delete',
      role: 'button',
      nearBounds: { x: 800, y: 600, width: 80, height: 30 },
      minScore: 6,
      minMargin: 1.5,
    });
    expect(prox.matched).toBe(true);
    expect(prox.ref).toBe('@e2');
  });

  it('pre-resolves explicit anchors and auto-heals a stale ref once preserving indices', async () => {
    const optimizer = new SnapshotOptimizer();
    const initialSnap: AxElement[] = [
      { ref: '@e1', role: 'button', name: 'Submit', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 32 } },
      { ref: '@e2', role: 'button', name: 'Cancel', value: '', enabled: true, bounds: { x: 120, y: 10, width: 80, height: 32 } },
    ];
    optimizer.seedPrevSnapshot('s1', 'Demo', compressSnapshot(initialSnap), {
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: false,
    });

    const refreshedSnap: AxElement[] = [
      { ref: '@e9', role: 'button', name: 'Submit', value: '', enabled: true, bounds: { x: 10, y: 10, width: 80, height: 32 } },
      { ref: '@e10', role: 'button', name: 'Cancel', value: '', enabled: true, bounds: { x: 120, y: 10, width: 80, height: 32 } },
    ];

    const batchMock = vi
      .fn()
      .mockResolvedValueOnce({
        sessionId: 's1',
        total: 3,
        succeeded: 1,
        failed: 1,
        totalMs: 10,
        results: [
          { index: 0, action: 'wait', ok: true, detail: 'waited 10ms' },
          { index: 1, action: 'click', ok: false, detail: 'stale-ref' },
        ],
      })
      .mockResolvedValueOnce({
        sessionId: 's1',
        total: 2,
        succeeded: 2,
        failed: 0,
        totalMs: 12,
        results: [
          { index: 0, action: 'click', ok: true, detail: 'ax-ref' },
          { index: 1, action: 'wait', ok: true, detail: 'waited 5ms' },
        ],
        afterSnapshot: {
          appName: 'Demo',
          windowId: 'w1',
          count: 2,
          elements: refreshedSnap,
        },
      });

    const snapshotMock = vi.fn().mockResolvedValue({
      appName: 'Demo',
      windowId: 'w1',
      count: 2,
      elements: refreshedSnap,
    });

    const client = { batch: batchMock, snapshot: snapshotMock } as unknown as KoffPointerClient;

    const res = await executeSelfHealingBatch(client, optimizer, {
      sessionId: 's1',
      appName: 'Demo',
      actions: [
        { action: 'wait', ms: 10 },
        { action: 'click', ref: '@e1' },
        { action: 'wait', ms: 5 },
      ],
    });

    expect(snapshotMock).toHaveBeenCalledTimes(1);
    expect(batchMock).toHaveBeenCalledTimes(2);
    expect(batchMock.mock.calls[1]![0].actions[0].ref).toBe('@e9');
    expect(res.succeeded).toBe(3);
    expect(res.failed).toBe(0);
    expect(res.results.map((r) => r.index)).toEqual([0, 1, 2]);
    expect(res.healedSteps?.[0]).toMatchObject({ stepIndex: 1, oldRef: '@e1', newRef: '@e9' });
    expect(res.afterSnapshot?.appName).toBe('Demo');
  });

  it('returns healingContext on drift and NEVER retries on halt tokens', async () => {
    const optimizer = new SnapshotOptimizer();
    optimizer.seedPrevSnapshot(
      's1',
      'Demo',
      compressSnapshot([{ ref: '@e1', role: 'button', name: 'Deploy', value: '', enabled: true }]),
      { interactiveOnly: true, maxDepth: 8, ocrFallback: false },
    );

    const snapshotMock = vi.fn().mockResolvedValue({
      appName: 'Demo',
      count: 1,
      elements: [{ ref: '@e1', role: 'button', name: 'Completely Different', value: '', enabled: true }],
    });
    const batchMock = vi.fn().mockResolvedValue({
      sessionId: 's1',
      total: 1,
      succeeded: 0,
      failed: 1,
      totalMs: 5,
      results: [{ index: 0, action: 'click', ok: false, detail: 'stale-ref' }],
    });
    const client = { batch: batchMock, snapshot: snapshotMock } as unknown as KoffPointerClient;

    const driftRes = await executeSelfHealingBatch(client, optimizer, {
      sessionId: 's1',
      appName: 'Demo',
      actions: [{ action: 'click', ref: '@e1' }],
    });
    expect(driftRes.failed).toBe(1);
    expect(driftRes.healingContext?.reason).toBe('below-min-score');
    expect(batchMock).toHaveBeenCalledTimes(1);

    for (const halt of [
      'paused-by-human',
      'blocked-physical-mode-disabled',
      'non-intrusive-unsupported:drag',
      'blocked-by-safety-guard:1password',
    ]) {
      expect(isHaltReason(halt)).toBe(true);
      const snapSpy = vi.fn();
      const bSpy = vi.fn().mockResolvedValue({
        sessionId: 's1',
        total: 1,
        succeeded: 0,
        failed: 1,
        totalMs: 3,
        results: [{ index: 0, action: 'click', ok: false, detail: halt }],
      });
      const out = await executeSelfHealingBatch(
        { batch: bSpy, snapshot: snapSpy } as unknown as KoffPointerClient,
        optimizer,
        { sessionId: 's1', appName: 'Demo', actions: [{ action: 'click', ref: '@e1' }] },
      );
      expect(snapSpy).not.toHaveBeenCalled();
      expect(bSpy).toHaveBeenCalledTimes(1);
      expect(out.failed).toBe(1);
    }
  });

  it('enforces zero forbidden physical cursor or focus-stealing APIs in native source and macOS binary', () => {
    const repoRoot = path.resolve(SRC_DIR, '../../..');

    const macSources = path.join(repoRoot, 'native', 'mac-core', 'Sources');
    const swiftFiles: string[] = [];
    const collectFiles = (dir: string, ext: string, out: string[]) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectFiles(full, ext, out);
        else if (entry.name.endsWith(ext)) out.push(full);
      }
    };
    collectFiles(macSources, '.swift', swiftFiles);

    const forbiddenSwift = [
      'CGWarpMouseCursorPosition',
      'CGDisplayMoveCursorToPoint',
      'CGAssociateMouseAndMouseCursorPosition',
      '.cghidEventTap',
      '.cgSessionEventTap',
      'mouseEventSource:',
      'activateIgnoringOtherApps',
      'NSApp.activate',
      'kAXFocusedAttribute',
      'kAXMainAttribute',
      'kAXFrontmostAttribute',
      'kAXRaiseAction',
    ];
    for (const file of swiftFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const token of forbiddenSwift) {
        expect(content, `${path.basename(file)} must not contain ${token}`).not.toContain(token);
      }
    }

    const csFiles: string[] = [];
    collectFiles(path.join(repoRoot, 'native', 'win-core', 'KoffPointerWinCore'), '.cs', csFiles);
    collectFiles(path.join(repoRoot, 'native', 'win-core', 'KoffPointerWinDaemon'), '.cs', csFiles);
    const forbiddenWinRegex =
      /\b(SetCursorPos|SendInput|mouse_event|ClipCursor|SetForegroundWindow|SwitchToThisWindow|BringWindowToTop|SetActiveWindow)\s*\(|Cursor\.Position|\.SetFocus\s*\(/;
    for (const file of csFiles) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i]!.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
        expect(
          trimmed,
          `${path.basename(file)}:${i + 1} must not call physical cursor/focus API`,
        ).not.toMatch(forbiddenWinRegex);
      }
    }

    if (process.platform === 'darwin') {
      const binPath = path.join(repoRoot, 'native', 'mac-core', 'bin', 'koff-pointer-daemon');
      if (fs.existsSync(binPath)) {
        const symbols = execFileSync('nm', ['-u', binPath], { encoding: 'utf8' });
        expect(symbols).not.toContain('_CGWarpMouseCursorPosition');
        expect(symbols).not.toContain('_CGDisplayMoveCursorToPoint');
        expect(symbols).not.toContain('_CGAssociateMouseAndMouseCursorPosition');
      }
    }
  });
});
