import ApplicationServices
import Foundation
import QuartzCore

public enum CachedTarget {
    case ax(AXUIElement)
    case ocr(BoundsDTO)

    public var isOcr: Bool {
        if case .ocr = self { return true }
        return false
    }
}

/// Thread-safe per-(sessionId, appKey, windowId?) cache isolating AX refs (@eN) and OCR refs (@vN)
/// across apps and windows, with monotonic TTL and LRU session eviction.
public final class RefStore {
    private struct ScopeEntry {
        var targets: [String: CachedTarget]
        var lastAccessedMono: Double
        let sessionId: String
        let appKey: String
        let windowId: String?
    }

    private let lock = NSLock()
    private let ttlSec: Double
    private let maxSessions: Int
    private var entriesByScope: [String: ScopeEntry] = [:]
    private var latestWindowBySessionApp: [String: String] = [:]
    private var latestScopeBySession: [String: String] = [:]
    private var sessionLastAccess: [String: Double] = [:]

    public init(ttlSec: Double = 1800.0, maxSessions: Int = 64) {
        self.ttlSec = max(1.0, ttlSec)
        self.maxSessions = max(1, maxSessions)
    }

    public static func normalizeAppKey(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private static func normalizeWindowId(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    private func sessionAppKey(sessionId: String, appKey: String) -> String {
        "\(sessionId)::\(appKey)"
    }

    private func scopeKey(sessionId: String, appKey: String, windowId: String?) -> String {
        if let wid = windowId {
            return "\(sessionId)::\(appKey)#\(wid)"
        }
        return "\(sessionId)::\(appKey)"
    }

    private func evictExpiredLocked(now: Double) {
        let expiredKeys = entriesByScope.compactMap { (key, entry) -> String? in
            (now - entry.lastAccessedMono) > ttlSec ? key : nil
        }
        if !expiredKeys.isEmpty {
            let expiredSet = Set(expiredKeys)
            for k in expiredKeys {
                entriesByScope.removeValue(forKey: k)
            }
            latestWindowBySessionApp = latestWindowBySessionApp.filter { !expiredSet.contains($0.value) }
            latestScopeBySession = latestScopeBySession.filter { !expiredSet.contains($0.value) }
        }

        // Recompute active non-default session access timestamps
        let activeSessions = Set(entriesByScope.values.map(\.sessionId))
        sessionLastAccess = sessionLastAccess.filter { activeSessions.contains($0.key) }

        let nonDefault = sessionLastAccess
            .filter { $0.key != "default" }
            .sorted { $0.value < $1.value }
        if nonDefault.count > maxSessions {
            let dropCount = nonDefault.count - maxSessions
            let toDrop = Set(nonDefault.prefix(dropCount).map(\.key))
            entriesByScope = entriesByScope.filter { !toDrop.contains($0.value.sessionId) }
            latestScopeBySession = latestScopeBySession.filter { !toDrop.contains($0.key) }
            latestWindowBySessionApp = latestWindowBySessionApp.filter { kv in
                !toDrop.contains(kv.key.components(separatedBy: "::").first ?? "")
            }
            for sid in toDrop {
                sessionLastAccess.removeValue(forKey: sid)
            }
        }
    }

    public func evictExpired(now: Double = CACurrentMediaTime()) {
        lock.lock()
        evictExpiredLocked(now: now)
        lock.unlock()
    }

    public func scopeCount() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return entriesByScope.count
    }

    public func replaceScope(
        sessionId: String,
        appName: String,
        entries: [String: CachedTarget],
        windowId: String? = nil,
        setLatest: Bool = true,
        now: Double = CACurrentMediaTime()
    ) {
        let appKey = Self.normalizeAppKey(appName)
        guard !appKey.isEmpty else { return }
        let normWid = Self.normalizeWindowId(windowId)
        let key = scopeKey(sessionId: sessionId, appKey: appKey, windowId: normWid)

        lock.lock()
        entriesByScope[key] = ScopeEntry(
            targets: entries,
            lastAccessedMono: now,
            sessionId: sessionId,
            appKey: appKey,
            windowId: normWid
        )
        sessionLastAccess[sessionId] = now
        if normWid != nil {
            latestWindowBySessionApp[sessionAppKey(sessionId: sessionId, appKey: appKey)] = key
        }
        if setLatest {
            latestScopeBySession[sessionId] = key
        }
        evictExpiredLocked(now: now)
        lock.unlock()
    }

    public func mergeOcrEntries(
        sessionId: String,
        appName: String,
        ocrEntries: [String: BoundsDTO],
        windowId: String? = nil,
        setLatest: Bool = true,
        now: Double = CACurrentMediaTime()
    ) {
        let appKey = Self.normalizeAppKey(appName)
        guard !appKey.isEmpty else { return }
        let normWid = Self.normalizeWindowId(windowId)
        let key = scopeKey(sessionId: sessionId, appKey: appKey, windowId: normWid)

        lock.lock()
        var current = entriesByScope[key]?.targets ?? [:]
        for (ref, bounds) in ocrEntries {
            current[ref] = .ocr(bounds)
        }
        entriesByScope[key] = ScopeEntry(
            targets: current,
            lastAccessedMono: now,
            sessionId: sessionId,
            appKey: appKey,
            windowId: normWid
        )
        sessionLastAccess[sessionId] = now
        if normWid != nil {
            latestWindowBySessionApp[sessionAppKey(sessionId: sessionId, appKey: appKey)] = key
        }
        if setLatest {
            latestScopeBySession[sessionId] = key
        }
        evictExpiredLocked(now: now)
        lock.unlock()
    }

    /// Replace only subtree (`@s*`) entries in a scope while preserving parent `@e*` and `@v*` refs.
    /// Prevents a subtree snapshot rooted at `rootRef` (e.g. `@e14`) from evicting `rootRef` itself.
    public func mergeSubtreeEntries(
        sessionId: String,
        appName: String,
        entries: [String: CachedTarget],
        windowId: String? = nil,
        setLatest: Bool = true,
        now: Double = CACurrentMediaTime()
    ) {
        let appKey = Self.normalizeAppKey(appName)
        guard !appKey.isEmpty else { return }
        let normWid = Self.normalizeWindowId(windowId)
        let key = scopeKey(sessionId: sessionId, appKey: appKey, windowId: normWid)

        lock.lock()
        var current = (entriesByScope[key]?.targets ?? [:]).filter { !$0.key.hasPrefix("@s") }
        for (ref, target) in entries {
            current[ref] = target
        }
        entriesByScope[key] = ScopeEntry(
            targets: current,
            lastAccessedMono: now,
            sessionId: sessionId,
            appKey: appKey,
            windowId: normWid
        )
        sessionLastAccess[sessionId] = now
        if normWid != nil {
            latestWindowBySessionApp[sessionAppKey(sessionId: sessionId, appKey: appKey)] = key
        }
        if setLatest {
            latestScopeBySession[sessionId] = key
        }
        evictExpiredLocked(now: now)
        lock.unlock()
    }

    public func target(
        for ref: String,
        sessionId: String,
        appName: String? = nil,
        windowId: String? = nil,
        now: Double = CACurrentMediaTime()
    ) -> CachedTarget? {
        lock.lock()
        defer { lock.unlock() }
        evictExpiredLocked(now: now)

        let normWid = Self.normalizeWindowId(windowId)
        if let appName = appName {
            let appKey = Self.normalizeAppKey(appName)
            guard !appKey.isEmpty else { return nil }

            if let wid = normWid {
                let exactKey = scopeKey(sessionId: sessionId, appKey: appKey, windowId: wid)
                if var entry = entriesByScope[exactKey], let hit = entry.targets[ref] {
                    entry.lastAccessedMono = now
                    entriesByScope[exactKey] = entry
                    sessionLastAccess[sessionId] = now
                    return hit
                }
                return nil
            }

            // Explicit appName with nil windowId: check app-scoped entry, then latest window for THAT app ONLY.
            let baseKey = scopeKey(sessionId: sessionId, appKey: appKey, windowId: nil)
            if var entry = entriesByScope[baseKey], let hit = entry.targets[ref] {
                entry.lastAccessedMono = now
                entriesByScope[baseKey] = entry
                sessionLastAccess[sessionId] = now
                return hit
            }
            if let winKey = latestWindowBySessionApp[sessionAppKey(sessionId: sessionId, appKey: appKey)],
               var entry = entriesByScope[winKey],
               let hit = entry.targets[ref] {
                entry.lastAccessedMono = now
                entriesByScope[winKey] = entry
                sessionLastAccess[sessionId] = now
                return hit
            }
            // Strict no-cross-app fallback when appName is explicitly provided.
            return nil
        }

        if let latestKey = latestScopeBySession[sessionId],
           var entry = entriesByScope[latestKey],
           let hit = entry.targets[ref] {
            entry.lastAccessedMono = now
            entriesByScope[latestKey] = entry
            sessionLastAccess[sessionId] = now
            return hit
        }
        return nil
    }

    public func diagnoseMiss(
        for ref: String,
        sessionId: String,
        appName: String? = nil,
        windowId: String? = nil,
        now: Double = CACurrentMediaTime()
    ) -> String {
        lock.lock()
        defer { lock.unlock() }
        evictExpiredLocked(now: now)

        let normWid = Self.normalizeWindowId(windowId)
        let normAppKey: String? = appName.flatMap { raw in
            let k = Self.normalizeAppKey(raw)
            return k.isEmpty ? nil : k
        }

        // 1. Check same session + same app in a different windowId
        if let appKey = normAppKey, let wid = normWid {
            for entry in entriesByScope.values {
                if entry.sessionId == sessionId &&
                   entry.appKey == appKey &&
                   entry.windowId != wid &&
                   entry.targets[ref] != nil {
                    return "window-mismatch"
                }
            }
        }

        // 2. Check another session (matching appKey if appName was provided); never leak sessionIds or titles
        for entry in entriesByScope.values {
            guard entry.sessionId != sessionId else { continue }
            if let appKey = normAppKey, entry.appKey != appKey { continue }
            if entry.targets[ref] != nil {
                return "session-mismatch"
            }
        }

        // 3. Check whether the target scope exists at all (stale-ref vs invalid-ref)
        if let appKey = normAppKey {
            if let wid = normWid {
                let exactKey = scopeKey(sessionId: sessionId, appKey: appKey, windowId: wid)
                if entriesByScope[exactKey] != nil {
                    return "stale-ref"
                }
            } else {
                let baseKey = scopeKey(sessionId: sessionId, appKey: appKey, windowId: nil)
                if entriesByScope[baseKey] != nil ||
                   latestWindowBySessionApp[sessionAppKey(sessionId: sessionId, appKey: appKey)] != nil {
                    return "stale-ref"
                }
            }
            return "invalid-ref"
        }

        if let latestKey = latestScopeBySession[sessionId], entriesByScope[latestKey] != nil {
            return "stale-ref"
        }
        return "invalid-ref"
    }

    public func clearSession(_ sessionId: String) {
        let prefix = "\(sessionId)::"
        lock.lock()
        entriesByScope = entriesByScope.filter { $0.value.sessionId != sessionId }
        latestWindowBySessionApp = latestWindowBySessionApp.filter { !$0.key.hasPrefix(prefix) }
        latestScopeBySession.removeValue(forKey: sessionId)
        sessionLastAccess.removeValue(forKey: sessionId)
        lock.unlock()
    }
}
