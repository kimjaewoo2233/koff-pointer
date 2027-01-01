import type { KoffPointerClient } from './client.js';
import {
  compressSnapshot,
  createAnchorFromElement,
  resolveSemanticAnchor,
  type SnapshotOptimizer,
} from './optimizer.js';
import type {
  AfterSnapshotOptions,
  BatchAction,
  BatchResult,
  HealedStepInfo,
  SemanticAnchor,
  SnapshotResult,
} from './schema.js';

export const FORBID_PHYSICAL_FALLBACK_DIRECTIVE =
  'STOP. Never fall back to physical mouse/cursor tools (e.g. agent-desktop desktop_click/desktop_mouse_move, computer-use, pyautogui, cliclick, CGEvent, SetCursorPos, SendInput) or focus-stealing scripts; report the halt to the user.';

export function isHaltReason(detail: unknown): detail is string {
  if (typeof detail !== 'string') return false;
  const d = detail.trim();
  return (
    d === 'paused-by-human' ||
    d === 'yielded-to-human' ||
    d === 'blocked-secure-field' ||
    d === 'blocked-secure-event-input' ||
    d === 'blocked-physical-mode-disabled' ||
    d === 'blocked-foreground-activation' ||
    d === 'blocked-target-warped-cursor' ||
    d === 'blocked-target-stole-focus' ||
    d.startsWith('blocked-by-safety-guard') ||
    d === 'non-intrusive-unsupported' ||
    d.startsWith('non-intrusive-unsupported:')
  );
}

export function isRecoverableRefError(detail: unknown): boolean {
  if (typeof detail !== 'string') return false;
  const d = detail.trim();
  return d === 'stale-ref' || d === 'invalid-ref' || d === 'missing coords/ref';
}

export interface SelfHealingBatchParams {
  sessionId?: string;
  appName?: string;
  windowId?: string;
  waitMs?: number;
  actions: BatchAction[];
  stopOnError?: boolean;
  afterSnapshot?: AfterSnapshotOptions;
  autoHeal?: boolean;
}

function getActionAnchor(action: BatchAction): SemanticAnchor | undefined {
  if ('anchor' in action && action.anchor) return action.anchor;
  return undefined;
}

function getActionRef(action: BatchAction): string | undefined {
  if ('ref' in action && typeof action.ref === 'string' && action.ref.trim().length > 0) {
    return action.ref.trim();
  }
  return undefined;
}

function stripAnchor(action: BatchAction): BatchAction {
  if (!('anchor' in action)) return action;
  const copy = { ...(action as Record<string, unknown>) };
  delete copy.anchor;
  return copy as BatchAction;
}

function replaceActionRef(action: BatchAction, newRef: string): BatchAction {
  const copy = stripAnchor(action) as Record<string, unknown>;
  copy.ref = newRef;
  return copy as BatchAction;
}

function makeScopeKey(appName: string, windowId?: string): string {
  return `${appName.trim().toLowerCase()}::${windowId?.trim() ?? ''}`;
}

/**
 * Executes a batch with:
 * 1) Local 0-token pre-resolution for steps carrying an explicit `anchor` without a `ref`
 * 2) Bounded 1-shot stale-ref self-healing retry using cached or explicit semantic anchors
 * 3) Strict zero-retry stop on all safety, human takeover, and non-intrusive halts
 */
export async function executeSelfHealingBatch(
  client: KoffPointerClient,
  optimizer: SnapshotOptimizer,
  params: SelfHealingBatchParams,
): Promise<BatchResult> {
  const sessionId = params.sessionId ?? 'default';
  const stopOnError = params.stopOnError !== false;
  const autoHeal = params.autoHeal !== false;
  const origActions = params.actions;
  const windowId = params.windowId;

  const snapCache = new Map<string, SnapshotResult>();
  const resolvedActions: BatchAction[] = [];
  const healedSteps: HealedStepInfo[] = [];

  // Phase 1: Pre-resolve explicit `anchor` fields without `ref`
  for (let i = 0; i < origActions.length; i++) {
    const step = origActions[i]!;
    const anchor = getActionAnchor(step);
    const ref = getActionRef(step);

    if (anchor && !ref) {
      const targetApp = (step.appName ?? params.appName)?.trim();
      if (!targetApp) {
        return {
          sessionId,
          total: origActions.length,
          succeeded: 0,
          failed: 1,
          totalMs: 0,
          results: [
            {
              index: i,
              action: step.action,
              ok: false,
              detail: 'anchor-requires-app-name',
            },
          ],
          healingContext: {
            failedStepIndex: i,
            reason: 'anchor-requires-app-name',
            query: anchor.query,
            candidates: [],
          },
        };
      }

      const key = makeScopeKey(targetApp, windowId);
      let snap = snapCache.get(key);
      if (!snap) {
        snap = await client.snapshot(targetApp, {
          sessionId,
          windowId,
          interactiveOnly: true,
        });
        snapCache.set(key, snap);
        optimizer.seedPrevSnapshot(
          sessionId,
          snap.appName,
          compressSnapshot(snap.elements),
          {
            windowId: windowId ?? snap.windowId,
            interactiveOnly: true,
            maxDepth: 8,
            ocrFallback: false,
          },
        );
      }

      const resolved = resolveSemanticAnchor(snap.elements, anchor);
      if (!resolved.matched || !resolved.ref) {
        return {
          sessionId,
          total: origActions.length,
          succeeded: 0,
          failed: 1,
          totalMs: 0,
          results: [
            {
              index: i,
              action: step.action,
              ok: false,
              detail: resolved.reason,
            },
          ],
          healingContext: {
            failedStepIndex: i,
            reason: resolved.reason,
            query: anchor.query,
            candidates: resolved.candidates,
          },
        };
      }

      healedSteps.push({
        stepIndex: i,
        newRef: resolved.ref,
        query: anchor.query,
        score: resolved.score,
        margin: resolved.margin,
      });
      resolvedActions.push(replaceActionRef(step, resolved.ref));
    } else {
      resolvedActions.push(stripAnchor(step));
    }
  }

  // Phase 2: Execute batch on daemon
  const initialRes = await client.batch({
    sessionId,
    appName: params.appName,
    windowId,
    waitMs: params.waitMs,
    actions: resolvedActions,
    stopOnError,
    ...(params.afterSnapshot ? { afterSnapshot: params.afterSnapshot } : {}),
  });

  if (initialRes.failed === 0) {
    return healedSteps.length > 0 ? { ...initialRes, healedSteps } : initialRes;
  }

  // Never retry or self-heal if any step hit a safety, human, or non-intrusive halt
  if (initialRes.results.some((r) => !r.ok && isHaltReason(r.detail))) {
    return healedSteps.length > 0 ? { ...initialRes, healedSteps } : initialRes;
  }

  if (!autoHeal) {
    return healedSteps.length > 0 ? { ...initialRes, healedSteps } : initialRes;
  }

  // Phase 3: Bounded 1-shot stale-ref self-healing
  const failedRow = initialRes.results.find((r) => !r.ok);
  if (!failedRow || !isRecoverableRefError(failedRow.detail)) {
    return healedSteps.length > 0 ? { ...initialRes, healedSteps } : initialRes;
  }

  const failedIndex = failedRow.index;
  const origFailedStep = origActions[failedIndex];
  if (!origFailedStep) {
    return healedSteps.length > 0 ? { ...initialRes, healedSteps } : initialRes;
  }

  const failedRef = getActionRef(resolvedActions[failedIndex]!) ?? getActionRef(origFailedStep);
  if (!failedRef || failedRef.startsWith('@v')) {
    return healedSteps.length > 0 ? { ...initialRes, healedSteps } : initialRes;
  }

  const targetApp = (origFailedStep.appName ?? params.appName)?.trim();
  if (!targetApp) {
    return healedSteps.length > 0 ? { ...initialRes, healedSteps } : initialRes;
  }

  const cacheCtx = {
    windowId,
    interactiveOnly: true,
    maxDepth: 8,
    ocrFallback: false,
  };
  const explicitAnchor = getActionAnchor(origFailedStep);
  const prevSnap = optimizer.getPrevSnapshot(sessionId, targetApp, cacheCtx);
  const cachedEl = prevSnap?.entries.get(failedRef)?.element;
  const anchor = explicitAnchor ?? (cachedEl ? createAnchorFromElement(cachedEl) : null);

  if (!anchor) {
    return {
      ...initialRes,
      ...(healedSteps.length > 0 ? { healedSteps } : {}),
      healingContext: {
        failedStepIndex: failedIndex,
        failedRef,
        reason: 'no-anchor-source',
        candidates: [],
      },
    };
  }

  const freshSnap = await client.snapshot(targetApp, {
    sessionId,
    windowId,
    interactiveOnly: true,
  });
  optimizer.seedPrevSnapshot(
    sessionId,
    freshSnap.appName,
    compressSnapshot(freshSnap.elements),
    {
      windowId: windowId ?? freshSnap.windowId,
      interactiveOnly: true,
      maxDepth: 8,
      ocrFallback: false,
    },
  );

  const healed = resolveSemanticAnchor(freshSnap.elements, anchor);
  if (!healed.matched || !healed.ref) {
    return {
      ...initialRes,
      ...(healedSteps.length > 0 ? { healedSteps } : {}),
      healingContext: {
        failedStepIndex: failedIndex,
        failedRef,
        reason: healed.reason,
        query: anchor.query,
        candidates: healed.candidates,
      },
    };
  }

  const remainingActions: BatchAction[] = [];
  for (let i = failedIndex; i < resolvedActions.length; i++) {
    const cur = resolvedActions[i]!;
    const curApp = (origActions[i]!.appName ?? params.appName)?.trim();
    const curRef = getActionRef(cur);
    if (curRef === failedRef && curApp?.toLowerCase() === targetApp.toLowerCase()) {
      remainingActions.push(replaceActionRef(cur, healed.ref));
    } else {
      remainingActions.push(cur);
    }
  }

  const retryRes = await client.batch({
    sessionId,
    appName: params.appName,
    windowId,
    waitMs: params.waitMs,
    actions: remainingActions,
    stopOnError,
    ...(params.afterSnapshot ? { afterSnapshot: params.afterSnapshot } : {}),
  });

  const priorRows = initialRes.results.filter((r) => r.index < failedIndex);
  const remappedRetryRows = retryRes.results.map((r) => ({
    ...r,
    index: failedIndex + r.index,
  }));
  const mergedResults = [...priorRows, ...remappedRetryRows];
  const succeeded = mergedResults.filter((r) => r.ok).length;
  const failed = mergedResults.filter((r) => !r.ok).length;

  healedSteps.push({
    stepIndex: failedIndex,
    oldRef: failedRef,
    newRef: healed.ref,
    query: anchor.query,
    score: healed.score,
    margin: healed.margin,
  });

  return {
    sessionId,
    total: origActions.length,
    succeeded,
    failed,
    totalMs: initialRes.totalMs + retryRes.totalMs,
    results: mergedResults,
    ...(retryRes.afterSnapshot ? { afterSnapshot: retryRes.afterSnapshot } : {}),
    healedSteps,
    ...(retryRes.healingContext ? { healingContext: retryRes.healingContext } : {}),
  };
}
