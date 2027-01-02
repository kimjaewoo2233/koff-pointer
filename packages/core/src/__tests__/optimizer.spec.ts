import { describe, expect, it } from 'vitest';
import {
  BatchActionSchema,
  compressSnapshot,
  diffSnapshots,
  queryTopKElements,
  SnapshotOptimizer,
  TokenTelemetryTracker,
  type AxElement,
} from '../index.js';

function makeFixture(): AxElement[] {
  const buttons: AxElement[] = [];
  const labels = [
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    'AC', 'C', '+/-', '%', '/', '*', '-', '+', '=', '.',
    '저장', '취소', '닫기', '복사', '붙여넣기', '새로고침',
    '설정', '도움말', '실행', '중지', '공유', '삭제',
  ];
  labels.forEach((name, idx) => {
    buttons.push({
      ref: `@e${idx + 1}`,
      role: 'button',
      name,
      value: '',
      enabled: true,
      bounds: {
        x: 100 + (idx % 6) * 64,
        y: 200 + Math.floor(idx / 6) * 48,
        width: 56,
        height: 40,
      },
    });
  });

  // Add realistic searchable input + checkbox + noisy nodes to be pruned
  buttons.push(
    {
      ref: '@e33',
      role: 'textfield',
      name: '검색 입력창',
      value: '',
      enabled: true,
      bounds: { x: 100, y: 120, width: 320, height: 34 },
    },
    {
      ref: '@e34',
      role: 'checkbox',
      name: '자동 동기화',
      value: '1',
      enabled: true,
      bounds: { x: 440, y: 120, width: 120, height: 24 },
    },
    // Zero-area element -> must be pruned
    {
      ref: '@e35',
      role: 'button',
      name: 'Ghost',
      value: '',
      enabled: true,
      bounds: { x: 10, y: 10, width: 0, height: 0 },
    },
    // Off-screen element -> must be pruned when viewport supplied
    {
      ref: '@e36',
      role: 'button',
      name: 'Hidden Offscreen',
      value: '',
      enabled: true,
      bounds: { x: 4000, y: 4000, width: 80, height: 30 },
    },
    // Disabled nameless element -> must be pruned
    {
      ref: '@e37',
      role: 'button',
      name: '',
      value: '',
      enabled: false,
      bounds: { x: 20, y: 20, width: 40, height: 20 },
    },
    // Spatial duplicate of button "7" -> must be pruned
    {
      ref: '@e38',
      role: 'button',
      name: '7',
      value: '',
      enabled: true,
      bounds: { x: 100 + (7 % 6) * 64, y: 200 + Math.floor(7 / 6) * 48, width: 56, height: 40 },
    },
    // Two more standard toolbar items to make ~40 elements
    {
      ref: '@e39',
      role: 'tab',
      name: '기본',
      value: '',
      enabled: true,
      bounds: { x: 100, y: 70, width: 70, height: 28 },
    },
    {
      ref: '@e40',
      role: 'tab',
      name: '고급',
      value: '',
      enabled: true,
      bounds: { x: 180, y: 70, width: 70, height: 28 },
    },
  );
  return buttons;
}

describe('4-layer token optimizer', () => {
  it('Layer 1: prunes invalid/off-screen/duplicate nodes and cuts tokens >= 65%', () => {
    const fixture = makeFixture();
    const res = compressSnapshot(fixture, { viewport: { width: 1440, height: 900 } });
    expect(res.rawCount).toBe(40);
    expect(res.prunedCount).toBe(4);
    expect(res.keptCount).toBe(36);
    expect(res.dsl).not.toContain('Ghost');
    expect(res.dsl).not.toContain('Hidden Offscreen');
    expect(res.savingsPct).toBeGreaterThanOrEqual(65);
  });

  it('Layer 2: diffSnapshots reports unchanged (>=95%) and minimal delta (>=80%)', () => {
    const fixture = makeFixture();
    const initial = compressSnapshot(fixture, { viewport: { width: 1440, height: 900 } });

    const unchanged = diffSnapshots(initial, fixture, { viewport: { width: 1440, height: 900 } });
    expect(unchanged.mode).toBe('unchanged');
    expect(unchanged.dsl).toBe('=unchanged');
    expect(unchanged.savingsPct).toBeGreaterThanOrEqual(95);

    const mutated = fixture.map((el) =>
      el.ref === '@e33' ? { ...el, value: '42' } : el,
    );
    const delta = diffSnapshots(initial, mutated, { viewport: { width: 1440, height: 900 } });
    expect(delta.mode).toBe('diff');
    expect(delta.changed).toBe(1);
    expect(delta.added).toBe(0);
    expect(delta.removed).toBe(0);
    expect(delta.dsl).toContain('~ @e33 inp');
    expect(delta.savingsPct).toBeGreaterThanOrEqual(80);
  });

  it('Layer 3: Korean and English intent Top-K retrieval ranks exact match #1 (>=85% savings)', () => {
    const fixture = makeFixture();

    const koSave = queryTopKElements(fixture, '저장 버튼', { k: 3 });
    expect(koSave.matches[0]?.element.name).toBe('저장');
    expect(koSave.savingsPct).toBeGreaterThanOrEqual(85);

    const koSearch = queryTopKElements(fixture, '검색 입력', { k: 3 });
    expect(koSearch.matches[0]?.element.name).toBe('검색 입력창');
    expect(koSearch.savingsPct).toBeGreaterThanOrEqual(85);

    const enCalc = queryTopKElements(fixture, 'calculator 7', { k: 3 });
    expect(enCalc.matches[0]?.element.name).toBe('7');
    expect(enCalc.savingsPct).toBeGreaterThanOrEqual(85);
  });

  it('Layer 4: TokenTelemetryTracker aggregates layers and validates BatchActionSchema', () => {
    const tracker = new TokenTelemetryTracker();
    tracker.recordSnapshot('compact', 1000, 200);
    tracker.recordSnapshot('diff', 1000, 50);
    tracker.recordBatch(4);

    const summary = tracker.getSummary();
    expect(summary.requests).toBe(2);
    expect(summary.rawTokens).toBe(2000);
    expect(summary.optimizedTokens).toBe(250);
    expect(summary.savedTokens).toBe(1750);
    expect(summary.savingsPct).toBeCloseTo(87.5, 1);
    expect(summary.layers.batch.savedRoundTrips).toBe(3);

    const parsed = BatchActionSchema.parse({ action: 'click', ref: '@e8', label: '7' });
    expect(parsed.action).toBe('click');
    expect(() => BatchActionSchema.parse({ action: 'invalid' })).toThrow();
  });

  it('SnapshotOptimizer facade dispatches all 4 strategies and aggregates telemetry', () => {
    const fixture = makeFixture();
    const optimizer = new SnapshotOptimizer();

    const compactRes = optimizer.optimize({
      sessionId: 'coder',
      appName: 'Calculator',
      elements: fixture,
      mode: 'compact',
      viewport: { width: 1440, height: 900 },
    });
    expect(compactRes.optimization.mode).toBe('compact');
    expect(compactRes.optimization.savingsPct).toBeGreaterThanOrEqual(65);

    const unchangedRes = optimizer.optimize({
      sessionId: 'coder',
      appName: 'Calculator',
      elements: fixture,
      mode: 'diff',
      viewport: { width: 1440, height: 900 },
    });
    expect(unchangedRes.optimization.mode).toBe('unchanged');
    expect(unchangedRes.optimization.dsl).toBe('=unchanged');

    const mutated = fixture.map((el) =>
      el.ref === '@e33' ? { ...el, value: '99' } : el,
    );
    const deltaRes = optimizer.optimize({
      sessionId: 'coder',
      appName: 'Calculator',
      elements: mutated,
      mode: 'diff',
      viewport: { width: 1440, height: 900 },
    });
    expect(deltaRes.optimization.mode).toBe('diff');
    expect(deltaRes.optimization.changed).toBe(1);

    const topkRes = optimizer.optimize({
      sessionId: 'coder',
      appName: 'Calculator',
      elements: fixture,
      mode: 'topk',
      query: '저장 버튼',
      topK: 3,
    });
    expect(topkRes.optimization.matches?.[0]?.element.name).toBe('저장');

    const rawRes = optimizer.optimize({
      sessionId: 'coder',
      appName: 'Calculator',
      elements: fixture,
      mode: 'raw',
    });
    expect(rawRes.optimization.savingsPct).toBe(0);

    const summary = optimizer.recordBatch(4);
    expect(summary.requests).toBe(5);
    expect(summary.layers.prune.count).toBe(1);
    expect(summary.layers.diff.count).toBe(2);
    expect(summary.layers.topk.count).toBe(1);
    expect(summary.layers.batch.savedRoundTrips).toBe(3);
  });

  it('Optimizer v2: non-destructive list folding preserves entries, treeHash, diff, and topk', () => {
    const links: AxElement[] = Array.from({ length: 16 }, (_, i) => ({
      ref: `@e${i + 1}`,
      role: 'link',
      name: `가민 산악용 GPS 스마트워치 상품 카드 #${i + 1}`,
      value: '',
      enabled: true,
      bounds: { x: -1600 + (i % 4) * 260, y: 200 + Math.floor(i / 4) * 180, width: 240, height: 160 },
    }));

    // Multi-monitor negative viewport origin must keep all items
    const compact = compressSnapshot(links, {
      viewport: { x: -1920, y: -45, width: 1920, height: 1080 },
    });
    expect(compact.keptCount).toBe(16);
    expect(compact.prunedCount).toBe(0);
    expect(compact.foldedCount).toBe(12);
    expect(compact.dsl).toContain('... (+12 similar lnk @e5..@e16 folded; use topk)');

    // Mutation INSIDE the folded region (#14) MUST be detected by diffSnapshots
    const mutated = links.map((el) =>
      el.ref === '@e14' ? { ...el, name: '가민 산악용 GPS 특가 할인 상품 카드 #14' } : el,
    );
    const diff = diffSnapshots(compact, mutated, {
      viewport: { x: -1920, y: -45, width: 1920, height: 1080 },
    });
    expect(diff.mode).toBe('diff');
    expect(diff.changed).toBe(1);
    expect(diff.dsl).toContain('~ @e14 lnk');

    // Top-K MUST still rank folded item #15 directly
    const topk = queryTopKElements(links, '#15', { k: 3 });
    expect(topk.matches[0]?.ref).toBe('@e15');
  });

  it('Optimizer v2: auto mode runs compact then unchanged diff, and supports searchfield/ocr_text', () => {
    const items: AxElement[] = [
      {
        ref: '@e1',
        role: 'searchfield',
        name: '상품 검색',
        value: '',
        enabled: true,
        bounds: { x: 100, y: 100, width: 200, height: 32 },
      },
      {
        ref: '@v1',
        role: 'ocr_text',
        name: 'Render Image',
        value: '',
        enabled: true,
        bounds: { x: 400, y: 20, width: 110, height: 22 },
      },
    ];
    const opt = new SnapshotOptimizer();
    const first = opt.optimize({ sessionId: 's1', appName: 'App', elements: items, mode: 'auto' });
    expect(first.optimization.effectiveMode).toBe('compact');
    expect(first.optimization.dsl).toContain('@e1 inp');
    expect(first.optimization.dsl).toContain('@v1 ocr');
    expect(first.telemetry.layers.prune.count).toBe(1);

    const second = opt.optimize({ sessionId: 's1', appName: 'App', elements: items, mode: 'auto' });
    expect(second.optimization.effectiveMode).toBe('diff');
    expect(second.optimization.mode).toBe('unchanged');
    expect(second.optimization.dsl).toBe('=unchanged');
    expect(second.telemetry.layers.diff.count).toBe(1);
  });

  it('TOKEN-01: isolates 6-tuple diff baselines and exempts popup/menu/ocr roles from viewport clipping', () => {
    const win1: AxElement[] = [
      {
        ref: '@e1',
        role: 'button',
        name: 'Save',
        value: '',
        enabled: true,
        bounds: { x: 100, y: 100, width: 80, height: 32 },
      },
      {
        ref: '@e2',
        role: 'menuitem',
        name: 'Popup Item Outside',
        value: '',
        enabled: true,
        bounds: { x: 2500, y: 1800, width: 120, height: 28 },
      },
      {
        ref: '@v1',
        role: 'ocr_text',
        name: 'Canvas Label',
        value: '',
        enabled: true,
        bounds: { x: 3000, y: 2000, width: 100, height: 24 },
      },
      {
        ref: '@e3',
        role: 'button',
        name: 'Far Offscreen Button',
        value: '',
        enabled: true,
        bounds: { x: 3200, y: 2400, width: 80, height: 32 },
      },
    ];

    const compressed = compressSnapshot(win1, {
      viewport: { x: 0, y: 0, width: 1000, height: 700 },
    });
    expect(compressed.dsl).toContain('Save');
    expect(compressed.dsl).toContain('Popup Item Outside');
    expect(compressed.dsl).toContain('Canvas Label');
    expect(compressed.dsl).not.toContain('Far Offscreen Button');

    const opt = new SnapshotOptimizer();
    // Default omitted mode MUST be 'auto'
    const a1 = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: false,
      elements: [win1[0]!],
    });
    expect(a1.optimization.effectiveMode).toBe('compact');

    const a2 = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: false,
      elements: [win1[0]!],
    });
    expect(a2.optimization.mode).toBe('unchanged');

    // Different windowId, interactiveOnly, maxDepth, or ocrFallback MUST NOT hit w1 baseline
    const otherWin = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w2',
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: false,
      elements: [win1[0]!],
    });
    expect(otherWin.optimization.effectiveMode).toBe('compact');

    const allMode = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: false,
      maxDepth: 8,
      ocrFallback: false,
      elements: [win1[0]!],
    });
    expect(allMode.optimization.effectiveMode).toBe('compact');

    const deeper = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 16,
      ocrFallback: false,
      elements: [win1[0]!],
    });
    expect(deeper.optimization.effectiveMode).toBe('compact');

    const ocrOn = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: true,
      elements: [win1[0]!],
    });
    expect(ocrOn.optimization.effectiveMode).toBe('compact');

    // 7-tuple isolation: ocrMode ('auto' vs 'force'), ocrRegion, and rootRef MUST each isolate baselines
    const ocrForce = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      ocrMode: 'force',
      elements: [win1[0]!],
    });
    expect(ocrForce.optimization.effectiveMode).toBe('compact');

    const ocrRegionA = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      ocrMode: 'force',
      ocrRegion: { x: 0, y: 0, width: 200, height: 100 },
      elements: [win1[0]!],
    });
    expect(ocrRegionA.optimization.effectiveMode).toBe('compact');

    const ocrRegionB = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      ocrMode: 'force',
      ocrRegion: { x: 200, y: 0, width: 200, height: 100 },
      elements: [win1[0]!],
    });
    expect(ocrRegionB.optimization.effectiveMode).toBe('compact');

    const subtreeEls: AxElement[] = [
      {
        ref: '@s1',
        role: 'button',
        name: 'Confirm Delete',
        value: '',
        enabled: true,
        bounds: { x: 300, y: 200, width: 110, height: 32 },
      },
    ];
    const sub1 = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      rootRef: '@e14',
      elements: subtreeEls,
    });
    expect(sub1.optimization.effectiveMode).toBe('compact');
    expect(sub1.optimization.dsl).toContain('@s1 btn');

    const sub2 = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      rootRef: '@e14',
      elements: subtreeEls,
    });
    expect(sub2.optimization.mode).toBe('unchanged');

    // Different rootRef MUST NOT hit @e14 subtree baseline
    const subOther = opt.optimize({
      sessionId: 's1',
      appName: 'Chrome',
      windowId: 'w1',
      interactiveOnly: true,
      maxDepth: 8,
      rootRef: '@e22',
      elements: subtreeEls,
    });
    expect(subOther.optimization.effectiveMode).toBe('compact');
  });
});
