import CoreGraphics
import Foundation
import QuartzCore

public struct WindowLockDTO: Codable {
    public let appKey: String
    public let sessionId: String
    public let acquiredAt: Double
    public let expiresAt: Double
    public let ttlSec: Double
}

private struct InternalLockEntry {
    let appKey: String
    let baseApp: String
    let windowId: String?
    let sessionId: String
    let acquiredAtWall: Double
    let expiresAtWall: Double
    let expiresAtMono: Double
    let ttlSec: Double

    func toDTO() -> WindowLockDTO {
        WindowLockDTO(
            appKey: appKey,
            sessionId: sessionId,
            acquiredAt: acquiredAtWall,
            expiresAt: expiresAtWall,
            ttlSec: ttlSec
        )
    }
}

/// Mutual-exclusion lock scheduler supporting app-wide (`app`) and window-scoped (`app#windowId`) locks
/// with monotonic TTL tracking and `NSCondition` timed waiting.
public final class WindowLockScheduler {
    private let condition = NSCondition()
    private var activeLocks: [String: InternalLockEntry] = [:]

    public init() {}

    private func normalizeKey(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private func normalizeWindowId(_ raw: String?) -> String? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        return raw
    }

    private func composeKey(baseApp: String, windowId: String?) -> String {
        if let wid = windowId {
            return "\(baseApp)#\(wid)"
        }
        return baseApp
    }

    private func purgeExpiredLocked(monoNow: Double) {
        activeLocks = activeLocks.filter { $0.value.expiresAtMono > monoNow }
    }

    private func conflicts(baseApp: String, windowId: String?, entry: InternalLockEntry) -> Bool {
        if entry.baseApp != baseApp { return false }
        // App-wide lock conflicts with every window lock on that app, and vice versa.
        if windowId == nil || entry.windowId == nil { return true }
        return entry.windowId == windowId
    }

    public func acquire(
        appName: String,
        windowId: String? = nil,
        sessionId: String,
        ttlSec: Double = 15.0,
        waitMs: Double = 0.0
    ) -> (acquired: Bool, appKey: String, holder: String, expiresAt: Double, renewed: Bool) {
        let baseApp = normalizeKey(appName)
        let normWid = normalizeWindowId(windowId)
        let requestedKey = composeKey(baseApp: baseApp, windowId: normWid)
        guard !baseApp.isEmpty else {
            return (false, "", "", 0.0, false)
        }

        let clampedTtl = max(1.0, min(300.0, ttlSec))
        let clampedWaitSec = max(0.0, min(10_000.0, waitMs)) / 1000.0
        let waitDeadlineMono = CACurrentMediaTime() + clampedWaitSec

        condition.lock()
        defer { condition.unlock() }

        while true {
            let monoNow = CACurrentMediaTime()
            let wallNow = Date().timeIntervalSince1970
            purgeExpiredLocked(monoNow: monoNow)

            // Exact match renewal by owning session
            if let existing = activeLocks[requestedKey], existing.sessionId == sessionId {
                let updated = InternalLockEntry(
                    appKey: requestedKey,
                    baseApp: baseApp,
                    windowId: normWid,
                    sessionId: sessionId,
                    acquiredAtWall: existing.acquiredAtWall,
                    expiresAtWall: wallNow + clampedTtl,
                    expiresAtMono: monoNow + clampedTtl,
                    ttlSec: clampedTtl
                )
                activeLocks[requestedKey] = updated
                return (true, requestedKey, sessionId, updated.expiresAtWall, true)
            }

            // Check any conflicting lock held by another session (or overlapping scope)
            let conflicting = activeLocks.values.filter {
                conflicts(baseApp: baseApp, windowId: normWid, entry: $0) && $0.sessionId != sessionId
            }

            if conflicting.isEmpty {
                let created = InternalLockEntry(
                    appKey: requestedKey,
                    baseApp: baseApp,
                    windowId: normWid,
                    sessionId: sessionId,
                    acquiredAtWall: wallNow,
                    expiresAtWall: wallNow + clampedTtl,
                    expiresAtMono: monoNow + clampedTtl,
                    ttlSec: clampedTtl
                )
                activeLocks[requestedKey] = created
                return (true, requestedKey, sessionId, created.expiresAtWall, false)
            }

            let remainingWait = waitDeadlineMono - monoNow
            if remainingWait <= 0.0 {
                let holder = conflicting.first!
                return (false, holder.appKey, holder.sessionId, holder.expiresAtWall, false)
            }

            // Wake early either on release broadcast OR when earliest conflicting TTL expires
            let earliestExpiryMono = conflicting.map(\.expiresAtMono).min() ?? waitDeadlineMono
            let sleepFor = max(0.005, min(remainingWait, max(0.005, earliestExpiryMono - monoNow)))
            _ = condition.wait(until: Date(timeIntervalSinceNow: sleepFor))
        }
    }

    public func release(appName: String?, windowId: String? = nil, sessionId: String) -> Int {
        condition.lock()
        defer { condition.unlock() }
        purgeExpiredLocked(monoNow: CACurrentMediaTime())

        var removed = 0
        if let raw = appName, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let baseApp = normalizeKey(raw)
            let normWid = normalizeWindowId(windowId)
            if let wid = normWid {
                let key = composeKey(baseApp: baseApp, windowId: wid)
                if let existing = activeLocks[key], existing.sessionId == sessionId {
                    activeLocks.removeValue(forKey: key)
                    removed = 1
                }
            } else {
                let toRemove = activeLocks.values
                    .filter { $0.baseApp == baseApp && $0.sessionId == sessionId }
                    .map(\.appKey)
                for k in toRemove {
                    activeLocks.removeValue(forKey: k)
                }
                removed = toRemove.count
            }
        } else {
            let toRemove = activeLocks.values
                .filter { $0.sessionId == sessionId }
                .map(\.appKey)
            for k in toRemove {
                activeLocks.removeValue(forKey: k)
            }
            removed = toRemove.count
        }

        if removed > 0 {
            condition.broadcast()
        }
        return removed
    }

    public func listLocks() -> [WindowLockDTO] {
        condition.lock()
        defer { condition.unlock() }
        purgeExpiredLocked(monoNow: CACurrentMediaTime())
        return activeLocks.values.sorted { $0.appKey < $1.appKey }.map { $0.toDTO() }
    }
}

public final class HumanTakeoverMonitor {
    private let lock = NSLock()
    private var paused: Bool = false
    private let autoGuard: Bool = true
    private var lastPhysicalPos: CGPoint?
    private var lastPhysicalMoveAt: Double = 0.0
    private var syntheticInputDepth: Int = 0

    public init() {}

    public func resetSampleBaseline() {
        let loc = CGEvent(source: nil)?.location
        lock.lock()
        lastPhysicalPos = loc
        lock.unlock()
    }

    public func beginSyntheticInput() {
        lock.lock()
        syntheticInputDepth += 1
        lock.unlock()
    }

    public func endSyntheticInput() {
        let loc = CGEvent(source: nil)?.location
        lock.lock()
        syntheticInputDepth = max(0, syntheticInputDepth - 1)
        if syntheticInputDepth == 0 {
            lastPhysicalPos = loc
        }
        lock.unlock()
    }

    public func isSyntheticInputActive() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return syntheticInputDepth > 0
    }

    public func samplePhysicalMouse() {
        guard let loc = CGEvent(source: nil)?.location else { return }
        let now = CACurrentMediaTime()

        lock.lock()
        if syntheticInputDepth > 0 {
            lock.unlock()
            return
        }
        if let prev = lastPhysicalPos {
            let dist = hypot(Double(loc.x - prev.x), Double(loc.y - prev.y))
            if dist > 35.0 {
                lastPhysicalMoveAt = now
                lastPhysicalPos = loc
            }
        } else {
            lastPhysicalPos = loc
        }
        lock.unlock()
    }

    public func isHumanActive(withinSec: Double = 1.2) -> Bool {
        let now = CACurrentMediaTime()
        lock.lock()
        defer { lock.unlock() }
        return paused || (autoGuard && lastPhysicalMoveAt > 0.0 && (now - lastPhysicalMoveAt) < withinSec)
    }

    public func setPaused(_ value: Bool) {
        lock.lock()
        paused = value
        lock.unlock()
    }

    public func state(withinSec: Double = 1.2) -> (paused: Bool, humanActive: Bool) {
        let now = CACurrentMediaTime()
        lock.lock()
        defer { lock.unlock() }
        let active = paused || (autoGuard && lastPhysicalMoveAt > 0.0 && (now - lastPhysicalMoveAt) < withinSec)
        return (paused, active)
    }
}

public final class SessionCoordinator {
    public static let shared = SessionCoordinator()
    public let locks: WindowLockScheduler
    public let takeover: HumanTakeoverMonitor

    public init(
        locks: WindowLockScheduler = WindowLockScheduler(),
        takeover: HumanTakeoverMonitor = HumanTakeoverMonitor()
    ) {
        self.locks = locks
        self.takeover = takeover
    }
}
