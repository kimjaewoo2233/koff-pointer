import AppKit
import CoreGraphics
import Foundation
import QuartzCore

struct TargetHighlight {
    let sessionId: String
    let rect: CGRect // Global top-left CG coordinates (matches isGeometryFlipped = true)
    let colorHex: String
    let startedAt: Double
    let duration: Double
}

struct TrailSample {
    let point: CGPoint
    let timestamp: Double
}

struct RenderCursorFrame {
    let sessionId: String
    let position: CGPoint
    let opacity: CGFloat
    let scale: CGFloat
    let skin: CursorSkin
    let trail: [TrailSample]
    let ripples: [ClickRipple]
    let activeLabel: String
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
    var trail: [TrailSample] = []
    var ripples: [ClickRipple] = []

    var path: [TrajectorySample] = []
    var pathIndex: Int = 0
    var velocity: CGPoint = .zero
    var moveStartAt: Double = 0.0
    var moveCompletion: (() -> Void)?
    var clickDownUntil: Double = 0.0
    var hasExplicitPosition: Bool

    init(sessionId: String, skin: CursorSkin, initialPosition: CGPoint, now: Double, hasExplicitPosition: Bool = false) {
        self.sessionId = sessionId
        self.skin = skin.clamped()
        self.position = initialPosition
        self.lastActivityAt = now
        self.activeLabel = skin.label
        self.hasExplicitPosition = hasExplicitPosition
    }

    var isMoving: Bool { !path.isEmpty }
}

final class OverlayWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        return frameRect
    }
}

private final class SessionOverlayLayers {
    static let trailBandCount = 6

    let trailBands: [CAShapeLayer]
    let spriteLayer: CALayer
    var lastSpriteKey: CursorSpriteCacheKey?

    init(rootLayer: CALayer, backingScale: CGFloat) {
        var bands: [CAShapeLayer] = []
        bands.reserveCapacity(Self.trailBandCount)
        for i in 0..<Self.trailBandCount {
            let band = CAShapeLayer()
            band.fillColor = nil
            band.lineCap = .round
            band.lineJoin = .round
            band.contentsScale = backingScale
            band.zPosition = CGFloat(20 + i)
            band.isHidden = true
            rootLayer.addSublayer(band)
            bands.append(band)
        }
        self.trailBands = bands

        let sprite = CALayer()
        sprite.contentsGravity = .resize
        sprite.contentsScale = backingScale
        sprite.zPosition = 40
        sprite.isHidden = true
        rootLayer.addSublayer(sprite)
        self.spriteLayer = sprite
    }

    func hideAll() {
        for band in trailBands {
            band.isHidden = true
        }
        spriteLayer.isHidden = true
    }

    func removeFromSuperlayer() {
        for band in trailBands {
            band.removeFromSuperlayer()
        }
        spriteLayer.removeFromSuperlayer()
    }
}

private final class DisplayOverlay {
    let displayId: CGDirectDisplayID
    let window: OverlayWindow
    let view: NSView
    let rootLayer: CALayer
    let cgBounds: CGRect
    let backingScale: CGFloat
    let maxFps: Int

    var highlightLayers: [CALayer] = []
    var rippleLayers: [CAShapeLayer] = []
    var sessionNodes: [String: SessionOverlayLayers] = [:]

    init(
        displayId: CGDirectDisplayID,
        window: OverlayWindow,
        view: NSView,
        rootLayer: CALayer,
        cgBounds: CGRect,
        backingScale: CGFloat,
        maxFps: Int
    ) {
        self.displayId = displayId
        self.window = window
        self.view = view
        self.rootLayer = rootLayer
        self.cgBounds = cgBounds
        self.backingScale = backingScale
        self.maxFps = maxFps
    }

    func node(for sessionId: String) -> SessionOverlayLayers {
        if let existing = sessionNodes[sessionId] {
            return existing
        }
        let created = SessionOverlayLayers(rootLayer: rootLayer, backingScale: backingScale)
        sessionNodes[sessionId] = created
        return created
    }

    func ensureHighlightLayer(at index: Int) -> CALayer {
        while highlightLayers.count <= index {
            let layer = CALayer()
            layer.contentsScale = backingScale
            layer.borderWidth = 1.8
            layer.cornerRadius = 4.0
            layer.zPosition = 10
            layer.isHidden = true
            rootLayer.addSublayer(layer)
            highlightLayers.append(layer)
        }
        return highlightLayers[index]
    }

    func ensureRippleLayer(at index: Int) -> CAShapeLayer {
        while rippleLayers.count <= index {
            let layer = CAShapeLayer()
            layer.contentsScale = backingScale
            layer.lineWidth = 2.0
            layer.zPosition = 30
            layer.isHidden = true
            rootLayer.addSublayer(layer)
            rippleLayers.append(layer)
        }
        return rippleLayers[index]
    }

    func clearAll() {
        for layer in highlightLayers { layer.isHidden = true }
        for layer in rippleLayers { layer.isHidden = true }
        for node in sessionNodes.values { node.hideAll() }
    }
}

private final class DisplayLinkProxy: NSObject {
    weak var owner: OverlayCompositor?

    init(owner: OverlayCompositor) {
        self.owner = owner
    }

    @objc func onFrame(_ link: CADisplayLink) {
        let wallNow = CACurrentMediaTime()
        let sampleTime = max(wallNow, min(link.targetTimestamp, wallNow + 0.020))
        owner?.tick(sampleTime: sampleTime, wallNow: wallNow)
    }
}

public final class OverlayCompositor {
    public static let shared = OverlayCompositor()

    private let lock = NSLock()
    private var coordinator: SessionCoordinator
    private var sessions: [String: SessionCursorState] = [:]
    private var highlights: [TargetHighlight] = []
    private var cachedDisplayBounds: [CGRect] = []

    private var displayLink: CADisplayLink?
    private lazy var displayLinkProxy = DisplayLinkProxy(owner: self)
    private var fallbackTimer: DispatchSourceTimer?
    private var idleTakeoverTimer: DispatchSourceTimer?
    private var timerRunning = false

    private let fadeIdleSec: Double = 5.0
    private let fadeInSec: Double = 0.12
    private let takeoverPollIntervalSec: Double = 0.05
    private let sessionEvictTtlSec: Double = 300.0
    private let maxSessions: Int = 64

    private var lastTickWallAt: Double = 0.0
    private var lastTakeoverSampleAt: Double = 0.0
    private var frameDeltasMs: [Double] = []
    private var frameDeltaWriteIdx: Int = 0
    private let maxFrameDeltaSamples: Int = 120

    private var overlays: [DisplayOverlay] = []
    private var screenObserverInstalled = false

    public var isLiveOverlayActive: Bool {
        lock.lock()
        defer { lock.unlock() }
        return screenObserverInstalled
    }

    public init(coordinator: SessionCoordinator = .shared) {
        self.coordinator = coordinator
        let now = CACurrentMediaTime()
        let center = CGPoint(x: 520, y: 360)
        sessions["default"] = SessionCursorState(
            sessionId: "default",
            skin: .default,
            initialPosition: center,
            now: now,
            hasExplicitPosition: true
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

    public func frameTimingSummary() -> (count: Int, avgMs: Double, p50Ms: Double, p95Ms: Double, maxMs: Double) {
        lock.lock()
        let samples = frameDeltasMs
        lock.unlock()
        guard !samples.isEmpty else { return (0, 0, 0, 0, 0) }
        let sorted = samples.sorted()
        let avg = sorted.reduce(0, +) / Double(sorted.count)
        let p50 = sorted[min(sorted.count - 1, sorted.count / 2)]
        let p95 = sorted[min(sorted.count - 1, Int(Double(sorted.count - 1) * 0.95))]
        return (sorted.count, avg, p50, p95, sorted.last ?? 0)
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
        invalidateDisplayLinkOnMain()
        for ov in overlays {
            ov.window.orderOut(nil)
            ov.window.contentView = nil
            ov.window.close()
        }
        overlays.removeAll()

        let screens = NSScreen.screens
        guard !screens.isEmpty else {
            lock.lock()
            cachedDisplayBounds = []
            lock.unlock()
            return
        }
        let primaryHeight = screens[0].frame.height
        var newBounds: [CGRect] = []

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
            newBounds.append(cgBounds)

            let backingScale = max(1.0, scr.backingScaleFactor)
            let maxFps = max(60, scr.maximumFramesPerSecond)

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
            win.acceptsMouseMovedEvents = false
            win.disableCursorRects()
            win.level = .screenSaver
            win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            win.setFrame(scr.frame, display: true)

            let view = NSView(frame: NSRect(origin: .zero, size: scr.frame.size))
            let rootLayer = CALayer()
            rootLayer.frame = CGRect(origin: .zero, size: scr.frame.size)
            rootLayer.isGeometryFlipped = true
            rootLayer.masksToBounds = true
            rootLayer.backgroundColor = NSColor.clear.cgColor
            rootLayer.contentsScale = backingScale
            // Layer-hosting NSView: assign view.layer BEFORE setting wantsLayer = true
            view.layer = rootLayer
            view.wantsLayer = true

            win.contentView = view
            win.orderFrontRegardless()

            overlays.append(
                DisplayOverlay(
                    displayId: displayId,
                    window: win,
                    view: view,
                    rootLayer: rootLayer,
                    cgBounds: cgBounds,
                    backingScale: backingScale,
                    maxFps: maxFps
                )
            )
        }

        lock.lock()
        cachedDisplayBounds = newBounds
        lock.unlock()

        if timerRunning {
            attachDisplayLinkOnMain()
        }
        renderCurrentStateOnMain()
    }

    private func invalidateDisplayLinkOnMain() {
        displayLink?.invalidate()
        displayLink = nil
        fallbackTimer?.cancel()
        fallbackTimer = nil
    }

    private func attachDisplayLinkOnMain() {
        invalidateDisplayLinkOnMain()
        if let bestOverlay = overlays.max(by: { $0.maxFps < $1.maxFps }) ?? overlays.first {
            let link = bestOverlay.view.displayLink(
                target: displayLinkProxy,
                selector: #selector(DisplayLinkProxy.onFrame(_:))
            )
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            displayLink = link
        } else {
            let t = DispatchSource.makeTimerSource(queue: .main)
            t.schedule(deadline: .now(), repeating: .microseconds(8333), leeway: .microseconds(500))
            t.setEventHandler { [weak self] in
                let now = CACurrentMediaTime()
                self?.tick(sampleTime: now, wallNow: now)
            }
            fallbackTimer = t
            t.resume()
        }
    }

    private func ensureTimerRunning() {
        lock.lock()
        stopIdleTakeoverTimer()
        lock.unlock()

        let start = { [weak self] in
            guard let self = self, !self.timerRunning else { return }
            self.coordinator.takeover.seedSampleBaselineIfNeeded()
            let now = CACurrentMediaTime()
            self.lastTickWallAt = now
            self.lastTakeoverSampleAt = now
            self.timerRunning = true
            self.attachDisplayLinkOnMain()
        }
        if Thread.isMainThread {
            start()
        } else {
            DispatchQueue.main.async(execute: start)
        }
    }

    private func stopTimerIfIdle() {
        guard timerRunning else { return }
        invalidateDisplayLinkOnMain()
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
        coordinator.takeover.seedSampleBaselineIfNeeded()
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
        let created = SessionCursorState(
            sessionId: sessionId,
            skin: skin,
            initialPosition: startPt,
            now: now,
            hasExplicitPosition: false
        )
        sessions[sessionId] = created
        return created
    }

    public func setSkin(sessionId: String, skin: CursorSkin) -> CursorSnapshotDTO {
        lock.lock()
        let st = getOrCreateSession(sessionId)
        st.skin = skin.clamped()
        st.activeLabel = st.skin.label
        if !st.visible && st.opacity <= 0.01 {
            st.opacity = 0.15
        }
        st.visible = true
        st.lastActivityAt = CACurrentMediaTime()
        let dto = snapshotDTO(st)
        lock.unlock()

        ensureTimerRunning()
        DispatchQueue.main.async { [weak self] in self?.renderCurrentStateOnMain() }
        return dto
    }

    public func showCursor(sessionId: String, point: CGPoint?, label: String?, pinned: Bool?) -> CursorSnapshotDTO {
        lock.lock()
        let st = getOrCreateSession(sessionId)
        if let pt = point {
            st.position = pt
            st.hasExplicitPosition = true
        }
        if let lbl = label { st.activeLabel = lbl }
        if let pin = pinned { st.pinned = pin }
        if !st.visible && st.opacity <= 0.01 {
            st.opacity = 0.15
        }
        st.visible = true
        st.lastActivityAt = CACurrentMediaTime()
        let dto = snapshotDTO(st)
        lock.unlock()

        ensureTimerRunning()
        DispatchQueue.main.async { [weak self] in self?.renderCurrentStateOnMain() }
        return dto
    }

    public func hideCursor(sessionId: String?) {
        var completions: [() -> Void] = []
        lock.lock()
        if let sid = sessionId {
            if let st = sessions[sid] {
                st.visible = false
                st.pinned = false
                st.opacity = 0.0
                st.path = []
                st.pathIndex = 0
                st.velocity = .zero
                st.trail = []
                st.ripples = []
                if let done = st.moveCompletion {
                    st.moveCompletion = nil
                    completions.append(done)
                }
            }
            highlights.removeAll { $0.sessionId == sid }
        } else {
            for st in sessions.values {
                st.visible = false
                st.pinned = false
                st.opacity = 0.0
                st.path = []
                st.pathIndex = 0
                st.velocity = .zero
                st.trail = []
                st.ripples = []
                if let done = st.moveCompletion {
                    st.moveCompletion = nil
                    completions.append(done)
                }
            }
            highlights.removeAll()
        }
        lock.unlock()

        for cb in completions {
            DispatchQueue.global(qos: .userInteractive).async { cb() }
        }
        DispatchQueue.main.async { [weak self] in self?.renderCurrentStateOnMain() }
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

    private func smartEntryPointLocked(near target: CGPoint) -> CGPoint {
        let candidates: [CGPoint] = [
            CGPoint(x: target.x - 140, y: target.y + 115),
            CGPoint(x: target.x + 140, y: target.y + 115),
            CGPoint(x: target.x - 140, y: target.y - 115),
            CGPoint(x: target.x + 140, y: target.y - 115)
        ]
        if let display = cachedDisplayBounds.first(where: { $0.contains(target) }) {
            let safe = display.insetBy(dx: 36, dy: 36)
            if let fit = candidates.first(where: { safe.contains($0) }) {
                return fit
            }
            return CGPoint(
                x: max(safe.minX, min(safe.maxX, candidates[0].x)),
                y: max(safe.minY, min(safe.maxY, candidates[0].y))
            )
        }
        return candidates[0]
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
        var superseded: (() -> Void)?
        var immediate: (() -> Void)?

        lock.lock()
        let st = getOrCreateSession(sessionId)
        superseded = st.moveCompletion
        st.moveCompletion = nil

        if !st.hasExplicitPosition {
            let dist = hypot(Double(target.x - st.position.x), Double(target.y - st.position.y))
            if dist > 550.0 {
                st.position = smartEntryPointLocked(near: target)
                st.opacity = 0.0
                st.trail.removeAll()
                st.velocity = .zero
            }
            st.hasExplicitPosition = true
        }

        let activePreset = presetOverride ?? st.skin.preset
        let path = MotionPhysics.generatePath(
            from: st.position,
            to: target,
            preset: activePreset,
            targetWidth: targetWidth,
            fps: 120.0,
            initialVelocity: st.velocity
        )

        if !st.visible && st.opacity <= 0.01 {
            st.opacity = 0.15
        }
        st.visible = true
        st.lastActivityAt = now
        if let lbl = label, !lbl.isEmpty {
            st.activeLabel = lbl
        } else {
            st.activeLabel = st.skin.label
        }

        if path.count <= 1 || activePreset == .instant {
            st.position = target
            st.path = []
            st.pathIndex = 0
            st.velocity = .zero
            if st.skin.trailLength > 0 {
                st.trail.append(TrailSample(point: target, timestamp: now))
            } else {
                st.trail.removeAll()
            }
            immediate = completion
        } else {
            st.moveStartAt = now
            st.path = path
            st.pathIndex = 0
            st.moveCompletion = completion
        }
        lock.unlock()

        if let prev = superseded {
            DispatchQueue.global(qos: .userInteractive).async { prev() }
        }
        ensureTimerRunning()
        if let done = immediate {
            DispatchQueue.global(qos: .userInteractive).async { done() }
        }
    }

    public func triggerClickEffect(sessionId: String, at point: CGPoint? = nil) {
        let now = CACurrentMediaTime()
        lock.lock()
        let st = getOrCreateSession(sessionId)
        if let pt = point {
            st.position = pt
            st.hasExplicitPosition = true
        }
        if !st.visible && st.opacity <= 0.01 {
            st.opacity = 0.15
        }
        st.visible = true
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

    private func recordFrameDeltaLocked(wallNow: Double) -> Double {
        if lastTickWallAt <= 0.0 {
            lastTickWallAt = wallNow
            return 1.0 / 120.0
        }
        let rawDt = wallNow - lastTickWallAt
        lastTickWallAt = wallNow
        let clampedDt = max(0.001, min(0.05, rawDt))
        let deltaMs = rawDt * 1000.0
        if deltaMs > 0.5 && deltaMs < 250.0 {
            if frameDeltasMs.count < maxFrameDeltaSamples {
                frameDeltasMs.append(deltaMs)
            } else {
                frameDeltasMs[frameDeltaWriteIdx] = deltaMs
                frameDeltaWriteIdx = (frameDeltaWriteIdx + 1) % maxFrameDeltaSamples
            }
        }
        return clampedDt
    }

    fileprivate func tick(sampleTime: Double, wallNow: Double) {
        if wallNow - lastTakeoverSampleAt >= takeoverPollIntervalSec {
            lastTakeoverSampleAt = wallNow
            coordinator.takeover.samplePhysicalMouse()
        }

        var anyActive = false
        var completions: [() -> Void] = []
        var renderModels: [RenderCursorFrame] = []
        var activeHighlights: [TargetHighlight] = []

        lock.lock()
        let dt = recordFrameDeltaLocked(wallNow: wallNow)

        highlights.removeAll { wallNow - $0.startedAt >= $0.duration }
        if !highlights.isEmpty {
            anyActive = true
            activeHighlights = highlights
        }

        for st in sessions.values {
            if !st.visible && st.opacity <= 0.01 && st.ripples.isEmpty && st.trail.isEmpty {
                continue
            }

            if !st.path.isEmpty {
                anyActive = true
                let elapsed = max(0.0, sampleTime - st.moveStartAt)
                let sampled = MotionPhysics.samplePath(st.path, at: elapsed, hintIndex: &st.pathIndex)
                st.position = sampled.point
                st.velocity = sampled.velocity
                st.lastActivityAt = wallNow

                if st.skin.trailLength > 0 {
                    let shouldAppend: Bool
                    if let last = st.trail.last {
                        shouldAppend = hypot(st.position.x - last.point.x, st.position.y - last.point.y) >= 1.5
                    } else {
                        shouldAppend = true
                    }
                    if shouldAppend {
                        st.trail.append(TrailSample(point: st.position, timestamp: sampleTime))
                    }
                } else {
                    st.trail.removeAll()
                }

                if sampled.finished {
                    st.path.removeAll()
                    st.pathIndex = 0
                    st.velocity = .zero
                    if let done = st.moveCompletion {
                        st.moveCompletion = nil
                        completions.append(done)
                    }
                }
            }

            let trailLifeSec = max(0.06, Double(st.skin.trailLength) * 0.014)
            if st.skin.trailLength <= 0 {
                st.trail.removeAll()
            } else {
                st.trail.removeAll { sampleTime - $0.timestamp > trailLifeSec }
            }
            if !st.trail.isEmpty {
                anyActive = true
            }

            if wallNow < st.clickDownUntil {
                anyActive = true
            } else if abs(st.scale - 1.0) > 0.005 {
                st.scale += (1.0 - st.scale) * CGFloat(1.0 - exp(-dt * 22.0))
                anyActive = true
            } else {
                st.scale = 1.0
            }

            st.ripples.removeAll { wallNow - $0.startedAt >= $0.duration }
            if !st.ripples.isEmpty {
                anyActive = true
            }

            if st.visible && !st.pinned && st.path.isEmpty {
                let idle = wallNow - st.lastActivityAt
                if idle > fadeIdleSec {
                    let fadeFrac = CGFloat(min(1.0, (idle - fadeIdleSec) / 0.8))
                    st.opacity = max(0.0, 1.0 - fadeFrac)
                    anyActive = true
                    if st.opacity <= 0.01 {
                        st.visible = false
                        st.opacity = 0.0
                        st.trail.removeAll()
                    }
                } else {
                    if st.opacity < 0.999 {
                        st.opacity = min(1.0, st.opacity + CGFloat(dt / fadeInSec))
                    } else {
                        st.opacity = 1.0
                    }
                    anyActive = true
                }
            } else if st.visible {
                if st.opacity < 0.999 {
                    st.opacity = min(1.0, st.opacity + CGFloat(dt / fadeInSec))
                } else {
                    st.opacity = 1.0
                }
                anyActive = true
            }

            if st.opacity > 0.01 || !st.ripples.isEmpty || !st.trail.isEmpty {
                renderModels.append(
                    RenderCursorFrame(
                        sessionId: st.sessionId,
                        position: st.position,
                        opacity: st.opacity,
                        scale: st.scale,
                        skin: st.skin,
                        trail: st.trail,
                        ripples: st.ripples,
                        activeLabel: st.activeLabel
                    )
                )
            }
        }
        evictIdleSessionsLocked(now: wallNow)
        let aliveSessionIds = Set(sessions.keys)
        lock.unlock()

        renderLayersOnMain(
            models: renderModels,
            highlights: activeHighlights,
            aliveSessionIds: aliveSessionIds,
            now: wallNow
        )

        for cb in completions {
            DispatchQueue.global(qos: .userInteractive).async { cb() }
        }

        if !anyActive {
            stopTimerIfIdle()
        }
    }

    private func renderCurrentStateOnMain() {
        let now = CACurrentMediaTime()
        lock.lock()
        let models: [RenderCursorFrame] = sessions.values.compactMap { st in
            guard st.opacity > 0.01 || !st.ripples.isEmpty || !st.trail.isEmpty else { return nil }
            return RenderCursorFrame(
                sessionId: st.sessionId,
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
        let aliveSessionIds = Set(sessions.keys)
        lock.unlock()

        renderLayersOnMain(
            models: models,
            highlights: activeHighlights,
            aliveSessionIds: aliveSessionIds,
            now: now
        )
    }

    private func cursorIntersects(_ model: RenderCursorFrame, paddedBounds: CGRect) -> Bool {
        if paddedBounds.contains(model.position) {
            return true
        }
        if model.trail.contains(where: { paddedBounds.contains($0.point) }) {
            return true
        }
        if model.ripples.contains(where: { paddedBounds.contains($0.origin) }) {
            return true
        }
        return false
    }

    private static func buildSmoothBandPaths(
        samples: [TrailSample],
        head: CGPoint,
        displayOrigin: CGPoint,
        bandCount: Int
    ) -> [CGMutablePath?] {
        var result = [CGMutablePath?](repeating: nil, count: bandCount)
        var rawPoints = samples.map(\.point)
        if let last = rawPoints.last {
            if hypot(head.x - last.x, head.y - last.y) >= 0.25 {
                rawPoints.append(head)
            }
        }
        guard rawPoints.count >= 2 else { return result }

        // Split on teleport/cross-monitor jumps (>260px) so streaks never span empty space.
        var runs: [[CGPoint]] = []
        var current: [CGPoint] = [rawPoints[0]]
        for i in 1..<rawPoints.count {
            let prev = rawPoints[i - 1]
            let curr = rawPoints[i]
            if hypot(curr.x - prev.x, curr.y - prev.y) > 260.0 {
                if current.count >= 2 { runs.append(current) }
                current = [curr]
            } else {
                current.append(curr)
            }
        }
        if current.count >= 2 { runs.append(current) }

        var totalSegs = 0
        for run in runs { totalSegs += max(0, run.count - 1) }
        guard totalSegs > 0 else { return result }

        var segIndex = 0
        let ox = displayOrigin.x
        let oy = displayOrigin.y

        for run in runs {
            for i in 1..<run.count {
                let p0 = run[i - 1]
                let p1 = run[i]
                let bandIdx = min(bandCount - 1, (segIndex * bandCount) / totalSegs)
                let path = result[bandIdx] ?? CGMutablePath()
                if result[bandIdx] == nil { result[bandIdx] = path }

                let local0 = CGPoint(x: p0.x - ox, y: p0.y - oy)
                let local1 = CGPoint(x: p1.x - ox, y: p1.y - oy)

                if run.count == 2 {
                    path.move(to: local0)
                    path.addLine(to: local1)
                } else if i == 1 {
                    let midNext = CGPoint(x: (p0.x + p1.x) * 0.5 - ox, y: (p0.y + p1.y) * 0.5 - oy)
                    path.move(to: local0)
                    path.addLine(to: midNext)
                } else if i == run.count - 1 {
                    let prev = run[i - 2]
                    let midPrev = CGPoint(x: (prev.x + p0.x) * 0.5 - ox, y: (prev.y + p0.y) * 0.5 - oy)
                    path.move(to: midPrev)
                    path.addQuadCurve(to: local1, control: local0)
                } else {
                    let prev = run[i - 2]
                    let midPrev = CGPoint(x: (prev.x + p0.x) * 0.5 - ox, y: (prev.y + p0.y) * 0.5 - oy)
                    let midNext = CGPoint(x: (p0.x + p1.x) * 0.5 - ox, y: (p0.y + p1.y) * 0.5 - oy)
                    path.move(to: midPrev)
                    path.addQuadCurve(to: midNext, control: local0)
                }
                segIndex += 1
            }
        }
        return result
    }

    private func renderLayersOnMain(
        models: [RenderCursorFrame],
        highlights: [TargetHighlight],
        aliveSessionIds: Set<String>,
        now: Double
    ) {
        guard !overlays.isEmpty else { return }

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }

        for ov in overlays {
            let padded = ov.cgBounds.insetBy(dx: -260, dy: -260)
            let ox = ov.cgBounds.origin.x
            let oy = ov.cgBounds.origin.y

            // 1. Prune evicted sessions' layer nodes
            let deadIds = ov.sessionNodes.keys.filter { !aliveSessionIds.contains($0) }
            for sid in deadIds {
                ov.sessionNodes[sid]?.removeFromSuperlayer()
                ov.sessionNodes.removeValue(forKey: sid)
            }

            // 2. Highlights
            var hlIdx = 0
            for hl in highlights where padded.intersects(hl.rect) {
                let progress = max(0.0, min(1.0, (now - hl.startedAt) / hl.duration))
                let alpha = CGFloat(1.0 - progress)
                if alpha <= 0.01 { continue }
                let color = colorFromHex(hl.colorHex, alpha: 1.0)
                let layer = ov.ensureHighlightLayer(at: hlIdx)
                layer.frame = CGRect(
                    x: hl.rect.origin.x - ox,
                    y: hl.rect.origin.y - oy,
                    width: hl.rect.width,
                    height: hl.rect.height
                )
                layer.backgroundColor = color.withAlphaComponent(0.08 * alpha).cgColor
                layer.borderColor = color.withAlphaComponent(0.92 * alpha).cgColor
                layer.isHidden = false
                hlIdx += 1
            }
            for i in hlIdx..<ov.highlightLayers.count {
                ov.highlightLayers[i].isHidden = true
            }

            // 3. Per-session trails, sprites, and pooled click ripples
            var seenSessions = Set<String>()
            var rippleIdx = 0

            for m in models where cursorIntersects(m, paddedBounds: padded) {
                seenSessions.insert(m.sessionId)
                let node = ov.node(for: m.sessionId)
                let scaleFactor = CGFloat(m.skin.size / 26.0)
                let primaryColor = colorFromHex(m.skin.primaryColor, alpha: 1.0)

                // Progressive GPU CAShapeLayer trail bands
                if m.skin.trailLength > 0 && m.opacity > 0.01 && !m.trail.isEmpty {
                    let bandPaths = Self.buildSmoothBandPaths(
                        samples: m.trail,
                        head: m.position,
                        displayOrigin: ov.cgBounds.origin,
                        bandCount: SessionOverlayLayers.trailBandCount
                    )
                    for b in 0..<SessionOverlayLayers.trailBandCount {
                        let band = node.trailBands[b]
                        if let path = bandPaths[b] {
                            let frac = CGFloat(b + 1) / CGFloat(SessionOverlayLayers.trailBandCount)
                            band.path = path
                            band.lineWidth = max(1.2, (1.4 + frac * 4.4) * scaleFactor)
                            band.strokeColor = primaryColor.withAlphaComponent(frac * frac * 0.42 * m.opacity).cgColor
                            band.isHidden = false
                        } else {
                            band.isHidden = true
                        }
                    }
                } else {
                    for band in node.trailBands {
                        band.isHidden = true
                    }
                }

                // Cached Retina cursor sprite layer (only re-rasterizes when skin/label/scale changes)
                if m.opacity > 0.01 {
                    let spriteKey = CursorSpriteCacheKey(
                        skin: m.skin,
                        activeLabel: m.activeLabel,
                        backingScale: ov.backingScale
                    )
                    if node.lastSpriteKey != spriteKey || node.spriteLayer.contents == nil {
                        if let sprite = CursorRenderer.renderCursorSprite(
                            skin: m.skin,
                            activeLabel: m.activeLabel,
                            backingScale: ov.backingScale
                        ) {
                            node.spriteLayer.contents = sprite.image
                            node.spriteLayer.contentsScale = sprite.backingScale
                            node.spriteLayer.bounds = CGRect(origin: .zero, size: sprite.sizePt)
                            node.spriteLayer.anchorPoint = CGPoint(
                                x: sprite.hotspotPt.x / sprite.sizePt.width,
                                y: sprite.hotspotPt.y / sprite.sizePt.height
                            )
                            node.lastSpriteKey = spriteKey
                        }
                    }
                    node.spriteLayer.position = CGPoint(x: m.position.x - ox, y: m.position.y - oy)
                    node.spriteLayer.transform = CATransform3DMakeScale(m.scale, m.scale, 1.0)
                    node.spriteLayer.opacity = Float(m.opacity)
                    node.spriteLayer.isHidden = false
                } else {
                    node.spriteLayer.isHidden = true
                }

                // Pooled click ripples
                let rippleColor = colorFromHex(m.skin.rippleColor, alpha: 1.0)
                for ripple in m.ripples where padded.contains(ripple.origin) {
                    let progress = CGFloat(max(0.0, min(1.0, (now - ripple.startedAt) / ripple.duration)))
                    if progress >= 1.0 { continue }
                    let eased = 1.0 - pow(1.0 - progress, 3.0)
                    let radius = (8.0 + eased * 28.0) * scaleFactor
                    let alpha = (1.0 - progress) * 0.85 * max(0.25, m.opacity)
                    let rect = CGRect(
                        x: ripple.origin.x - ox - radius,
                        y: ripple.origin.y - oy - radius,
                        width: radius * 2,
                        height: radius * 2
                    )
                    let layer = ov.ensureRippleLayer(at: rippleIdx)
                    layer.path = CGPath(ellipseIn: rect, transform: nil)
                    layer.fillColor = rippleColor.withAlphaComponent(alpha * 0.2).cgColor
                    layer.strokeColor = rippleColor.withAlphaComponent(alpha).cgColor
                    layer.isHidden = false
                    rippleIdx += 1
                }
            }

            for (sid, node) in ov.sessionNodes where !seenSessions.contains(sid) {
                node.hideAll()
            }
            for i in rippleIdx..<ov.rippleLayers.count {
                ov.rippleLayers[i].isHidden = true
            }
        }
    }
}
