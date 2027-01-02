import type { AxElement, HealingCandidate, SemanticAnchor } from './schema.js';

export type SnapshotMode = 'compact' | 'diff' | 'topk' | 'raw' | 'auto';

export interface CompressOptions {
  viewport?: { x?: number; y?: number; width: number; height: number };
  foldRepeatedItems?: boolean;
}

export interface CompressedEntry {
  ref: string;
  hash: string;
  semanticKey: string;
  line: string;
  element: AxElement;
}

export interface TokenStats {
  rawTokens: number;
  optimizedTokens: number;
  savedTokens: number;
  savingsPct: number;
}

export interface CompressedSnapshot extends TokenStats {
  dsl: string;
  treeHash: string;
  rawCount: number;
  keptCount: number;
  prunedCount: number;
  foldedCount: number;
  entries: Map<string, CompressedEntry>;
}

export interface DiffSnapshotResult extends TokenStats {
  mode: 'full' | 'unchanged' | 'diff';
  dsl: string;
  snapshot: CompressedSnapshot;
  added: number;
  changed: number;
  removed: number;
  foldedCount: number;
}

export interface TopKMatch {
  ref: string;
  score: number;
  line: string;
  element: AxElement;
}

export interface TopKSnapshotResult extends TokenStats {
  query: string;
  k: number;
  matches: TopKMatch[];
  dsl: string;
}

export interface TokenTelemetrySummary {
  requests: number;
  rawTokens: number;
  optimizedTokens: number;
  savedTokens: number;
  savingsPct: number;
  layers: {
    prune: { count: number; rawTokens: number; optimizedTokens: number };
    diff: { count: number; rawTokens: number; optimizedTokens: number };
    topk: { count: number; rawTokens: number; optimizedTokens: number };
    batch: { count: number; steps: number; savedRoundTrips: number };
  };
}

const ROLE_ABBR: Record<string, string> = {
  button: 'btn',
  textfield: 'inp',
  searchfield: 'inp',
  securetextfield: 'pwd',
  textarea: 'txt',
  checkbox: 'chk',
  radiobutton: 'rad',
  popupbutton: 'sel',
  combobox: 'cmb',
  menuitem: 'menu',
  tab: 'tab',
  link: 'lnk',
  slider: 'sld',
  incrementor: 'inc',
  disclosuretriangle: 'exp',
  segmentedcontrol: 'seg',
  menubutton: 'mbtn',
  menubaritem: 'mbar',
  switch: 'sw',
  colorwell: 'clr',
  ocr_text: 'ocr',
};

const ROLE_INTENTS: Array<{ roles: string[]; keywords: string[] }> = [
  { roles: ['button'], keywords: ['버튼', '클릭', '누르', 'button', 'btn', 'click', 'press', 'submit', 'ok', 'save', '저장', '확인'] },
  { roles: ['textfield', 'searchfield', 'textarea', 'combobox'], keywords: ['입력', '검색', '창', '필드', 'search', 'input', 'type', 'field', 'query', 'text'] },
  { roles: ['ocr_text'], keywords: ['텍스트', '화면', '글자', 'ocr', 'text', 'label'] },
  { roles: ['checkbox', 'radiobutton', 'switch'], keywords: ['체크', '토글', '선택', 'check', 'checkbox', 'toggle', 'radio', 'switch'] },
  { roles: ['menuitem', 'menubutton', 'menubaritem'], keywords: ['메뉴', 'menu', 'item'] },
  { roles: ['tab'], keywords: ['탭', 'tab'] },
  { roles: ['slider'], keywords: ['슬라이더', '볼륨', 'slider', 'range'] },
];

/** Pure-JS FNV-1a 32-bit hash (browser-safe, zero Node built-ins). */
export function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let tokens = 0;
  let asciiRun = 0;
  let cjkRun = 0;

  const flushRuns = () => {
    if (asciiRun > 0) {
      tokens += Math.max(1, Math.ceil(asciiRun / 4));
      asciiRun = 0;
    }
    if (cjkRun > 0) {
      tokens += Math.ceil(cjkRun / 1.5);
      cjkRun = 0;
    }
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    const isWhitespace = ch <= 32;
    const isJsonPunct =
      ch === 123 || ch === 125 || ch === 91 || ch === 93 || ch === 58 || ch === 44 || ch === 34;
    const isCjk =
      (ch >= 0xac00 && ch <= 0xd7af) ||
      (ch >= 0x3130 && ch <= 0x318f) ||
      (ch >= 0x4e00 && ch <= 0x9fff) ||
      (ch >= 0x3040 && ch <= 0x30ff);

    if (isWhitespace) {
      flushRuns();
    } else if (isJsonPunct) {
      flushRuns();
      tokens += 1;
    } else if (isCjk) {
      if (asciiRun > 0) {
        tokens += Math.max(1, Math.ceil(asciiRun / 4));
        asciiRun = 0;
      }
      cjkRun += 1;
    } else {
      if (cjkRun > 0) {
        tokens += Math.ceil(cjkRun / 1.5);
        cjkRun = 0;
      }
      asciiRun += 1;
    }
  }
  flushRuns();
  return Math.max(1, Math.round(tokens));
}

function computeStats(rawTokens: number, optimizedTokens: number): TokenStats {
  const savedTokens = Math.max(0, rawTokens - optimizedTokens);
  const savingsPct = rawTokens > 0 ? Math.round((savedTokens / rawTokens) * 1000) / 10 : 0;
  return { rawTokens, optimizedTokens, savedTokens, savingsPct };
}

function sanitizeInline(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/"/g, "'").trim();
}

function formatCompactLine(el: AxElement): string {
  const roleKey = el.role.toLowerCase();
  const abbr = ROLE_ABBR[roleKey] ?? roleKey;
  const parts: string[] = [el.ref, abbr];

  const cleanName = sanitizeInline(el.name);
  if (cleanName) {
    parts.push(`"${cleanName}"`);
  }

  const cleanVal = sanitizeInline(el.value);
  if (cleanVal && cleanVal !== cleanName) {
    parts.push(`="${cleanVal}"`);
  }

  if (el.bounds) {
    const cx = Math.round(el.bounds.x + el.bounds.width / 2);
    const cy = Math.round(el.bounds.y + el.bounds.height / 2);
    parts.push(`[${cx},${cy}]`);
  }

  if (!el.enabled) {
    parts.push('!off');
  }

  return parts.join(' ');
}

function isFoldableListLink(entry: CompressedEntry): boolean {
  if (entry.element.role.toLowerCase() !== 'link') return false;
  return sanitizeInline(entry.element.name).length >= 12;
}

/** Non-destructive presentation-layer list folding: preserves all entries & treeHash. */
function foldDslLines(keptEntries: CompressedEntry[]): { dslLines: string[]; foldedCount: number } {
  const dslLines: string[] = [];
  let foldedCount = 0;
  let i = 0;

  while (i < keptEntries.length) {
    const curr = keptEntries[i]!;
    if (!isFoldableListLink(curr)) {
      dslLines.push(curr.line);
      i += 1;
      continue;
    }

    let j = i + 1;
    while (j < keptEntries.length && isFoldableListLink(keptEntries[j]!)) {
      j += 1;
    }
    const runLen = j - i;
    if (runLen >= 6) {
      const keepHead = 4;
      for (let k = i; k < i + keepHead; k++) {
        dslLines.push(keptEntries[k]!.line);
      }
      const hiddenCount = runLen - keepHead;
      const firstFolded = keptEntries[i + keepHead]!.ref;
      const lastFolded = keptEntries[j - 1]!.ref;
      foldedCount += hiddenCount;
      dslLines.push(`... (+${hiddenCount} similar lnk ${firstFolded}..${lastFolded} folded; use topk)`);
    } else {
      for (let k = i; k < j; k++) {
        dslLines.push(keptEntries[k]!.line);
      }
    }
    i = j;
  }

  return { dslLines, foldedCount };
}

export interface SnapshotCacheContext {
  windowId?: string;
  interactiveOnly?: boolean;
  maxDepth?: number;
  ocrFallback?: boolean;
  ocrMode?: string;
  ocrRegion?: { x: number; y: number; width: number; height: number } | string;
  rootRef?: string;
}

const VIEWPORT_EXEMPT_ROLES = new Set([
  'menuitem',
  'ocr_text',
  'popup',
  'popover',
  'menu',
  'sheet',
  'dialog',
]);

/** Layer 1: Tree Pruning + Compact DSL formatter (non-destructive list folding). */
export function compressSnapshot(
  elements: AxElement[],
  options: CompressOptions = {},
): CompressedSnapshot {
  const rawTokens = elements.length > 0 ? estimateTokens(JSON.stringify(elements)) : 0;
  const viewport = options.viewport;
  const vx = viewport?.x ?? 0;
  const vy = viewport?.y ?? 0;
  const foldRepeatedItems = options.foldRepeatedItems !== false;

  const seenSpatial = new Set<string>();
  const entries = new Map<string, CompressedEntry>();
  const keptEntries: CompressedEntry[] = [];
  const unfoldedLines: string[] = [];

  for (const el of elements) {
    const roleLower = el.role.toLowerCase();
    if (el.bounds) {
      if (el.bounds.width <= 1 || el.bounds.height <= 1) continue;
      if (viewport && !VIEWPORT_EXEMPT_ROLES.has(roleLower)) {
        const tol = 16;
        const outX =
          el.bounds.x + el.bounds.width < vx - tol ||
          el.bounds.x > vx + viewport.width + tol;
        const outY =
          el.bounds.y + el.bounds.height < vy - tol ||
          el.bounds.y > vy + viewport.height + tol;
        if (outX || outY) continue;
      }
    }

    const cleanName = sanitizeInline(el.name);
    const cleanVal = sanitizeInline(el.value);

    if (!el.enabled && !cleanName && !cleanVal) continue;

    const cx = el.bounds ? Math.round((el.bounds.x + el.bounds.width / 2) / 2) * 2 : -1;
    const cy = el.bounds ? Math.round((el.bounds.y + el.bounds.height / 2) / 2) * 2 : -1;
    const semanticKey = `${roleLower}|${cleanName}|${cleanVal}|${cx},${cy}`;
    if (seenSpatial.has(semanticKey)) continue;
    seenSpatial.add(semanticKey);

    const line = formatCompactLine(el);
    const hash = fnv1a32(line);
    const entry: CompressedEntry = { ref: el.ref, hash, semanticKey, line, element: el };
    entries.set(el.ref, entry);
    keptEntries.push(entry);
    unfoldedLines.push(line);
  }

  // Always hash the UNFOLDED lines so mutations inside folded runs never yield false `=unchanged`
  const treeHash = fnv1a32(unfoldedLines.join('\n'));
  const { dslLines, foldedCount } = foldRepeatedItems
    ? foldDslLines(keptEntries)
    : { dslLines: unfoldedLines, foldedCount: 0 };

  const dsl = dslLines.join('\n');
  const optimizedTokens = dsl ? estimateTokens(dsl) : 0;
  const stats = computeStats(rawTokens, optimizedTokens);

  return {
    dsl,
    treeHash,
    rawCount: elements.length,
    keptCount: entries.size,
    prunedCount: elements.length - entries.size,
    foldedCount,
    entries,
    ...stats,
  };
}

/** Layer 2: FNV-1a Incremental Diff against previous compressed snapshot. */
export function diffSnapshots(
  prev: CompressedSnapshot | null,
  current: AxElement[],
  options: CompressOptions = {},
): DiffSnapshotResult {
  const next = compressSnapshot(current, options);

  if (!prev) {
    return {
      mode: 'full',
      dsl: next.dsl,
      snapshot: next,
      added: next.keptCount,
      changed: 0,
      removed: 0,
      foldedCount: next.foldedCount,
      rawTokens: next.rawTokens,
      optimizedTokens: next.optimizedTokens,
      savedTokens: next.savedTokens,
      savingsPct: next.savingsPct,
    };
  }

  if (prev.treeHash === next.treeHash) {
    const dsl = '=unchanged';
    const optimizedTokens = estimateTokens(dsl);
    return {
      mode: 'unchanged',
      dsl,
      snapshot: next,
      added: 0,
      changed: 0,
      removed: 0,
      foldedCount: 0,
      ...computeStats(next.rawTokens, optimizedTokens),
    };
  }

  const diffLines: string[] = [];
  let added = 0;
  let changed = 0;
  let removed = 0;

  for (const [ref, entry] of next.entries) {
    const prior = prev.entries.get(ref);
    if (!prior) {
      diffLines.push(`+ ${entry.line}`);
      added += 1;
    } else if (prior.hash !== entry.hash) {
      diffLines.push(`~ ${entry.line}`);
      changed += 1;
    }
  }

  for (const ref of prev.entries.keys()) {
    if (!next.entries.has(ref)) {
      diffLines.push(`- ${ref}`);
      removed += 1;
    }
  }

  const dsl = diffLines.length > 0 ? diffLines.join('\n') : '=unchanged';
  const optimizedTokens = estimateTokens(dsl);
  return {
    mode: diffLines.length > 0 ? 'diff' : 'unchanged',
    dsl,
    snapshot: next,
    added,
    changed,
    removed,
    foldedCount: 0,
    ...computeStats(next.rawTokens, optimizedTokens),
  };
}

function charBigrams(s: string): Set<string> {
  const norm = s.replace(/\s+/g, '');
  const set = new Set<string>();
  if (norm.length === 1) {
    set.add(norm);
    return set;
  }
  for (let i = 0; i < norm.length - 1; i++) {
    set.add(norm.slice(i, i + 2));
  }
  return set;
}

function bigramJaccard(a: string, b: string): number {
  const setA = charBigrams(a);
  const setB = charBigrams(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const g of setA) {
    if (setB.has(g)) intersection += 1;
  }
  return intersection / (setA.size + setB.size - intersection);
}

/** Layer 3: Korean/English intent-aware Top-K element retrieval (never folds). */
export function queryTopKElements(
  elements: AxElement[],
  query: string,
  options: CompressOptions & { k?: number } = {},
): TopKSnapshotResult {
  const k = Math.max(1, Math.min(50, options.k ?? 8));
  const compressed = compressSnapshot(elements, {
    ...options,
    foldRepeatedItems: false,
  });
  const qRaw = query.trim().toLowerCase();

  if (!qRaw) {
    const first = Array.from(compressed.entries.values()).slice(0, k);
    const matches: TopKMatch[] = first.map((e) => ({
      ref: e.ref,
      score: 0,
      line: e.line,
      element: e.element,
    }));
    const dsl = matches.map((m) => m.line).join('\n');
    const optimizedTokens = dsl ? estimateTokens(dsl) : 0;
    return {
      query,
      k,
      matches,
      dsl,
      ...computeStats(compressed.rawTokens, optimizedTokens),
    };
  }

  const qTokens = qRaw.split(/\s+/).filter(Boolean);
  const targetRoles = new Set<string>();
  for (const intent of ROLE_INTENTS) {
    if (intent.keywords.some((kw) => qTokens.includes(kw) || qRaw.includes(kw))) {
      for (const r of intent.roles) targetRoles.add(r);
    }
  }

  const roleStopwords = new Set(ROLE_INTENTS.flatMap((i) => i.keywords.filter((w) => w.length > 1)));
  const contentTokens = qTokens.filter((t) => !roleStopwords.has(t));
  const matchTokens = contentTokens.length > 0 ? contentTokens : qTokens;
  const matchPhrase = matchTokens.join(' ');

  const scored: TopKMatch[] = [];
  for (const entry of compressed.entries.values()) {
    const el = entry.element;
    const roleLower = el.role.toLowerCase();
    const nameLower = el.name.toLowerCase().trim();
    const valLower = el.value.toLowerCase().trim();
    const hay = `${nameLower} ${valLower} ${roleLower}`.trim();

    let score = 0;

    if (nameLower && (nameLower === qRaw || (matchPhrase && nameLower === matchPhrase))) {
      score += 12;
    } else if (matchPhrase && nameLower.includes(matchPhrase)) {
      score += 7;
    } else if (nameLower && nameLower.includes(qRaw)) {
      score += 7;
    } else if (matchPhrase && hay.includes(matchPhrase)) {
      score += 4.5;
    }

    for (const tok of matchTokens) {
      if (!tok) continue;
      if (nameLower === tok) score += 8;
      else if (nameLower.includes(tok)) score += 4;
      else if (hay.includes(tok)) score += 2.5;
    }

    if (matchPhrase && nameLower) {
      score += bigramJaccard(matchPhrase, nameLower) * 6;
    }

    if (targetRoles.has(roleLower)) {
      score += 3.5;
    }

    if (el.enabled) {
      score += 0.5;
    }

    scored.push({
      ref: entry.ref,
      score: Math.round(score * 100) / 100,
      line: entry.line,
      element: el,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const matches = scored.slice(0, k);
  const dsl = matches.map((m) => m.line).join('\n');
  const optimizedTokens = dsl ? estimateTokens(dsl) : 0;

  return {
    query,
    k,
    matches,
    dsl,
    ...computeStats(compressed.rawTokens, optimizedTokens),
  };
}

export interface AnchorResolutionResult {
  matched: boolean;
  reason: 'matched' | 'no-elements' | 'below-min-score' | 'ambiguous-anchor';
  ref?: string;
  element?: AxElement;
  score: number;
  margin: number;
  candidates: HealingCandidate[];
}

/** Build a reusable non-intrusive semantic anchor from a cached AX/UIA element. */
export function createAnchorFromElement(el: AxElement): SemanticAnchor | null {
  const roleLower = el.role.toLowerCase();
  if (roleLower === 'securetextfield' || roleLower === 'ocr_text') {
    return null;
  }
  const primary = (el.name || el.value || '').trim();
  if (!primary) return null;

  const valueHint =
    el.value && el.value.trim() && el.value.trim() !== el.name.trim()
      ? el.value.trim().slice(0, 120)
      : undefined;

  return {
    query: primary.slice(0, 160),
    role: roleLower,
    ...(valueHint ? { valueHint } : {}),
    ...(el.bounds ? { nearBounds: el.bounds } : {}),
    minScore: 6,
    minMargin: 1.5,
  };
}

/**
 * Pure, browser-safe multi-signal semantic anchor resolver.
 * Never binds to `securetextfield` or `@vN` OCR targets (fail-closed).
 */
export function resolveSemanticAnchor(
  elements: AxElement[],
  anchor: SemanticAnchor,
): AnchorResolutionResult {
  const minScore = anchor.minScore ?? 6;
  const minMargin = anchor.minMargin ?? 1.5;

  const eligible = elements.filter((el) => {
    const r = el.role.toLowerCase();
    return r !== 'securetextfield' && r !== 'ocr_text' && !el.ref.startsWith('@v');
  });

  if (eligible.length === 0) {
    return {
      matched: false,
      reason: 'no-elements',
      score: 0,
      margin: 0,
      candidates: [],
    };
  }

  const base = queryTopKElements(eligible, anchor.query, { k: 50 });
  const targetRole = anchor.role?.trim().toLowerCase();
  const valueHintLower = anchor.valueHint?.trim().toLowerCase();
  const anchorCx = anchor.nearBounds
    ? anchor.nearBounds.x + (anchor.nearBounds.width ?? 0) / 2
    : null;
  const anchorCy = anchor.nearBounds
    ? anchor.nearBounds.y + (anchor.nearBounds.height ?? 0) / 2
    : null;

  const rescored = base.matches.map((m) => {
    let score = m.score;
    const roleLower = m.element.role.toLowerCase();
    if (targetRole) {
      score += roleLower === targetRole ? 4 : -4;
    }
    if (valueHintLower) {
      const valLower = m.element.value.toLowerCase().trim();
      if (valLower === valueHintLower) score += 3;
      else if (valLower && valLower.includes(valueHintLower)) score += 1.5;
    }
    if (anchorCx !== null && anchorCy !== null && m.element.bounds) {
      const elCx = m.element.bounds.x + m.element.bounds.width / 2;
      const elCy = m.element.bounds.y + m.element.bounds.height / 2;
      const dist = Math.hypot(elCx - anchorCx, elCy - anchorCy);
      score += Math.max(0, 3 * (1 - dist / 400));
    }
    return {
      ...m,
      score: Math.round(score * 100) / 100,
    };
  });

  rescored.sort((a, b) => b.score - a.score);
  const top3: HealingCandidate[] = rescored.slice(0, 3).map((m) => ({
    ref: m.ref,
    score: m.score,
    line: m.line,
    role: m.element.role,
    name: m.element.name,
  }));

  const top1 = rescored[0]!;
  const top2 = rescored[1];
  const margin = top2 ? Math.round((top1.score - top2.score) * 100) / 100 : top1.score;

  if (top1.score < minScore) {
    return {
      matched: false,
      reason: 'below-min-score',
      score: top1.score,
      margin,
      candidates: top3,
    };
  }

  if (top2 && top1.score - top2.score < minMargin) {
    return {
      matched: false,
      reason: 'ambiguous-anchor',
      score: top1.score,
      margin,
      candidates: top3,
    };
  }

  return {
    matched: true,
    reason: 'matched',
    ref: top1.ref,
    element: top1.element,
    score: top1.score,
    margin,
    candidates: top3,
  };
}

/** Layer 4 Telemetry & stateful diff cache across sessions/apps. */
export class TokenTelemetryTracker {
  private readonly prevSnapshots = new Map<string, CompressedSnapshot>();
  private requests = 0;
  private rawTokens = 0;
  private optimizedTokens = 0;
  private readonly layers = {
    prune: { count: 0, rawTokens: 0, optimizedTokens: 0 },
    diff: { count: 0, rawTokens: 0, optimizedTokens: 0 },
    topk: { count: 0, rawTokens: 0, optimizedTokens: 0 },
    batch: { count: 0, steps: 0, savedRoundTrips: 0 },
  };

  private cacheKey(sessionId: string, appName: string, ctx: SnapshotCacheContext = {}): string {
    const app = appName.trim().toLowerCase();
    const wid = ctx.windowId?.trim() ?? '';
    const inter = ctx.interactiveOnly === false ? 0 : 1;
    const depth = ctx.maxDepth ?? 8;
    const ocrMode =
      ctx.ocrMode?.trim().toLowerCase() || (ctx.ocrFallback ? 'auto' : 'off');
    const ocrRegionKey =
      typeof ctx.ocrRegion === 'string'
        ? ctx.ocrRegion.trim()
        : ctx.ocrRegion
          ? `${ctx.ocrRegion.x},${ctx.ocrRegion.y},${ctx.ocrRegion.width},${ctx.ocrRegion.height}`
          : '';
    const ocr = ocrRegionKey ? `${ocrMode}@${ocrRegionKey}` : ocrMode;
    const root = ctx.rootRef?.trim() ?? '';
    return `${sessionId}::${app}::${wid}::${inter}::${depth}::${ocr}::${root}`;
  }

  getPrevSnapshot(
    sessionId: string,
    appName: string,
    ctx: SnapshotCacheContext = {},
  ): CompressedSnapshot | null {
    return this.prevSnapshots.get(this.cacheKey(sessionId, appName, ctx)) ?? null;
  }

  setPrevSnapshot(
    sessionId: string,
    appName: string,
    snap: CompressedSnapshot,
    ctx: SnapshotCacheContext = {},
  ): void {
    this.prevSnapshots.set(this.cacheKey(sessionId, appName, ctx), snap);
  }

  recordSnapshot(
    mode: SnapshotMode,
    rawTokens: number,
    optimizedTokens: number,
  ): void {
    this.requests += 1;
    this.rawTokens += rawTokens;
    this.optimizedTokens += optimizedTokens;
    if (mode === 'compact') {
      this.layers.prune.count += 1;
      this.layers.prune.rawTokens += rawTokens;
      this.layers.prune.optimizedTokens += optimizedTokens;
    } else if (mode === 'diff') {
      this.layers.diff.count += 1;
      this.layers.diff.rawTokens += rawTokens;
      this.layers.diff.optimizedTokens += optimizedTokens;
    } else if (mode === 'topk') {
      this.layers.topk.count += 1;
      this.layers.topk.rawTokens += rawTokens;
      this.layers.topk.optimizedTokens += optimizedTokens;
    }
  }

  recordBatch(stepCount: number): void {
    this.layers.batch.count += 1;
    this.layers.batch.steps += stepCount;
    this.layers.batch.savedRoundTrips += Math.max(0, stepCount - 1);
  }

  getSummary(): TokenTelemetrySummary {
    const stats = computeStats(this.rawTokens, this.optimizedTokens);
    return {
      requests: this.requests,
      rawTokens: stats.rawTokens,
      optimizedTokens: stats.optimizedTokens,
      savedTokens: stats.savedTokens,
      savingsPct: stats.savingsPct,
      layers: {
        prune: { ...this.layers.prune },
        diff: { ...this.layers.diff },
        topk: { ...this.layers.topk },
        batch: { ...this.layers.batch },
      },
    };
  }
}

export interface SnapshotOptimizationOutput extends TokenStats {
  mode: string;
  effectiveMode: SnapshotMode;
  dsl: string;
  keptCount: number;
  prunedCount: number;
  foldedCount?: number;
  added?: number;
  changed?: number;
  removed?: number;
  query?: string;
  k?: number;
  matches?: TopKMatch[];
  elements?: AxElement[];
  snapshot?: CompressedSnapshot;
}

interface SnapshotStrategyContext {
  sessionId: string;
  appName: string;
  cacheContext: SnapshotCacheContext;
  elements: AxElement[];
  query: string;
  topK: number;
  viewport?: { x?: number; y?: number; width: number; height: number };
  foldRepeatedItems?: boolean;
  tracker: TokenTelemetryTracker;
}

export interface SnapshotOptimizationStrategy {
  readonly mode: SnapshotMode;
  execute(ctx: SnapshotStrategyContext): SnapshotOptimizationOutput;
}

class CompactDslStrategy implements SnapshotOptimizationStrategy {
  readonly mode: SnapshotMode = 'compact';

  execute(ctx: SnapshotStrategyContext): SnapshotOptimizationOutput {
    const compact = compressSnapshot(ctx.elements, {
      viewport: ctx.viewport,
      foldRepeatedItems: ctx.foldRepeatedItems,
    });
    ctx.tracker.setPrevSnapshot(ctx.sessionId, ctx.appName, compact, ctx.cacheContext);
    ctx.tracker.recordSnapshot('compact', compact.rawTokens, compact.optimizedTokens);
    return {
      mode: 'compact',
      effectiveMode: 'compact',
      dsl: compact.dsl,
      rawTokens: compact.rawTokens,
      optimizedTokens: compact.optimizedTokens,
      savedTokens: compact.savedTokens,
      savingsPct: compact.savingsPct,
      keptCount: compact.keptCount,
      prunedCount: compact.prunedCount,
      foldedCount: compact.foldedCount,
      snapshot: compact,
    };
  }
}

class IncrementalDiffStrategy implements SnapshotOptimizationStrategy {
  readonly mode: SnapshotMode = 'diff';

  execute(ctx: SnapshotStrategyContext): SnapshotOptimizationOutput {
    const prev = ctx.tracker.getPrevSnapshot(ctx.sessionId, ctx.appName, ctx.cacheContext);
    const diff = diffSnapshots(prev, ctx.elements, {
      viewport: ctx.viewport,
      foldRepeatedItems: ctx.foldRepeatedItems,
    });
    ctx.tracker.setPrevSnapshot(ctx.sessionId, ctx.appName, diff.snapshot, ctx.cacheContext);
    ctx.tracker.recordSnapshot('diff', diff.rawTokens, diff.optimizedTokens);
    return {
      mode: diff.mode,
      effectiveMode: 'diff',
      dsl: diff.dsl,
      rawTokens: diff.rawTokens,
      optimizedTokens: diff.optimizedTokens,
      savedTokens: diff.savedTokens,
      savingsPct: diff.savingsPct,
      keptCount: diff.snapshot.keptCount,
      prunedCount: diff.snapshot.prunedCount,
      foldedCount: diff.foldedCount,
      added: diff.added,
      changed: diff.changed,
      removed: diff.removed,
      snapshot: diff.snapshot,
    };
  }
}

class AutoSnapshotStrategy implements SnapshotOptimizationStrategy {
  readonly mode: SnapshotMode = 'auto';

  execute(ctx: SnapshotStrategyContext): SnapshotOptimizationOutput {
    const prev = ctx.tracker.getPrevSnapshot(ctx.sessionId, ctx.appName, ctx.cacheContext);
    if (!prev) {
      return SNAPSHOT_STRATEGIES.compact.execute(ctx);
    }
    return SNAPSHOT_STRATEGIES.diff.execute(ctx);
  }
}

class IntentTopKStrategy implements SnapshotOptimizationStrategy {
  readonly mode: SnapshotMode = 'topk';

  execute(ctx: SnapshotStrategyContext): SnapshotOptimizationOutput {
    const res = queryTopKElements(ctx.elements, ctx.query, {
      k: ctx.topK,
      viewport: ctx.viewport,
    });
    ctx.tracker.recordSnapshot('topk', res.rawTokens, res.optimizedTokens);
    return {
      mode: 'topk',
      effectiveMode: 'topk',
      query: res.query,
      k: res.k,
      dsl: res.dsl,
      rawTokens: res.rawTokens,
      optimizedTokens: res.optimizedTokens,
      savedTokens: res.savedTokens,
      savingsPct: res.savingsPct,
      keptCount: res.matches.length,
      prunedCount: Math.max(0, ctx.elements.length - res.matches.length),
      foldedCount: 0,
      matches: res.matches,
    };
  }
}

class RawSnapshotStrategy implements SnapshotOptimizationStrategy {
  readonly mode: SnapshotMode = 'raw';

  execute(ctx: SnapshotStrategyContext): SnapshotOptimizationOutput {
    const baseline = compressSnapshot(ctx.elements, {
      viewport: ctx.viewport,
      foldRepeatedItems: false,
    });
    ctx.tracker.recordSnapshot('raw', baseline.rawTokens, baseline.rawTokens);
    return {
      mode: 'raw',
      effectiveMode: 'raw',
      dsl: JSON.stringify(ctx.elements, null, 2),
      rawTokens: baseline.rawTokens,
      optimizedTokens: baseline.rawTokens,
      savedTokens: 0,
      savingsPct: 0,
      keptCount: ctx.elements.length,
      prunedCount: 0,
      foldedCount: 0,
      elements: ctx.elements,
    };
  }
}

export const SNAPSHOT_STRATEGIES: Record<SnapshotMode, SnapshotOptimizationStrategy> = {
  compact: new CompactDslStrategy(),
  diff: new IncrementalDiffStrategy(),
  auto: new AutoSnapshotStrategy(),
  topk: new IntentTopKStrategy(),
  raw: new RawSnapshotStrategy(),
};

/** Facade coordinating strategy dispatch and cumulative telemetry across sessions. */
export class SnapshotOptimizer {
  private readonly tracker: TokenTelemetryTracker;
  private readonly strategies: Record<SnapshotMode, SnapshotOptimizationStrategy>;

  constructor(
    tracker: TokenTelemetryTracker = new TokenTelemetryTracker(),
    strategies: Record<SnapshotMode, SnapshotOptimizationStrategy> = SNAPSHOT_STRATEGIES,
  ) {
    this.tracker = tracker;
    this.strategies = strategies;
  }

  optimize(input: {
    sessionId: string;
    appName: string;
    elements: AxElement[];
    mode?: SnapshotMode;
    query?: string;
    topK?: number;
    viewport?: { x?: number; y?: number; width: number; height: number };
    foldRepeatedItems?: boolean;
    windowId?: string;
    interactiveOnly?: boolean;
    maxDepth?: number;
    ocrFallback?: boolean;
    ocrMode?: string;
    ocrRegion?: { x: number; y: number; width: number; height: number } | string;
    rootRef?: string;
  }): { optimization: SnapshotOptimizationOutput; telemetry: TokenTelemetrySummary } {
    const mode: SnapshotMode =
      input.mode && input.mode in this.strategies ? input.mode : 'auto';
    const strategy = this.strategies[mode];
    const cacheContext: SnapshotCacheContext = {
      windowId: input.windowId,
      interactiveOnly: input.interactiveOnly,
      maxDepth: input.maxDepth,
      ocrFallback: input.ocrFallback,
      ocrMode: input.ocrMode,
      ocrRegion: input.ocrRegion,
      rootRef: input.rootRef,
    };
    const optimization = strategy.execute({
      sessionId: input.sessionId,
      appName: input.appName,
      cacheContext,
      elements: input.elements,
      query: input.query ?? '',
      topK: input.topK ?? 8,
      viewport: input.viewport,
      foldRepeatedItems: input.foldRepeatedItems,
      tracker: this.tracker,
    });
    return {
      optimization,
      telemetry: this.tracker.getSummary(),
    };
  }

  getPrevSnapshot(
    sessionId: string,
    appName: string,
    ctx: SnapshotCacheContext = {},
  ): CompressedSnapshot | null {
    return this.tracker.getPrevSnapshot(sessionId, appName, ctx);
  }

  seedPrevSnapshot(
    sessionId: string,
    appName: string,
    snap: CompressedSnapshot,
    ctx: SnapshotCacheContext = {},
  ): void {
    this.tracker.setPrevSnapshot(sessionId, appName, snap, ctx);
  }

  recordBatch(stepCount: number): TokenTelemetrySummary {
    this.tracker.recordBatch(stepCount);
    return this.tracker.getSummary();
  }

  getTelemetry(): TokenTelemetrySummary {
    return this.tracker.getSummary();
  }
}
