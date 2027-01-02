using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Windows.Automation;

namespace KoffPointerWinCore;

public abstract record CachedTarget
{
    public sealed record Uia(AutomationElement Element) : CachedTarget;
    public sealed record Ocr(BoundsDTO Bounds) : CachedTarget;

    public bool IsOcr => this is Ocr;
}

/// <summary>
/// Thread-safe per-(sessionId, appKey, windowId?) ref cache preventing cross-app, cross-window,
/// and cross-session collisions, with monotonic TTL and LRU session eviction.
/// </summary>
public sealed class RefStore
{
    private sealed class ScopeEntry
    {
        public Dictionary<string, CachedTarget> Targets { get; set; } = new();
        public double LastAccessedMono { get; set; }
        public string SessionId { get; init; } = "";
        public string AppKey { get; init; } = "";
        public string? WindowId { get; init; }
    }

    private readonly object _lock = new();
    private readonly double _ttlSec;
    private readonly int _maxSessions;
    private readonly Dictionary<string, ScopeEntry> _entriesByScope = new();
    private readonly Dictionary<string, string> _latestWindowBySessionApp = new();
    private readonly Dictionary<string, string> _latestScopeBySession = new();
    private readonly Dictionary<string, double> _sessionLastAccess = new();

    public RefStore(double ttlSec = 1800.0, int maxSessions = 64)
    {
        _ttlSec = Math.Max(1.0, ttlSec);
        _maxSessions = Math.Max(1, maxSessions);
    }

    private static double MonoNow() => (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency;

    private static string NormalizeAppKey(string appName) =>
        (appName ?? string.Empty).Trim().ToLowerInvariant();

    private static string? NormalizeWindowId(string? windowId)
    {
        var trimmed = windowId?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed;
    }

    private static string SessionAppKey(string sessionId, string appKey) =>
        $"{sessionId}::{appKey}";

    private static string ScopeKey(string sessionId, string appKey, string? windowId) =>
        windowId != null ? $"{sessionId}::{appKey}#{windowId}" : $"{sessionId}::{appKey}";

    private void EvictExpiredLocked(double now)
    {
        var expired = _entriesByScope
            .Where(kv => (now - kv.Value.LastAccessedMono) > _ttlSec)
            .Select(kv => kv.Key)
            .ToList();
        if (expired.Count > 0)
        {
            var expiredSet = new HashSet<string>(expired);
            foreach (var k in expired) _entriesByScope.Remove(k);
            foreach (var k in _latestWindowBySessionApp.Where(kv => expiredSet.Contains(kv.Value)).Select(kv => kv.Key).ToList())
                _latestWindowBySessionApp.Remove(k);
            foreach (var k in _latestScopeBySession.Where(kv => expiredSet.Contains(kv.Value)).Select(kv => kv.Key).ToList())
                _latestScopeBySession.Remove(k);
        }

        var activeSessions = new HashSet<string>(_entriesByScope.Values.Select(e => e.SessionId));
        foreach (var k in _sessionLastAccess.Keys.Where(k => !activeSessions.Contains(k)).ToList())
            _sessionLastAccess.Remove(k);

        var nonDefault = _sessionLastAccess
            .Where(kv => kv.Key != "default")
            .OrderBy(kv => kv.Value)
            .ToList();
        if (nonDefault.Count > _maxSessions)
        {
            var toDrop = new HashSet<string>(nonDefault.Take(nonDefault.Count - _maxSessions).Select(kv => kv.Key));
            foreach (var k in _entriesByScope.Where(kv => toDrop.Contains(kv.Value.SessionId)).Select(kv => kv.Key).ToList())
                _entriesByScope.Remove(k);
            foreach (var sid in toDrop)
            {
                _latestScopeBySession.Remove(sid);
                _sessionLastAccess.Remove(sid);
                var prefix = $"{sid}::";
                foreach (var k in _latestWindowBySessionApp.Keys.Where(k => k.StartsWith(prefix, StringComparison.Ordinal)).ToList())
                    _latestWindowBySessionApp.Remove(k);
            }
        }
    }

    public void EvictExpired(double? nowMono = null)
    {
        var now = nowMono ?? MonoNow();
        lock (_lock)
        {
            EvictExpiredLocked(now);
        }
    }

    public int ScopeCount()
    {
        lock (_lock)
        {
            return _entriesByScope.Count;
        }
    }

    public void ReplaceScope(
        string sessionId,
        string appName,
        Dictionary<string, CachedTarget> entries,
        bool setLatest = true,
        string? windowId = null,
        double? nowMono = null
    )
    {
        var appKey = NormalizeAppKey(appName);
        if (appKey.Length == 0) return;
        var normWid = NormalizeWindowId(windowId);
        var key = ScopeKey(sessionId, appKey, normWid);
        var now = nowMono ?? MonoNow();

        lock (_lock)
        {
            _entriesByScope[key] = new ScopeEntry
            {
                Targets = new Dictionary<string, CachedTarget>(entries),
                LastAccessedMono = now,
                SessionId = sessionId,
                AppKey = appKey,
                WindowId = normWid,
            };
            _sessionLastAccess[sessionId] = now;
            if (normWid != null)
            {
                _latestWindowBySessionApp[SessionAppKey(sessionId, appKey)] = key;
            }
            if (setLatest)
            {
                _latestScopeBySession[sessionId] = key;
            }
            EvictExpiredLocked(now);
        }
    }

    public void MergeOcrEntries(
        string sessionId,
        string appName,
        Dictionary<string, BoundsDTO> ocrEntries,
        bool setLatest = true,
        string? windowId = null,
        double? nowMono = null
    )
    {
        var appKey = NormalizeAppKey(appName);
        if (appKey.Length == 0) return;
        var normWid = NormalizeWindowId(windowId);
        var key = ScopeKey(sessionId, appKey, normWid);
        var now = nowMono ?? MonoNow();

        lock (_lock)
        {
            if (!_entriesByScope.TryGetValue(key, out var scope))
            {
                scope = new ScopeEntry
                {
                    Targets = new Dictionary<string, CachedTarget>(),
                    LastAccessedMono = now,
                    SessionId = sessionId,
                    AppKey = appKey,
                    WindowId = normWid,
                };
                _entriesByScope[key] = scope;
            }
            foreach (var (k, v) in ocrEntries)
            {
                scope.Targets[k] = new CachedTarget.Ocr(v);
            }
            scope.LastAccessedMono = now;
            _sessionLastAccess[sessionId] = now;
            if (normWid != null)
            {
                _latestWindowBySessionApp[SessionAppKey(sessionId, appKey)] = key;
            }
            if (setLatest)
            {
                _latestScopeBySession[sessionId] = key;
            }
            EvictExpiredLocked(now);
        }
    }

    /// <summary>
    /// Replace only subtree (@s*) entries in a scope while preserving parent @e* and @v* refs.
    /// Prevents a subtree snapshot rooted at rootRef (e.g. @e14) from evicting rootRef itself.
    /// </summary>
    public void MergeSubtreeEntries(
        string sessionId,
        string appName,
        Dictionary<string, CachedTarget> entries,
        bool setLatest = true,
        string? windowId = null,
        double? nowMono = null
    )
    {
        var appKey = NormalizeAppKey(appName);
        if (appKey.Length == 0) return;
        var normWid = NormalizeWindowId(windowId);
        var key = ScopeKey(sessionId, appKey, normWid);
        var now = nowMono ?? MonoNow();

        lock (_lock)
        {
            var merged = new Dictionary<string, CachedTarget>();
            if (_entriesByScope.TryGetValue(key, out var existing))
            {
                foreach (var (k, v) in existing.Targets)
                {
                    if (!k.StartsWith("@s", StringComparison.Ordinal))
                    {
                        merged[k] = v;
                    }
                }
            }
            foreach (var (k, v) in entries)
            {
                merged[k] = v;
            }
            _entriesByScope[key] = new ScopeEntry
            {
                Targets = merged,
                LastAccessedMono = now,
                SessionId = sessionId,
                AppKey = appKey,
                WindowId = normWid,
            };
            _sessionLastAccess[sessionId] = now;
            if (normWid != null)
            {
                _latestWindowBySessionApp[SessionAppKey(sessionId, appKey)] = key;
            }
            if (setLatest)
            {
                _latestScopeBySession[sessionId] = key;
            }
            EvictExpiredLocked(now);
        }
    }

    public CachedTarget? GetTarget(
        string reference,
        string sessionId,
        string? appName = null,
        string? windowId = null,
        double? nowMono = null
    )
    {
        var now = nowMono ?? MonoNow();
        var normWid = NormalizeWindowId(windowId);

        lock (_lock)
        {
            EvictExpiredLocked(now);

            if (!string.IsNullOrWhiteSpace(appName))
            {
                var appKey = NormalizeAppKey(appName);
                if (appKey.Length == 0) return null;

                if (normWid != null)
                {
                    var exactKey = ScopeKey(sessionId, appKey, normWid);
                    if (_entriesByScope.TryGetValue(exactKey, out var exact) &&
                        exact.Targets.TryGetValue(reference, out var exactTarget))
                    {
                        exact.LastAccessedMono = now;
                        _sessionLastAccess[sessionId] = now;
                        return exactTarget;
                    }
                    return null;
                }

                var baseKey = ScopeKey(sessionId, appKey, null);
                if (_entriesByScope.TryGetValue(baseKey, out var baseScope) &&
                    baseScope.Targets.TryGetValue(reference, out var baseTarget))
                {
                    baseScope.LastAccessedMono = now;
                    _sessionLastAccess[sessionId] = now;
                    return baseTarget;
                }

                if (_latestWindowBySessionApp.TryGetValue(SessionAppKey(sessionId, appKey), out var winKey) &&
                    _entriesByScope.TryGetValue(winKey, out var winScope) &&
                    winScope.Targets.TryGetValue(reference, out var winTarget))
                {
                    winScope.LastAccessedMono = now;
                    _sessionLastAccess[sessionId] = now;
                    return winTarget;
                }

                // Strict no-cross-app fallback when appName is explicitly provided.
                return null;
            }

            if (_latestScopeBySession.TryGetValue(sessionId, out var latestKey) &&
                _entriesByScope.TryGetValue(latestKey, out var latestScope) &&
                latestScope.Targets.TryGetValue(reference, out var latestTarget))
            {
                latestScope.LastAccessedMono = now;
                _sessionLastAccess[sessionId] = now;
                return latestTarget;
            }
            return null;
        }
    }

    public string DiagnoseMiss(
        string reference,
        string sessionId,
        string? appName = null,
        string? windowId = null,
        double? nowMono = null
    )
    {
        var now = nowMono ?? MonoNow();
        var normWid = NormalizeWindowId(windowId);
        string? normAppKey = null;
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var k = NormalizeAppKey(appName);
            if (k.Length > 0) normAppKey = k;
        }

        lock (_lock)
        {
            EvictExpiredLocked(now);

            // 1. Check same session + same app in a different windowId
            if (normAppKey != null && normWid != null)
            {
                foreach (var entry in _entriesByScope.Values)
                {
                    if (entry.SessionId == sessionId &&
                        entry.AppKey == normAppKey &&
                        !string.Equals(entry.WindowId, normWid, StringComparison.Ordinal) &&
                        entry.Targets.ContainsKey(reference))
                    {
                        return "window-mismatch";
                    }
                }
            }

            // 2. Check another session (matching appKey if appName was provided); never leak sessionIds or titles
            foreach (var entry in _entriesByScope.Values)
            {
                if (entry.SessionId == sessionId) continue;
                if (normAppKey != null && entry.AppKey != normAppKey) continue;
                if (entry.Targets.ContainsKey(reference))
                {
                    return "session-mismatch";
                }
            }

            // 3. Check whether the target scope exists at all (stale-ref vs invalid-ref)
            if (normAppKey != null)
            {
                if (normWid != null)
                {
                    var exactKey = ScopeKey(sessionId, normAppKey, normWid);
                    if (_entriesByScope.ContainsKey(exactKey))
                    {
                        return "stale-ref";
                    }
                }
                else
                {
                    var baseKey = ScopeKey(sessionId, normAppKey, null);
                    if (_entriesByScope.ContainsKey(baseKey) ||
                        _latestWindowBySessionApp.ContainsKey(SessionAppKey(sessionId, normAppKey)))
                    {
                        return "stale-ref";
                    }
                }
                return "invalid-ref";
            }

            if (_latestScopeBySession.TryGetValue(sessionId, out var latestKey) &&
                _entriesByScope.ContainsKey(latestKey))
            {
                return "stale-ref";
            }
            return "invalid-ref";
        }
    }

    public void ClearSession(string sessionId)
    {
        var prefix = $"{sessionId}::";
        lock (_lock)
        {
            foreach (var k in _entriesByScope.Where(kv => kv.Value.SessionId == sessionId).Select(kv => kv.Key).ToList())
                _entriesByScope.Remove(k);
            foreach (var k in _latestWindowBySessionApp.Keys.Where(k => k.StartsWith(prefix, StringComparison.Ordinal)).ToList())
                _latestWindowBySessionApp.Remove(k);
            _latestScopeBySession.Remove(sessionId);
            _sessionLastAccess.Remove(sessionId);
        }
    }
}
