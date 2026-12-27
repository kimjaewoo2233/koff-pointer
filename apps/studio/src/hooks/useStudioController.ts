import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SKIN_PRESETS,
  type AxElement,
  type CursorSkin,
  type DaemonStatus,
  type RunningApp,
  type SkinPresetKey,
  type SnapshotMode,
  type WindowLock,
} from '@koff-pointer/core/browser';

export interface SnapshotOptimization {
  mode: string;
  dsl: string;
  rawTokens: number;
  optimizedTokens: number;
  savedTokens: number;
  savingsPct: number;
  keptCount: number;
  prunedCount: number;
  foldedCount?: number;
  ocrFallbackUsed?: boolean;
  ocrCount?: number;
  ocrError?: string;
  windowId?: string;
  added?: number;
  changed?: number;
  removed?: number;
  matches?: AxElement[];
}

export function useStudioController() {
  const [status, setStatus] = useState<(DaemonStatus & { connected?: boolean }) | null>(null);
  const [sessions, setSessions] = useState<string[]>(['default', 'coder', 'researcher']);
  const [activeSession, setActiveSession] = useState<string>('default');
  const [newSessionName, setNewSessionName] = useState<string>('');
  const [skins, setSkins] = useState<Record<string, CursorSkin>>({
    default: { ...SKIN_PRESETS.amethyst.skin },
    coder: { ...SKIN_PRESETS['mint-coder'].skin },
    researcher: { ...SKIN_PRESETS['cyber-dot'].skin },
  });
  const [syncRealScreen, setSyncRealScreen] = useState<boolean>(true);
  const [demoRunning, setDemoRunning] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  const [axOpen, setAxOpen] = useState<boolean>(false);
  const [apps, setApps] = useState<RunningApp[]>([]);
  const [selectedApp, setSelectedApp] = useState<string>('');
  const [elements, setElements] = useState<AxElement[]>([]);
  const [axLoading, setAxLoading] = useState<boolean>(false);
  const [optMode, setOptMode] = useState<SnapshotMode>('compact');
  const [optQuery, setOptQuery] = useState<string>('');
  const [optResult, setOptResult] = useState<SnapshotOptimization | null>(null);
  const [axView, setAxView] = useState<'elements' | 'dsl'>('elements');
  const [locks, setLocks] = useState<WindowLock[]>([]);

  const syncTimerRef = useRef<number | null>(null);
  const activeSkin = skins[activeSession] ?? SKIN_PRESETS.amethyst.skin;
  const connected = Boolean(status);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2000);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      if (data.ok) setStatus(data);
      else setStatus(null);
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshStatus]);

  const pushSkinToDaemon = useCallback(
    async (sessionId: string, skin: CursorSkin) => {
      try {
        await fetch('/api/cursor/skin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, skin }),
        });
        void refreshStatus();
      } catch {
        // daemon offline
      }
    },
    [refreshStatus],
  );

  const updateActiveSkin = useCallback(
    (patch: Partial<CursorSkin>) => {
      setSkins((prev) => {
        const nextSkin: CursorSkin = {
          ...(prev[activeSession] ?? SKIN_PRESETS.amethyst.skin),
          ...patch,
        };
        if (syncRealScreen) {
          if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
          syncTimerRef.current = window.setTimeout(() => {
            void pushSkinToDaemon(activeSession, nextSkin);
          }, 90);
        }
        return { ...prev, [activeSession]: nextSkin };
      });
    },
    [activeSession, syncRealScreen, pushSkinToDaemon],
  );

  const applyPreset = (key: SkinPresetKey) => {
    const presetSkin = { ...SKIN_PRESETS[key].skin };
    if (activeSession !== 'default' && presetSkin.label === 'koff-pointer') {
      presetSkin.label = activeSession;
    }
    setSkins((prev) => ({ ...prev, [activeSession]: presetSkin }));
    if (syncRealScreen) void pushSkinToDaemon(activeSession, presetSkin);
    notify(`${SKIN_PRESETS[key].name} 스킨 적용됨`);
  };

  const applySkinNow = () => {
    void pushSkinToDaemon(activeSession, activeSkin);
    notify('현재 스킨을 실제 macOS 커서에 반영했습니다');
  };

  const addSession = () => {
    const clean = newSessionName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (!clean || sessions.includes(clean)) return;
    setSessions((prev) => [...prev, clean]);
    const nextSkin = { ...SKIN_PRESETS['solar-ring'].skin, label: clean };
    setSkins((prev) => ({ ...prev, [clean]: nextSkin }));
    setActiveSession(clean);
    setNewSessionName('');
    if (syncRealScreen) void pushSkinToDaemon(clean, nextSkin);
  };

  const hideSession = async () => {
    try {
      await fetch('/api/cursor/hide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSession }),
      });
      notify(`"${activeSession}" 커서 숨김`);
      void refreshStatus();
    } catch {
      notify('데몬에 연결되지 않았습니다');
    }
  };

  const runDemo = async (multi: boolean) => {
    setDemoRunning(true);
    try {
      await pushSkinToDaemon(activeSession, activeSkin);
      const res = await fetch('/api/cursor/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSession, multi }),
      });
      if (!res.ok) throw new Error('데모 실행 실패');
      notify(multi ? '2개 가상 커서 동시 주행 완료' : '가상 커서 주행 테스트 완료');
      void refreshStatus();
    } catch {
      notify('데몬 연결 상태를 확인해 주세요');
    } finally {
      setDemoRunning(false);
    }
  };

  const moveRealCursor = (nx: number, ny: number) => {
    if (!syncRealScreen || !status) return;
    const realX = Math.round(nx * status.screenWidth);
    const realY = Math.round(ny * status.screenHeight);
    void fetch('/api/cursor/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: activeSession,
        x: realX,
        y: realY,
        label: activeSkin.label,
        preset: activeSkin.preset,
      }),
    });
  };

  const loadApps = async () => {
    setAxLoading(true);
    try {
      const res = await fetch('/api/apps');
      const data = await res.json();
      if (data.ok && Array.isArray(data.apps)) {
        setApps(data.apps);
        if (!selectedApp && data.apps[0]) setSelectedApp(data.apps[0].name);
      }
    } finally {
      setAxLoading(false);
    }
  };

  const refreshLocks = useCallback(async () => {
    try {
      const res = await fetch('/api/locks');
      const data = await res.json();
      if (data.ok && Array.isArray(data.locks)) setLocks(data.locks);
    } catch {
      // ignore
    }
  }, []);

  const toggleAxDrawer = () => {
    const next = !axOpen;
    setAxOpen(next);
    if (next) {
      if (apps.length === 0) void loadApps();
      void refreshLocks();
    }
  };

  const runSnapshot = async (overrideMode?: SnapshotMode) => {
    if (!selectedApp) return;
    const mode = overrideMode ?? optMode;
    setAxLoading(true);
    try {
      const res = await fetch('/api/apps/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: activeSession,
          appName: selectedApp,
          interactiveOnly: true,
          mode,
          query: optQuery,
          topK: 8,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        const nextElements: AxElement[] =
          mode === 'topk' && Array.isArray(data.optimization?.matches)
            ? data.optimization.matches
            : (data.elements ?? []);
        setElements(nextElements);
        setOptResult(data.optimization ?? null);
        const pct = data.optimization?.savingsPct ?? 0;
        notify(`${selectedApp} 스캔 완료 (-${pct}% 토큰)`);
      } else {
        notify(data.error ?? '스냅샷 실패');
      }
    } finally {
      setAxLoading(false);
    }
  };

  const toggleLock = async () => {
    if (!selectedApp) return;
    const normalized = selectedApp.trim().toLowerCase();
    const matchesSelected = (l: WindowLock) =>
      l.appKey === normalized || l.appKey.startsWith(`${normalized}#`);
    const existing =
      locks.find((l) => matchesSelected(l) && l.sessionId === activeSession) ??
      locks.find(matchesSelected);
    if (existing && existing.sessionId === activeSession) {
      const hashIdx = existing.appKey.indexOf('#');
      const windowId = hashIdx !== -1 ? existing.appKey.slice(hashIdx + 1) : undefined;
      await fetch('/api/locks/release', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appName: selectedApp, sessionId: activeSession, windowId }),
      });
      notify(`${selectedApp} 잠금 해제`);
    } else {
      const res = await fetch('/api/locks/acquire', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appName: selectedApp, sessionId: activeSession, ttlSec: 30 }),
      });
      const data = await res.json();
      if (data.ok && data.acquired) notify(`${selectedApp} 잠금 (${activeSession})`);
      else notify(`${selectedApp} 잠김: ${data.holder ?? '다른 세션'}`);
    }
    void refreshLocks();
  };

  const runBatchClickSample = async () => {
    if (elements.length < 2) return;
    setAxLoading(true);
    try {
      const first = elements[0]!;
      const second = elements[1]!;
      const res = await fetch('/api/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: activeSession,
          appName: selectedApp || undefined,
          actions: [
            { action: 'click', ref: first.ref, label: first.name || first.ref, mode: 'virtual' },
            { action: 'wait', ms: 120 },
            { action: 'click', ref: second.ref, label: second.name || second.ref, mode: 'virtual' },
          ],
        }),
      });
      const data = await res.json();
      if (data.ok) notify(`배치 클릭 완료 (${data.succeeded}/${data.total}, ${data.totalMs}ms)`);
      else notify(data.error ?? '배치 실행 실패');
    } finally {
      setAxLoading(false);
    }
  };

  const clickAxElement = async (el: AxElement) => {
    try {
      const res = await fetch('/api/apps/click', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: activeSession,
          ref: el.ref,
          label: el.name || el.ref,
        }),
      });
      const data = await res.json();
      if (data.ok) notify(`가상 커서 클릭: ${el.name || el.ref} (${data.method})`);
      else notify(data.error ?? '클릭 실패');
    } catch {
      notify('클릭 요청 실패');
    }
  };

  return {
    connected,
    status,
    toast,
    demoRunning,
    runDemo,
    syncRealScreen,
    setSyncRealScreen,
    moveRealCursor,
    session: {
      sessions,
      activeSession,
      setActiveSession,
      newSessionName,
      setNewSessionName,
      skins,
      activeSkin,
      addSession,
      hideSession,
      updateActiveSkin,
      applyPreset,
      applySkinNow,
    },
    ax: {
      open: axOpen,
      setOpen: setAxOpen,
      toggleDrawer: toggleAxDrawer,
      apps,
      selectedApp,
      setSelectedApp,
      elements,
      loading: axLoading,
      optMode,
      setOptMode,
      optQuery,
      setOptQuery,
      optResult,
      view: axView,
      setView: setAxView,
      locks,
      loadApps,
      refreshLocks,
      runSnapshot,
      toggleLock,
      runBatchClickSample,
      clickElement: clickAxElement,
    },
  };
}
