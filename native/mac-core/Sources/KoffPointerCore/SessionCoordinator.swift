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

    public func release(
        appName: String?,
        windowId: String? = nil,
        sessionId: String,
        exactScopeOnly: Bool = false
    ) -> Int {
        condition.lock()
        defer { condition.unlock() }
        purgeExpiredLocked(monoNow: CACurrentMediaTime())

        var removed = 0
        if let raw = appName, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let baseApp = normalizeKey(raw)
            let normWid = normalizeWindowId(windowId)
            if exactScopeOnly || normWid != nil {
                let key = composeKey(baseApp: baseApp, windowId: normWid)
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

    public func activeLockCount() -> Int {
        condition.lock()
        defer { condition.unlock() }
        purgeExpiredLocked(monoNow: CACurrentMediaTime())
        return activeLocks.count
    }

    public func listLocks() -> [WindowLockDTO] {
        condition.lock()
        defer { condition.unlock() }
        purgeExpiredLocked(monoNow: CACurrentMediaTime())
        return activeLocks.values.sorted { $0.appKey < $1.appKey }.map { $0.toDTO() }
    }
}

public final class HumanTakeoverMonitor {
    public static let defaultMoveThresholdPx: Double = 24.0
    public static let defaultHoldSec: Double = 1.25

    private let lock = NSLock()
    private var paused: Bool = false
    private let autoGuard: Bool = true
    private let moveThresholdPx: Double
    private var lastPhysicalPos: CGPoint?
    private var lastSampleAt: Double?
    private var lastPhysicalMoveAt: Double = 0.0
    private var lastHidKeyCounter: UInt64?
    private var lastPhysicalKeyAt: Double = 0.0
    private var syntheticInputDepth: Int = 0

    private static func currentHidKeyboardCounter() -> UInt64 {
        let kd = UInt64(CGEventSource.counterForEventType(.hidSystemState, eventType: .keyDown))
        let fl = UInt64(CGEventSource.counterForEventType(.hidSystemState, eventType: .flagsChanged))
        return kd &+ fl
    }

    private static func currentHidKeyboardIdleSec() -> Double {
        let kd = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown)
        let fl = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .flagsChanged)
        return min(kd, fl)
    }

    public init(env: [String: String] = ProcessInfo.processInfo.environment) {
        if let raw = env["KOFF_POINTER_TAKEOVER_PX"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           let parsed = Double(raw), parsed.isFinite {
            self.moveThresholdPx = max(4.0, min(200.0, parsed))
        } else {
            self.moveThresholdPx = Self.defaultMoveThresholdPx
        }
        self.lastHidKeyCounter = Self.currentHidKeyboardCounter()
    }

    public func thresholdPx() -> Double {
        moveThresholdPx
    }

    public func resetSampleBaseline() {
        let loc = CGEvent(source: nil)?.location
        let keyCounter = Self.currentHidKeyboardCounter()
        let now = CACurrentMediaTime()
        lock.lock()
        lastPhysicalPos = loc
        lastHidKeyCounter = keyCounter
        lastSampleAt = now
        lock.unlock()
    }

    public func seedSampleBaselineIfNeeded(now: Double = CACurrentMediaTime()) {
        lock.lock()
        let isFresh = lastPhysicalPos != nil && lastSampleAt != nil && (now - lastSampleAt!) <= Self.defaultHoldSec
        lock.unlock()
        if isFresh {
            return
        }
        let loc = CGEvent(source: nil)?.location
        let keyCounter = Self.currentHidKeyboardCounter()
        lock.lock()
        let stillFresh = lastPhysicalPos != nil && lastSampleAt != nil && (now - lastSampleAt!) <= Self.defaultHoldSec
        if !stillFresh {
            lastPhysicalPos = loc
            lastHidKeyCounter = keyCounter
            lastSampleAt = now
        }
        lock.unlock()
    }

    public func beginSyntheticInput() {
        lock.lock()
        syntheticInputDepth += 1
        lock.unlock()
    }

    public func endSyntheticInput() {
        let loc = CGEvent(source: nil)?.location
        let keyCounter = Self.currentHidKeyboardCounter()
        let now = CACurrentMediaTime()
        lock.lock()
        syntheticInputDepth = max(0, syntheticInputDepth - 1)
        if syntheticInputDepth == 0 {
            lastPhysicalPos = loc
            lastHidKeyCounter = keyCounter
            lastSampleAt = now
        }
        lock.unlock()
    }

    public func isSyntheticInputActive() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return syntheticInputDepth > 0
    }

    public func recordPhysicalSample(point loc: CGPoint, now: Double = CACurrentMediaTime()) {
        lock.lock()
        defer { lock.unlock() }
        if syntheticInputDepth > 0 {
            return
        }
        lastSampleAt = now
        if let prev = lastPhysicalPos {
            let dist = hypot(Double(loc.x - prev.x), Double(loc.y - prev.y))
            if dist >= moveThresholdPx {
                lastPhysicalMoveAt = now
                lastPhysicalPos = loc
            }
        } else {
            lastPhysicalPos = loc
        }
    }

    public func recordPhysicalKeyCounter(_ counter: UInt64, idleSec: Double = 0.0, now: Double = CACurrentMediaTime()) {
        lock.lock()
        defer { lock.unlock() }
        if syntheticInputDepth > 0 {
            lastHidKeyCounter = counter
            return
        }
        if let prev = lastHidKeyCounter {
            if counter != prev {
                lastHidKeyCounter = counter
                if idleSec < Self.defaultHoldSec {
                    let eventAt = now - max(0.0, idleSec)
                    if eventAt > lastPhysicalKeyAt {
                        lastPhysicalKeyAt = eventAt
                    }
                }
            }
        } else {
            lastHidKeyCounter = counter
        }
    }

    public func samplePhysicalMouse() {
        let now = CACurrentMediaTime()
        if let loc = CGEvent(source: nil)?.location {
            recordPhysicalSample(point: loc, now: now)
        }
        recordPhysicalKeyCounter(
            Self.currentHidKeyboardCounter(),
            idleSec: Self.currentHidKeyboardIdleSec(),
            now: now
        )
    }

    public func samplePhysicalInput() {
        samplePhysicalMouse()
    }

    public func shouldBlockAgentInput(withinSec: Double = HumanTakeoverMonitor.defaultHoldSec, now: Double = CACurrentMediaTime()) -> Bool {
        let st = state(withinSec: withinSec, now: now)
        return st.paused || st.humanActive
    }

    public func isHumanActive(withinSec: Double = HumanTakeoverMonitor.defaultHoldSec) -> Bool {
        shouldBlockAgentInput(withinSec: withinSec)
    }

    public func setPaused(_ value: Bool) {
        lock.lock()
        paused = value
        lock.unlock()
    }

    public func state(withinSec: Double = HumanTakeoverMonitor.defaultHoldSec, now: Double = CACurrentMediaTime()) -> (paused: Bool, humanActive: Bool) {
        lock.lock()
        defer { lock.unlock() }
        let moveActive = lastPhysicalMoveAt > 0.0 && (now - lastPhysicalMoveAt) < withinSec
        let keyActive = lastPhysicalKeyAt > 0.0 && (now - lastPhysicalKeyAt) < withinSec
        let humanActive = autoGuard && (moveActive || keyActive)
        return (paused, humanActive)
    }
}

/// Guards Tier 2 physical input fallbacks against cross-session foreground focus stealing.
public final class ForegroundFocusGuard {
    private let lock = NSLock()
    private var holderSessionId: String?
    private var depth: Int = 0

    public init() {}

    public func tryEnter(sessionId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if holderSessionId == nil || holderSessionId == sessionId {
            holderSessionId = sessionId
            depth += 1
            return true
        }
        return false
    }

    public func exit(sessionId: String) {
        lock.lock()
        defer { lock.unlock() }
        guard holderSessionId == sessionId else { return }
        depth = max(0, depth - 1)
        if depth == 0 {
            holderSessionId = nil
        }
    }

    public func activeSession() -> String? {
        lock.lock()
        defer { lock.unlock() }
        return holderSessionId
    }
}

public final class SessionCoordinator {
    public static let shared = SessionCoordinator()
    public let locks: WindowLockScheduler
    public let takeover: HumanTakeoverMonitor
    public let focusGuard: ForegroundFocusGuard

    public init(
        locks: WindowLockScheduler = WindowLockScheduler(),
        takeover: HumanTakeoverMonitor = HumanTakeoverMonitor(),
        focusGuard: ForegroundFocusGuard = ForegroundFocusGuard()
    ) {
        self.locks = locks
        self.takeover = takeover
        self.focusGuard = focusGuard
    }
}
