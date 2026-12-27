import ApplicationServices
import Foundation

public enum CachedTarget {
    case ax(AXUIElement)
    case ocr(BoundsDTO)

    public var isOcr: Bool {
        if case .ocr = self { return true }
        return false
    }
}

/// Thread-safe per-(sessionId, appKey) cache isolating AX refs (@eN) and OCR refs (@vN) across apps.
public final class RefStore {
    private let lock = NSLock()
    private var entriesByScope: [String: [String: CachedTarget]] = [:]
    private var latestAppBySession: [String: String] = [:]

    public init() {}

    public static func normalizeAppKey(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private func scopeKey(sessionId: String, appKey: String) -> String {
        "\(sessionId)::\(appKey)"
    }

    public func replaceScope(
        sessionId: String,
        appName: String,
        entries: [String: CachedTarget],
        setLatest: Bool = true
    ) {
        let appKey = Self.normalizeAppKey(appName)
        guard !appKey.isEmpty else { return }
        let key = scopeKey(sessionId: sessionId, appKey: appKey)
        lock.lock()
        entriesByScope[key] = entries
        if setLatest {
            latestAppBySession[sessionId] = appKey
        }
        lock.unlock()
    }

    public func mergeOcrEntries(
        sessionId: String,
        appName: String,
        ocrEntries: [String: BoundsDTO],
        setLatest: Bool = true
    ) {
        let appKey = Self.normalizeAppKey(appName)
        guard !appKey.isEmpty else { return }
        let key = scopeKey(sessionId: sessionId, appKey: appKey)
        lock.lock()
        var current = entriesByScope[key] ?? [:]
        for (ref, bounds) in ocrEntries {
            current[ref] = .ocr(bounds)
        }
        entriesByScope[key] = current
        if setLatest {
            latestAppBySession[sessionId] = appKey
        }
        lock.unlock()
    }

    public func target(for ref: String, sessionId: String, appName: String? = nil) -> CachedTarget? {
        lock.lock()
        defer { lock.unlock() }
        if let appName = appName {
            let appKey = Self.normalizeAppKey(appName)
            if let hit = entriesByScope[scopeKey(sessionId: sessionId, appKey: appKey)]?[ref] {
                return hit
            }
        }
        if let latest = latestAppBySession[sessionId],
           let hit = entriesByScope[scopeKey(sessionId: sessionId, appKey: latest)]?[ref] {
            return hit
        }
        return nil
    }

    public func clearSession(_ sessionId: String) {
        let prefix = "\(sessionId)::"
        lock.lock()
        entriesByScope = entriesByScope.filter { !$0.key.hasPrefix(prefix) }
        latestAppBySession.removeValue(forKey: sessionId)
        lock.unlock()
    }
}
