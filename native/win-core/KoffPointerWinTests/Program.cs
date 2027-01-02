using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using KoffPointerWinCore;

namespace KoffPointerWinTests;

internal static class Program
{
    private static int _passed;

    private static void AssertTrue(bool cond, string msg)
    {
        if (!cond) throw new Exception($"Assertion failed: {msg}");
    }

    private static void AssertEqual<T>(T actual, T expected, string msg)
    {
        if (!EqualityComparer<T>.Default.Equals(actual, expected))
        {
            throw new Exception($"Assertion failed: {msg} (expected={expected}, actual={actual})");
        }
    }

    private static void Run(string name, Action test)
    {
        test();
        _passed++;
        Console.WriteLine($"  [PASS] {name}");
    }

    private static void TestMotionPhysics()
    {
        AssertEqual(MotionPhysics.MinimumJerk(0), 0.0, "mj(0)");
        AssertEqual(MotionPhysics.MinimumJerk(1), 1.0, "mj(1)");
        AssertEqual(MotionPhysics.ParamsFor(MotionPreset.Human).MaxMs, 680.0, "human maxMs aligned");
        AssertEqual(MotionPhysics.ParamsFor(MotionPreset.Precise).MaxMs, 760.0, "precise maxMs aligned");
        AssertEqual(MotionPhysics.ParamsFor(MotionPreset.Swift).MaxMs, 320.0, "swift maxMs aligned");
        AssertTrue(MotionPhysics.ComputeDurationMs(900, 40, MotionPreset.Human) > MotionPhysics.ComputeDurationMs(120, 40, MotionPreset.Human), "Fitts monotonic");
        var pts = MotionPhysics.GeneratePath(new PointD(100, 200), new PointD(700, 200), MotionPreset.Human, 44, 120, 1.0, 0.0);
        AssertTrue(pts.Count > 20, "curved path count");
        var maxDev = 0.0;
        foreach (var s in pts) maxDev = Math.Max(maxDev, Math.Abs(s.Point.Y - 200));
        AssertTrue(maxDev > 15.0, "curved deviation > 15");

        // Sub-frame linear interpolation & monotonic hintIndex
        var hint = 0;
        var a = pts[4];
        var b = pts[5];
        var mid = MotionPhysics.SamplePath(pts, (a.ElapsedSec + b.ElapsedSec) * 0.5, ref hint);
        AssertTrue(!mid.Finished, "mid not finished");
        AssertEqual(hint, 5, "hint advanced to 5");
        AssertTrue(Math.Abs(mid.Point.X - (a.Point.X + b.Point.X) * 0.5) < 0.01, "mid x lerp");
        AssertTrue(Math.Abs(mid.Point.Y - (a.Point.Y + b.Point.Y) * 0.5) < 0.01, "mid y lerp");
        var done = MotionPhysics.SamplePath(pts, pts[^1].ElapsedSec + 0.5, ref hint);
        AssertTrue(done.Finished, "terminal finished");
        AssertTrue(Math.Abs(done.Point.X - 700.0) < 0.001 && Math.Abs(done.Point.Y - 200.0) < 0.001, "terminal exact");
    }

    private static void TestRefStore()
    {
        var store = new RefStore(ttlSec: 10.0, maxSessions: 2);
        store.MergeOcrEntries("s1", "Blender", new Dictionary<string, BoundsDTO> { ["@v1"] = new(10, 20, 100, 40) }, windowId: "w1", nowMono: 100);
        store.MergeOcrEntries("s1", "Blender", new Dictionary<string, BoundsDTO> { ["@v1"] = new(50, 60, 100, 40) }, windowId: "w2", nowMono: 100);
        store.MergeOcrEntries("s1", "Chrome", new Dictionary<string, BoundsDTO> { ["@v1"] = new(300, 400, 80, 30) }, nowMono: 100);
        var b1 = store.GetTarget("@v1", "s1", "Blender", windowId: "w1", nowMono: 100) as CachedTarget.Ocr;
        var b2 = store.GetTarget("@v1", "s1", "Blender", windowId: "w2", nowMono: 100) as CachedTarget.Ocr;
        var c = store.GetTarget("@v1", "s1", "Chrome", nowMono: 100) as CachedTarget.Ocr;
        AssertTrue(b1 != null && b1.Bounds.X == 10, "Blender w1 OCR ref");
        AssertTrue(b2 != null && b2.Bounds.X == 50, "Blender w2 OCR ref");
        AssertTrue(c != null && c.Bounds.X == 300, "Chrome OCR ref");
        AssertTrue(store.GetTarget("@v1", "s2", "Blender", nowMono: 100) == null, "cross-session isolation");
        AssertTrue(store.GetTarget("@v1", "s1", "Notepad", nowMono: 100) == null, "no cross-app fallback");

        // LRU eviction (>2 non-default sessions)
        store.MergeOcrEntries("s2", "App", new Dictionary<string, BoundsDTO> { ["@v1"] = new(1, 2, 3, 4) }, nowMono: 101);
        store.MergeOcrEntries("s3", "App", new Dictionary<string, BoundsDTO> { ["@v1"] = new(5, 6, 7, 8) }, nowMono: 102);
        AssertTrue(store.GetTarget("@v1", "s1", "Chrome", nowMono: 102) == null, "LRU evicted s1");
        AssertTrue(store.GetTarget("@v1", "s3", "App", nowMono: 102) != null, "s3 kept");

        // TTL eviction
        store.EvictExpired(nowMono: 120);
        AssertEqual(store.ScopeCount(), 0, "TTL evicted all");
    }

    private static void TestWindowLockScheduler()
    {
        var scheduler = new WindowLockScheduler();
        var a = scheduler.Acquire("Chrome", "s1", 5, "101");
        AssertTrue(a.Acquired && a.AppKey == "chrome#101", "lock 101");
        var b = scheduler.Acquire("Chrome", "s2", 5, "202");
        AssertTrue(b.Acquired, "lock 202 concurrent");
        var c = scheduler.Acquire("Chrome", "s3", 5);
        AssertTrue(!c.Acquired, "app-wide conflict");

        using var done = new ManualResetEventSlim(false);
        var woke = false;
        Task.Run(() =>
        {
            var r = scheduler.Acquire("Chrome", "s4", 5, "101", 2000);
            woke = r.Acquired;
            done.Set();
        });
        Thread.Sleep(120);
        scheduler.Release("Chrome", "101", "s1");
        AssertTrue(done.Wait(1500) && woke, "waiter wakes on release");

        // Exact scope release preserves window lock
        scheduler.Acquire("Edge", "s1", 10, "w1");
        var appWide = scheduler.Acquire("Edge", "s1", 10, null);
        AssertTrue(appWide.Acquired && !appWide.Renewed, "edge app-wide acquired");
        scheduler.Release("Edge", null, "s1", exactScopeOnly: true);
        AssertTrue(scheduler.ListLocks().Exists(l => l.AppKey == "edge#w1"), "edge#w1 preserved");

        // Dynamic batch TTL sums wait + wait_for + afterSnapshot budget
        var ttl = RpcRouter.ComputeBatchTtlSec(new[]
        {
            new BatchActionDTO { Action = "wait", Ms = 3000 },
            new BatchActionDTO { Action = "wait_for", TimeoutMs = 10000 },
        });
        AssertTrue(ttl >= 26.0, $"dynamic TTL includes wait/wait_for: {ttl}");
        var ttlAfter = RpcRouter.ComputeBatchTtlSec(new[] { new BatchActionDTO { Action = "wait", Ms = 100 } }, hasAfterSnapshot: true, afterOcr: false);
        var ttlAfterOcr = RpcRouter.ComputeBatchTtlSec(new[] { new BatchActionDTO { Action = "wait", Ms = 100 } }, hasAfterSnapshot: true, afterOcr: true);
        AssertTrue(ttlAfter >= 15.0 && ttlAfterOcr >= ttlAfter, "afterSnapshot TTL budget monotonic");
    }

    private static void TestHumanTakeoverRefCount()
    {
        var mon = new HumanTakeoverMonitor(new Dictionary<string, string?>());
        AssertEqual(mon.MoveThresholdPx, 24.0, "default 24px threshold");
        AssertTrue(!mon.IsSyntheticInputActive(), "initially inactive");
        mon.BeginSyntheticInput();
        mon.BeginSyntheticInput();
        AssertTrue(mon.IsSyntheticInputActive(), "depth 2");
        mon.EndSyntheticInput();
        AssertTrue(mon.IsSyntheticInputActive(), "depth 1");
        mon.EndSyntheticInput();
        AssertTrue(!mon.IsSyntheticInputActive(), "depth 0");

        var mon2 = new HumanTakeoverMonitor(new Dictionary<string, string?>());
        mon2.RecordSample(100, 100, 10.0);
        mon2.RecordSample(115, 100, 10.1);
        AssertTrue(!mon2.State(1.25, 10.2).HumanActive, "15px < 24px");
        mon2.RecordSample(130, 100, 10.3);
        var active = mon2.State(1.25, 10.4);
        AssertTrue(!active.Paused && active.HumanActive, "independent humanActive");
        AssertTrue(mon2.ShouldBlockAgentInput(1.25, 10.4), "shouldBlockAgentInput true");
        mon2.SetPaused(true);
        var paused = mon2.State(1.25, 20.0);
        AssertTrue(paused.Paused && !paused.HumanActive, "independent paused after hold");

        var custom = new HumanTakeoverMonitor(new Dictionary<string, string?> { ["KOFF_POINTER_TAKEOVER_PX"] = "50" });
        AssertEqual(custom.MoveThresholdPx, 50.0, "env threshold override");

        var fg = new ForegroundFocusGuard();
        AssertTrue(fg.TryEnter("a"), "enter a");
        AssertTrue(fg.TryEnter("a"), "reenter a");
        AssertTrue(!fg.TryEnter("b"), "block b");
        fg.Exit("a");
        AssertTrue(!fg.TryEnter("b"), "still blocked b");
        fg.Exit("a");
        AssertTrue(fg.TryEnter("b"), "enter b after exit");
    }

    private static void TestUiaBridgeParityHelpersAndSecurity()
    {
        // Cycle dedup helper
        var unique = UiaBridge.FilterUniqueVisitKeys(new[] { "rid:1,2", "rid:3,4", "rid:1,2", "rid:5" });
        AssertEqual(unique.Count, 3, "unique visit keys");

        // Normalized virtual desktop coords
        var (ax0, ay0) = UiaBridge.ToVirtualAbsoluteCoords(0, 0, 0, 0, 1920, 1080);
        var (ax1, ay1) = UiaBridge.ToVirtualAbsoluteCoords(1919, 1079, 0, 0, 1920, 1080);
        AssertEqual(ax0, 0, "origin abs x");
        AssertEqual(ay0, 0, "origin abs y");
        AssertEqual(ax1, 65535, "max abs x");
        AssertEqual(ay1, 65535, "max abs y");

        // Cumulative WHEEL_DELTA scaling (120 / 40px = 3x), dx > 0 right, dy < 0 down
        var deltas = UiaBridge.ComputeWheelStepDeltas(40, -80, 4);
        var sumX = 0;
        var sumY = 0;
        foreach (var (sx, sy) in deltas) { sumX += sx; sumY += sy; }
        AssertEqual(sumX, 120, "horizontal WHEEL_DELTA sum");
        AssertEqual(sumY, -240, "vertical WHEEL_DELTA sum");

        // Password focus guard blocks target-scoped ref-less TypeText and PressKey
        var coord = new SessionCoordinator();
        var guardObj = new SafetyGuard(new Dictionary<string, string?>());
        var uia = new UiaBridge(
            coord,
            guardObj,
            new RefStore(),
            new WindowsOcrBridge(),
            focusedPasswordProbe: () => true,
            targetAppResolver: name => name == "Notepad" ? (1234, new IntPtr(0x1001)) : null
        );
        var tRes = uia.TypeText("s1", null, "secret123", appName: "Notepad");
        AssertTrue(!tRes.Typed && tRes.Reason == "blocked-secure-field", $"TypeText password blocked: {tRes.Reason}");
        var kRes = uia.PressKey("a", Array.Empty<string>(), "s1", appName: "Notepad");
        AssertTrue(!kRes.Pressed && kRes.Reason == "blocked-secure-field", $"PressKey password blocked: {kRes.Reason}");

        // Preflight blocks denied app BEFORE moving cursor
        using var comp = new OverlayCompositor(coord, headless: true);
        var startX = comp.ListCursors()[0].X;
        var ctx = new DaemonContext(@"\\.\pipe\kp-pre-test", comp, uia, coord, guardObj, new RefStore(), new WindowsOcrBridge(), () => 1.0);
        var router = RpcRouter.MakeDefault(ctx);
        var req = new RpcRequest
        {
            Id = "pre1",
            Cmd = "click",
            SessionId = "default",
            AppName = "1Password",
            X = 50,
            Y = 60,
        };
        var resp = router.Dispatch(req);
        AssertTrue(resp.Ok, "preflight returns structured ok");
        AssertEqual(comp.ListCursors()[0].X, startX, "cursor did not move on blocked target");

        // Fail-closed windowId parsing and snapshot rejection
        AssertTrue(!UiaBridge.TryParseWindowHandle("not-a-handle", out _), "reject non-numeric hwnd");
        AssertTrue(!UiaBridge.TryParseWindowHandle("0", out _), "reject zero hwnd");
        AssertTrue(!UiaBridge.TryParseWindowHandle("-5", out _), "reject negative hwnd");
        AssertTrue(UiaBridge.TryParseWindowHandle("123456", out var parsedHwnd) && parsedHwnd == new IntPtr(123456), "parse valid hwnd");
        var missingWin = uia.Snapshot("s1", "notepad", preferredWindowId: "999999999");
        AssertTrue(missingWin.Error != null && missingWin.Error.Contains("window-not-found"), $"fail-closed window-not-found: {missingWin.Error}");

        // Batch rejects afterSnapshot without appName and omits afterSnapshot when paused
        var noAppBatch = router.Dispatch(new RpcRequest
        {
            Id = "ab1",
            Cmd = "batch",
            Actions = new List<BatchActionDTO> { new() { Action = "wait", Ms = 10 } },
            AfterSnapshot = new AfterSnapshotRequestDTO { Mode = "auto" },
        });
        AssertTrue(!noAppBatch.Ok && (noAppBatch.Error ?? "").Contains("afterSnapshot requires appName"), "afterSnapshot requires appName");

        coord.Takeover.SetPaused(true);
        var pausedBatch = router.Dispatch(new RpcRequest
        {
            Id = "ab2",
            Cmd = "batch",
            AppName = "notepad",
            Actions = new List<BatchActionDTO> { new() { Action = "type", Text = "hi" } },
            AfterSnapshot = new AfterSnapshotRequestDTO { Mode = "auto" },
        });
        AssertTrue(pausedBatch.Ok && (pausedBatch.Data == null || !pausedBatch.Data.ContainsKey("afterSnapshot")), "afterSnapshot omitted on paused halt");
        coord.Takeover.SetPaused(false);
    }

    private static void TestWindowsStrictNonIntrusiveParityAndRefDiagnose()
    {
        // RefStore.DiagnoseMiss semantics
        var store = new RefStore(ttlSec: 60.0, maxSessions: 8);
        AssertEqual(store.DiagnoseMiss("@v99", "s1", "Chrome", "w1", nowMono: 100), "invalid-ref", "empty store invalid-ref");
        store.MergeOcrEntries("s1", "Chrome", new Dictionary<string, BoundsDTO> { ["@v1"] = new(1, 2, 3, 4) }, windowId: "w1", nowMono: 100);
        store.MergeOcrEntries("s2", "Chrome", new Dictionary<string, BoundsDTO> { ["@v2"] = new(5, 6, 7, 8) }, windowId: "w2", nowMono: 100);
        AssertEqual(store.DiagnoseMiss("@v1", "s1", "Chrome", "w2", nowMono: 101), "window-mismatch", "window-mismatch");
        var sessMiss = store.DiagnoseMiss("@v2", "s1", "Chrome", "w1", nowMono: 101);
        AssertEqual(sessMiss, "session-mismatch", "session-mismatch");
        AssertTrue(!sessMiss.Contains("s2", StringComparison.Ordinal), "no session id leak");
        AssertEqual(store.DiagnoseMiss("@v99", "s1", "Chrome", "w1", nowMono: 101), "stale-ref", "stale-ref");
        AssertEqual(store.DiagnoseMiss("@v99", "s1", "Other", null, nowMono: 101), "invalid-ref", "unknown app invalid-ref");

        // Pattern ordering & WM_KEY lParam helpers
        AssertEqual(UiaBridge.SemanticPatternOrder("checkbox")[0], "Toggle", "checkbox prefers Toggle");
        AssertEqual(UiaBridge.SemanticPatternOrder("tab")[0], "SelectionItem", "tab prefers SelectionItem");
        AssertEqual(UiaBridge.SemanticPatternOrder("menubutton")[0], "ExpandCollapse", "menubutton prefers ExpandCollapse");
        AssertEqual(UiaBridge.SemanticPatternOrder("slider")[0], "RangeValue", "slider prefers RangeValue");
        AssertEqual(UiaBridge.SemanticPatternOrder("button")[0], "Invoke", "button prefers Invoke");

        var (downLp, upLp) = UiaBridge.BuildKeyMessageLParams(0x41, 0x1E, isSysKey: false);
        AssertTrue((downLp.ToInt64() & 1L) == 1L, "down repeat count 1");
        AssertTrue((upLp.ToInt64() & (1L << 31)) != 0L, "up transition bit set");

        // Strict non-intrusive mode: physical disabled, activate:true disabled, missing appName fail-closed, drag unsupported
        var coord = new SessionCoordinator();
        var guardObj = new SafetyGuard(new Dictionary<string, string?>());
        var refStore = new RefStore();
        refStore.MergeOcrEntries("s1", "CanvasApp", new Dictionary<string, BoundsDTO> { ["@v1"] = new(10, 10, 40, 20) });
        var uia = new UiaBridge(
            coord,
            guardObj,
            refStore,
            new WindowsOcrBridge(),
            focusedPasswordProbe: () => false,
            targetAppResolver: name => name == "Notepad" ? (1234, new IntPtr(0x1001)) : null
        );
        using var comp = new OverlayCompositor(coord, headless: true);
        comp.ShowCursor("s-pre", new PointD(50, 50), "p", pinned: false);
        var ctx = new DaemonContext(@"\\.\pipe\kp-ni-test", comp, uia, coord, guardObj, refStore, new WindowsOcrBridge(), () => 1.0);
        var router = RpcRouter.MakeDefault(ctx);

        AssertEqual(uia.PerformClick("s1", null, 10, 20, null, "physical").Method, "blocked-physical-mode-disabled", "click physical blocked");
        AssertEqual(uia.PerformDoubleClick("s1", null, 10, 20, null, "physical").Method, "blocked-physical-mode-disabled", "dblclick physical blocked");
        AssertEqual(uia.PerformRightClick("s1", null, 10, 20, null, "physical").Method, "blocked-physical-mode-disabled", "rightclick physical blocked");
        AssertEqual(uia.PerformScroll("s1", null, 10, 20, null, 0, -40, mode: "physical").Detail, "blocked-physical-mode-disabled", "scroll physical blocked");
        AssertEqual(uia.PerformDrag("s1", null, new PointD(1, 2), new PointD(30, 40), mode: "physical").Detail, "blocked-physical-mode-disabled", "drag physical blocked");

        AssertEqual(uia.LaunchApp("notepad", activate: true).Reason, "blocked-foreground-activation", "launch activate blocked");
        var launchResp = router.Dispatch(new RpcRequest { Id = "la1", Cmd = "launch_app", AppName = "notepad", Activate = true });
        AssertTrue(!launchResp.Ok && launchResp.Error == "blocked-foreground-activation", "rpc launch activate blocked");

        AssertEqual(uia.PerformClick("s1", null, 10, 20, null, null).Method, "non-intrusive-unsupported:missing-target-app", "click missing app");
        AssertEqual(uia.PerformDoubleClick("s1", null, 10, 20, null, null).Method, "non-intrusive-unsupported:missing-target-app", "dblclick missing app");
        AssertEqual(uia.PerformRightClick("s1", null, 10, 20, null, null).Method, "non-intrusive-unsupported:missing-target-app", "rightclick missing app");
        AssertEqual(uia.PerformScroll("s1", null, 10, 20, null, 0, -40).Detail, "non-intrusive-unsupported:missing-target-app", "scroll missing app");
        AssertEqual(uia.TypeText("s1", null, "hi", null).Reason, "non-intrusive-unsupported:missing-target-app", "type missing app");
        AssertEqual(uia.PressKey("a", Array.Empty<string>(), "s1", null).Reason, "non-intrusive-unsupported:missing-target-app", "key missing app");
        AssertEqual(uia.PerformDrag("s1", "Notepad", new PointD(1, 2), new PointD(30, 40)).Detail, "non-intrusive-unsupported:drag", "drag unsupported");

        // scroll_into_view validation
        AssertEqual(uia.PerformScroll("s1", "Notepad", null, null, null, 0, 0).Detail, "missing-scroll-delta", "dx=0 dy=0 no ref rejected");
        AssertEqual(uia.PerformScroll("s1", null, null, null, "@v1", 0, 0).Detail, "non-intrusive-unsupported:ocr-target", "dx=0 dy=0 ocr ref rejected");

        // Router short-circuits physical click BEFORE moving cursor & omits afterSnapshot on R1 halts
        var physResp = router.Dispatch(new RpcRequest { Id = "cp1", Cmd = "click", SessionId = "s-pre", X = 900, Y = 700, Mode = "physical" });
        AssertTrue(physResp.Ok && (string?)physResp.Data?["method"] == "blocked-physical-mode-disabled", "rpc click physical blocked");
        var cur = comp.ListCursors().Find(c => c.SessionId == "s-pre");
        AssertTrue(cur != null && Math.Abs(cur.X - 50.0) < 0.1, "cursor did not move on blocked physical click");

        var dragBatch = router.Dispatch(new RpcRequest
        {
            Id = "bd1",
            Cmd = "batch",
            SessionId = "s-pre",
            AppName = "Notepad",
            Actions = new List<BatchActionDTO> { new() { Action = "drag", FromX = 10, FromY = 10, ToX = 200, ToY = 200 } },
            AfterSnapshot = new AfterSnapshotRequestDTO { Mode = "auto" },
        });
        AssertTrue(dragBatch.Ok && (dragBatch.Data == null || !dragBatch.Data.ContainsKey("afterSnapshot")), "afterSnapshot omitted on non-intrusive drag halt");

        // Legacy MSAA / NonClient cursor-risk proxy detection
        AssertTrue(UiaBridge.IsCursorRiskUiaProvider("NonClient Area Provider", "Close", ""), "NonClient flagged");
        AssertTrue(UiaBridge.IsCursorRiskUiaProvider("MSAA Proxy (unmanaged: OLEACC.dll)", "Close", ""), "MSAA Close flagged");
        AssertTrue(UiaBridge.IsCursorRiskUiaProvider("MSAA Proxy", "", "#32768"), "MSAA popup menu flagged");
        AssertTrue(!UiaBridge.IsCursorRiskUiaProvider("Microsoft: WinForms Provider", "btnSave", "Button"), "normal WinForms safe");
        AssertTrue(UiaBridge.IsCursorRiskUiaProvider(null, "Close", "", ""), "WPF UIA fallback NonClient Close flagged");
        AssertTrue(!UiaBridge.IsCursorRiskUiaProvider(null, "Close", "Button", "WPF"), "WPF app Close button not flagged");
        AssertTrue(UiaBridge.IsCursorRiskUiaProvider(null, "Help", "", "Win32"), "Win32 non-client Help flagged");
        AssertTrue(UiaBridge.IsCursorRiskUiaProvider(null, "", "", "Win32", "ControlType.TitleBar"), "Win32 TitleBar flagged");
        AssertTrue(!UiaBridge.IsCursorRiskUiaProvider(null, "Close", "Button", "Win32"), "Win32 client Close button allowed");

        // PhysicalCursorGuard warp tripwire
        var targetBounds = new BoundsDTO(400, 300, 120, 40);
        AssertTrue(UiaBridge.DidTargetWarpPhysicalCursor((100, 100), (450, 320), targetBounds, 15.0), "warp into target detected");
        AssertTrue(!UiaBridge.DidTargetWarpPhysicalCursor((100, 100), (101, 100), targetBounds, 15.0), "motionless not warp");
        AssertTrue(!UiaBridge.DidTargetWarpPhysicalCursor((100, 100), (450, 320), targetBounds, 250.0), "slow move not warp");
        AssertTrue(!UiaBridge.DidTargetWarpPhysicalCursor((100, 100), (900, 700), targetBounds, 15.0), "move outside target not warp");

        // Status RPC strict non-intrusive v2 metadata
        var statusResp = router.Dispatch(new RpcRequest { Id = "st-ni", Cmd = "status" });
        AssertTrue(statusResp.Ok, "status ok");
        AssertEqual((bool?)statusResp.Data?["strictNonIntrusive"], true, "strictNonIntrusive true");
        AssertEqual((int?)statusResp.Data?["nonIntrusivePolicyVersion"], 2, "policy v2");

        // request_permissions RPC contract (zero OS prompts required on Windows)
        var permResp = router.Dispatch(new RpcRequest { Id = "rp-1", Cmd = "request_permissions", PromptAccessibility = false, PromptScreenRecording = false });
        AssertTrue(permResp.Ok, "request_permissions ok");
        AssertEqual((bool?)permResp.Data?["promptedAccessibility"], false, "promptedAccessibility false on Windows");
        AssertEqual((bool?)permResp.Data?["promptedScreenRecording"], false, "promptedScreenRecording false on Windows");
        AssertEqual((string?)permResp.Data?["bundleIdentifier"], "koff-pointer-daemon", "Windows bundleIdentifier");

        // ForegroundFocusTripwire & keyboard/hardware input takeover detection
        AssertTrue(UiaBridge.DidTargetStealForegroundFocus(100, 200, 200, 40.0), "focus theft detected");
        AssertTrue(!UiaBridge.DidTargetStealForegroundFocus(200, 200, 200, 40.0), "already foreground not theft");
        AssertTrue(!UiaBridge.DidTargetStealForegroundFocus(100, 300, 200, 40.0), "unrelated app focus switch not theft");
        AssertTrue(!UiaBridge.DidTargetStealForegroundFocus(100, 200, 200, 500.0), "slow focus change not theft");

        var kbMon = new HumanTakeoverMonitor(new Dictionary<string, string?>());
        kbMon.RecordHardwareInputTick(1000, 6000, 10.0); // stale baseline re-seed (idleMs=5000 >= 1250)
        AssertTrue(!kbMon.State(1.25, 10.1).HumanActive, "initial key tick baseline stays inactive");
        kbMon.RecordHardwareInputTick(1100, 1200, 11.0); // idleMs=100 < 1250
        AssertTrue(kbMon.State(1.25, 11.1).HumanActive, "fresh hardware input tick flips HumanActive");
        AssertTrue(!kbMon.State(1.25, 12.5).HumanActive, "HumanActive expires after hold window");
        kbMon.RecordHardwareInputTick(2000, 7000, 20.0); // idleMs=5000 >= 1250
        AssertTrue(!kbMon.State(1.25, 20.0).HumanActive, "stale hardware input tick re-baselines silently");
    }

    private static void TestCursorRendererSvgAndOverlayEviction()
    {
        var relSvg = "M 4 4 l 10 0 l 0 10 q 0 6 -6 6 c -4 0 -4 -6 -4 -10 z";
        using var p1 = CursorRenderer.ParseSvgPathForTesting(relSvg);
        AssertTrue(p1 != null && p1.PointCount > 4, "relative SVG parsed");
        var countBefore = CursorRenderer.SvgCacheCountForTesting();
        using var p2 = CursorRenderer.ParseSvgPathForTesting(relSvg);
        AssertTrue(p2 != null, "cached SVG returned");
        AssertEqual(CursorRenderer.SvgCacheCountForTesting(), countBefore, "SVG cache hit did not grow count");

        using var comp = new OverlayCompositor(new SessionCoordinator(), headless: true);
        var callbackRan = false;
        comp.AnimateMove("s1", new PointD(900, 500), 40, MotionPreset.Human, "mv", () => callbackRan = true);
        comp.HideCursor("s1"); // must invoke callback outside lock without deadlock
        AssertTrue(callbackRan, "HideCursor invoked completion outside lock");

        comp.ShowCursor("temp", new PointD(10, 10), "t", pinned: false);
        comp.HideCursor("temp");
        comp.ShowCursor("pin", new PointD(20, 20), "p", pinned: true);
        comp.EvictIdleSessions(nowMono: ((double)System.Diagnostics.Stopwatch.GetTimestamp() / System.Diagnostics.Stopwatch.Frequency) + 400.0);
        AssertEqual(comp.SessionCount(), 2, "default and pin preserved while temp and s1 evicted");

        var dirty = OverlayCompositor.ComputeDirtyBounds(
            Array.Empty<TargetHighlight>(),
            new List<(PointD, CursorSkin, double, double, string, List<PointD>, List<ClickRipple>)>
            {
                (new PointD(200, 300), CursorSkin.Default(), 1.0, 1.0, "hi", new List<PointD>(), new List<ClickRipple>())
            },
            new System.Drawing.Rectangle(0, 0, 1920, 1080)
        );
        AssertTrue(dirty.HasValue && dirty.Value.Width > 0 && dirty.Value.Width < 1920, "dirty bounds tightly scoped");

        // demo_tour multi creates second concurrent session
        var coord2 = new SessionCoordinator();
        using var comp2 = new OverlayCompositor(coord2, headless: true);
        var guard2 = new SafetyGuard(new Dictionary<string, string?>());
        var uia2 = new UiaBridge(coord2, guard2, new RefStore(), new WindowsOcrBridge());
        var ctx2 = new DaemonContext(@"\\.\pipe\kp-demo-test", comp2, uia2, coord2, guard2, new RefStore(), new WindowsOcrBridge(), () => 1.0);
        var router2 = RpcRouter.MakeDefault(ctx2);
        var demoResp = router2.Dispatch(new RpcRequest { Id = "d1", Cmd = "demo_tour", SessionId = "default", Multi = true });
        AssertTrue(demoResp.Ok, "demo_tour multi ok");
        AssertTrue(comp2.ListCursors().Exists(c => c.SessionId == "coder"), "demo_tour multi created coder session");
    }

    private static void TestSafetyGuard()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), $"kp-win-audit-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpDir);
        try
        {
            var logFile = Path.Combine(tmpDir, "audit.jsonl");
            var env = new Dictionary<string, string?> { ["KOFF_POINTER_DENY_APPS"] = "com.example.secret" };
            var g = new SafetyGuard(env, auditLogPathOverride: logFile);
            AssertTrue(g.IsAppDenied(new AppIdentity("1Password", "1Password")) != null, "1Password denied");
            AssertTrue(g.IsAppDenied(new AppIdentity("com.example.secret.helper", "Helper")) != null, "dot boundary denied");
            AssertTrue(g.IsAppDenied(new AppIdentity("com.example.secretive", "Secretive")) == null, "no false positive");
            g.RecordAudit("type_text", "s1", "@e1", "ok", typedCharCount: 12);
            g.FlushAudit();
            var content = File.ReadAllText(logFile);
            AssertTrue(content.Contains("[REDACTED:12 chars]"), "audit redacted");

            for (var i = 0; i < 25; i++)
            {
                g.RecordAudit("click", "s1", $"@e{i}", "ok");
            }
            g.FlushAudit();
            var lines = File.ReadAllLines(logFile);
            AssertEqual(lines.Length, 26, "all burst audit entries flushed deterministically");
        }
        finally
        {
            try { Directory.Delete(tmpDir, true); } catch { }
        }
    }

    private static void TestKeyboardKeyMap()
    {
        foreach (var ch in "abcdefghijklmnopqrstuvwxyz0123456789")
        {
            AssertTrue(KeyboardKeyMap.KeyCodes.ContainsKey(ch.ToString()), $"key {ch}");
        }
        foreach (var k in new[] { "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "backspace", "forwarddelete", "delete", "return", "escape", "tab", "space" })
        {
            AssertTrue(KeyboardKeyMap.KeyCodes.ContainsKey(k), $"key {k}");
        }
        for (var f = 1; f <= 12; f++)
        {
            AssertTrue(KeyboardKeyMap.KeyCodes.ContainsKey($"f{f}"), $"f{f}");
        }
    }

    private static string SendRawPipe(string pipeName, string payload)
    {
        using var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut);
        client.Connect(2000);
        var bytes = Encoding.UTF8.GetBytes(payload);
        client.Write(bytes, 0, bytes.Length);
        client.Flush();
        using var reader = new StreamReader(client, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, bufferSize: 4096, leaveOpen: true);
        return reader.ReadToEnd();
    }

    private static void TestNamedPipeServerAndRouter()
    {
        var pipeName = $"kp-test-{Guid.NewGuid():N}";
        var fullPipe = $@"\\.\pipe\{pipeName}";
        var tmpDir = Path.Combine(Path.GetTempPath(), $"kp-pipe-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpDir);
        try
        {
            var auditFile = Path.Combine(tmpDir, "audit.jsonl");
            var shutdownCalled = new ManualResetEventSlim(false);
            var coord = new SessionCoordinator();
            var guardObj = new SafetyGuard(new Dictionary<string, string?>(), auditLogPathOverride: auditFile);
            var refStore = new RefStore();
            var ocr = new WindowsOcrBridge();
            using var comp = new OverlayCompositor(coord, headless: true);
            var uia = new UiaBridge(coord, guardObj, refStore, ocr);
            var ctx = new DaemonContext(fullPipe, comp, uia, coord, guardObj, refStore, ocr, () => 12.0, () => shutdownCalled.Set());
            var router = RpcRouter.MakeDefault(ctx);

            var largeBlob = new string('Z', 262_144);
            using var server = new NamedPipeServer(fullPipe, (req, isCancelled) =>
            {
                if (req.Cmd == "big") return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["blob"] = largeBlob });
                return router.Dispatch(req, isCancelled);
            }, maxLineBytes: 1024);

            server.Start();

            // Duplicate server refusal
            var threwDup = false;
            try
            {
                using var dup = new NamedPipeServer(fullPipe, req => RpcResponse.Success(req.Id, new Dictionary<string, object?>()));
                dup.Start();
            }
            catch (IOException)
            {
                threwDup = true;
            }
            AssertTrue(threwDup, "duplicate server refused");

            // Oversized with newline
            var overResp = SendRawPipe(pipeName, new string('a', 1025) + "\n");
            AssertTrue(overResp.Contains("exceeds maximum size"), $"oversized newline: {overResp}");

            // Oversized without newline
            var overNoNlResp = SendRawPipe(pipeName, new string('b', 1500));
            AssertTrue(overNoNlResp.Contains("exceeds maximum size"), $"oversized no-nl: {overNoNlResp}");

            // Pipelined dual valid lines > maxLineBytes combined
            using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
            {
                client.Connect(2000);
                var pad = new string('x', 540);
                var combined = $"{{\"id\":\"p1\",\"cmd\":\"status\",\"label\":\"{pad}\"}}\n{{\"id\":\"p2\",\"cmd\":\"status\",\"label\":\"{pad}\"}}\n";
                AssertTrue(combined.Length > 1024, "combined > 1024");
                var outBytes = Encoding.UTF8.GetBytes(combined);
                client.Write(outBytes, 0, outBytes.Length);
                client.Flush();
                using var reader = new StreamReader(client, Encoding.UTF8);
                var l1 = reader.ReadLine() ?? "";
                var l2 = reader.ReadLine() ?? "";
                AssertTrue(l1.Contains("\"p1\"") && l1.Contains("\"ok\":true"), $"p1 ok: {l1}");
                AssertTrue(l2.Contains("\"p2\"") && l2.Contains("\"ok\":true"), $"p2 ok: {l2}");
            }

            // Large 256KB payload round-trip
            using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
            {
                client.Connect(2000);
                var bytes = Encoding.UTF8.GetBytes("{\"id\":\"b1\",\"cmd\":\"big\"}\n");
                client.Write(bytes, 0, bytes.Length);
                client.Flush();
                using var reader = new StreamReader(client, Encoding.UTF8);
                var line = reader.ReadLine() ?? "";
                using var doc = JsonDocument.Parse(line);
                var blob = doc.RootElement.GetProperty("data").GetProperty("blob").GetString();
                AssertEqual(blob?.Length ?? 0, 262_144, "256KB blob intact");
            }

            // Shutdown RPC + audit flush
            using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
            {
                client.Connect(2000);
                var bytes = Encoding.UTF8.GetBytes("{\"id\":\"s1\",\"cmd\":\"shutdown\"}\n");
                client.Write(bytes, 0, bytes.Length);
                client.Flush();
                using var reader = new StreamReader(client, Encoding.UTF8);
                var line = reader.ReadLine() ?? "";
                AssertTrue(line.Contains("\"stopping\":true"), $"shutdown resp: {line}");
            }
            AssertTrue(shutdownCalled.Wait(1500), "shutdown callback fired");
            guardObj.FlushAudit();
            AssertTrue(File.ReadAllText(auditFile).Contains("\"action\":\"shutdown\""), "audit contains shutdown");
        }
        finally
        {
            try { Directory.Delete(tmpDir, true); } catch { }
        }
    }

    private static void TestPerceptionUpgradeParity()
    {
        // 1. RefStore.MergeSubtreeEntries preserves parent @e* and @v* refs while replacing only @s*
        var store = new RefStore();
        var rootEl = System.Windows.Automation.AutomationElement.RootElement;
        store.ReplaceScope("s1", "Chrome", new Dictionary<string, CachedTarget>
        {
            ["@e1"] = new CachedTarget.Uia(rootEl),
            ["@e14"] = new CachedTarget.Uia(rootEl),
        }, setLatest: true, windowId: "w1");
        store.MergeOcrEntries("s1", "Chrome", new Dictionary<string, BoundsDTO>
        {
            ["@v1"] = new BoundsDTO(10, 20, 100, 30),
        }, setLatest: true, windowId: "w1");
        store.MergeSubtreeEntries("s1", "Chrome", new Dictionary<string, CachedTarget>
        {
            ["@s1"] = new CachedTarget.Uia(rootEl),
            ["@s2"] = new CachedTarget.Uia(rootEl),
        }, setLatest: true, windowId: "w1");

        AssertTrue(store.GetTarget("@e14", "s1", "Chrome", "w1") != null, "@e14 preserved after subtree merge");
        AssertTrue(store.GetTarget("@v1", "s1", "Chrome", "w1") != null, "@v1 preserved after subtree merge");
        AssertTrue(store.GetTarget("@s1", "s1", "Chrome", "w1") != null, "@s1 stored");
        AssertTrue(store.GetTarget("@s2", "s1", "Chrome", "w1") != null, "@s2 stored");

        store.MergeSubtreeEntries("s1", "Chrome", new Dictionary<string, CachedTarget>
        {
            ["@s1"] = new CachedTarget.Uia(rootEl),
        }, setLatest: true, windowId: "w1");
        AssertTrue(store.GetTarget("@e14", "s1", "Chrome", "w1") != null, "@e14 still preserved after 2nd merge");
        AssertTrue(store.GetTarget("@s2", "s1", "Chrome", "w1") == null, "stale @s2 replaced");

        // 2. Blind-container auto OCR heuristic
        var win = new BoundsDTO(0, 0, 1000, 800);
        var toolbar = Enumerable.Range(1, 6)
            .Select(i => new AxElementDTO($"@e{i}", "button", $"Tool {i}", "", true, new BoundsDTO(i * 60, 10, 50, 30)))
            .ToList();
        var canvas = new BoundsDTO(0, 80, 1000, 680);
        AssertTrue(UiaBridge.ShouldTriggerAutoOcr(toolbar, win, new[] { canvas }, hasRegion: false), "blind canvas triggers auto OCR");

        var dense = toolbar.Concat(Enumerable.Range(1, 4)
            .Select(i => new AxElementDTO($"@e{i + 6}", "button", $"Card {i}", "", true, new BoundsDTO(i * 150, 200, 100, 40)))).ToList();
        AssertTrue(!UiaBridge.ShouldTriggerAutoOcr(dense, win, new[] { canvas }, hasRegion: false), "dense AX skips auto OCR");
        AssertTrue(UiaBridge.ShouldTriggerAutoOcr(dense, win, Array.Empty<BoundsDTO>(), hasRegion: true), "explicit region triggers auto OCR");

        var editor = toolbar.Concat(new[]
        {
            new AxElementDTO("@e7", "textarea", "Editor", "abc", true, new BoundsDTO(10, 90, 980, 660)),
        }).ToList();
        AssertTrue(!UiaBridge.ShouldTriggerAutoOcr(editor, win, new[] { canvas }, hasRegion: false), "large textarea skips auto OCR");

        // 3. Chromium process detection & UIPI/hung error classification
        AssertTrue(UiaBridge.IsKnownChromiumProcessName("Code.exe"), "VSCode recognized");
        AssertTrue(UiaBridge.IsKnownChromiumProcessName("msedge"), "Edge recognized");
        AssertTrue(!UiaBridge.IsKnownChromiumProcessName("notepad"), "Notepad not Chromium");
        AssertEqual(UiaBridge.ClassifyWin32WakeError(5), "uipi-access-denied", "ERROR_ACCESS_DENIED -> UIPI");
        AssertEqual(UiaBridge.ClassifyWin32WakeError(1460), "window-hung-timeout", "ERROR_TIMEOUT -> hung");

        // 4. Snapshot rootRef fail-closed for OCR & missing refs
        var uia = new UiaBridge(new SessionCoordinator(), new SafetyGuard(new Dictionary<string, string?>()), store, new WindowsOcrBridge());
        var ocrRoot = uia.Snapshot("s1", "Chrome", rootRef: "@v1", preferredWindowId: "w1");
        AssertTrue(ocrRoot.Error != null && ocrRoot.Error.Contains("root-ref-requires-ax"), $"OCR rootRef rejected: {ocrRoot.Error}");
        var missingRoot = uia.Snapshot("s1", "Chrome", rootRef: "@e999", preferredWindowId: "w1");
        AssertTrue(missingRoot.Error != null && missingRoot.Error.StartsWith("root-ref-", StringComparison.Ordinal), $"Missing rootRef rejected: {missingRoot.Error}");
    }

    private static int Main()
    {
        Console.WriteLine("Running KoffPointerWinTests...");
        Run("MotionPhysics", TestMotionPhysics);
        Run("RefStore", TestRefStore);
        Run("WindowLockScheduler", TestWindowLockScheduler);
        Run("HumanTakeoverRefCount", TestHumanTakeoverRefCount);
        Run("UiaBridgeParityHelpersAndSecurity", TestUiaBridgeParityHelpersAndSecurity);
        Run("WindowsStrictNonIntrusiveParityAndRefDiagnose", TestWindowsStrictNonIntrusiveParityAndRefDiagnose);
        Run("CursorRendererSvgAndOverlayEviction", TestCursorRendererSvgAndOverlayEviction);
        Run("SafetyGuard", TestSafetyGuard);
        Run("KeyboardKeyMap", TestKeyboardKeyMap);
        Run("NamedPipeServerAndRouter", TestNamedPipeServerAndRouter);
        Run("PerceptionUpgradeParity", TestPerceptionUpgradeParity);
        Console.WriteLine($"Executed {_passed} tests, with 0 failures.");
        return 0;
    }
}
