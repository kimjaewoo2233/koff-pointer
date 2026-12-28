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
    public List<PointD> Trail { get; } = new();
    public List<ClickRipple> Ripples { get; } = new();
    public List<TrajectorySample> Path { get; set; } = new();
    public double MoveStartAt { get; set; }
    public Action? MoveCompletion { get; set; }
    public double ClickDownUntil { get; set; }

    public bool IsMoving => Path.Count > 0;

    public SessionCursorState(string sessionId, CursorSkin skin, PointD initialPosition, double now)
    {
        SessionId = sessionId;
        Skin = skin.Clamped();
        Position = initialPosition;
        LastActivityAt = now;
        ActiveLabel = Skin.Label;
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

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateCompatibleDC(IntPtr hDC);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteDC(IntPtr hDC);

    [DllImport("gdi32.dll")]
    private static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr hObject);

    private sealed class LayeredOverlayForm : Form
    {
        protected override bool ShowWithoutActivation => true;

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

    private Thread? _uiThread;
    private LayeredOverlayForm? _form;
    private System.Windows.Forms.Timer? _uiTimer;
    private System.Threading.Timer? _headlessTimer;
    private readonly ManualResetEventSlim _uiReady = new(false);
    private volatile bool _disposed;
    private bool _timerRunning;
    private Rectangle _virtualBounds = new(0, 0, 1920, 1080);

    public bool IsHeadless => _headless;

    public OverlayCompositor(SessionCoordinator? coordinator = null, bool? headless = null)
    {
        _coordinator = coordinator ?? SessionCoordinator.Shared;
        _headless = headless ?? DetectHeadless();

        var now = MonoNow();
        _sessions["default"] = new SessionCursorState("default", CursorSkin.Default(), new PointD(520, 360), now);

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
        _timerRunning = true;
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
    }

    private SessionCursorState GetOrCreateLocked(string sessionId, double now)
    {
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
            s.Visible = true;
            s.Opacity = 1.0;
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
            if (point.HasValue) s.Position = point.Value;
            if (label != null) s.ActiveLabel = label.Length > 40 ? label[..40] : label;
            if (pinned.HasValue) s.Pinned = pinned.Value;
            s.Visible = true;
            s.Opacity = 1.0;
            s.LastActivityAt = now;
            EnsureTimerRunningLocked();
            return ToDto(s);
        }
    }

    public void HideCursor(string? sessionId)
    {
        lock (_lock)
        {
            if (string.IsNullOrWhiteSpace(sessionId))
            {
                foreach (var s in _sessions.Values)
                {
                    s.Visible = false;
                    s.Opacity = 0.0;
                    s.Path.Clear();
                    s.Trail.Clear();
                    s.Ripples.Clear();
                    s.MoveCompletion?.Invoke();
                    s.MoveCompletion = null;
                }
            }
            else if (_sessions.TryGetValue(sessionId, out var s))
            {
                s.Visible = false;
                s.Opacity = 0.0;
                s.Path.Clear();
                s.Trail.Clear();
                s.Ripples.Clear();
                s.MoveCompletion?.Invoke();
                s.MoveCompletion = null;
            }
            EnsureTimerRunningLocked();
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

            s.Visible = true;
            s.Opacity = 1.0;
            s.LastActivityAt = now;
            if (label != null) s.ActiveLabel = label.Length > 40 ? label[..40] : label;

            var preset = presetOverride ?? s.Skin.Preset;
            if (preset == MotionPreset.Instant)
            {
                s.Position = target;
                s.Path.Clear();
                s.Trail.Clear();
                immediate = completion;
                EnsureTimerRunningLocked();
            }
            else
            {
                var path = MotionPhysics.GeneratePath(s.Position, target, preset, targetWidth, 120.0);
                s.Path = path;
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
        _coordinator.Takeover.SamplePointer();
        var now = MonoNow();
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
                    var elapsed = now - s.MoveStartAt;
                    var last = s.Path[^1];
                    if (elapsed >= last.ElapsedSec)
                    {
                        s.Position = last.Point;
                        s.Path.Clear();
                        s.LastActivityAt = now;
                        if (s.MoveCompletion != null)
                        {
                            completions.Add(s.MoveCompletion);
                            s.MoveCompletion = null;
                        }
                    }
                    else
                    {
                        var sample = s.Path.FirstOrDefault(p => p.ElapsedSec >= elapsed);
                        if (sample.ElapsedSec <= 0 && elapsed > 0) sample = last;
                        s.Position = sample.Point;
                        s.LastActivityAt = now;
                    }

                    s.Trail.Add(s.Position);
                    while (s.Trail.Count > Math.Max(1, s.Skin.TrailLength))
                    {
                        s.Trail.RemoveAt(0);
                    }
                    anyActive = true;
                }
                else if (s.Trail.Count > 0)
                {
                    s.Trail.RemoveAt(0);
                    anyActive = true;
                }

                s.Ripples.RemoveAll(r => (now - r.StartedAtSec) > 0.48);
                if (s.Ripples.Count > 0) anyActive = true;

                s.Scale = now < s.ClickDownUntil ? 0.88 : 1.0;
                if (now < s.ClickDownUntil) anyActive = true;

                if (s.Visible && !s.Pinned)
                {
                    var idle = now - s.LastActivityAt;
                    if (idle > _fadeIdleSec)
                    {
                        s.Opacity = Math.Max(0.0, 1.0 - (idle - _fadeIdleSec) / 0.85);
                        if (s.Opacity <= 0.01)
                        {
                            s.Visible = false;
                            s.Opacity = 0.0;
                        }
                        else
                        {
                            anyActive = true;
                        }
                    }
                    else
                    {
                        anyActive = true;
                    }
                }
                else if (s.Visible && s.Pinned)
                {
                    s.Opacity = 1.0;
                    anyActive = true;
                }
            }

            _highlights.RemoveAll(h => (now - h.StartedAtSec) >= h.DurationSec);
            if (_highlights.Count > 0) anyActive = true;

            drawHighlights = _highlights.ToList();
            drawCursors = _sessions.Values
                .Where(s => s.Visible || s.Ripples.Count > 0 || s.Trail.Count > 0)
                .Select(s => (s.Position, s.Skin, s.Opacity, s.Scale, s.ActiveLabel, s.Trail.ToList(), s.Ripples.ToList()))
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

    private void RenderLayeredFrame(
        List<TargetHighlight> highlights,
        List<(PointD Pos, CursorSkin Skin, double Opacity, double Scale, string Label, List<PointD> Trail, List<ClickRipple> Ripples)> cursors,
        double now
    )
    {
        if (_form == null || _form.IsDisposed) return;
        var vb = _virtualBounds;
        if (vb.Width <= 0 || vb.Height <= 0) return;

        using var bitmap = new Bitmap(vb.Width, vb.Height, PixelFormat.Format32bppPArgb);
        using (var g = Graphics.FromImage(bitmap))
        {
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

        var screenDc = GetDC(IntPtr.Zero);
        var memDc = CreateCompatibleDC(screenDc);
        var hBitmap = IntPtr.Zero;
        var oldBitmap = IntPtr.Zero;
        try
        {
            hBitmap = bitmap.GetHbitmap(Color.FromArgb(0));
            oldBitmap = SelectObject(memDc, hBitmap);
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
            UpdateLayeredWindow(_form.Handle, screenDc, ref dstPt, ref size, memDc, ref srcPt, 0, ref blend, ULW_ALPHA);
        }
        finally
        {
            if (oldBitmap != IntPtr.Zero) SelectObject(memDc, oldBitmap);
            if (hBitmap != IntPtr.Zero) DeleteObject(hBitmap);
            DeleteDC(memDc);
            ReleaseDC(IntPtr.Zero, screenDc);
        }
    }

    private static CursorSnapshotDTO ToDto(SessionCursorState s) =>
        new(s.SessionId, s.Position.X, s.Position.Y, s.Visible, s.IsMoving, s.Pinned, s.Skin);

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        lock (_lock) StopTimerLocked();
        _headlessTimer?.Dispose();
        if (_form != null && !_form.IsDisposed)
        {
            try
            {
                SystemEvents.DisplaySettingsChanged -= OnDisplaySettingsChanged;
                _form.BeginInvoke(() =>
                {
                    _uiTimer?.Stop();
                    _uiTimer?.Dispose();
                    _form.Close();
                });
            }
            catch
            {
                // ignore
            }
        }
        _uiReady.Dispose();
    }
}
