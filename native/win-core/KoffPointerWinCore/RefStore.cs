using System.Collections.Generic;
using System.Windows.Automation;

namespace KoffPointerWinCore;

public abstract record CachedTarget
{
    public sealed record Uia(AutomationElement Element) : CachedTarget;
    public sealed record Ocr(BoundsDTO Bounds) : CachedTarget;

    public bool IsOcr => this is Ocr;
}

/// <summary>
/// Thread-safe per-(sessionId, appName) ref cache preventing cross-app and cross-session collisions.
/// </summary>
public sealed class RefStore
{
    private readonly object _lock = new();
    private readonly Dictionary<string, Dictionary<string, Dictionary<string, CachedTarget>>> _cache = new();
    private readonly Dictionary<string, string> _latestAppBySession = new();

    private static string NormalizeAppKey(string appName) =>
        (appName ?? string.Empty).Trim().ToLowerInvariant();

    public void ReplaceScope(
        string sessionId,
        string appName,
        Dictionary<string, CachedTarget> entries,
        bool setLatest = true
    )
    {
        var key = NormalizeAppKey(appName);
        lock (_lock)
        {
            if (!_cache.TryGetValue(sessionId, out var sessionDict))
            {
                sessionDict = new Dictionary<string, Dictionary<string, CachedTarget>>();
                _cache[sessionId] = sessionDict;
            }
            sessionDict[key] = new Dictionary<string, CachedTarget>(entries);
            if (setLatest && key.Length > 0)
            {
                _latestAppBySession[sessionId] = key;
            }
        }
    }

    public void MergeOcrEntries(
        string sessionId,
        string appName,
        Dictionary<string, BoundsDTO> ocrEntries,
        bool setLatest = true
    )
    {
        var key = NormalizeAppKey(appName);
        lock (_lock)
        {
            if (!_cache.TryGetValue(sessionId, out var sessionDict))
            {
                sessionDict = new Dictionary<string, Dictionary<string, CachedTarget>>();
                _cache[sessionId] = sessionDict;
            }
            if (!sessionDict.TryGetValue(key, out var appDict))
            {
                appDict = new Dictionary<string, CachedTarget>();
                sessionDict[key] = appDict;
            }
            foreach (var (k, v) in ocrEntries)
            {
                appDict[k] = new CachedTarget.Ocr(v);
            }
            if (setLatest && key.Length > 0)
            {
                _latestAppBySession[sessionId] = key;
            }
        }
    }

    public CachedTarget? GetTarget(string reference, string sessionId, string? appName = null)
    {
        lock (_lock)
        {
            if (!_cache.TryGetValue(sessionId, out var sessionDict))
            {
                return null;
            }
            string? resolvedKey;
            if (!string.IsNullOrWhiteSpace(appName))
            {
                resolvedKey = NormalizeAppKey(appName);
            }
            else if (!_latestAppBySession.TryGetValue(sessionId, out resolvedKey))
            {
                return null;
            }

            if (sessionDict.TryGetValue(resolvedKey, out var appDict) &&
                appDict.TryGetValue(reference, out var target))
            {
                return target;
            }
            return null;
        }
    }

    public void ClearSession(string sessionId)
    {
        lock (_lock)
        {
            _cache.Remove(sessionId);
            _latestAppBySession.Remove(sessionId);
        }
    }
}
