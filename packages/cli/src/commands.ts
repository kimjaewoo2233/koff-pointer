import {
  AxWakeModeSchema,
  BatchActionSchema,
  canConnectSocket,
  compressSnapshot,
  CursorShapeSchema,
  CursorSkinSchema,
  diffSnapshots,
  executeSelfHealingBatch,
  FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
  isHaltReason,
  KoffPointerClient,
  MotionPresetSchema,
  OcrModeSchema,
  parseOcrRegion,
  probeSocketState,
  queryTopKElements,
  resolveSemanticAnchor,
  resolveSkinPreset,
  SnapshotOptimizer,
  type SnapshotMode,
} from '@koff-pointer/core';
import { runDoctor } from './doctor.js';
import { runPermissionsWizard } from './permissions.js';
import { runSetup } from './setup.js';
import { loadCachedSnapshot, saveCachedSnapshot } from './snapshot-cache.js';
import { readLocalVersionInfo, runSelfUpdate } from './updater.js';

const SUPPORTED_SNAPSHOT_FORMATS = new Set(['json', 'compact', 'diff', 'topk', 'raw', 'auto']);

export class CliArgs {
  constructor(readonly raw: string[]) {}

  get group(): string | undefined {
    return this.raw[0];
  }

  get sub(): string | undefined {
    return this.raw[1];
  }

  arg(index: number): string | undefined {
    return this.raw[index];
  }

  flag(name: string): string | undefined {
    const idx = this.raw.indexOf(name);
    if (idx === -1) return undefined;
    return this.raw[idx + 1];
  }

  has(name: string): boolean {
    return this.raw.includes(name);
  }
}

export interface CliContext {
  client: KoffPointerClient;
  optimizer: SnapshotOptimizer;
}

export type CliCommandHandler = (args: CliArgs, ctx: CliContext) => Promise<boolean>;

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export const handleStatus: CliCommandHandler = async (_args, { client }) => {
  printJson(await client.status());
  return true;
};

export const handleDaemon: CliCommandHandler = async (args, { client }) => {
  const sub = args.sub ?? 'status';
  const socketPath = client.getSocketPath();

  if (sub === 'status') {
    const passive = new KoffPointerClient({ socketPath, autoStart: false });
    try {
      const status = await passive.status();
      printJson({ running: true, ...status });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'EPERM' || code === 'EACCES') {
        throw err;
      }
      printJson({ running: false, socketPath });
    }
    return true;
  }

  if (sub === 'start') {
    const res = await client.ensureDaemon();
    printJson({ running: true, ...res });
    return true;
  }

  if (sub === 'stop') {
    const started = Date.now();
    const probe = await probeSocketState(socketPath);
    if (probe.state === 'denied') {
      throw new Error(
        `Cannot stop koff-pointer daemon at ${socketPath}: ${probe.message ?? probe.code ?? 'permission denied'}`,
      );
    }
    if (probe.state === 'offline') {
      printJson({ stopped: false, alreadyStopped: true, socketPath });
      return true;
    }

    const passive = new KoffPointerClient({ socketPath, autoStart: false });
    await passive.shutdown();

    const deadline = started + 2000;
    let stillRunning = true;
    while (Date.now() < deadline) {
      stillRunning = await canConnectSocket(socketPath, 150);
      if (!stillRunning) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    printJson({
      stopped: !stillRunning,
      socketPath,
      elapsedMs: Date.now() - started,
    });
    if (stillRunning) {
      process.exitCode = 1;
    }
    return true;
  }

  return false;
};

export const handleDoctor: CliCommandHandler = async (args) => {
  const report = await runDoctor({ checkUpdate: args.has('--check-update') });
  if (args.has('--json')) {
    printJson(report);
  } else {
    process.stdout.write(`koff-pointer doctor (expected v${report.expectedVersion})\n`);
    for (const c of report.checks) {
      const badge = c.status === 'ok' ? 'OK  ' : c.status === 'warn' ? 'WARN' : 'FAIL';
      process.stdout.write(`  [${badge}] ${c.label}: ${c.detail}\n`);
      if (c.fixHint) {
        process.stdout.write(`         fix: ${c.fixHint}\n`);
      }
    }
    process.stdout.write(
      `\nOverall: ${report.ok ? (report.hasWarnings ? 'OK (with warnings)' : 'HEALTHY') : 'FAILED'}\n`,
    );
  }
  if (!report.ok) {
    process.exitCode = 1;
  }
  return true;
};

export const handleSetup: CliCommandHandler = async (args, { client }) => {
  const apply = args.has('--apply') && !args.has('--dry-run');
  const uninstall = args.has('--uninstall');
  const targetsFlag = args.flag('--targets');
  const targets = targetsFlag
    ? targetsFlag
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const result = runSetup({ apply, uninstall, targets, socketPath: args.flag('--socket') });
  if (apply || uninstall) {
    const passive = new KoffPointerClient({
      socketPath: args.flag('--socket') ?? client.getSocketPath(),
      autoStart: false,
    });
    await passive.shutdown().catch(() => {});
  }
  if (args.has('--json')) {
    printJson(result);
    return true;
  }

  process.stdout.write(`koff-pointer setup (${result.mode})\n`);
  process.stdout.write(
    `  daemon: ${result.readiness.daemonReady ? 'ready' : 'missing'} (${result.readiness.daemonBinary})\n`,
  );
  process.stdout.write(
    `  mcp:    ${result.readiness.mcpReady ? 'ready' : 'missing'} (${result.readiness.mcpServer})\n`,
  );
  process.stdout.write(
    `  skill:  ${result.readiness.skillReady ? 'ready' : 'missing'} (${result.readiness.skillFile})\n\n`,
  );
  for (const t of result.targets) {
    process.stdout.write(
      `  [${t.action.toUpperCase()}] ${t.label} -> ${t.configPath} (${t.message})\n`,
    );
  }
  if (result.cliShim) {
    process.stdout.write(
      `  cli:    ${result.cliShim.action} (${result.cliShim.shimPath})\n`,
    );
    if (result.mode === 'apply' && !result.cliShim.inPath) {
      process.stdout.write(
        `  tip:    Add ${result.cliShim.shimDir} to your PATH to run 'koff-pointer update' from anywhere.\n`,
      );
    }
  }
  if (result.mode === 'dry-run') {
    process.stdout.write('\nDry-run only. Re-run with --apply to write changes.\n');
  }
  return true;
};

export const handleVersion: CliCommandHandler = async (args) => {
  const info = readLocalVersionInfo();
  if (args.has('--json')) {
    printJson(info);
    return true;
  }
  process.stdout.write(`koff-pointer v${info.version} (${info.commit})\n`);
  return true;
};

export const handleUpdate: CliCommandHandler = async (args, { client }) => {
  const jsonMode = args.has('--json');
  const checkOnly = args.has('--check');
  const rebuild = args.has('--rebuild');
  const noSetup = args.has('--no-setup');
  const force = args.has('--force');
  const branch = args.flag('--branch');
  const targetVersion = args.flag('--target-version');
  const channelFlag = args.flag('--channel');
  const channel =
    args.has('--edge') || channelFlag === 'edge' ? 'edge' : 'stable';

  const result = await runSelfUpdate({
    checkOnly,
    rebuild,
    noSetup,
    force,
    branch,
    channel,
    targetVersion,
    socketPath: client.getSocketPath(),
    onProgress: jsonMode
      ? undefined
      : (msg) => {
          process.stdout.write(`[koff-pointer] ${msg}\n`);
        },
  });

  if (jsonMode) {
    printJson(result);
    return true;
  }

  if (result.mode === 'check') {
    if (result.check.upToDate) {
      process.stdout.write(
        `Up to date: v${result.check.currentVersion} (${result.check.currentCommit}) [channel: ${result.check.channel}, install: ${result.check.installKind}].\n`,
      );
      if (result.check.edgeAheadCommits && result.check.edgeAheadCommits > 0) {
        process.stdout.write(
          `Note: ${result.check.edgeAheadCommits} unreleased commit(s) are on origin/${result.check.branch} (use: koff-pointer update --edge).\n`,
        );
      }
    } else {
      process.stdout.write(
        `Update available: v${result.check.currentVersion} (${result.check.currentCommit}) -> v${result.check.latestVersion} (${result.check.latestCommit}) [channel: ${result.check.channel}].\n`,
      );
      if (result.check.changelog.length > 0) {
        process.stdout.write('\nChanges:\n');
        for (const line of result.check.changelog) {
          process.stdout.write(`  - ${line}\n`);
        }
      }
      process.stdout.write('\nRun: koff-pointer update\n');
    }
    return true;
  }

  if (result.mode === 'noop') {
    process.stdout.write(
      `Already up to date: v${result.toVersion} (${result.toCommit}) [channel: ${result.check.channel}]. Use --rebuild to force or --edge for latest main.\n`,
    );
    return true;
  }

  const shaNote = result.check.checksumVerified ? ', SHA-256 verified' : '';
  process.stdout.write(
    `\nUpdated koff-pointer: v${result.fromVersion} (${result.fromCommit}) -> v${result.toVersion} (${result.toCommit}) [${result.method}${shaNote}]\n`,
  );
  if (result.check.changelog.length > 0) {
    process.stdout.write('\nApplied changes:\n');
    for (const line of result.check.changelog) {
      process.stdout.write(`  - ${line}\n`);
    }
  }
  process.stdout.write(
    '\nNative daemon will auto-reload on next call. Restart AI client apps if MCP schemas or SKILL.md changed.\n',
  );
  return true;
};

export const handleCursor: CliCommandHandler = async (args, { client }) => {
  const sessionId = args.flag('--session') ?? 'default';
  const sub = args.sub;
  const arg1 = args.arg(2);
  const arg2 = args.arg(3);

  if (sub === 'list') {
    printJson(await client.listCursors());
    return true;
  }
  if (sub === 'hide') {
    printJson(await client.hideCursor(args.flag('--session')));
    return true;
  }
  if (sub === 'demo') {
    printJson(await client.demoTour({ sessionId, multi: args.has('--multi') }));
    return true;
  }
  if (sub === 'skin') {
    const presetFlag = args.flag('--preset-skin');
    const base = resolveSkinPreset(presetFlag).skin;
    const shapeFlag = args.flag('--shape');
    const motionFlag = args.flag('--motion');
    const sizeFlag = args.flag('--size');
    const trailFlag = args.flag('--trail');
    const merged = CursorSkinSchema.parse({
      ...base,
      shape: shapeFlag ? CursorShapeSchema.parse(shapeFlag) : base.shape,
      primaryColor: args.flag('--primary') ?? base.primaryColor,
      secondaryColor: args.flag('--secondary') ?? base.secondaryColor,
      size: sizeFlag ? Number(sizeFlag) : base.size,
      trailLength: trailFlag ? Number(trailFlag) : base.trailLength,
      label: args.flag('--label') ?? base.label,
      preset: motionFlag ? MotionPresetSchema.parse(motionFlag) : base.preset,
    });
    printJson(await client.setSkin(sessionId, merged));
    return true;
  }
  if (sub === 'move') {
    const x = Number(arg1);
    const y = Number(arg2);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('Usage: koff-pointer cursor move <x> <y>');
    }
    const motion = args.flag('--motion');
    printJson(
      await client.move({
        sessionId,
        x,
        y,
        label: args.flag('--label'),
        preset: motion ? MotionPresetSchema.parse(motion) : undefined,
      }),
    );
    return true;
  }
  if (sub === 'click') {
    const ref = args.flag('--ref');
    const x = arg1 !== undefined && !arg1.startsWith('--') ? Number(arg1) : undefined;
    const y = arg2 !== undefined && !arg2.startsWith('--') ? Number(arg2) : undefined;
    const res = await client.click({
      sessionId,
      x: Number.isFinite(x) ? x : undefined,
      y: Number.isFinite(y) ? y : undefined,
      ref,
      label: args.flag('--label'),
      mode: args.has('--physical') ? 'physical' : 'virtual',
    });
    if (!res.clicked && isHaltReason(res.method)) {
      process.exitCode = 1;
      printJson({
        ...res,
        halted: true,
        haltReason: res.method,
        retryable: false,
        forbidPhysicalFallback: true,
        directive: FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
      });
      return true;
    }
    printJson(res);
    return true;
  }
  return false;
};

export const handleSession: CliCommandHandler = async (args, { client }) => {
  const sessionId = args.flag('--session') ?? 'default';
  const sub = args.sub;
  const arg1 = args.arg(2);

  if (sub === 'lock') {
    if (!arg1) {
      throw new Error(
        'Usage: koff-pointer session lock <app> [--session <id>] [--window-id <wid>] [--ttl <sec>] [--wait-ms <ms>]',
      );
    }
    const ttlFlag = args.flag('--ttl');
    const windowId = args.flag('--window-id');
    const waitMsFlag = args.flag('--wait-ms');
    printJson(
      await client.lockApp(arg1, sessionId, ttlFlag ? Number(ttlFlag) : 15, {
        windowId,
        waitMs: waitMsFlag ? Number(waitMsFlag) : 0,
      }),
    );
    return true;
  }
  if (sub === 'unlock') {
    const targetApp = arg1 && !arg1.startsWith('--') ? arg1 : undefined;
    const windowId = args.flag('--window-id');
    printJson(await client.unlockApp(targetApp, sessionId, windowId));
    return true;
  }
  if (sub === 'locks') {
    printJson(await client.listLocks());
    return true;
  }
  if (sub === 'pause') {
    printJson(await client.pauseAgents());
    return true;
  }
  if (sub === 'resume') {
    printJson(await client.resumeAgents());
    return true;
  }
  return false;
};

export const handleApp: CliCommandHandler = async (args, { client, optimizer }) => {
  const sub = args.sub;
  const arg1 = args.arg(2);
  const arg2 = args.arg(3);

  if (sub === 'list') {
    printJson(await client.listApps());
    return true;
  }
  if (sub === 'windows') {
    if (!arg1) throw new Error('Usage: koff-pointer app windows <name>');
    printJson(await client.listWindows(arg1));
    return true;
  }
  if (sub === 'launch') {
    if (!arg1) throw new Error('Usage: koff-pointer app launch <name>');
    printJson(await client.launchApp(arg1));
    return true;
  }
  if (sub === 'snapshot') {
    if (!arg1) throw new Error('Usage: koff-pointer app snapshot <name>');
    const sessionId = args.flag('--session') ?? 'default';
    const depthStr = args.flag('--depth');
    const explicitMaxDepth = depthStr ? Number(depthStr) : undefined;
    const maxDepth = explicitMaxDepth ?? 8;
    const maxVisitedStr = args.flag('--max-visited');
    const maxVisited = maxVisitedStr ? Number(maxVisitedStr) : 2000;
    const interactiveOnly = !args.has('--all');
    const ocrFallback = args.has('--ocr');
    const ocrModeRaw = args.flag('--ocr-mode');
    const ocrMode = ocrModeRaw ? OcrModeSchema.parse(ocrModeRaw) : undefined;
    const ocrRegionRaw = args.flag('--ocr-region');
    const ocrRegion = ocrRegionRaw ? parseOcrRegion(ocrRegionRaw) : undefined;
    const rootRef = args.flag('--root-ref')?.trim() || undefined;
    const axWakeRaw = args.flag('--ax-wake');
    const axWake = axWakeRaw ? AxWakeModeSchema.parse(axWakeRaw) : undefined;
    const windowId = args.flag('--window-id');
    const format = args.flag('--format') ?? 'json';

    if (!SUPPORTED_SNAPSHOT_FORMATS.has(format)) {
      throw new Error(
        `Unknown --format "${format}". Valid formats: ${Array.from(SUPPORTED_SNAPSHOT_FORMATS).join(', ')}`,
      );
    }

    const snap = await client.snapshot(arg1, {
      sessionId,
      interactiveOnly,
      ...(explicitMaxDepth !== undefined ? { maxDepth: explicitMaxDepth } : {}),
      maxVisited,
      ocrFallback,
      ...(ocrMode ? { ocrMode } : {}),
      ...(ocrRegion ? { ocrRegion } : {}),
      ...(rootRef ? { rootRef } : {}),
      ...(axWake ? { axWake } : {}),
      windowId,
    });
    if (format === 'json') {
      printJson(snap);
      return true;
    }

    const mode = format as SnapshotMode;
    const effectiveOcrMode =
      snap.ocrMode ?? ocrMode ?? (ocrRegion ? 'force' : ocrFallback ? 'auto' : 'off');
    const ocrRegionKey = ocrRegion
      ? `${ocrRegion.x},${ocrRegion.y},${ocrRegion.width},${ocrRegion.height}`
      : undefined;
    const cacheKey = {
      socketPath: client.getSocketPath(),
      sessionId,
      appName: snap.appName,
      windowId: windowId ?? snap.windowId,
      interactiveOnly,
      maxDepth,
      ocrFallback,
      ocrMode: effectiveOcrMode,
      ocrRegion: ocrRegionKey,
      rootRef,
    };
    const cacheContext = {
      windowId: cacheKey.windowId,
      interactiveOnly,
      maxDepth,
      ocrFallback,
      ocrMode: effectiveOcrMode,
      ocrRegion,
      rootRef,
    };
    const daemonVersion =
      mode === 'auto' || mode === 'diff' || mode === 'compact'
        ? (await client.status().catch(() => null))?.daemonVersion ?? '0.5.4'
        : '0.5.4';

    if (mode === 'auto' || mode === 'diff') {
      const cached = loadCachedSnapshot(cacheKey, {
        daemonVersion,
        appPid: snap.appPid,
      });
      if (cached) {
        optimizer.seedPrevSnapshot(sessionId, snap.appName, cached, cacheContext);
      }

      const kStr = args.flag('--k');
      const { optimization } = optimizer.optimize({
        sessionId,
        appName: snap.appName,
        elements: snap.elements,
        mode,
        query: args.flag('--query') ?? '',
        topK: kStr ? Number(kStr) : 8,
        ...cacheContext,
      });

      if (optimization.snapshot) {
        saveCachedSnapshot(cacheKey, optimization.snapshot, {
          daemonVersion,
          appPid: snap.appPid,
        });
      }

      process.stdout.write(`${optimization.dsl}\n`);
      const ocrTag = snap.ocrFallbackUsed
        ? ` ocr:${snap.ocrCount ?? 0}`
        : snap.ocrSkipReason
          ? ` ocr-skip:${snap.ocrSkipReason}`
          : '';
      const wakeTag = snap.axWakeStatus ? ` wake:${snap.axWakeStatus}` : '';
      const rootTag = rootRef ? ` root:${rootRef}` : '';
      const foldTag = optimization.foldedCount ? ` folded:${optimization.foldedCount}` : '';
      process.stderr.write(
        `[${optimization.mode}] ${optimization.rawTokens} tok -> ${optimization.optimizedTokens} tok (-${optimization.savingsPct}%, kept ${optimization.keptCount}/${snap.count}${rootTag}${foldTag}${ocrTag}${wakeTag})\n`,
      );
      if (snap.ocrError) {
        process.stderr.write(`[ocr-warn] ${snap.ocrError}\n`);
      }
      return true;
    }

    const kStr = args.flag('--k');
    const { optimization } = optimizer.optimize({
      sessionId,
      appName: snap.appName,
      elements: snap.elements,
      mode,
      query: args.flag('--query') ?? '',
      topK: kStr ? Number(kStr) : 8,
      ...cacheContext,
    });
    if (mode === 'compact' && optimization.snapshot) {
      saveCachedSnapshot(cacheKey, optimization.snapshot, {
        daemonVersion,
        appPid: snap.appPid,
      });
    }
    process.stdout.write(`${optimization.dsl}\n`);
    const ocrTag = snap.ocrFallbackUsed
      ? ` ocr:${snap.ocrCount ?? 0}`
      : snap.ocrSkipReason
        ? ` ocr-skip:${snap.ocrSkipReason}`
        : '';
    const wakeTag = snap.axWakeStatus ? ` wake:${snap.axWakeStatus}` : '';
    const rootTag = rootRef ? ` root:${rootRef}` : '';
    const foldTag = optimization.foldedCount ? ` folded:${optimization.foldedCount}` : '';
    process.stderr.write(
      `[${optimization.mode}] ${optimization.rawTokens} tok -> ${optimization.optimizedTokens} tok (-${optimization.savingsPct}%, kept ${optimization.keptCount}/${snap.count}${rootTag}${foldTag}${ocrTag}${wakeTag})\n`,
    );
    if (snap.ocrError) {
      process.stderr.write(`[ocr-warn] ${snap.ocrError}\n`);
    }
    return true;
  }
  if (sub === 'click') {
    const sessionId = args.flag('--session') ?? 'default';
    const windowId = args.flag('--window-id');
    const anchorQuery = args.flag('--anchor');
    const role = args.flag('--role');
    const interactiveOnly = !args.has('--all');

    if (anchorQuery) {
      if (!arg1) {
        throw new Error(
          'Usage: koff-pointer app click <name> [<@eN|@vN>] [--anchor <query>] [--role <role>] [--window-id <wid>] [--all] [--session <id>]',
        );
      }
      const snap = await client.snapshot(arg1, {
        sessionId,
        windowId,
        interactiveOnly,
        ocrFallback: false,
      });
      const resolved = resolveSemanticAnchor(snap.elements, {
        query: anchorQuery,
        ...(role ? { role } : {}),
        minScore: 6,
        minMargin: 1.5,
      });
      if (!resolved.matched || !resolved.ref) {
        printJson({
          clicked: false,
          reason: resolved.reason,
          query: anchorQuery,
          candidates: resolved.candidates,
        });
        process.exitCode = 1;
        return true;
      }
      printJson(
        await client.click({
          sessionId,
          appName: arg1,
          windowId,
          ref: resolved.ref,
          label: anchorQuery.slice(0, 40),
        }),
      );
      return true;
    }

    if (!arg1 || !arg2) {
      throw new Error(
        'Usage: koff-pointer app click <name> <@eN|@vN> [--window-id <wid>] [--all] [--session <id>]',
      );
    }
    await client.snapshot(arg1, {
      sessionId,
      windowId,
      interactiveOnly,
      ocrFallback: arg2.startsWith('@v'),
    });
    printJson(await client.click({ sessionId, appName: arg1, windowId, ref: arg2, label: arg2 }));
    return true;
  }
  return false;
};

export const handleBatch: CliCommandHandler = async (args, { client, optimizer }) => {
  const sessionId = args.flag('--session') ?? 'default';
  const appName = args.flag('--app');
  const windowId = args.flag('--window-id');
  const waitMsFlag = args.flag('--wait-ms');
  const stepsRaw = args.flag('--steps');
  if (!stepsRaw) {
    throw new Error(
      "Usage: koff-pointer batch [--session <id>] [--app <name>] [--window-id <wid>] [--wait-ms <ms>] [--no-heal] --steps '<json>'",
    );
  }
  const parsedRaw = JSON.parse(stepsRaw);
  if (!Array.isArray(parsedRaw) || parsedRaw.length === 0) {
    throw new Error('--steps must be a non-empty JSON array');
  }
  const actions = parsedRaw.map((step) => BatchActionSchema.parse(step));
  const res = await executeSelfHealingBatch(client, optimizer, {
    sessionId,
    appName,
    windowId,
    waitMs: waitMsFlag ? Number(waitMsFlag) : undefined,
    actions,
    autoHeal: !args.has('--no-heal'),
  });
  const haltStep = Array.isArray(res.results)
    ? res.results.find((r) => !r.ok && isHaltReason(r.detail))
    : undefined;
  if (haltStep) {
    process.exitCode = 1;
    printJson({
      ...res,
      halted: true,
      haltReason: haltStep.detail,
      retryable: false,
      forbidPhysicalFallback: true,
      directive: FORBID_PHYSICAL_FALLBACK_DIRECTIVE,
    });
    return true;
  }
  printJson(res);
  return true;
};

export const handleBenchmark: CliCommandHandler = async (args, { client }) => {
  const appName = args.sub;
  if (!appName) throw new Error('Usage: koff-pointer benchmark <app> [--query <q>]');
  const query = args.flag('--query') ?? '7';
  const snap = await client.snapshot(appName, { sessionId: 'benchmark', interactiveOnly: true });
  const compact = compressSnapshot(snap.elements);
  const unchanged = diffSnapshots(compact, snap.elements);
  const mutated = snap.elements.map((el, i) =>
    i === 0 ? { ...el, value: `${el.value || '0'}1` } : el,
  );
  const oneEdit = diffSnapshots(compact, mutated);
  const topk = queryTopKElements(snap.elements, query, { k: 5 });

  printJson({
    appName: snap.appName,
    elementCount: snap.count,
    query,
    results: {
      rawJson: { tokens: compact.rawTokens, savingsPct: 0 },
      compactDsl: {
        tokens: compact.optimizedTokens,
        savedTokens: compact.savedTokens,
        savingsPct: compact.savingsPct,
        prunedCount: compact.prunedCount,
        foldedCount: compact.foldedCount,
      },
      diffUnchanged: {
        tokens: unchanged.optimizedTokens,
        savedTokens: unchanged.savedTokens,
        savingsPct: unchanged.savingsPct,
        dsl: unchanged.dsl,
      },
      diffOneEdit: {
        tokens: oneEdit.optimizedTokens,
        savedTokens: oneEdit.savedTokens,
        savingsPct: oneEdit.savingsPct,
        dsl: oneEdit.dsl,
      },
      topK: {
        tokens: topk.optimizedTokens,
        savedTokens: topk.savedTokens,
        savingsPct: topk.savingsPct,
        matches: topk.matches.map((m) => ({ ref: m.ref, score: m.score, line: m.line })),
      },
    },
  });
  return true;
};

export const handlePermissions: CliCommandHandler = async (args, { client }) => {
  const jsonMode = args.has('--json');
  const ocr = args.has('--ocr');
  const reset = args.has('--reset');
  const persist = args.has('--persist') || args.has('--setup-cert');
  const noOpen = args.has('--no-open');
  const noWait = args.has('--no-wait');
  const timeoutRaw = args.flag('--timeout');
  const timeoutSec = timeoutRaw ? Math.max(5, Math.min(300, Number(timeoutRaw) || 90)) : 90;

  const result = await runPermissionsWizard({
    ocr,
    reset,
    persist,
    noOpen,
    noWait,
    timeoutSec,
    socketPath: client.getSocketPath(),
    client,
    onProgress: jsonMode ? undefined : (msg) => process.stderr.write(`[koff-pointer] ${msg}\n`),
  });

  if (jsonMode) {
    printJson(result);
    if (!result.ok && !result.pending) {
      process.exitCode = 1;
    }
    return true;
  }

  if (result.platform === 'win32') {
    process.stdout.write('Windows requires no manual OS permissions. Ready to use!\n');
    return true;
  }

  if (result.cert) {
    process.stdout.write(
      result.cert.created
        ? `Created & trusted local signing identity "${result.cert.identity}" (re-signed=${result.cert.resigned}).\n`
        : `Reused existing signing identity "${result.cert.identity}" (re-signed=${result.cert.resigned}).\n`,
    );
  }

  if (result.ok) {
    process.stdout.write(
      result.alreadyGranted
        ? `Accessibility permission already granted${ocr ? ' (OCR ready)' : ''}. Ready to use!\n`
        : `Permission granted! KoffPointer is ready to use.\n`,
    );
    return true;
  }

  if (result.pending) {
    process.stdout.write(
      ocr && result.accessibilityGranted
        ? 'Opened Screen Recording settings. Toggle "KoffPointer" ON for optional OCR.\n'
        : 'Opened Accessibility settings. Toggle "KoffPointer" ON (1 switch only).\n',
    );
    return true;
  }

  process.stderr.write(
    'Timed out waiting for permission. Toggle "KoffPointer" ON in System Settings -> Privacy & Security -> Accessibility and re-run.\n',
  );
  process.exitCode = 1;
  return true;
};

export const CLI_COMMANDS: Record<string, CliCommandHandler> = {
  status: handleStatus,
  daemon: handleDaemon,
  doctor: handleDoctor,
  permissions: handlePermissions,
  grant: handlePermissions,
  setup: handleSetup,
  update: handleUpdate,
  upgrade: handleUpdate,
  version: handleVersion,
  cursor: handleCursor,
  session: handleSession,
  app: handleApp,
  batch: handleBatch,
  benchmark: handleBenchmark,
};
