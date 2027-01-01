using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace KoffPointerWinCore;

internal readonly record struct TrailSample(PointD Point, double TimestampSec);

internal sealed class SessionCursorState
{
    public string SessionId { get; }
    public CursorSkin Skin { get; set; }
    public PointD Position { get; set; }
    public bool Visible { get; set; }
    public bool Pinned { get; set; }
    public double Opacity { get; set; }
    public double Scale { get; set; } = 1.0;
    public double LastActivityAt { get; set; }
    public string ActiveLabel { get; set; }
    public List<TrailSample> Trail { get; } = new();
    public List<ClickRipple> Ripples { get; } = new();
    public List<TrajectorySample> Path { get; set; } = new();
    public int PathIndex;
    public bool HasExplicitPosition { get; set; }
    public double MoveStartAt { get; set; }
    public Action? MoveCompletion { get; set; }
    public double ClickDownUntil { get; set; }

    public bool IsMoving => Path.Count > 0;

    public SessionCursorState(string sessionId, CursorSkin skin, PointD initialPosition, double now, bool hasExplicitPosition = false)
    {
        SessionId = sessionId;
        Skin = skin.Clamped();
        Position = initialPosition;
        LastActivityAt = now;
        ActiveLabel = Skin.Label;
        HasExplicitPosition = hasExplicitPosition;
    }
}

/// <summary>
/// Per-pixel alpha click-through overlay compositor (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST)
/// with automatic headless fallback for non-interactive CI sessions.
/// </summary>
public sealed class OverlayCompositor : IDisposable
{
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_TOPMOST = 0x00000008;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const byte AC_SRC_OVER = 0x00;
    private const byte AC_SRC_ALPHA = 0x01;
    private const int ULW_ALPHA = 0x02;

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeSize { public int Width; public int Height; }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct BLENDFUNCTION
    {
        public byte BlendOp;
        public byte BlendFlags;
        public byte SourceConstantAlpha;
        public byte AlphaFormat;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UpdateLayeredWindow(
        IntPtr hwnd,
        IntPtr hdcDst,
        ref NativePoint pptDst,
        ref NativeSize psize,
        IntPtr hdcSrc,
        ref NativePoint pptSrc,
        uint crKey,
        ref BLENDFUNCTION pblend,
        uint dwFlags
    );

    [DllImport("user32.dll")]
    private static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

    private static readonly IntPtr DpiAwarenessContextPerMonitorAwareV2 = new(-4);

    /// <summary>
    /// Idempotently activates PerMonitorV2 DPI awareness before any VirtualScreen,
    /// UIA BoundingRectangle, or GetCursorPos calls (including headless mode).
    /// </summary>
    public static void EnsurePerMonitorV2DpiAwareness()
    {
        try { SetProcessDpiAwarenessContext(DpiAwarenessContextPerMonitorAwareV2); } catch { }
        try { Application.SetHighDpiMode(HighDpiMode.PerMonitorV2); } catch { }
    }

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleDC(IntPtr hDC);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteDC(IntPtr hDC);

    [DllImport("gdi32.dll")]
    private static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFOHEADER
    {
        public uint BiSize;
        public int BiWidth;
        public int BiHeight;
        public ushort BiPlanes;
        public ushort BiBitCount;
        public uint BiCompression;
        public uint BiSizeImage;
        public int BiXPelsPerMeter;
        public int BiYPelsPerMeter;
        public uint BiClrUsed;
        public uint BiClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFO
    {
        public BITMAPINFOHEADER BmiHeader;
        public uint BmiColors;
    }

    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern IntPtr CreateDIBSection(
        IntPtr hdc,
        ref BITMAPINFO pbmi,
        uint usage,
        out IntPtr ppvBits,
        IntPtr hSection,
        uint offset
    );

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr hObject);

    private sealed class LayeredOverlayForm : Form
    {
        private const int WM_SETCURSOR = 0x0020;
        private const int WM_MOUSEACTIVATE = 0x0021;
        private const int MA_NOACTIVATE = 3;
        private const int WM_NCHITTEST = 0x0084;
        private const int HTTRANSPARENT = -1;

        protected override bool ShowWithoutActivation => true;

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST)
            {
                m.Result = new IntPtr(HTTRANSPARENT);
                return;
            }
            if (m.Msg == WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(MA_NOACTIVATE);
                return;
            }
            if (m.Msg == WM_SETCURSOR)
            {
                // Return TRUE (1) to stop DefWindowProc from overriding the underlying cursor shape.
                m.Result = new IntPtr(1);
                return;
            }
            base.WndProc(ref m);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
                return cp;
            }
        }

        public LayeredOverlayForm(Rectangle bounds)
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            Bounds = bounds;
            Text = "koff-pointer-overlay";
        }
    }

    private readonly object _lock = new();
    private readonly SessionCoordinator _coordinator;
    private readonly Dictionary<string, SessionCursorState> _sessions = new();
    private readonly List<TargetHighlight> _highlights = new();
    private readonly bool _headless;
    private readonly double _fadeIdleSec = 5.0;
    private readonly double _fadeInSec = 0.12;
    private readonly double _takeoverPollIntervalSec = 0.05;
    private readonly double _sessionEvictTtlSec = 300.0;
    private readonly int _maxSessions = 64;
    private double _lastTickAt;
    private double _lastTakeoverSampleAt;

    private Thread? _uiThread;
    private LayeredOverlayForm? _form;
    private System.Windows.Forms.Timer? _uiTimer;
    private System.Threading.Timer? _headlessTimer;
    private System.Threading.Timer? _idleTakeoverTimer;
    private readonly ManualResetEventSlim _uiReady = new(false);
    private volatile bool _disposed;
    private bool _timerRunning;
    private Rectangle _virtualBounds = new(0, 0, 1920, 1080);

    // Persistent CreateDIBSection backbuffer (reallocated only when virtual screen dimensions change)
    private IntPtr _backScreenDc = IntPtr.Zero;
    private IntPtr _backMemDc = IntPtr.Zero;
    private IntPtr _backDib = IntPtr.Zero;
    private IntPtr _backOldObj = IntPtr.Zero;
    private IntPtr _backBits = IntPtr.Zero;
    private Bitmap? _backBitmap;
    private int _backWidth;
    private int _backHeight;
    private Rectangle? _prevDirtyRect;

    public bool IsHeadless => _headless;

    public OverlayCompositor(SessionCoordinator? coordinator = null, bool? headless = null)
    {
        EnsurePerMonitorV2DpiAwareness();
        _coordinator = coordinator ?? SessionCoordinator.Shared;
        _headless = headless ?? DetectHeadless();

        var now = MonoNow();
        _sessions["default"] = new SessionCursorState("default", CursorSkin.Default(), new PointD(520, 360), now, hasExplicitPosition: true);

        try
        {
            var vs = SystemInformation.VirtualScreen;
            if (vs.Width > 0 && vs.Height > 0) _virtualBounds = vs;
        }
        catch
        {
            // keep default 1920x1080
        }
    }

    private static bool DetectHeadless()
    {
        if (Environment.GetEnvironmentVariable("KOFF_POINTER_HEADLESS") == "1") return true;
        return !Environment.UserInteractive;
    }

    private static double MonoNow() => (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency;

    public (int Width, int Height) PrimaryScreenSize()
    {
        try
        {
            var p = Screen.PrimaryScreen?.Bounds;
            if (p.HasValue && p.Value.Width > 0 && p.Value.Height > 0)
            {
                return (p.Value.Width, p.Value.Height);
            }
        }
        catch
        {
            // fallback
        }
        return (1920, 1080);
    }

    public int DisplayCount()
    {
        try
        {
            return Math.Max(1, Screen.AllScreens.Length);
        }
        catch
        {
            return 1;
        }
    }

    public void Start()
    {
        if (_headless || _uiThread != null) return;

        _uiThread = new Thread(RunUiLoop)
        {
            IsBackground = true,
            Name = "koff-pointer-overlay-ui",
        };
        _uiThread.SetApartmentState(ApartmentState.STA);
        _uiThread.Start();
        _uiReady.Wait(TimeSpan.FromSeconds(3));
    }

    private void RunUiLoop()
    {
        try
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        }
        catch
        {
            // already initialized
        }

        _form = new LayeredOverlayForm(_virtualBounds);
        _form.Show();
        _uiTimer = new System.Windows.Forms.Timer { Interval = 8 };
        _uiTimer.Tick += (_, _) => TickAndRender(renderGdi: true);

        SystemEvents.DisplaySettingsChanged += OnDisplaySettingsChanged;
        _uiReady.Set();
        Application.Run(_form);
    }

    private void OnDisplaySettingsChanged(object? sender, EventArgs e)
    {
        if (_form == null || _form.IsDisposed) return;
        try
        {
            _form.BeginInvoke(() =>
            {
                var vs = SystemInformation.VirtualScreen;
                if (vs.Width > 0 && vs.Height > 0)
                {
                    _virtualBounds = vs;
                    _form.Bounds = vs;
                }
            });
        }
        catch
        {
            // ignore shutdown race
        }
    }

    private void EnsureTimerRunningLocked()
    {
        if (_disposed || _timerRunning) return;
        StopIdleTakeoverTimerLocked();
        _timerRunning = true;
        var now = MonoNow();
        _lastTickAt = now;
        _lastTakeoverSampleAt = now;
        _coordinator.Takeover.ResetSampleBaseline();

        if (_headless)
        {
            _headlessTimer ??= new System.Threading.Timer(_ => TickAndRender(renderGdi: false), null, 8, 8);
            _headlessTimer.Change(8, 8);
            return;
        }

        if (_form != null && !_form.IsDisposed && _uiTimer != null)
        {
            try
            {
                _form.BeginInvoke(() =>
                {
                    if (!_disposed && _uiTimer != null) _uiTimer.Start();
                });
            }
            catch
            {
                _timerRunning = false;
            }
        }
        else
        {
            _headlessTimer ??= new System.Threading.Timer(_ => TickAndRender(renderGdi: false), null, 8, 8);
            _headlessTimer.Change(8, 8);
        }
    }

    private void StopTimerLocked()
    {
        if (!_timerRunning) return;
        _timerRunning = false;
        _headlessTimer?.Change(Timeout.Infinite, Timeout.Infinite);
        if (_form != null && !_form.IsDisposed && _uiTimer != null)
        {
            try
            {
                _form.BeginInvoke(() => _uiTimer?.Stop());
            }
            catch
            {
                // ignore
            }
        }
        EnsureIdleTakeoverWatcherLocked();
    }

    private void StopIdleTakeoverTimerLocked()
    {
        _idleTakeoverTimer?.Change(Timeout.Infinite, Timeout.Infinite);
    }

    private void EnsureIdleTakeoverWatcherLocked()
    {
        if (_disposed || _timerRunning || _coordinator.Locks.ActiveLockCount() == 0)
        {
            StopIdleTakeoverTimerLocked();
            return;
        }
        var now = MonoNow();
        _lastTickAt = now;
        _lastTakeoverSampleAt = now;
        _coordinator.Takeover.ResetSampleBaseline();
        if (_idleTakeoverTimer == null)
        {
            _idleTakeoverTimer = new System.Threading.Timer(_ =>
            {
                if (_disposed) return;
                if (_coordinator.Locks.ActiveLockCount() == 0)
                {
                    lock (_lock) StopIdleTakeoverTimerLocked();
                    return;
                }
                _coordinator.Takeover.SamplePointer();
            }, null, 125, 125);
        }
        else
        {
            _idleTakeoverTimer.Change(125, 125);
        }
    }

    public void NotifyLockActivity()
    {
        lock (_lock)
        {
            EnsureIdleTakeoverWatcherLocked();
        }
    }

    private void EvictIdleSessionsLocked(double now)
    {
        var expired = _sessions
            .Where(kv =>
                kv.Key != "default" &&
                !kv.Value.Pinned &&
                !kv.Value.Visible &&
                kv.Value.Opacity <= 0.01 &&
                kv.Value.Path.Count == 0 &&
                kv.Value.Ripples.Count == 0 &&
                (now - kv.Value.LastActivityAt) > _sessionEvictTtlSec)
            .Select(kv => kv.Key)
            .ToList();
        foreach (var sid in expired) _sessions.Remove(sid);

        if (_sessions.Count > _maxSessions)
        {
            var candidates = _sessions.Values
                .Where(s => s.SessionId != "default" && !s.Pinned && s.Path.Count == 0 && s.Ripples.Count == 0)
                .OrderBy(s => s.LastActivityAt)
                .ToList();
            var excess = _sessions.Count - _maxSessions;
            foreach (var c in candidates)
            {
                if (excess <= 0) break;
                _sessions.Remove(c.SessionId);
                excess--;
            }
        }
    }

    public void EvictIdleSessions(double? nowMono = null)
    {
        var now = nowMono ?? MonoNow();
        lock (_lock)
        {
            EvictIdleSessionsLocked(now);
        }
    }

    public int SessionCount()
    {
        lock (_lock) return _sessions.Count;
    }

    private SessionCursorState GetOrCreateLocked(string sessionId, double now)
    {
        EvictIdleSessionsLocked(now);
        if (!_sessions.TryGetValue(sessionId, out var state))
        {
            var skin = sessionId == "coder" ? CursorSkin.Secondary() : CursorSkin.Default();
            state = new SessionCursorState(sessionId, skin, new PointD(480, 340), now);
            _sessions[sessionId] = state;
        }
        return state;
    }

    public CursorSnapshotDTO SetSkin(string sessionId, CursorSkin skin)
    {
        var now = MonoNow();
        lock (_lock)
        {
            var s = GetOrCreateLocked(sessionId, now);
            s.Skin = skin.Clamped();
            s.ActiveLabel = s.Skin.Label;
            if (!s.Visible && s.Opacity <= 0.01) s.Opacity = 0.15;
            s.Visible = true;
            s.LastActivityAt = now;
            EnsureTimerRunningLocked();
            return ToDto(s);
        }
    }

    public CursorSnapshotDTO ShowCursor(string sessionId, PointD? point = null, string? label = null, bool? pinned = null)
    {
        var now = MonoNow();
        lock (_lock)
        {
            var s = GetOrCreateLocked(sessionId, now);
            if (point.HasValue)
            {
                s.Position = point.Value;
                s.HasExplicitPosition = true;
            }
            if (label != null) s.ActiveLabel = label.Length > 40 ? label[..40] : label;
            if (pinned.HasValue) s.Pinned = pinned.Value;
            if (!s.Visible && s.Opacity <= 0.01) s.Opacity = 0.15;
            s.Visible = true;
            s.LastActivityAt = now;
            EnsureTimerRunningLocked();
            return ToDto(s);
        }
    }

    public void HideCursor(string? sessionId)
    {
        var completions = new List<Action>();
        var needsClearFrame = false;

        lock (_lock)
        {
            if (string.IsNullOrWhiteSpace(sessionId))
            {
                foreach (var s in _sessions.Values)
                {
                    if (s.Visible || s.Opacity > 0.01 || s.Trail.Count > 0 || s.Ripples.Count > 0)
                        needsClearFrame = true;
                    s.Visible = false;
                    s.Pinned = false;
                    s.Opacity = 0.0;
                    s.Path.Clear();
                    s.Trail.Clear();
                    s.Ripples.Clear();
                    if (s.MoveCompletion != null)
                    {
                        completions.Add(s.MoveCompletion);
                        s.MoveCompletion = null;
                    }
                }
                if (_highlights.Count > 0)
                {
                    needsClearFrame = true;
                    _highlights.Clear();
                }
            }
            else if (_sessions.TryGetValue(sessionId, out var s))
            {
                if (s.Visible || s.Opacity > 0.01 || s.Trail.Count > 0 || s.Ripples.Count > 0)
                    needsClearFrame = true;
                s.Visible = false;
                s.Pinned = false;
                s.Opacity = 0.0;
                s.Path.Clear();
                s.Trail.Clear();
                s.Ripples.Clear();
                if (s.MoveCompletion != null)
                {
                    completions.Add(s.MoveCompletion);
                    s.MoveCompletion = null;
                }
                if (_highlights.RemoveAll(h => h.SessionId == sessionId) > 0)
                {
                    needsClearFrame = true;
                }
            }
        }

        // Invoke completion callbacks OUTSIDE _lock to avoid reentrancy deadlocks.
        foreach (var cb in completions)
        {
            cb();
        }

        if (needsClearFrame && !_headless && _form != null && !_form.IsDisposed)
        {
            try
            {
                _form.BeginInvoke(() => TickAndRender(renderGdi: true));
            }
            catch
            {
                // ignore shutdown race
            }
        }
    }

    public List<CursorSnapshotDTO> ListCursors()
    {
        lock (_lock)
        {
            return _sessions.Values
                .OrderBy(s => s.SessionId, StringComparer.Ordinal)
                .Select(ToDto)
                .ToList();
        }
    }

    public void TriggerHighlight(string sessionId, BoundsDTO? bounds)
    {
        if (bounds == null || bounds.Width <= 1 || bounds.Height <= 1) return;
        var now = MonoNow();
        lock (_lock)
        {
            var s = GetOrCreateLocked(sessionId, now);
            _highlights.Add(new TargetHighlight(
                sessionId,
                new RectangleF((float)bounds.X, (float)bounds.Y, (float)bounds.Width, (float)bounds.Height),
                s.Skin.PrimaryColor,
                now,
                0.42
            ));
            EnsureTimerRunningLocked();
        }
    }

    public void TriggerClickEffect(string sessionId, PointD pt)
    {
        var now = MonoNow();
        lock (_lock)
        {
            var s = GetOrCreateLocked(sessionId, now);
            s.Position = pt;
            s.Visible = true;
            s.Opacity = 1.0;
            s.LastActivityAt = now;
            s.ClickDownUntil = now + 0.14;
            s.Ripples.Add(new ClickRipple(pt, now, s.Skin.RippleColor));
            EnsureTimerRunningLocked();
        }
    }

    public void AnimateMove(
        string sessionId,
        PointD target,
        double targetWidth = 44.0,
        MotionPreset? presetOverride = null,
        string? label = null,
        Action? completion = null
    )
    {
        var now = MonoNow();
        Action? superseded = null;
        Action? immediate = null;

        lock (_lock)
        {
            var s = GetOrCreateLocked(sessionId, now);
            superseded = s.MoveCompletion;
            s.MoveCompletion = null;

            if (!s.HasExplicitPosition)
            {
                var dist = Math.Sqrt(Math.Pow(target.X - s.Position.X, 2) + Math.Pow(target.Y - s.Position.Y, 2));
                if (dist > 550.0)
                {
                    s.Position = new PointD(target.X - 140.0, target.Y + 115.0);
                    s.Opacity = 0.0;
                    s.Trail.Clear();
                }
                s.HasExplicitPosition = true;
            }

            if (!s.Visible && s.Opacity <= 0.01) s.Opacity = 0.15;
            s.Visible = true;
            s.LastActivityAt = now;
            if (label != null) s.ActiveLabel = label.Length > 40 ? label[..40] : label;

            var preset = presetOverride ?? s.Skin.Preset;
            if (preset == MotionPreset.Instant)
            {
                s.Position = target;
                s.Path.Clear();
                s.PathIndex = 0;
                s.Trail.Clear();
                immediate = completion;
                EnsureTimerRunningLocked();
            }
            else
            {
                var path = MotionPhysics.GeneratePath(s.Position, target, preset, targetWidth, 120.0);
                s.Path = path;
                s.PathIndex = 0;
                s.MoveStartAt = now;
                s.MoveCompletion = completion;
                EnsureTimerRunningLocked();
            }
        }

        superseded?.Invoke();
        immediate?.Invoke();
    }

    private void TickAndRender(bool renderGdi)
    {
        if (_disposed) return;
        var now = MonoNow();
        if (now - _lastTakeoverSampleAt >= _takeoverPollIntervalSec)
        {
            _lastTakeoverSampleAt = now;
            _coordinator.Takeover.SamplePointer();
        }
        var dt = _lastTickAt <= 0.0 ? (1.0 / 120.0) : Math.Max(0.001, Math.Min(0.05, now - _lastTickAt));
        _lastTickAt = now;

        var completions = new List<Action>();
        var anyActive = false;

        List<(PointD Pos, CursorSkin Skin, double Opacity, double Scale, string Label, List<PointD> Trail, List<ClickRipple> Ripples)> drawCursors;
        List<TargetHighlight> drawHighlights;

        lock (_lock)
        {
            foreach (var s in _sessions.Values)
            {
                if (s.Path.Count > 0)
                {
                    var elapsed = Math.Max(0.0, now - s.MoveStartAt);
                    var (pt, finished) = MotionPhysics.SamplePath(s.Path, elapsed, ref s.PathIndex);
                    s.Position = pt;
                    s.LastActivityAt = now;

                    if (s.Skin.TrailLength > 0)
                    {
                        var append = s.Trail.Count == 0 ||
                                     Math.Sqrt(Math.Pow(pt.X - s.Trail[^1].Point.X, 2) + Math.Pow(pt.Y - s.Trail[^1].Point.Y, 2)) >= 1.5;
                        if (append)
                        {
                            s.Trail.Add(new TrailSample(pt, now));
                        }
                    }
                    else
                    {
                        s.Trail.Clear();
                    }

                    if (finished)
                    {
                        s.Path.Clear();
                        s.PathIndex = 0;
                        if (s.MoveCompletion != null)
                        {
                            completions.Add(s.MoveCompletion);
                            s.MoveCompletion = null;
                        }
                    }
                    anyActive = true;
                }

                var trailLifeSec = Math.Max(0.06, s.Skin.TrailLength * 0.014);
                if (s.Skin.TrailLength <= 0)
                {
                    s.Trail.Clear();
                }
                else
                {
                    s.Trail.RemoveAll(t => (now - t.TimestampSec) > trailLifeSec);
                }
                if (s.Trail.Count > 0) anyActive = true;

                s.Ripples.RemoveAll(r => (now - r.StartedAtSec) > 0.48);
                if (s.Ripples.Count > 0) anyActive = true;

                if (now < s.ClickDownUntil)
                {
                    s.Scale = 0.88;
                    anyActive = true;
                }
                else if (Math.Abs(s.Scale - 1.0) > 0.005)
                {
                    s.Scale += (1.0 - s.Scale) * (1.0 - Math.Exp(-dt * 22.0));
                    anyActive = true;
                }
                else
                {
                    s.Scale = 1.0;
                }

                if (s.Visible && !s.Pinned && s.Path.Count == 0)
                {
                    var idle = now - s.LastActivityAt;
                    if (idle > _fadeIdleSec)
                    {
                        s.Opacity = Math.Max(0.0, 1.0 - (idle - _fadeIdleSec) / 0.85);
                        if (s.Opacity <= 0.01)
                        {
                            s.Visible = false;
                            s.Opacity = 0.0;
                            s.Trail.Clear();
                        }
                        else
                        {
                            anyActive = true;
                        }
                    }
                    else
                    {
                        s.Opacity = s.Opacity < 0.999 ? Math.Min(1.0, s.Opacity + dt / _fadeInSec) : 1.0;
                        anyActive = true;
                    }
                }
                else if (s.Visible)
                {
                    s.Opacity = s.Opacity < 0.999 ? Math.Min(1.0, s.Opacity + dt / _fadeInSec) : 1.0;
                    anyActive = true;
                }
            }

            _highlights.RemoveAll(h => (now - h.StartedAtSec) >= h.DurationSec);
            if (_highlights.Count > 0) anyActive = true;

            EvictIdleSessionsLocked(now);

            drawHighlights = _highlights.ToList();
            drawCursors = _sessions.Values
                .Where(s => s.Visible || s.Ripples.Count > 0 || s.Trail.Count > 0)
                .Select(s => (s.Position, s.Skin, s.Opacity, s.Scale, s.ActiveLabel, s.Trail.Select(t => t.Point).ToList(), s.Ripples.ToList()))
                .ToList();

            if (!anyActive)
            {
                StopTimerLocked();
            }
        }

        foreach (var cb in completions)
        {
            cb();
        }

        if (renderGdi && _form != null && !_form.IsDisposed)
        {
            RenderLayeredFrame(drawHighlights, drawCursors, now);
        }
    }

    public static Rectangle? ComputeDirtyBounds(
        IReadOnlyList<TargetHighlight> highlights,
        IReadOnlyList<(PointD Pos, CursorSkin Skin, double Opacity, double Scale, string Label, List<PointD> Trail, List<ClickRipple> Ripples)> cursors,
        Rectangle virtualBounds
    )
    {
        var hasAny = false;
        var minX = int.MaxValue;
        var minY = int.MaxValue;
        var maxX = int.MinValue;
        var maxY = int.MinValue;

        void Expand(double x, double y, double w, double h, int pad)
        {
            hasAny = true;
            minX = Math.Min(minX, (int)Math.Floor(x) - pad);
            minY = Math.Min(minY, (int)Math.Floor(y) - pad);
            maxX = Math.Max(maxX, (int)Math.Ceiling(x + w) + pad);
            maxY = Math.Max(maxY, (int)Math.Ceiling(y + h) + pad);
        }

        foreach (var hl in highlights)
        {
            Expand(hl.Rect.X, hl.Rect.Y, hl.Rect.Width, hl.Rect.Height, 12);
        }
        foreach (var c in cursors)
        {
            if (c.Opacity > 0.01)
            {
                Expand(c.Pos.X, c.Pos.Y, c.Skin.Size * 2, c.Skin.Size * 2, 260);
            }
            foreach (var tp in c.Trail)
            {
                Expand(tp.X, tp.Y, 0, 0, 24);
            }
            foreach (var rp in c.Ripples)
            {
                Expand(rp.Center.X, rp.Center.Y, 0, 0, 140);
            }
        }

        if (!hasAny) return null;
        var local = Rectangle.FromLTRB(
            Math.Max(0, minX - virtualBounds.Left),
            Math.Max(0, minY - virtualBounds.Top),
            Math.Min(virtualBounds.Width, maxX - virtualBounds.Left),
            Math.Min(virtualBounds.Height, maxY - virtualBounds.Top)
        );
        return (local.Width > 0 && local.Height > 0) ? local : null;
    }

    private void ReleaseBackbuffer()
    {
        _backBitmap?.Dispose();
        _backBitmap = null;
        if (_backMemDc != IntPtr.Zero && _backOldObj != IntPtr.Zero)
        {
            SelectObject(_backMemDc, _backOldObj);
        }
        _backOldObj = IntPtr.Zero;
        if (_backDib != IntPtr.Zero)
        {
            DeleteObject(_backDib);
            _backDib = IntPtr.Zero;
        }
        if (_backMemDc != IntPtr.Zero)
        {
            DeleteDC(_backMemDc);
            _backMemDc = IntPtr.Zero;
        }
        if (_backScreenDc != IntPtr.Zero)
        {
            ReleaseDC(IntPtr.Zero, _backScreenDc);
            _backScreenDc = IntPtr.Zero;
        }
        _backBits = IntPtr.Zero;
        _backWidth = 0;
        _backHeight = 0;
        _prevDirtyRect = null;
    }

    private bool EnsureBackbuffer(int width, int height)
    {
        if (_backBitmap != null && _backMemDc != IntPtr.Zero && _backWidth == width && _backHeight == height)
        {
            return true;
        }
        ReleaseBackbuffer();

        _backScreenDc = GetDC(IntPtr.Zero);
        if (_backScreenDc == IntPtr.Zero) return false;
        _backMemDc = CreateCompatibleDC(_backScreenDc);
        if (_backMemDc == IntPtr.Zero)
        {
            ReleaseBackbuffer();
            return false;
        }

        var bmi = new BITMAPINFO
        {
            BmiHeader = new BITMAPINFOHEADER
            {
                BiSize = (uint)Marshal.SizeOf<BITMAPINFOHEADER>(),
                BiWidth = width,
                BiHeight = -height, // top-down DIB
                BiPlanes = 1,
                BiBitCount = 32,
                BiCompression = 0, // BI_RGB
                BiSizeImage = (uint)(width * height * 4),
            },
        };

        _backDib = CreateDIBSection(_backScreenDc, ref bmi, 0, out _backBits, IntPtr.Zero, 0);
        if (_backDib == IntPtr.Zero || _backBits == IntPtr.Zero)
        {
            ReleaseBackbuffer();
            return false;
        }

        _backOldObj = SelectObject(_backMemDc, _backDib);
        _backBitmap = new Bitmap(width, height, width * 4, PixelFormat.Format32bppPArgb, _backBits);
        _backWidth = width;
        _backHeight = height;
        using (var g = Graphics.FromImage(_backBitmap))
        {
            g.Clear(Color.Transparent);
        }
        return true;
    }

    private void RenderLayeredFrame(
        List<TargetHighlight> highlights,
        List<(PointD Pos, CursorSkin Skin, double Opacity, double Scale, string Label, List<PointD> Trail, List<ClickRipple> Ripples)> cursors,
        double now
    )
    {
        if (_form == null || _form.IsDisposed) return;
        var vb = _virtualBounds;
        if (vb.Width <= 0 || vb.Height <= 0) return;
        if (!EnsureBackbuffer(vb.Width, vb.Height) || _backBitmap == null) return;

        var currDirty = ComputeDirtyBounds(highlights, cursors, vb);
        Rectangle? paintRegion = (currDirty, _prevDirtyRect) switch
        {
            (null, null) => null,
            (Rectangle c, null) => c,
            (null, Rectangle p) => p,
            (Rectangle c, Rectangle p) => Rectangle.Union(c, p),
        };
        if (paintRegion == null) return;

        var clip = Rectangle.Intersect(paintRegion.Value, new Rectangle(0, 0, vb.Width, vb.Height));
        if (clip.Width <= 0 || clip.Height <= 0)
        {
            _prevDirtyRect = currDirty;
            return;
        }

        using (var g = Graphics.FromImage(_backBitmap))
        {
            g.SetClip(clip);
            g.Clear(Color.Transparent);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var origin = vb.Location;

            foreach (var hl in highlights)
            {
                CursorRenderer.DrawHighlight(g, hl, now, origin);
            }
            foreach (var c in cursors)
            {
                CursorRenderer.DrawTrail(g, c.Trail, c.Skin, c.Opacity, origin);
                CursorRenderer.DrawRipples(g, c.Ripples, now, origin);
                CursorRenderer.DrawCursor(g, c.Pos, c.Skin, c.Opacity, c.Scale, c.Label, origin);
            }
        }

        _prevDirtyRect = currDirty;

        var size = new NativeSize { Width = vb.Width, Height = vb.Height };
        var srcPt = new NativePoint { X = 0, Y = 0 };
        var dstPt = new NativePoint { X = vb.Left, Y = vb.Top };
        var blend = new BLENDFUNCTION
        {
            BlendOp = AC_SRC_OVER,
            BlendFlags = 0,
            SourceConstantAlpha = 255,
            AlphaFormat = AC_SRC_ALPHA,
        };
        UpdateLayeredWindow(_form.Handle, _backScreenDc, ref dstPt, ref size, _backMemDc, ref srcPt, 0, ref blend, ULW_ALPHA);
    }

    private static CursorSnapshotDTO ToDto(SessionCursorState s) =>
        new(s.SessionId, s.Position.X, s.Position.Y, s.Visible, s.IsMoving, s.Pinned, s.Skin);

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        lock (_lock)
        {
            StopTimerLocked();
            StopIdleTakeoverTimerLocked();
        }
        _headlessTimer?.Dispose();
        _idleTakeoverTimer?.Dispose();
        if (_form != null && !_form.IsDisposed)
        {
            try
            {
                SystemEvents.DisplaySettingsChanged -= OnDisplaySettingsChanged;
                _form.BeginInvoke(() =>
                {
                    _uiTimer?.Stop();
                    _uiTimer?.Dispose();
                    ReleaseBackbuffer();
                    _form.Close();
                });
            }
            catch
            {
                ReleaseBackbuffer();
            }
        }
        else
        {
            ReleaseBackbuffer();
        }
        _uiReady.Dispose();
    }
}
