using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

namespace KoffPointerWinCore;

public readonly record struct LockAcquireResult(
    bool Acquired,
    string AppKey,
    string Holder,
    double ExpiresAt,
    bool Renewed
);

/// <summary>
/// Mutual-exclusion lock scheduler supporting app-wide (`app`) and window-scoped (`app#windowId`)
/// locks with monotonic TTL tracking and Monitor.Wait timed waiting.
/// </summary>
public sealed class WindowLockScheduler
{
    private sealed record InternalLockEntry(
        string AppKey,
        string BaseApp,
        string? WindowId,
        string SessionId,
        double AcquiredAtWall,
        double ExpiresAtWall,
        double ExpiresAtMono,
        double TtlSec
    )
    {
        public WindowLockDTO ToDto() => new(AppKey, SessionId, AcquiredAtWall, ExpiresAtWall, TtlSec);
    }

    private readonly object _lock = new();
    private readonly Dictionary<string, InternalLockEntry> _activeLocks = new();

    private static double MonoNow() => (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency;
    private static double WallNow() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
    private static string NormalizeKey(string raw) => (raw ?? string.Empty).Trim().ToLowerInvariant();
    private static string? NormalizeWindowId(string? raw)
    {
        var trimmed = raw?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed;
    }

    private static string ComposeKey(string baseApp, string? windowId) =>
        windowId != null ? $"{baseApp}#{windowId}" : baseApp;

    private void PurgeExpiredLocked(double monoNow)
    {
        var expired = _activeLocks.Where(kv => kv.Value.ExpiresAtMono <= monoNow).Select(kv => kv.Key).ToList();
        foreach (var k in expired) _activeLocks.Remove(k);
    }

    private static bool Conflicts(string baseApp, string? windowId, InternalLockEntry entry)
    {
        if (entry.BaseApp != baseApp) return false;
        if (windowId == null || entry.WindowId == null) return true;
        return entry.WindowId == windowId;
    }

    public LockAcquireResult Acquire(
        string appName,
        string sessionId,
        double ttlSec = 15.0,
        string? windowId = null,
        double waitMs = 0.0
    )
    {
        var baseApp = NormalizeKey(appName);
        var normWid = NormalizeWindowId(windowId);
        var requestedKey = ComposeKey(baseApp, normWid);
        if (baseApp.Length == 0)
        {
            return new LockAcquireResult(false, "", "", 0, false);
        }

        var clampedTtl = Math.Max(1.0, Math.Min(300.0, double.IsFinite(ttlSec) ? ttlSec : 15.0));
        var clampedWaitSec = Math.Max(0.0, Math.Min(10_000.0, double.IsFinite(waitMs) ? waitMs : 0.0)) / 1000.0;
        var waitDeadlineMono = MonoNow() + clampedWaitSec;

        lock (_lock)
        {
            while (true)
            {
                var monoNow = MonoNow();
                var wallNow = WallNow();
                PurgeExpiredLocked(monoNow);

                if (_activeLocks.TryGetValue(requestedKey, out var existing) && existing.SessionId == sessionId)
                {
                    var updated = existing with
                    {
                        ExpiresAtWall = wallNow + clampedTtl,
                        ExpiresAtMono = monoNow + clampedTtl,
                        TtlSec = clampedTtl,
                    };
                    _activeLocks[requestedKey] = updated;
                    return new LockAcquireResult(true, requestedKey, sessionId, updated.ExpiresAtWall, true);
                }

                var conflict = _activeLocks.Values.FirstOrDefault(e =>
                    Conflicts(baseApp, normWid, e) && e.SessionId != sessionId);
                if (conflict == null)
                {
                    var created = new InternalLockEntry(
                        requestedKey,
                        baseApp,
                        normWid,
                        sessionId,
                        wallNow,
                        wallNow + clampedTtl,
                        monoNow + clampedTtl,
                        clampedTtl
                    );
                    _activeLocks[requestedKey] = created;
                    return new LockAcquireResult(true, requestedKey, sessionId, created.ExpiresAtWall, false);
                }

                var remainingSec = waitDeadlineMono - monoNow;
                if (remainingSec <= 0.001)
                {
                    return new LockAcquireResult(false, conflict.AppKey, conflict.SessionId, conflict.ExpiresAtWall, false);
                }

                var sleepMs = (int)Math.Max(1, Math.Min(remainingSec * 1000.0, 200));
                Monitor.Wait(_lock, sleepMs);
            }
        }
    }

    public int Release(string? appName, string? windowId, string sessionId, bool exactScopeOnly = false)
    {
        lock (_lock)
        {
            PurgeExpiredLocked(MonoNow());
            var released = 0;
            if (!string.IsNullOrWhiteSpace(appName))
            {
                var baseApp = NormalizeKey(appName);
                var normWid = NormalizeWindowId(windowId);
                if (exactScopeOnly || normWid != null)
                {
                    var key = ComposeKey(baseApp, normWid);
                    if (_activeLocks.TryGetValue(key, out var e) && e.SessionId == sessionId)
                    {
                        _activeLocks.Remove(key);
                        released = 1;
                    }
                }
                else
                {
                    var keys = _activeLocks
                        .Where(kv => kv.Value.BaseApp == baseApp && kv.Value.SessionId == sessionId)
                        .Select(kv => kv.Key)
                        .ToList();
                    foreach (var k in keys)
                    {
                        _activeLocks.Remove(k);
                        released++;
                    }
                }
            }
            else
            {
                var keys = _activeLocks
                    .Where(kv => kv.Value.SessionId == sessionId)
                    .Select(kv => kv.Key)
                    .ToList();
                foreach (var k in keys)
                {
                    _activeLocks.Remove(k);
                    released++;
                }
            }

            if (released > 0)
            {
                Monitor.PulseAll(_lock);
            }
            return released;
        }
    }

    public int ActiveLockCount()
    {
        lock (_lock)
        {
            PurgeExpiredLocked(MonoNow());
            return _activeLocks.Count;
        }
    }

    public List<WindowLockDTO> ListLocks()
    {
        lock (_lock)
        {
            PurgeExpiredLocked(MonoNow());
            return _activeLocks.Values
                .OrderBy(e => e.AppKey, StringComparer.Ordinal)
                .Select(e => e.ToDto())
                .ToList();
        }
    }
}

/// <summary>
/// Passive physical cursor movement guard with ref-counted synthetic-input suppression.
/// </summary>
public sealed class HumanTakeoverMonitor
{
    public const double DefaultMoveThresholdPx = 24.0;
    public const double DefaultHoldSec = 1.25;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    private readonly object _lock = new();
    private readonly double _moveThresholdPx;
    private bool _paused;
    private int _syntheticInputDepth;
    private double _lastHumanMoveMono;
    private double _lastHumanKeyOrInputMono;
    private uint? _lastInputTick;
    private POINT? _lastSample;

    private static uint? QueryLastInputTick()
    {
        try
        {
            var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>() };
            return GetLastInputInfo(ref info) ? info.dwTime : null;
        }
        catch
        {
            return null;
        }
    }

    public double MoveThresholdPx => _moveThresholdPx;

    public HumanTakeoverMonitor(IReadOnlyDictionary<string, string?>? env = null)
    {
        string? raw = null;
        if (env != null)
        {
            env.TryGetValue("KOFF_POINTER_TAKEOVER_PX", out raw);
        }
        else
        {
            raw = Environment.GetEnvironmentVariable("KOFF_POINTER_TAKEOVER_PX");
        }

        if (!string.IsNullOrWhiteSpace(raw) &&
            double.TryParse(raw.Trim(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var parsed) &&
            double.IsFinite(parsed))
        {
            _moveThresholdPx = Math.Max(4.0, Math.Min(200.0, parsed));
        }
        else
        {
            _moveThresholdPx = DefaultMoveThresholdPx;
        }
        _lastInputTick = QueryLastInputTick();
    }

    private static double MonoNow() => (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency;

    public void SetPaused(bool paused)
    {
        lock (_lock) _paused = paused;
    }

    public void BeginSyntheticInput()
    {
        lock (_lock) _syntheticInputDepth++;
    }

    public void EndSyntheticInput()
    {
        lock (_lock)
        {
            if (_syntheticInputDepth > 0) _syntheticInputDepth--;
            if (_syntheticInputDepth == 0)
            {
                if (GetCursorPos(out var pt)) _lastSample = pt;
                var tick = QueryLastInputTick();
                if (tick.HasValue) _lastInputTick = tick.Value;
            }
        }
    }

    public bool IsSyntheticInputActive()
    {
        lock (_lock) return _syntheticInputDepth > 0;
    }

    public void ResetSampleBaseline()
    {
        lock (_lock)
        {
            _lastSample = GetCursorPos(out var pt) ? pt : null;
            _lastInputTick = QueryLastInputTick();
        }
    }

    public void RecordHardwareInputTick(uint dwTime, uint currentTick, double? nowMono = null)
    {
        var now = nowMono ?? MonoNow();
        lock (_lock)
        {
            if (_syntheticInputDepth > 0)
            {
                _lastInputTick = dwTime;
                return;
            }
            if (_lastInputTick.HasValue)
            {
                if (dwTime != _lastInputTick.Value)
                {
                    _lastInputTick = dwTime;
                    uint idleMs = unchecked(currentTick - dwTime);
                    if (idleMs < (uint)(DefaultHoldSec * 1000.0))
                    {
                        var eventAt = now - (idleMs / 1000.0);
                        if (eventAt > _lastHumanKeyOrInputMono)
                        {
                            _lastHumanKeyOrInputMono = eventAt;
                        }
                    }
                }
            }
            else
            {
                _lastInputTick = dwTime;
            }
        }
    }

    public void RecordSample(int x, int y, double? nowMono = null)
    {
        var pt = new POINT { X = x, Y = y };
        var now = nowMono ?? MonoNow();
        lock (_lock)
        {
            if (_syntheticInputDepth > 0)
            {
                _lastSample = pt;
                return;
            }
            if (_lastSample is { } prev)
            {
                var dx = pt.X - prev.X;
                var dy = pt.Y - prev.Y;
                if (Math.Sqrt((double)dx * dx + (double)dy * dy) >= _moveThresholdPx)
                {
                    _lastHumanMoveMono = now;
                    _lastSample = pt;
                }
            }
            else
            {
                _lastSample = pt;
            }
        }
    }

    public void SamplePointer()
    {
        var now = MonoNow();
        if (GetCursorPos(out var pt))
        {
            RecordSample(pt.X, pt.Y, now);
        }
        var tick = QueryLastInputTick();
        if (tick.HasValue)
        {
            RecordHardwareInputTick(tick.Value, unchecked((uint)Environment.TickCount), now);
        }
    }

    public void SampleInput() => SamplePointer();

    public (bool Paused, bool HumanActive) State(double withinSec = DefaultHoldSec, double? nowMono = null)
    {
        var now = nowMono ?? MonoNow();
        lock (_lock)
        {
            var moveActive = _lastHumanMoveMono > 0 && (now - _lastHumanMoveMono) < withinSec;
            var keyActive = _lastHumanKeyOrInputMono > 0 && (now - _lastHumanKeyOrInputMono) < withinSec;
            return (_paused, moveActive || keyActive);
        }
    }

    public bool ShouldBlockAgentInput(double withinSec = DefaultHoldSec, double? nowMono = null)
    {
        var (paused, humanActive) = State(withinSec, nowMono);
        return paused || humanActive;
    }
}

/// <summary>
/// Guards Tier 2 physical input fallbacks against cross-session foreground focus stealing.
/// </summary>
public sealed class ForegroundFocusGuard
{
    private readonly object _lock = new();
    private string? _holderSessionId;
    private int _depth;

    public bool TryEnter(string sessionId)
    {
        lock (_lock)
        {
            if (_holderSessionId == null || _holderSessionId == sessionId)
            {
                _holderSessionId = sessionId;
                _depth++;
                return true;
            }
            return false;
        }
    }

    public void Exit(string sessionId)
    {
        lock (_lock)
        {
            if (_holderSessionId != sessionId) return;
            if (_depth > 0) _depth--;
            if (_depth == 0) _holderSessionId = null;
        }
    }

    public string? ActiveSession()
    {
        lock (_lock) return _holderSessionId;
    }
}

public sealed class SessionCoordinator
{
    public static readonly SessionCoordinator Shared = new();

    public WindowLockScheduler Locks { get; } = new();
    public HumanTakeoverMonitor Takeover { get; } = new();
    public ForegroundFocusGuard FocusGuard { get; } = new();
}
