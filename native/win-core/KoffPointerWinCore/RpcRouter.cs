using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace KoffPointerWinCore;

public sealed class DaemonContext
{
    public const string DaemonVersion = "0.5.3";
    public const int NonIntrusivePolicyVersion = 2;

    private static readonly Lazy<(string Path, string Fingerprint)> CachedBinaryMeta = new(() =>
    {
        try
        {
            var procPath = Environment.ProcessPath ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(procPath) && System.IO.File.Exists(procPath))
            {
                var fi = new System.IO.FileInfo(procPath);
                var ts = new DateTimeOffset(fi.LastWriteTimeUtc).ToUnixTimeSeconds();
                return (fi.FullName, $"{fi.Length}:{ts}");
            }
            return (procPath, "unknown");
        }
        catch
        {
            return (string.Empty, "unknown");
        }
    });

    public static (string Path, string Fingerprint) CurrentDaemonBinaryMetadata() => CachedBinaryMeta.Value;

    public string SocketPath { get; }
    public OverlayCompositor Compositor { get; }
    public UiaBridge UiaBridge { get; }
    public SessionCoordinator Coordinator { get; }
    public SafetyGuard SafetyGuard { get; }
    public RefStore RefStore { get; }
    public WindowsOcrBridge OcrBridge { get; }
    public Func<double> RssProvider { get; }
    public Action? OnShutdown { get; }

    public DaemonContext(
        string socketPath,
        OverlayCompositor compositor,
        UiaBridge uiaBridge,
        SessionCoordinator coordinator,
        SafetyGuard safetyGuard,
        RefStore refStore,
        WindowsOcrBridge ocrBridge,
        Func<double> rssProvider,
        Action? onShutdown = null
    )
    {
        SocketPath = socketPath;
        Compositor = compositor;
        UiaBridge = uiaBridge;
        Coordinator = coordinator;
        SafetyGuard = safetyGuard;
        RefStore = refStore;
        OcrBridge = ocrBridge;
        RssProvider = rssProvider;
        OnShutdown = onShutdown;
    }

    public static double CurrentProcessRssMb()
    {
        using var proc = Process.GetCurrentProcess();
        return Math.Round((proc.WorkingSet64 / 1048576.0) * 10.0) / 10.0;
    }
}

public sealed class RpcRouter
{
    private readonly DaemonContext _ctx;
    private readonly Dictionary<string, Func<RpcRequest, string, Func<bool>, RpcResponse>> _handlers = new(StringComparer.OrdinalIgnoreCase);

    public RpcRouter(DaemonContext ctx) => _ctx = ctx;

    public void Register(string cmd, Func<RpcRequest, string, Func<bool>, RpcResponse> handler)
    {
        _handlers[cmd] = handler;
    }

    public RpcResponse Dispatch(RpcRequest req, Func<bool>? isCancelled = null)
    {
        var sid = string.IsNullOrWhiteSpace(req.SessionId) ? "default" : req.SessionId!;
        if (!_ctx.Compositor.IsHeadless &&
            !string.Equals(req.Cmd, "status", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(req.Cmd, "ping", StringComparison.OrdinalIgnoreCase))
        {
            _ctx.Coordinator.Takeover.SampleInput();
        }
        if (!_handlers.TryGetValue(req.Cmd, out var handler))
        {
            return RpcResponse.Failure(req.Id, $"Unknown command: {req.Cmd}");
        }
        return handler(req, sid, isCancelled ?? (() => false));
    }

    public static double ComputeBatchTtlSec(
        IReadOnlyList<BatchActionDTO> actions,
        bool hasAfterSnapshot = false,
        bool afterOcr = false
    )
    {
        var sumWaitMs = 0.0;
        var sumWaitForMs = 0.0;
        foreach (var s in actions)
        {
            var kind = (s.Action ?? "").Trim().ToLowerInvariant();
            if (kind == "wait")
            {
                sumWaitMs += Math.Max(0.0, Math.Min(5000.0, s.Ms ?? 100.0));
            }
            else if (kind == "wait_for")
            {
                sumWaitForMs += Math.Max(100.0, Math.Min(15_000.0, s.TimeoutMs ?? 5000.0));
            }
        }
        var afterBudget = hasAfterSnapshot ? (afterOcr ? 6.0 : 4.0) : 0.0;
        return Math.Max(15.0, actions.Count * 4.0 + sumWaitMs / 1000.0 + sumWaitForMs / 1000.0 + afterBudget + 5.0);
    }

    private static bool IsSafetyOrHumanHalt(string detail) =>
        detail == "paused-by-human" ||
        detail == "yielded-to-human" ||
        detail == "blocked-secure-field" ||
        detail == "blocked-secure-event-input" ||
        detail == "blocked-physical-mode-disabled" ||
        detail == "blocked-foreground-activation" ||
        detail == "blocked-target-warped-cursor" ||
        detail == "blocked-target-stole-focus" ||
        detail == "focus-locked-by-other-session" ||
        detail.StartsWith("blocked-by-safety-guard", StringComparison.Ordinal) ||
        detail.StartsWith("non-intrusive-unsupported", StringComparison.Ordinal);

    private static string ResolveRefFailureDetail(
        RefStore refStore,
        string? reference,
        string sessionId,
        string? appName,
        string? windowId
    ) => !string.IsNullOrWhiteSpace(reference)
        ? refStore.DiagnoseMiss(reference, sessionId, appName, windowId)
        : "missing coords/ref";

    private static Dictionary<string, object?> SnapshotPayload(string appName, string sid, SnapshotOutcome snap)
    {
        var payload = new Dictionary<string, object?>
        {
            ["appName"] = appName,
            ["sessionId"] = sid,
            ["count"] = snap.Elements.Count,
            ["elements"] = snap.Elements,
            ["ocrFallbackUsed"] = snap.OcrFallbackUsed,
            ["ocrCount"] = snap.OcrCount,
        };
        if (snap.AppPid.HasValue) payload["appPid"] = snap.AppPid.Value;
        if (snap.WindowId != null) payload["windowId"] = snap.WindowId;
        if (snap.WindowBounds != null) payload["windowBounds"] = snap.WindowBounds;
        if (snap.OcrError != null) payload["ocrError"] = snap.OcrError;
        if (snap.Error != null) payload["error"] = snap.Error;
        return payload;
    }

    private static void AnimateAndWait(
        OverlayCompositor compositor,
        string sessionId,
        PointD target,
        double targetWidth,
        MotionPreset? preset,
        string? label
    )
    {
        using var done = new ManualResetEventSlim(false);
        compositor.AnimateMove(sessionId, target, targetWidth, preset, label, () => done.Set());
        done.Wait(2500);
    }

    private static Task RunTourStopsAsync(
        OverlayCompositor compositor,
        string sessionId,
        IReadOnlyList<(PointD Point, string Label)> stops
    ) => Task.Run(() =>
    {
        for (var i = 0; i < stops.Count; i++)
        {
            var (pt, lbl) = stops[i];
            AnimateAndWait(compositor, sessionId, pt, 48, null, lbl);
            if (i == 2 || i == 4)
            {
                compositor.TriggerClickEffect(sessionId, pt);
                Thread.Sleep(180);
            }
            else
            {
                Thread.Sleep(90);
            }
        }
    });

    private static (PointD Point, double Width, BoundsDTO? Bounds)? ResolveTarget(
        UiaBridge bridge,
        string sessionId,
        string? appName,
        string? windowId,
        double? x,
        double? y,
        string? reference,
        double defaultWidth = 44.0
    )
    {
        if (!string.IsNullOrWhiteSpace(reference))
        {
            var b = bridge.BoundsForRef(reference, sessionId, appName, windowId);
            if (b != null)
            {
                return (new PointD(b.X + b.Width / 2.0, b.Y + b.Height / 2.0), b.Width, b);
            }
        }
        if (x.HasValue && y.HasValue)
        {
            return (new PointD(x.Value, y.Value), defaultWidth, null);
        }
        return null;
    }

    public static RpcRouter MakeDefault(DaemonContext ctx)
    {
        var router = new RpcRouter(ctx);

        router.Register("status", (req, _, _) =>
        {
            var (sw, sh) = ctx.Compositor.PrimaryScreenSize();
            var (paused, humanActive) = ctx.Coordinator.Takeover.State();
            var cursors = ctx.Compositor.ListCursors();
            var meta = DaemonContext.CurrentDaemonBinaryMetadata();
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["daemonVersion"] = DaemonContext.DaemonVersion,
                ["strictNonIntrusive"] = true,
                ["nonIntrusivePolicyVersion"] = DaemonContext.NonIntrusivePolicyVersion,
                ["daemonBinaryPath"] = meta.Path,
                ["binaryFingerprint"] = meta.Fingerprint,
                ["socketPath"] = ctx.SocketPath,
                ["refreshRateHz"] = 120,
                ["accessibilityGranted"] = ctx.UiaBridge.AccessibilityGranted(),
                ["inputMonitoringGranted"] = ctx.UiaBridge.InputMonitoringGranted(),
                ["screenRecordingGranted"] = ctx.UiaBridge.ScreenRecordingGranted(),
                ["rssMb"] = ctx.RssProvider(),
                ["screenWidth"] = (double)sw,
                ["screenHeight"] = (double)sh,
                ["displayCount"] = ctx.Compositor.DisplayCount(),
                ["activeCursorCount"] = cursors.Count(c => c.Visible),
                ["locks"] = ctx.Coordinator.Locks.ListLocks(),
                ["paused"] = paused,
                ["humanActive"] = humanActive,
                ["cursors"] = cursors,
            });
        });

        router.Register("request_permissions", (req, _, _) =>
        {
            var meta = DaemonContext.CurrentDaemonBinaryMetadata();
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["accessibilityGranted"] = ctx.UiaBridge.AccessibilityGranted(),
                ["screenRecordingGranted"] = ctx.UiaBridge.ScreenRecordingGranted(),
                ["promptedAccessibility"] = false,
                ["promptedScreenRecording"] = false,
                ["bundleIdentifier"] = "koff-pointer-daemon",
                ["bundlePath"] = meta.Path,
            });
        });

        router.Register("set_skin", (req, sid, _) =>
        {
            if (req.Skin == null) return RpcResponse.Failure(req.Id, "Missing skin payload");
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["cursor"] = ctx.Compositor.SetSkin(sid, req.Skin),
            });
        });

        router.Register("show_cursor", (req, sid, _) =>
        {
            PointD? pt = (req.X.HasValue && req.Y.HasValue) ? new PointD(req.X.Value, req.Y.Value) : null;
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["cursor"] = ctx.Compositor.ShowCursor(sid, pt, req.Label, req.Pinned),
            });
        });

        router.Register("hide_cursor", (req, _, _) =>
        {
            ctx.Compositor.HideCursor(req.SessionId);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["hidden"] = true,
                ["sessionId"] = req.SessionId ?? "all",
            });
        });

        router.Register("list_cursors", (req, _, _) =>
            RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["cursors"] = ctx.Compositor.ListCursors(),
            }));

        router.Register("move", (req, sid, _) =>
        {
            if (!req.X.HasValue || !req.Y.HasValue) return RpcResponse.Failure(req.Id, "Missing x or y coordinate");
            AnimateAndWait(ctx.Compositor, sid, new PointD(req.X.Value, req.Y.Value), req.TargetWidth ?? 44.0, req.Preset, req.Label);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["x"] = req.X.Value,
                ["y"] = req.Y.Value,
            });
        });

        router.Register("hover", (req, sid, _) =>
        {
            var resolved = ResolveTarget(ctx.UiaBridge, sid, req.AppName, req.WindowId, req.X, req.Y, req.Ref, req.TargetWidth ?? 44.0);
            if (resolved == null) return RpcResponse.Failure(req.Id, ResolveRefFailureDetail(ctx.RefStore, req.Ref, sid, req.AppName, req.WindowId));
            AnimateAndWait(ctx.Compositor, sid, resolved.Value.Point, resolved.Value.Width, req.Preset, req.Label ?? req.Ref ?? "hover");
            ctx.Compositor.TriggerHighlight(sid, resolved.Value.Bounds);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["x"] = resolved.Value.Point.X,
                ["y"] = resolved.Value.Point.Y,
                ["hovered"] = true,
            });
        });

        router.Register("click", (req, sid, _) =>
        {
            if (ctx.Coordinator.Takeover.State().Paused)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid, ["x"] = req.X ?? 0.0, ["y"] = req.Y ?? 0.0,
                    ["clicked"] = false, ["method"] = "paused-by-human",
                });
            }
            if (req.Mode == "physical")
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid, ["x"] = req.X ?? 0.0, ["y"] = req.Y ?? 0.0,
                    ["clicked"] = false, ["method"] = "blocked-physical-mode-disabled",
                });
            }
            var resolved = ResolveTarget(ctx.UiaBridge, sid, req.AppName, req.WindowId, req.X, req.Y, req.Ref, req.TargetWidth ?? 44.0);
            if (resolved == null) return RpcResponse.Failure(req.Id, ResolveRefFailureDetail(ctx.RefStore, req.Ref, sid, req.AppName, req.WindowId));
            var pre = ctx.UiaBridge.PreflightTargetAllowed(sid, req.AppName, req.Ref, req.WindowId, resolved.Value.Point.X, resolved.Value.Point.Y, "click", requireTargetAppWhenNoRef: true);
            if (!pre.Allowed)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid,
                    ["x"] = resolved.Value.Point.X,
                    ["y"] = resolved.Value.Point.Y,
                    ["clicked"] = false,
                    ["method"] = pre.Reason ?? "blocked-by-safety-guard",
                });
            }
            AnimateAndWait(ctx.Compositor, sid, resolved.Value.Point, resolved.Value.Width, req.Preset, req.Label ?? req.Ref ?? "click");
            ctx.Compositor.TriggerHighlight(sid, resolved.Value.Bounds);
            ctx.Compositor.TriggerClickEffect(sid, resolved.Value.Point);
            var outcome = ctx.UiaBridge.PerformClick(sid, req.AppName, resolved.Value.Point.X, resolved.Value.Point.Y, req.Ref, req.Mode, req.WindowId);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["x"] = resolved.Value.Point.X,
                ["y"] = resolved.Value.Point.Y,
                ["clicked"] = outcome.Clicked,
                ["method"] = outcome.Method,
            });
        });

        router.Register("double_click", (req, sid, _) =>
        {
            if (ctx.Coordinator.Takeover.State().Paused)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid, ["x"] = req.X ?? 0.0, ["y"] = req.Y ?? 0.0,
                    ["clicked"] = false, ["method"] = "paused-by-human",
                });
            }
            if (req.Mode == "physical")
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid, ["x"] = req.X ?? 0.0, ["y"] = req.Y ?? 0.0,
                    ["clicked"] = false, ["method"] = "blocked-physical-mode-disabled",
                });
            }
            var resolved = ResolveTarget(ctx.UiaBridge, sid, req.AppName, req.WindowId, req.X, req.Y, req.Ref);
            if (resolved == null) return RpcResponse.Failure(req.Id, ResolveRefFailureDetail(ctx.RefStore, req.Ref, sid, req.AppName, req.WindowId));
            var pre = ctx.UiaBridge.PreflightTargetAllowed(sid, req.AppName, req.Ref, req.WindowId, resolved.Value.Point.X, resolved.Value.Point.Y, "double_click", requireTargetAppWhenNoRef: true);
            if (!pre.Allowed)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid,
                    ["x"] = resolved.Value.Point.X,
                    ["y"] = resolved.Value.Point.Y,
                    ["clicked"] = false,
                    ["method"] = pre.Reason ?? "blocked-by-safety-guard",
                });
            }
            AnimateAndWait(ctx.Compositor, sid, resolved.Value.Point, resolved.Value.Width, req.Preset, req.Label ?? "double_click");
            ctx.Compositor.TriggerHighlight(sid, resolved.Value.Bounds);
            ctx.Compositor.TriggerClickEffect(sid, resolved.Value.Point);
            var outcome = ctx.UiaBridge.PerformDoubleClick(sid, req.AppName, resolved.Value.Point.X, resolved.Value.Point.Y, req.Ref, req.Mode, req.WindowId);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["x"] = resolved.Value.Point.X,
                ["y"] = resolved.Value.Point.Y,
                ["clicked"] = outcome.Clicked,
                ["method"] = outcome.Method,
            });
        });

        router.Register("right_click", (req, sid, _) =>
        {
            if (ctx.Coordinator.Takeover.State().Paused)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid, ["x"] = req.X ?? 0.0, ["y"] = req.Y ?? 0.0,
                    ["clicked"] = false, ["method"] = "paused-by-human",
                });
            }
            if (req.Mode == "physical")
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid, ["x"] = req.X ?? 0.0, ["y"] = req.Y ?? 0.0,
                    ["clicked"] = false, ["method"] = "blocked-physical-mode-disabled",
                });
            }
            var resolved = ResolveTarget(ctx.UiaBridge, sid, req.AppName, req.WindowId, req.X, req.Y, req.Ref);
            if (resolved == null) return RpcResponse.Failure(req.Id, ResolveRefFailureDetail(ctx.RefStore, req.Ref, sid, req.AppName, req.WindowId));
            var pre = ctx.UiaBridge.PreflightTargetAllowed(sid, req.AppName, req.Ref, req.WindowId, resolved.Value.Point.X, resolved.Value.Point.Y, "right_click", requireTargetAppWhenNoRef: true);
            if (!pre.Allowed)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid,
                    ["x"] = resolved.Value.Point.X,
                    ["y"] = resolved.Value.Point.Y,
                    ["clicked"] = false,
                    ["method"] = pre.Reason ?? "blocked-by-safety-guard",
                });
            }
            AnimateAndWait(ctx.Compositor, sid, resolved.Value.Point, resolved.Value.Width, req.Preset, req.Label ?? "right_click");
            ctx.Compositor.TriggerHighlight(sid, resolved.Value.Bounds);
            ctx.Compositor.TriggerClickEffect(sid, resolved.Value.Point);
            var outcome = ctx.UiaBridge.PerformRightClick(sid, req.AppName, resolved.Value.Point.X, resolved.Value.Point.Y, req.Ref, req.Mode, req.WindowId);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["x"] = resolved.Value.Point.X,
                ["y"] = resolved.Value.Point.Y,
                ["clicked"] = outcome.Clicked,
                ["method"] = outcome.Method,
            });
        });

        router.Register("scroll", (req, sid, _) =>
        {
            var dx = req.Dx ?? 0.0;
            var dy = req.Dy ?? 0.0;
            if (dx == 0 && dy == 0 && string.IsNullOrWhiteSpace(req.Ref)) return RpcResponse.Failure(req.Id, "Missing non-zero dx/dy");
            if (ctx.Coordinator.Takeover.State().Paused)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["sessionId"] = sid, ["scrolled"] = false, ["detail"] = "paused-by-human" });
            }
            if (req.Mode == "physical")
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["sessionId"] = sid, ["scrolled"] = false, ["detail"] = "blocked-physical-mode-disabled" });
            }
            double? sx = req.X;
            double? sy = req.Y;
            var resolved = ResolveTarget(ctx.UiaBridge, sid, req.AppName, req.WindowId, req.X, req.Y, req.Ref);
            if (!string.IsNullOrWhiteSpace(req.Ref) && resolved == null)
            {
                return RpcResponse.Failure(req.Id, ResolveRefFailureDetail(ctx.RefStore, req.Ref, sid, req.AppName, req.WindowId));
            }
            var pre = ctx.UiaBridge.PreflightTargetAllowed(
                sid, req.AppName, req.Ref, req.WindowId,
                resolved?.Point.X ?? req.X ?? 0.0,
                resolved?.Point.Y ?? req.Y ?? 0.0,
                "scroll",
                requireTargetAppWhenNoRef: true
            );
            if (!pre.Allowed)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?>
                {
                    ["sessionId"] = sid,
                    ["scrolled"] = false,
                    ["detail"] = pre.Reason ?? "blocked-by-safety-guard",
                });
            }
            if (resolved != null)
            {
                sx = resolved.Value.Point.X;
                sy = resolved.Value.Point.Y;
                AnimateAndWait(ctx.Compositor, sid, resolved.Value.Point, resolved.Value.Width, req.Preset, req.Label ?? "scroll");
                ctx.Compositor.TriggerHighlight(sid, resolved.Value.Bounds);
            }
            var res = ctx.UiaBridge.PerformScroll(sid, req.AppName, sx, sy, req.Ref, dx, dy, req.Steps ?? 6, req.Mode, req.WindowId);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["scrolled"] = res.Ok,
                ["detail"] = res.Detail,
            });
        });

        router.Register("drag", (req, sid, _) =>
        {
            if (ctx.Coordinator.Takeover.State().Paused)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["sessionId"] = sid, ["dragged"] = false, ["detail"] = "paused-by-human" });
            }
            if (req.Mode == "physical")
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["sessionId"] = sid, ["dragged"] = false, ["detail"] = "blocked-physical-mode-disabled" });
            }
            var from = ResolveTarget(ctx.UiaBridge, sid, req.AppName, req.WindowId, req.FromX, req.FromY, req.FromRef);
            var to = ResolveTarget(ctx.UiaBridge, sid, req.AppName, req.WindowId, req.ToX, req.ToY, req.ToRef);
            if (from == null || to == null) return RpcResponse.Failure(req.Id, "Missing drag from/to coordinates or refs");
            var g1 = ctx.UiaBridge.PreflightTargetAllowed(sid, req.AppName, req.FromRef, req.WindowId, from.Value.Point.X, from.Value.Point.Y, "drag-start");
            if (!g1.Allowed)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["sessionId"] = sid, ["dragged"] = false, ["detail"] = g1.Reason ?? "blocked-by-safety-guard" });
            }
            var g2 = ctx.UiaBridge.PreflightTargetAllowed(sid, req.AppName, req.ToRef, req.WindowId, to.Value.Point.X, to.Value.Point.Y, "drag-end");
            if (!g2.Allowed)
            {
                return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["sessionId"] = sid, ["dragged"] = false, ["detail"] = g2.Reason ?? "blocked-by-safety-guard" });
            }
            AnimateAndWait(ctx.Compositor, sid, from.Value.Point, from.Value.Width, req.Preset, req.Label ?? "drag");
            ctx.Compositor.TriggerHighlight(sid, from.Value.Bounds);
            var res = ctx.UiaBridge.PerformDrag(sid, req.AppName, from.Value.Point, to.Value.Point, req.Steps ?? 18, req.Mode, req.WindowId);
            if (res.Ok)
            {
                AnimateAndWait(ctx.Compositor, sid, to.Value.Point, to.Value.Width, MotionPreset.Instant, req.Label ?? "drop");
                ctx.Compositor.TriggerHighlight(sid, to.Value.Bounds);
            }
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["dragged"] = res.Ok,
                ["detail"] = res.Detail,
            });
        });

        router.Register("wait_for", (req, sid, isCancelled) =>
        {
            var res = ctx.UiaBridge.WaitForCondition(
                sid, req.AppName, req.Query, req.Role, req.State ?? "present",
                req.TimeoutMs ?? 5000.0, req.PollMs ?? 150.0, req.MaxDepth ?? 16, isCancelled, req.WindowId
            );
            var payload = new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["satisfied"] = res.Satisfied,
                ["state"] = res.State,
                ["elapsedMs"] = res.ElapsedMs,
                ["matchedCount"] = res.MatchedCount,
                ["reason"] = res.Reason ?? "",
            };
            if (res.MatchedRef != null) payload["matchedRef"] = res.MatchedRef;
            if (res.MatchedBounds != null) payload["matchedBounds"] = res.MatchedBounds;
            return RpcResponse.Success(req.Id, payload);
        });

        router.Register("list_windows", (req, _, _) =>
        {
            if (string.IsNullOrWhiteSpace(req.AppName)) return RpcResponse.Failure(req.Id, "Missing appName");
            var (windows, err) = ctx.UiaBridge.ListWindows(req.AppName);
            if (err != null) return RpcResponse.Failure(req.Id, err);
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["appName"] = req.AppName,
                ["windows"] = windows,
            });
        });

        router.Register("demo_tour", (req, sid, _) =>
        {
            var (sw, sh) = ctx.Compositor.PrimaryScreenSize();
            var cx = sw * 0.5;
            var cy = sh * 0.48;
            var rx = Math.Min(280.0, sw * 0.22);
            var ry = Math.Min(155.0, sh * 0.19);
            var multi = req.Multi ?? false;

            var stopsA = new[]
            {
                (new PointD(cx - rx, cy - ry * 0.5), $"{sid} · ready"),
                (new PointD(cx, cy - ry), $"{sid} · move"),
                (new PointD(cx + rx, cy - ry * 0.4), $"{sid} · click"),
                (new PointD(cx + rx * 0.4, cy + ry), $"{sid} · verify"),
                (new PointD(cx - rx * 0.6, cy + ry * 0.6), $"{sid} · done"),
            };

            var tasks = new List<Task> { RunTourStopsAsync(ctx.Compositor, sid, stopsA) };

            if (multi)
            {
                var secondId = sid == "coder" ? "researcher" : "coder";
                ctx.Compositor.SetSkin(secondId, CursorSkin.Secondary());
                var stopsB = new[]
                {
                    (new PointD(cx + rx, cy + ry * 0.5), $"{secondId} · scan"),
                    (new PointD(cx, cy + ry), $"{secondId} · analyze"),
                    (new PointD(cx - rx, cy + ry * 0.3), $"{secondId} · click"),
                    (new PointD(cx - rx * 0.2, cy - ry * 0.8), $"{secondId} · summary"),
                    (new PointD(cx + rx * 0.65, cy - ry * 0.5), $"{secondId} · done"),
                };
                tasks.Add(RunTourStopsAsync(ctx.Compositor, secondId, stopsB));
            }

            Task.WaitAll(tasks.ToArray(), TimeSpan.FromSeconds(8));
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["completed"] = true,
                ["multi"] = multi,
                ["sessions"] = ctx.Compositor.ListCursors(),
            });
        });

        router.Register("list_apps", (req, _, _) =>
            RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["apps"] = ctx.UiaBridge.ListApps(),
            }));

        router.Register("launch_app", (req, _, _) =>
        {
            if (string.IsNullOrWhiteSpace(req.AppName)) return RpcResponse.Failure(req.Id, "Missing appName");
            var res = ctx.UiaBridge.LaunchApp(req.AppName, req.Activate ?? false);
            return res.Launched
                ? RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["launched"] = true, ["appName"] = req.AppName })
                : RpcResponse.Failure(req.Id, res.Reason ?? $"Failed to launch {req.AppName}");
        });

        router.Register("snapshot", (req, sid, _) =>
        {
            if (string.IsNullOrWhiteSpace(req.AppName)) return RpcResponse.Failure(req.Id, "Missing appName");
            var snap = ctx.UiaBridge.Snapshot(
                sid, req.AppName, req.MaxDepth ?? 8, req.MaxVisited ?? 2000,
                req.InteractiveOnly ?? true, req.OcrFallback ?? false, req.WindowId
            );
            if (snap.Error != null) return RpcResponse.Failure(req.Id, snap.Error);
            var payload = new Dictionary<string, object?>
            {
                ["appName"] = snap.AppName,
                ["sessionId"] = sid,
                ["count"] = snap.Elements.Count,
                ["elements"] = snap.Elements,
                ["ocrFallbackUsed"] = snap.OcrFallbackUsed,
                ["ocrCount"] = snap.OcrCount,
            };
            if (snap.AppPid.HasValue) payload["appPid"] = snap.AppPid.Value;
            if (snap.WindowId != null) payload["windowId"] = snap.WindowId;
            if (snap.WindowBounds != null) payload["windowBounds"] = snap.WindowBounds;
            if (snap.OcrError != null) payload["ocrError"] = snap.OcrError;
            return RpcResponse.Success(req.Id, payload);
        });

        router.Register("type_text", (req, sid, _) =>
        {
            if (req.Text == null) return RpcResponse.Failure(req.Id, "Missing text");
            var res = ctx.UiaBridge.TypeText(sid, req.Ref, req.Text, req.AppName, req.WindowId);
            var payload = new Dictionary<string, object?> { ["typed"] = res.Typed };
            if (res.Reason != null) payload["reason"] = res.Reason;
            return RpcResponse.Success(req.Id, payload);
        });

        router.Register("press_key", (req, sid, _) =>
        {
            if (string.IsNullOrWhiteSpace(req.Key)) return RpcResponse.Failure(req.Id, "Missing key");
            var res = ctx.UiaBridge.PressKey(req.Key, req.Modifiers ?? new List<string>(), sid, req.AppName, req.WindowId);
            var payload = new Dictionary<string, object?> { ["pressed"] = res.Pressed };
            if (res.Reason != null) payload["reason"] = res.Reason;
            return RpcResponse.Success(req.Id, payload);
        });

        router.Register("lock_app", (req, sid, _) =>
        {
            if (string.IsNullOrWhiteSpace(req.AppName)) return RpcResponse.Failure(req.Id, "Missing appName");
            var res = ctx.Coordinator.Locks.Acquire(req.AppName, sid, req.TtlSec ?? 15.0, req.WindowId, req.WaitMs ?? 0.0);
            if (res.Acquired) ctx.Compositor.NotifyLockActivity();
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["acquired"] = res.Acquired,
                ["appKey"] = res.AppKey,
                ["holder"] = res.Holder,
                ["expiresAt"] = res.ExpiresAt,
                ["renewed"] = res.Renewed,
            });
        });

        router.Register("unlock_app", (req, sid, _) =>
        {
            var count = ctx.Coordinator.Locks.Release(req.AppName, req.WindowId, sid);
            ctx.Compositor.NotifyLockActivity();
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["releasedCount"] = count,
                ["sessionId"] = sid,
                ["appName"] = req.AppName ?? "",
                ["windowId"] = req.WindowId ?? "",
            });
        });

        router.Register("list_locks", (req, _, _) =>
            RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["locks"] = ctx.Coordinator.Locks.ListLocks(),
            }));

        router.Register("pause_agents", (req, _, _) =>
        {
            ctx.Coordinator.Takeover.SetPaused(true);
            var (paused, humanActive) = ctx.Coordinator.Takeover.State();
            return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["paused"] = paused, ["humanActive"] = humanActive });
        });

        router.Register("resume_agents", (req, _, _) =>
        {
            ctx.Coordinator.Takeover.SetPaused(false);
            var (paused, humanActive) = ctx.Coordinator.Takeover.State();
            return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["paused"] = paused, ["humanActive"] = humanActive });
        });

        router.Register("batch", (req, sid, isCancelled) => ExecuteBatch(ctx, req, sid, isCancelled));

        router.Register("shutdown", (req, sid, _) =>
        {
            ctx.SafetyGuard.RecordAudit("shutdown", sid, ctx.SocketPath, "requested");
            if (ctx.OnShutdown != null)
            {
                Task.Run(async () =>
                {
                    await Task.Delay(50).ConfigureAwait(false);
                    ctx.OnShutdown();
                });
            }
            return RpcResponse.Success(req.Id, new Dictionary<string, object?>
            {
                ["stopping"] = true,
                ["socketPath"] = ctx.SocketPath,
            });
        });

        return router;
    }

    private static RpcResponse ExecuteBatch(DaemonContext ctx, RpcRequest req, string sid, Func<bool> isCancelled)
    {
        if (req.Actions == null || req.Actions.Count == 0)
        {
            return RpcResponse.Failure(req.Id, "Missing or empty actions array");
        }
        if (req.AfterSnapshot != null && string.IsNullOrWhiteSpace(req.AppName))
        {
            return RpcResponse.Failure(req.Id, "afterSnapshot requires appName");
        }

        var stopOnError = req.StopOnError ?? true;
        var acquiredForBatch = false;
        var dynamicTtl = ComputeBatchTtlSec(
            req.Actions,
            req.AfterSnapshot != null,
            req.AfterSnapshot?.OcrFallback == true
        );

        if (!string.IsNullOrWhiteSpace(req.AppName))
        {
            var lockRes = ctx.Coordinator.Locks.Acquire(req.AppName, sid, dynamicTtl, req.WindowId, req.WaitMs ?? 0.0);
            if (!lockRes.Acquired)
            {
                return RpcResponse.Failure(req.Id, $"Window locked by session '{lockRes.Holder}' for app '{lockRes.AppKey}'");
            }
            acquiredForBatch = !lockRes.Renewed;
            ctx.Compositor.NotifyLockActivity();
        }

        try
        {
            var sw = Stopwatch.StartNew();
            var results = new List<Dictionary<string, object?>>();
            var succeeded = 0;
            var failed = 0;
            var haltedForSafety = false;

            for (var i = 0; i < req.Actions.Count; i++)
            {
                if (!ctx.Compositor.IsHeadless)
                {
                    ctx.Coordinator.Takeover.SampleInput();
                }
                if (isCancelled()) break;
                var step = req.Actions[i];
                var kind = (step.Action ?? "").Trim().ToLowerInvariant();
                var app = step.AppName ?? req.AppName;
                var wid = req.WindowId;
                bool ok;
                string detail;
                string? matchedRef = null;
                BoundsDTO? matchedBounds = null;

                switch (kind)
                {
                    case "move":
                        if (step.X.HasValue && step.Y.HasValue)
                        {
                            AnimateAndWait(ctx.Compositor, sid, new PointD(step.X.Value, step.Y.Value), 44.0, step.Preset, step.Label);
                            ok = true;
                            detail = $"moved ({(int)step.X.Value},{(int)step.Y.Value})";
                        }
                        else { ok = false; detail = "missing x/y"; }
                        break;
                    case "hover":
                    {
                        var r = ResolveTarget(ctx.UiaBridge, sid, app, wid, step.X, step.Y, step.Ref);
                        if (r != null)
                        {
                            AnimateAndWait(ctx.Compositor, sid, r.Value.Point, r.Value.Width, step.Preset, step.Label ?? step.Ref ?? "hover");
                            ctx.Compositor.TriggerHighlight(sid, r.Value.Bounds);
                            ok = true;
                            detail = $"hovered ({(int)r.Value.Point.X},{(int)r.Value.Point.Y})";
                        }
                        else { ok = false; detail = ResolveRefFailureDetail(ctx.RefStore, step.Ref, sid, app, wid); }
                        break;
                    }
                    case "click":
                    {
                        if (ctx.Coordinator.Takeover.State().Paused) { ok = false; detail = "paused-by-human"; break; }
                        if (step.Mode == "physical") { ok = false; detail = "blocked-physical-mode-disabled"; break; }
                        var r = ResolveTarget(ctx.UiaBridge, sid, app, wid, step.X, step.Y, step.Ref);
                        if (r != null)
                        {
                            var pre = ctx.UiaBridge.PreflightTargetAllowed(sid, app, step.Ref, wid, r.Value.Point.X, r.Value.Point.Y, "click", requireTargetAppWhenNoRef: true);
                            if (!pre.Allowed)
                            {
                                ok = false;
                                detail = pre.Reason ?? "blocked-by-safety-guard";
                            }
                            else
                            {
                                AnimateAndWait(ctx.Compositor, sid, r.Value.Point, r.Value.Width, step.Preset, step.Label ?? step.Ref ?? "click");
                                ctx.Compositor.TriggerHighlight(sid, r.Value.Bounds);
                                ctx.Compositor.TriggerClickEffect(sid, r.Value.Point);
                                var c = ctx.UiaBridge.PerformClick(sid, app, r.Value.Point.X, r.Value.Point.Y, step.Ref, step.Mode, wid);
                                ok = c.Clicked;
                                detail = c.Method;
                            }
                        }
                        else { ok = false; detail = ResolveRefFailureDetail(ctx.RefStore, step.Ref, sid, app, wid); }
                        break;
                    }
                    case "double_click":
                    {
                        if (ctx.Coordinator.Takeover.State().Paused) { ok = false; detail = "paused-by-human"; break; }
                        if (step.Mode == "physical") { ok = false; detail = "blocked-physical-mode-disabled"; break; }
                        var r = ResolveTarget(ctx.UiaBridge, sid, app, wid, step.X, step.Y, step.Ref);
                        if (r != null)
                        {
                            var pre = ctx.UiaBridge.PreflightTargetAllowed(sid, app, step.Ref, wid, r.Value.Point.X, r.Value.Point.Y, "double_click", requireTargetAppWhenNoRef: true);
                            if (!pre.Allowed)
                            {
                                ok = false;
                                detail = pre.Reason ?? "blocked-by-safety-guard";
                            }
                            else
                            {
                                AnimateAndWait(ctx.Compositor, sid, r.Value.Point, r.Value.Width, step.Preset, step.Label ?? "double_click");
                                ctx.Compositor.TriggerHighlight(sid, r.Value.Bounds);
                                ctx.Compositor.TriggerClickEffect(sid, r.Value.Point);
                                var c = ctx.UiaBridge.PerformDoubleClick(sid, app, r.Value.Point.X, r.Value.Point.Y, step.Ref, step.Mode, wid);
                                ok = c.Clicked;
                                detail = c.Method;
                            }
                        }
                        else { ok = false; detail = ResolveRefFailureDetail(ctx.RefStore, step.Ref, sid, app, wid); }
                        break;
                    }
                    case "right_click":
                    {
                        if (ctx.Coordinator.Takeover.State().Paused) { ok = false; detail = "paused-by-human"; break; }
                        if (step.Mode == "physical") { ok = false; detail = "blocked-physical-mode-disabled"; break; }
                        var r = ResolveTarget(ctx.UiaBridge, sid, app, wid, step.X, step.Y, step.Ref);
                        if (r != null)
                        {
                            var pre = ctx.UiaBridge.PreflightTargetAllowed(sid, app, step.Ref, wid, r.Value.Point.X, r.Value.Point.Y, "right_click", requireTargetAppWhenNoRef: true);
                            if (!pre.Allowed)
                            {
                                ok = false;
                                detail = pre.Reason ?? "blocked-by-safety-guard";
                            }
                            else
                            {
                                AnimateAndWait(ctx.Compositor, sid, r.Value.Point, r.Value.Width, step.Preset, step.Label ?? "right_click");
                                ctx.Compositor.TriggerHighlight(sid, r.Value.Bounds);
                                ctx.Compositor.TriggerClickEffect(sid, r.Value.Point);
                                var c = ctx.UiaBridge.PerformRightClick(sid, app, r.Value.Point.X, r.Value.Point.Y, step.Ref, step.Mode, wid);
                                ok = c.Clicked;
                                detail = c.Method;
                            }
                        }
                        else { ok = false; detail = ResolveRefFailureDetail(ctx.RefStore, step.Ref, sid, app, wid); }
                        break;
                    }
                    case "scroll":
                    {
                        var dx = step.Dx ?? 0;
                        var dy = step.Dy ?? 0;
                        if (dx == 0 && dy == 0 && string.IsNullOrWhiteSpace(step.Ref)) { ok = false; detail = "missing dx/dy"; break; }
                        if (ctx.Coordinator.Takeover.State().Paused) { ok = false; detail = "paused-by-human"; break; }
                        if (step.Mode == "physical") { ok = false; detail = "blocked-physical-mode-disabled"; break; }
                        double? sx = step.X;
                        double? sy = step.Y;
                        var r = ResolveTarget(ctx.UiaBridge, sid, app, wid, step.X, step.Y, step.Ref);
                        if (!string.IsNullOrWhiteSpace(step.Ref) && r == null)
                        {
                            ok = false;
                            detail = ResolveRefFailureDetail(ctx.RefStore, step.Ref, sid, app, wid);
                            break;
                        }
                        var pre = ctx.UiaBridge.PreflightTargetAllowed(
                            sid, app, step.Ref, wid,
                            r?.Point.X ?? step.X ?? 0.0,
                            r?.Point.Y ?? step.Y ?? 0.0,
                            "scroll",
                            requireTargetAppWhenNoRef: true
                        );
                        if (!pre.Allowed)
                        {
                            ok = false;
                            detail = pre.Reason ?? "blocked-by-safety-guard";
                            break;
                        }
                        if (r != null)
                        {
                            sx = r.Value.Point.X;
                            sy = r.Value.Point.Y;
                            AnimateAndWait(ctx.Compositor, sid, r.Value.Point, r.Value.Width, step.Preset, step.Label ?? "scroll");
                            ctx.Compositor.TriggerHighlight(sid, r.Value.Bounds);
                        }
                        var res = ctx.UiaBridge.PerformScroll(sid, app, sx, sy, step.Ref, dx, dy, step.Steps ?? 6, step.Mode, wid);
                        ok = res.Ok;
                        detail = res.Detail;
                        break;
                    }
                    case "drag":
                    {
                        if (ctx.Coordinator.Takeover.State().Paused) { ok = false; detail = "paused-by-human"; break; }
                        if (step.Mode == "physical") { ok = false; detail = "blocked-physical-mode-disabled"; break; }
                        var from = ResolveTarget(ctx.UiaBridge, sid, app, wid, step.FromX, step.FromY, step.FromRef);
                        var to = ResolveTarget(ctx.UiaBridge, sid, app, wid, step.ToX, step.ToY, step.ToRef);
                        if (from != null && to != null)
                        {
                            var g1 = ctx.UiaBridge.PreflightTargetAllowed(sid, app, step.FromRef, wid, from.Value.Point.X, from.Value.Point.Y, "drag-start");
                            if (!g1.Allowed) { ok = false; detail = g1.Reason ?? "blocked-by-safety-guard"; break; }
                            var g2 = ctx.UiaBridge.PreflightTargetAllowed(sid, app, step.ToRef, wid, to.Value.Point.X, to.Value.Point.Y, "drag-end");
                            if (!g2.Allowed) { ok = false; detail = g2.Reason ?? "blocked-by-safety-guard"; break; }
                            AnimateAndWait(ctx.Compositor, sid, from.Value.Point, from.Value.Width, step.Preset, step.Label ?? "drag");
                            ctx.Compositor.TriggerHighlight(sid, from.Value.Bounds);
                            var res = ctx.UiaBridge.PerformDrag(sid, app, from.Value.Point, to.Value.Point, step.Steps ?? 18, step.Mode, wid);
                            if (res.Ok)
                            {
                                AnimateAndWait(ctx.Compositor, sid, to.Value.Point, to.Value.Width, MotionPreset.Instant, step.Label ?? "drop");
                                ctx.Compositor.TriggerHighlight(sid, to.Value.Bounds);
                            }
                            ok = res.Ok;
                            detail = res.Detail;
                        }
                        else { ok = false; detail = "missing drag from/to"; }
                        break;
                    }
                    case "type":
                        if (step.Text != null)
                        {
                            var t = ctx.UiaBridge.TypeText(sid, step.Ref, step.Text, app, wid);
                            ok = t.Typed;
                            detail = t.Typed ? $"typed {step.Text.Length} chars" : (t.Reason ?? "type failed");
                        }
                        else { ok = false; detail = "missing text"; }
                        break;
                    case "key":
                        if (!string.IsNullOrWhiteSpace(step.Key))
                        {
                            var k = ctx.UiaBridge.PressKey(step.Key, step.Modifiers ?? new List<string>(), sid, app, wid);
                            ok = k.Pressed;
                            detail = k.Pressed ? $"key {step.Key}" : (k.Reason ?? "key failed");
                        }
                        else { ok = false; detail = "missing key"; }
                        break;
                    case "wait":
                    {
                        var ms = (int)Math.Max(0, Math.Min(5000, step.Ms ?? 100));
                        Thread.Sleep(ms);
                        ok = true;
                        detail = $"waited {ms}ms";
                        break;
                    }
                    case "wait_for":
                    {
                        var wf = ctx.UiaBridge.WaitForCondition(
                            sid, app, step.Query, step.Role, step.State ?? "present",
                            step.TimeoutMs ?? 5000.0, step.PollMs ?? 150.0, step.MaxDepth ?? 16, isCancelled, wid
                        );
                        ok = wf.Satisfied;
                        detail = wf.Satisfied ? $"wait_for {wf.State} in {(int)wf.ElapsedMs}ms ({wf.MatchedCount})" : (wf.Reason ?? "timeout");
                        matchedRef = wf.MatchedRef;
                        matchedBounds = wf.MatchedBounds;
                        break;
                    }
                    default:
                        ok = false;
                        detail = $"unknown action: {kind}";
                        break;
                }

                if (ok) succeeded++;
                else
                {
                    failed++;
                    if (IsSafetyOrHumanHalt(detail)) haltedForSafety = true;
                }
                var row = new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["action"] = kind,
                    ["ok"] = ok,
                    ["detail"] = detail,
                };
                if (matchedRef != null) row["matchedRef"] = matchedRef;
                if (matchedBounds != null) row["matchedBounds"] = matchedBounds;
                results.Add(row);
                if (!ok && stopOnError) break;
            }

            var responsePayload = new Dictionary<string, object?>
            {
                ["sessionId"] = sid,
                ["total"] = req.Actions.Count,
                ["succeeded"] = succeeded,
                ["failed"] = failed,
                ["totalMs"] = Math.Round(sw.Elapsed.TotalMilliseconds),
                ["results"] = results,
            };

            if (req.AfterSnapshot != null && !string.IsNullOrWhiteSpace(req.AppName) && !haltedForSafety && !isCancelled())
            {
                var snap = ctx.UiaBridge.Snapshot(
                    sid,
                    req.AppName,
                    req.AfterSnapshot.MaxDepth ?? 8,
                    req.AfterSnapshot.MaxVisited ?? 2000,
                    req.AfterSnapshot.InteractiveOnly ?? true,
                    req.AfterSnapshot.OcrFallback ?? false,
                    req.WindowId
                );
                responsePayload["afterSnapshot"] = SnapshotPayload(req.AppName, sid, snap);
                responsePayload["totalMs"] = Math.Round(sw.Elapsed.TotalMilliseconds);
            }

            return RpcResponse.Success(req.Id, responsePayload);
        }
        finally
        {
            if (acquiredForBatch && !string.IsNullOrWhiteSpace(req.AppName))
            {
                ctx.Coordinator.Locks.Release(req.AppName, req.WindowId, sid, exactScopeOnly: true);
            }
            ctx.Compositor.NotifyLockActivity();
        }
    }
}
