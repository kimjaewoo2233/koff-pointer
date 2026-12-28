import AppKit
import CoreGraphics
import Foundation

struct TargetHighlight {
    let sessionId: String
    let rect: CGRect // Global top-left CG coordinates (matches isFlipped = true)
    let colorHex: String
    let startedAt: Double
    let duration: Double
}

final class SessionCursorState {
    let sessionId: String
    var skin: CursorSkin
    var position: CGPoint
    var visible: Bool = false
    var pinned: Bool = false
    var opacity: CGFloat = 0.0
    var scale: CGFloat = 1.0
    var lastActivityAt: Double
    var activeLabel: String
    var trail: [CGPoint] = []
    var ripples: [ClickRipple] = []

    var path: [TrajectorySample] = []
    var moveStartAt: Double = 0.0
    var moveCompletion: (() -> Void)?
    var clickDownUntil: Double = 0.0

    init(sessionId: String, skin: CursorSkin, initialPosition: CGPoint, now: Double) {
        self.sessionId = sessionId
        self.skin = skin.clamped()
        self.position = initialPosition
        self.lastActivityAt = now
        self.activeLabel = skin.label
    }

    var isMoving: Bool { !path.isEmpty }
}

final class OverlayWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        return frameRect
    }
}

private final class DisplayOverlay {
    let displayId: CGDirectDisplayID
    let window: OverlayWindow
    let view: OverlayCanvasView
    let cgBounds: CGRect
    var wasDirty: Bool = true

    init(displayId: CGDirectDisplayID, window: OverlayWindow, view: OverlayCanvasView, cgBounds: CGRect) {
        self.displayId = displayId
        self.window = window
        self.view = view
        self.cgBounds = cgBounds
    }
}

final class OverlayCanvasView: NSView {
    var drawCallback: ((CGContext) -> Void)?
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.clear(dirtyRect)
        drawCallback?(ctx)
    }
}

public final class OverlayCompositor {
    public static let shared = OverlayCompositor()

    private let lock = NSLock()
    private var coordinator: SessionCoordinator
    private var sessions: [String: SessionCursorState] = [:]
    private var highlights: [TargetHighlight] = []
    private var timer: DispatchSourceTimer?
    private var idleTakeoverTimer: DispatchSourceTimer?
    private var timerRunning = false
    private let fadeIdleSec: Double = 5.0
    private let sessionEvictTtlSec: Double = 300.0
    private let maxSessions: Int = 64
    private var overlays: [DisplayOverlay] = []
    private var screenObserverInstalled = false

    public init(coordinator: SessionCoordinator = .shared) {
        self.coordinator = coordinator
        let now = CACurrentMediaTime()
        let center = CGPoint(x: 520, y: 360)
        sessions["default"] = SessionCursorState(
            sessionId: "default",
            skin: .default,
            initialPosition: center,
            now: now
        )
    }

    public func setCoordinator(_ coordinator: SessionCoordinator) {
        lock.lock()
        self.coordinator = coordinator
        lock.unlock()
    }

    public func displayCount() -> Int {
        max(1, NSScreen.screens.count)
    }

    public func setupWindowOnMain() {
        rebuildOverlayWindowsOnMain()
        if !screenObserverInstalled {
            screenObserverInstalled = true
            NotificationCenter.default.addObserver(
                forName: NSApplication.didChangeScreenParametersNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                self?.rebuildOverlayWindowsOnMain()
            }
        }
    }

    private func rebuildOverlayWindowsOnMain() {
        for ov in overlays {
            ov.window.orderOut(nil)
            ov.window.contentView = nil
            ov.window.close()
        }
        overlays.removeAll()

        let screens = NSScreen.screens
        guard !screens.isEmpty else { return }
        let primaryHeight = screens[0].frame.height

        for scr in screens {
            let displayId = (scr.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID) ?? 0
            let cgBounds: CGRect
            if displayId != 0 {
                cgBounds = CGDisplayBounds(displayId)
            } else {
                cgBounds = CGRect(
                    x: scr.frame.minX,
                    y: primaryHeight - scr.frame.maxY,
                    width: scr.frame.width,
                    height: scr.frame.height
                )
            }

            let win = OverlayWindow(
                contentRect: NSRect(origin: .zero, size: scr.frame.size),
                styleMask: [.borderless],
                backing: .buffered,
                defer: false,
                screen: scr
            )
            win.isReleasedWhenClosed = false
            win.animationBehavior = .none
            win.backgroundColor = .clear
            win.isOpaque = false
            win.hasShadow = false
            win.ignoresMouseEvents = true
            win.level = .screenSaver
            win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            win.setFrame(scr.frame, display: true)

            let view = OverlayCanvasView(frame: NSRect(origin: .zero, size: scr.frame.size))
            view.wantsLayer = true
            view.layer?.backgroundColor = NSColor.clear.cgColor
            view.drawCallback = { [weak self] ctx in
                self?.renderAll(in: ctx, displayBounds: cgBounds)
            }
            win.contentView = view
            win.orderFrontRegardless()

            overlays.append(DisplayOverlay(displayId: displayId, window: win, view: view, cgBounds: cgBounds))
        }

        markAllOverlaysDirtyOnMain()
    }

    private func markAllOverlaysDirtyOnMain() {
        for ov in overlays {
            ov.wasDirty = true
            ov.view.setNeedsDisplay(ov.view.bounds)
        }
    }

    private func ensureTimerRunning() {
        lock.lock()
        stopIdleTakeoverTimer()
        lock.unlock()
        DispatchQueue.main.async { [weak self] in
            guard let self = self, !self.timerRunning else { return }
            self.coordinator.takeover.resetSampleBaseline()
            let t = DispatchSource.makeTimerSource(queue: .main)
            t.schedule(deadline: .now(), repeating: .microseconds(8333), leeway: .microseconds(500))
            t.setEventHandler { [weak self] in
                self?.tick()
            }
            self.timer = t
            self.timerRunning = true
            t.resume()
        }
    }

    private func stopTimerIfIdle() {
        guard timerRunning else { return }
        timer?.cancel()
        timer = nil
        timerRunning = false
        ensureIdleTakeoverWatcherIfNeeded()
    }

    private func stopIdleTakeoverTimer() {
        idleTakeoverTimer?.cancel()
        idleTakeoverTimer = nil
    }

    private func ensureIdleTakeoverWatcherIfNeeded() {
        lock.lock()
        let activeLocks = coordinator.locks.activeLockCount()
        let shouldWatch = !timerRunning && activeLocks > 0
        if !shouldWatch {
            stopIdleTakeoverTimer()
            lock.unlock()
            return
        }
        if idleTakeoverTimer != nil {
            lock.unlock()
            return
        }
        coordinator.takeover.resetSampleBaseline()
        let t = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        t.schedule(deadline: .now() + .milliseconds(125), repeating: .milliseconds(125), leeway: .milliseconds(15))
        t.setEventHandler { [weak self] in
            guard let self = self else { return }
            if self.coordinator.locks.activeLockCount() == 0 {
                self.lock.lock()
                self.stopIdleTakeoverTimer()
                self.lock.unlock()
                return
            }
            self.coordinator.takeover.samplePhysicalMouse()
        }
        idleTakeoverTimer = t
        lock.unlock()
        t.resume()
    }

    public func notifyLockActivity() {
        ensureIdleTakeoverWatcherIfNeeded()
    }

    private func evictIdleSessionsLocked(now: Double) {
        let expired = sessions.compactMap { (sid, st) -> String? in
            guard sid != "default",
                  !st.pinned,
                  !st.visible,
                  st.opacity <= 0.01,
                  st.path.isEmpty,
                  st.ripples.isEmpty,
                  (now - st.lastActivityAt) > sessionEvictTtlSec else {
                return nil
            }
            return sid
        }
        for sid in expired {
            sessions.removeValue(forKey: sid)
        }

        if sessions.count > maxSessions {
            let candidates = sessions.values
                .filter { $0.sessionId != "default" && !$0.pinned && $0.path.isEmpty && $0.ripples.isEmpty }
                .sorted { $0.lastActivityAt < $1.lastActivityAt }
            var excess = sessions.count - maxSessions
            for st in candidates where excess > 0 {
                sessions.removeValue(forKey: st.sessionId)
                excess -= 1
            }
        }
    }

    public func evictIdleSessions(now: Double = CACurrentMediaTime()) {
        lock.lock()
        evictIdleSessionsLocked(now: now)
        lock.unlock()
    }

    public func sessionCount() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return sessions.count
    }

    private func getOrCreateSession(_ sessionId: String) -> SessionCursorState {
        let now = CACurrentMediaTime()
        evictIdleSessionsLocked(now: now)
        if let existing = sessions[sessionId] {
            return existing
        }
        let defaultSkin: CursorSkin = sessionId == "coder" ? .secondary : .default
        var skin = defaultSkin
        if sessionId != "default" && skin.label == "koff-pointer" {
            skin.label = sessionId
        }
        let startPt = CGPoint(
            x: 360 + Double(sessions.count * 120).truncatingRemainder(dividingBy: 500),
            y: 300 + Double(sessions.count * 70).truncatingRemainder(dividingBy: 300)
        )
        let created = SessionCursorState(sessionId: sessionId, skin: skin, initialPosition: startPt, now: now)
        sessions[sessionId] = created
        return created
    }

    public func setSkin(sessionId: String, skin: CursorSkin) -> CursorSnapshotDTO {
        lock.lock()
        let st = getOrCreateSession(sessionId)
        st.skin = skin.clamped()
        st.activeLabel = st.skin.label
        st.visible = true
        st.opacity = 1.0
        st.lastActivityAt = CACurrentMediaTime()
        let dto = snapshotDTO(st)
        lock.unlock()

        ensureTimerRunning()
        DispatchQueue.main.async { [weak self] in self?.markAllOverlaysDirtyOnMain() }
        return dto
    }

    public func showCursor(sessionId: String, point: CGPoint?, label: String?, pinned: Bool?) -> CursorSnapshotDTO {
        lock.lock()
        let st = getOrCreateSession(sessionId)
        if let pt = point { st.position = pt }
        if let lbl = label { st.activeLabel = lbl }
        if let pin = pinned { st.pinned = pin }
        st.visible = true
        st.opacity = 1.0
        st.lastActivityAt = CACurrentMediaTime()
        let dto = snapshotDTO(st)
        lock.unlock()

        ensureTimerRunning()
        DispatchQueue.main.async { [weak self] in self?.markAllOverlaysDirtyOnMain() }
        return dto
    }

    public func hideCursor(sessionId: String?) {
        lock.lock()
        if let sid = sessionId {
            if let st = sessions[sid] {
                st.visible = false
                st.pinned = false
                st.opacity = 0.0
                st.path = []
                st.trail = []
                st.ripples = []
            }
            highlights.removeAll { $0.sessionId == sid }
        } else {
            for st in sessions.values {
                st.visible = false
                st.pinned = false
                st.opacity = 0.0
                st.path = []
                st.trail = []
                st.ripples = []
            }
            highlights.removeAll()
        }
        lock.unlock()
        DispatchQueue.main.async { [weak self] in self?.markAllOverlaysDirtyOnMain() }
    }

    public func triggerHighlight(sessionId: String, bounds: BoundsDTO?, duration: Double = 0.42) {
        guard let b = bounds, b.width > 1, b.height > 1 else { return }
        let now = CACurrentMediaTime()
        let rect = CGRect(x: b.x, y: b.y, width: b.width, height: b.height)
        lock.lock()
        let st = getOrCreateSession(sessionId)
        let colorHex = st.skin.primaryColor
        highlights.append(
            TargetHighlight(
                sessionId: sessionId,
                rect: rect,
                colorHex: colorHex,
                startedAt: now,
                duration: duration
            )
        )
        lock.unlock()
        ensureTimerRunning()
    }

    public func listCursors() -> [CursorSnapshotDTO] {
        lock.lock()
        let list = sessions.values.sorted { $0.sessionId < $1.sessionId }.map { snapshotDTO($0) }
        lock.unlock()
        return list
    }

    public func animateMove(
        sessionId: String,
        to target: CGPoint,
        targetWidth: Double = 44.0,
        presetOverride: MotionPreset? = nil,
        label: String? = nil,
        completion: (() -> Void)? = nil
    ) {
        let now = CACurrentMediaTime()
        lock.lock()
        let st = getOrCreateSession(sessionId)
        let activePreset = presetOverride ?? st.skin.preset
        let path = MotionPhysics.generatePath(
            from: st.position,
            to: target,
            preset: activePreset,
            targetWidth: targetWidth,
            fps: 120.0
        )
        st.visible = true
        st.opacity = 1.0
        st.lastActivityAt = now
        if let lbl = label, !lbl.isEmpty {
            st.activeLabel = lbl
        } else {
            st.activeLabel = st.skin.label
        }

        if path.count <= 1 || activePreset == .instant {
            st.position = target
            st.path = []
            st.trail.append(target)
            if st.trail.count > max(1, st.skin.trailLength) {
                st.trail.removeFirst(st.trail.count - max(1, st.skin.trailLength))
            }
            lock.unlock()
            ensureTimerRunning()
            completion?()
            return
        }

        st.moveStartAt = now
        st.path = path
        st.moveCompletion = completion
        lock.unlock()
        ensureTimerRunning()
    }

    public func triggerClickEffect(sessionId: String, at point: CGPoint? = nil) {
        let now = CACurrentMediaTime()
        lock.lock()
        let st = getOrCreateSession(sessionId)
        if let pt = point { st.position = pt }
        st.visible = true
        st.opacity = 1.0
        st.lastActivityAt = now
        st.clickDownUntil = now + 0.11
        st.scale = 0.80
        st.ripples.append(ClickRipple(origin: st.position, startedAt: now))
        lock.unlock()
        ensureTimerRunning()
    }

    public func primaryScreenSize() -> CGSize {
        if let f = (NSScreen.screens.first ?? NSScreen.main)?.frame.size { return f }
        return CGSize(width: 1440, height: 900)
    }

    private func snapshotDTO(_ st: SessionCursorState) -> CursorSnapshotDTO {
        CursorSnapshotDTO(
            sessionId: st.sessionId,
            x: Double(st.position.x),
            y: Double(st.position.y),
            visible: st.visible,
            moving: st.isMoving,
            pinned: st.pinned,
            skin: st.skin
        )
    }

    private func tick() {
        coordinator.takeover.samplePhysicalMouse()
        let now = CACurrentMediaTime()
        var anyActive = false
        var completions: [() -> Void] = []
        var activePoints: [CGPoint] = []
        var activeHighlightRects: [CGRect] = []

        lock.lock()
        highlights.removeAll { now - $0.startedAt >= $0.duration }
        if !highlights.isEmpty {
            anyActive = true
            activeHighlightRects = highlights.map(\.rect)
        }

        for st in sessions.values {
            if !st.visible && st.opacity <= 0.01 && st.ripples.isEmpty {
                continue
            }

            if !st.path.isEmpty {
                anyActive = true
                let elapsed = now - st.moveStartAt
                var chosen = st.path.last!.point
                var finished = true

                for sample in st.path {
                    if sample.tSec >= elapsed {
                        chosen = sample.point
                        finished = false
                        break
                    }
                }
                st.position = chosen
                st.lastActivityAt = now

                let maxTrail = max(0, st.skin.trailLength)
                if maxTrail > 0 {
                    st.trail.append(chosen)
                    if st.trail.count > maxTrail {
                        st.trail.removeFirst(st.trail.count - maxTrail)
                    }
                } else {
                    st.trail.removeAll()
                }

                if finished {
                    st.path.removeAll()
                    if let done = st.moveCompletion {
                        st.moveCompletion = nil
                        completions.append(done)
                    }
                }
            } else if !st.trail.isEmpty {
                st.trail.removeFirst()
                anyActive = true
            }

            if now < st.clickDownUntil {
                anyActive = true
            } else if abs(st.scale - 1.0) > 0.01 {
                st.scale += (1.0 - st.scale) * 0.28
                anyActive = true
            } else {
                st.scale = 1.0
            }

            st.ripples.removeAll { now - $0.startedAt >= $0.duration }
            if !st.ripples.isEmpty {
                anyActive = true
            }

            if st.visible && !st.pinned && st.path.isEmpty {
                let idle = now - st.lastActivityAt
                if idle > fadeIdleSec {
                    let fadeFrac = CGFloat(min(1.0, (idle - fadeIdleSec) / 0.8))
                    st.opacity = max(0.0, 1.0 - fadeFrac)
                    anyActive = true
                    if st.opacity <= 0.01 {
                        st.visible = false
                        st.trail.removeAll()
                    }
                } else {
                    st.opacity = 1.0
                    anyActive = true
                }
            } else if st.pinned && st.visible {
                st.opacity = 1.0
            }

            if st.opacity > 0.01 || !st.ripples.isEmpty {
                activePoints.append(st.position)
                activePoints.append(contentsOf: st.trail)
                for ripple in st.ripples {
                    activePoints.append(ripple.origin)
                }
            }
        }
        evictIdleSessionsLocked(now: now)
        lock.unlock()

        for ov in overlays {
            let padded = ov.cgBounds.insetBy(dx: -260, dy: -260)
            let hasCursor = activePoints.contains { padded.contains($0) }
            let hasHighlight = activeHighlightRects.contains { padded.intersects($0) }
            let hasContent = hasCursor || hasHighlight
            if hasContent || ov.wasDirty {
                ov.view.setNeedsDisplay(ov.view.bounds)
                ov.wasDirty = hasContent
            }
        }

        for cb in completions {
            DispatchQueue.global(qos: .userInteractive).async { cb() }
        }

        if !anyActive {
            stopTimerIfIdle()
        }
    }

    private func cursorIntersects(_ model: CursorRenderModel, paddedBounds: CGRect) -> Bool {
        if paddedBounds.contains(model.position) {
            return true
        }
        if model.trail.contains(where: { paddedBounds.contains($0) }) {
            return true
        }
        if model.ripples.contains(where: { paddedBounds.contains($0.origin) }) {
            return true
        }
        return false
    }

    private func renderAll(in ctx: CGContext, displayBounds: CGRect) {
        let now = CACurrentMediaTime()
        lock.lock()
        let models: [CursorRenderModel] = sessions.values.compactMap { st in
            guard st.opacity > 0.01 || !st.ripples.isEmpty else { return nil }
            return CursorRenderModel(
                position: st.position,
                opacity: st.opacity,
                scale: st.scale,
                skin: st.skin,
                trail: st.trail,
                ripples: st.ripples,
                activeLabel: st.activeLabel
            )
        }
        let activeHighlights = highlights.filter { now - $0.startedAt < $0.duration }
        lock.unlock()

        let padded = displayBounds.insetBy(dx: -260, dy: -260)
        ctx.saveGState()
        ctx.translateBy(x: -displayBounds.origin.x, y: -displayBounds.origin.y)

        for hl in activeHighlights where padded.intersects(hl.rect) {
            let progress = max(0.0, min(1.0, (now - hl.startedAt) / hl.duration))
            let alpha = CGFloat(1.0 - progress)
            CursorRenderer.drawHighlight(in: ctx, rect: hl.rect, colorHex: hl.colorHex, opacity: alpha)
        }

        for m in models where cursorIntersects(m, paddedBounds: padded) {
            CursorRenderer.draw(in: ctx, model: m, now: now)
        }
        ctx.restoreGState()
    }
}
