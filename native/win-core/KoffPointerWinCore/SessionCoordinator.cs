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

    public int Release(string? appName, string? windowId, string sessionId)
    {
        lock (_lock)
        {
            PurgeExpiredLocked(MonoNow());
            var released = 0;
            if (!string.IsNullOrWhiteSpace(appName))
            {
                var baseApp = NormalizeKey(appName);
                var normWid = NormalizeWindowId(windowId);
                if (normWid != null)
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
    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    private readonly object _lock = new();
    private bool _paused;
    private int _syntheticInputDepth;
    private double _lastHumanMoveMono;
    private POINT? _lastSample;
    private const double HumanHoldSec = 1.25;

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
            if (_syntheticInputDepth == 0 && GetCursorPos(out var pt))
            {
                _lastSample = pt;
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
        }
    }

    public void SamplePointer()
    {
        if (!GetCursorPos(out var pt)) return;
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
                if (dx * dx + dy * dy >= 64)
                {
                    _lastHumanMoveMono = MonoNow();
                }
            }
            _lastSample = pt;
        }
    }

    public (bool Paused, bool HumanActive) State()
    {
        lock (_lock)
        {
            var humanActive = _lastHumanMoveMono > 0 && (MonoNow() - _lastHumanMoveMono) < HumanHoldSec;
            return (_paused, humanActive);
        }
    }
}

public sealed class SessionCoordinator
{
    public static readonly SessionCoordinator Shared = new();

    public WindowLockScheduler Locks { get; } = new();
    public HumanTakeoverMonitor Takeover { get; } = new();
}
