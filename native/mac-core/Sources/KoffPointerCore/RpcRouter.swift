import Darwin
import Foundation
import QuartzCore

public let KOFF_POINTER_DAEMON_VERSION = "0.5.3"
public let KOFF_POINTER_NON_INTRUSIVE_POLICY_VERSION = 2

private let cachedDaemonBinaryMeta: (path: String, fingerprint: String) = {
    let rawUrl = Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments.first ?? "")
    let resolved = rawUrl.resolvingSymlinksInPath().path
    guard !resolved.isEmpty,
          let attrs = try? FileManager.default.attributesOfItem(atPath: resolved),
          let size = attrs[.size] as? NSNumber,
          let modDate = attrs[.modificationDate] as? Date else {
        return (resolved, "unknown")
    }
    return (resolved, "\(size.int64Value):\(Int64(modDate.timeIntervalSince1970))")
}()

public func currentDaemonBinaryMetadata() -> (path: String, fingerprint: String) {
    cachedDaemonBinaryMeta
}

/// Injected runtime dependencies for RPC handlers and batch actions.
public struct DaemonContext {
    public let socketPath: String
    public let compositor: OverlayCompositor
    public let axBridge: AXBridge
    public let coordinator: SessionCoordinator
    public let safetyGuard: SafetyGuard
    public let refStore: RefStore
    public let ocrBridge: VisionOcrBridge
    public let rssProvider: () -> Double
    public let onShutdown: (() -> Void)?

    public init(
        socketPath: String,
        compositor: OverlayCompositor,
        axBridge: AXBridge,
        coordinator: SessionCoordinator,
        safetyGuard: SafetyGuard,
        refStore: RefStore,
        ocrBridge: VisionOcrBridge,
        rssProvider: @escaping () -> Double,
        onShutdown: (() -> Void)? = nil
    ) {
        self.socketPath = socketPath
        self.compositor = compositor
        self.axBridge = axBridge
        self.coordinator = coordinator
        self.safetyGuard = safetyGuard
        self.refStore = refStore
        self.ocrBridge = ocrBridge
        self.rssProvider = rssProvider
        self.onShutdown = onShutdown
    }
}

public func currentProcessRssMb() -> Double {
    var info = mach_task_basic_info()
    var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size) / 4
    let kr = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
        }
    }
    if kr == KERN_SUCCESS {
        return round((Double(info.resident_size) / 1048576.0) * 10.0) / 10.0
    }
    return 0.0
}

enum DemoTourRunner {
    static func run(sessionId: String, multi: Bool, compositor: OverlayCompositor) -> [String: Any] {
        let screen = compositor.primaryScreenSize()
        let cx = Double(screen.width) * 0.5
        let cy = Double(screen.height) * 0.48
        let rx = min(280.0, Double(screen.width) * 0.22)
        let ry = min(155.0, Double(screen.height) * 0.19)

        let stopsA: [(CGPoint, String)] = [
            (CGPoint(x: cx - rx, y: cy - ry * 0.5), "\(sessionId) · 준비"),
            (CGPoint(x: cx, y: cy - ry), "\(sessionId) · 검색 이동"),
            (CGPoint(x: cx + rx, y: cy - ry * 0.4), "\(sessionId) · 클릭"),
            (CGPoint(x: cx + rx * 0.4, y: cy + ry), "\(sessionId) · 확인"),
            (CGPoint(x: cx - rx * 0.6, y: cy + ry * 0.6), "\(sessionId) · 완료")
        ]

        _ = compositor.showCursor(
            sessionId: sessionId,
            point: CGPoint(x: cx - rx * 0.8, y: cy + ry * 0.2),
            label: "\(sessionId) · 대기",
            pinned: false
        )

        let group = DispatchGroup()
        dispatchStops(sessionId: sessionId, stops: stopsA, compositor: compositor, group: group)

        if multi {
            let secondId = sessionId == "coder" ? "researcher" : "coder"
            _ = compositor.setSkin(sessionId: secondId, skin: .secondary)
            _ = compositor.showCursor(
                sessionId: secondId,
                point: CGPoint(x: cx + rx * 0.8, y: cy - ry * 0.2),
                label: "\(secondId) · 대기",
                pinned: false
            )
            let stopsB: [(CGPoint, String)] = [
                (CGPoint(x: cx + rx, y: cy + ry * 0.5), "\(secondId) · 스캔"),
                (CGPoint(x: cx, y: cy + ry), "\(secondId) · 분석"),
                (CGPoint(x: cx - rx, y: cy + ry * 0.3), "\(secondId) · 클릭"),
                (CGPoint(x: cx - rx * 0.2, y: cy - ry * 0.8), "\(secondId) · 요약"),
                (CGPoint(x: cx + rx * 0.65, y: cy - ry * 0.5), "\(secondId) · 완료")
            ]
            dispatchStops(sessionId: secondId, stops: stopsB, compositor: compositor, group: group)
        }

        _ = group.wait(timeout: .now() + 10.0)
        return [
            "completed": true,
            "multi": multi,
            "sessions": compositor.listCursors().map { jsonDict($0) }
        ]
    }

    private static func dispatchStops(
        sessionId: String,
        stops: [(CGPoint, String)],
        compositor: OverlayCompositor,
        group: DispatchGroup
    ) {
        group.enter()
        DispatchQueue.global(qos: .userInteractive).async {
            for (idx, (pt, label)) in stops.enumerated() {
                let sem = DispatchSemaphore(value: 0)
                compositor.animateMove(sessionId: sessionId, to: pt, targetWidth: 48, label: label) {
                    sem.signal()
                }
                _ = sem.wait(timeout: .now() + 2.0)
                if idx == 2 || idx == 4 {
                    compositor.triggerClickEffect(sessionId: sessionId, at: pt)
                    usleep(240_000)
                } else {
                    usleep(130_000)
                }
            }
            group.leave()
        }
    }
}

private func animateAndWait(
    compositor: OverlayCompositor,
    sessionId: String,
    target: CGPoint,
    targetWidth: Double,
    preset: MotionPreset?,
    label: String?
) {
    let sem = DispatchSemaphore(value: 0)
    compositor.animateMove(
        sessionId: sessionId,
        to: target,
        targetWidth: targetWidth,
        presetOverride: preset,
        label: label
    ) { sem.signal() }
    _ = sem.wait(timeout: .now() + 2.5)
}

private func resolveRefFailureDetail(
    refStore: RefStore,
    ref: String?,
    sessionId: String,
    appName: String?,
    windowId: String?
) -> String {
    if let r = ref, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return refStore.diagnoseMiss(for: r, sessionId: sessionId, appName: appName, windowId: windowId)
    }
    return "missing coords/ref"
}

private func resolveTarget(
    axBridge: AXBridge,
    sessionId: String,
    appName: String?,
    windowId: String? = nil,
    x: Double?,
    y: Double?,
    ref: String?,
    defaultWidth: Double = 44.0
) -> (point: CGPoint, width: Double, bounds: BoundsDTO?)? {
    if let ref = ref, let b = axBridge.boundsForRef(ref, sessionId: sessionId, appName: appName, windowId: windowId) {
        return (CGPoint(x: b.x + b.width / 2.0, y: b.y + b.height / 2.0), b.width, b)
    }
    guard let cx = x, let cy = y else { return nil }
    return (CGPoint(x: cx, y: cy), defaultWidth, nil)
}

private func preflightActionAllowed(
    ctx: DaemonContext,
    sessionId: String,
    appName: String?,
    windowId: String? = nil,
    ref: String? = nil,
    point: CGPoint? = nil,
    mode: String? = nil,
    action: String,
    requireTargetAppWhenNoRef: Bool = false
) -> SafetyCheckResult {
    if ctx.coordinator.takeover.state().paused {
        return .denied("paused-by-human")
    }
    if mode == "physical" {
        return .denied("blocked-physical-mode-disabled")
    }
    if let appName = appName {
        let s = ctx.safetyGuard.checkAppQueryAllowed(appName, action: action)
        if !s.allowed { return s }
    }
    if let trimmed = appName?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
        guard let pid = ctx.axBridge.resolvedAppPid(appName: trimmed) else {
            return .denied("app-not-running")
        }
        let pidCheck = ctx.safetyGuard.checkPidAllowed(pid, action: action)
        if !pidCheck.allowed { return pidCheck }
    } else if requireTargetAppWhenNoRef && ref == nil {
        return .denied("non-intrusive-unsupported:missing-target-app")
    }
    if let ref = ref, case .ax(let el) = ctx.refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
        let s = ctx.safetyGuard.checkElementAllowed(el, action: action)
        if !s.allowed { return s }
    }
    if let point = point {
        return ctx.axBridge.checkPointAllowed(x: Double(point.x), y: Double(point.y), action: action)
    }
    return .ok
}

private func isSafetyOrHumanHalt(_ detail: String) -> Bool {
    detail == "paused-by-human" ||
    detail == "yielded-to-human" ||
    detail == "blocked-secure-field" ||
    detail == "blocked-secure-event-input" ||
    detail == "blocked-physical-mode-disabled" ||
    detail == "blocked-foreground-activation" ||
    detail == "blocked-target-warped-cursor" ||
    detail == "blocked-target-stole-focus" ||
    detail == "focus-locked-by-other-session" ||
    detail.hasPrefix("blocked-by-safety-guard") ||
    detail.hasPrefix("non-intrusive-unsupported")
}

private func snapshotPayload(appName: String, sessionId: String, snap: SnapshotOutcome) -> [String: Any] {
    var payload: [String: Any] = [
        "appName": appName,
        "sessionId": sessionId,
        "count": snap.elements.count,
        "elements": snap.elements.map { jsonDict($0) },
        "ocrFallbackUsed": snap.ocrFallbackUsed,
        "ocrCount": snap.ocrCount
    ]
    if let pid = snap.appPid { payload["appPid"] = Int(pid) }
    if let wid = snap.windowId { payload["windowId"] = wid }
    if let wb = snap.windowBounds { payload["windowBounds"] = jsonDict(wb) }
    if let oerr = snap.ocrError { payload["ocrError"] = oerr }
    if let err = snap.error { payload["error"] = err }
    return payload
}

/// Command Registry for atomic multi-step batch actions.
final class BatchActionRegistry {
    typealias StepOutcome = (ok: Bool, detail: String, extra: [String: Any]?)
    typealias ActionHandler = (BatchActionDTO, String, String?, String?, DaemonContext, @escaping () -> Bool) -> StepOutcome

    private var handlers: [String: ActionHandler] = [:]

    func register(_ action: String, handler: @escaping ActionHandler) {
        handlers[action.lowercased()] = handler
    }

    static func makeDefault() -> BatchActionRegistry {
        let registry = BatchActionRegistry()

        registry.register("move") { step, sid, _, _, ctx, _ in
            guard let x = step.x, let y = step.y else { return (false, "missing x/y", nil) }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: CGPoint(x: x, y: y),
                targetWidth: 44.0,
                preset: step.preset,
                label: step.label
            )
            return (true, "moved (\(Int(x)),\(Int(y)))", nil)
        }

        registry.register("hover") { step, sid, batchApp, batchWindowId, ctx, _ in
            let app = step.appName ?? batchApp
            guard let resolved = resolveTarget(
                axBridge: ctx.axBridge,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: step.x,
                y: step.y,
                ref: step.ref
            ) else {
                return (false, resolveRefFailureDetail(refStore: ctx.refStore, ref: step.ref, sessionId: sid, appName: app, windowId: batchWindowId), nil)
            }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: resolved.point,
                targetWidth: resolved.width,
                preset: step.preset,
                label: step.label ?? step.ref ?? "hover"
            )
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            return (true, "hovered (\(Int(resolved.point.x)),\(Int(resolved.point.y)))", nil)
        }

        registry.register("click") { step, sid, batchApp, batchWindowId, ctx, _ in
            let app = step.appName ?? batchApp
            if ctx.coordinator.takeover.state().paused {
                return (false, "paused-by-human", nil)
            }
            if step.mode == "physical" {
                return (false, "blocked-physical-mode-disabled", nil)
            }
            guard let resolved = resolveTarget(
                axBridge: ctx.axBridge,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: step.x,
                y: step.y,
                ref: step.ref
            ) else {
                return (false, resolveRefFailureDetail(refStore: ctx.refStore, ref: step.ref, sessionId: sid, appName: app, windowId: batchWindowId), nil)
            }
            let guardRes = preflightActionAllowed(
                ctx: ctx,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                ref: step.ref,
                point: resolved.point,
                mode: step.mode,
                action: "click",
                requireTargetAppWhenNoRef: true
            )
            if !guardRes.allowed {
                return (false, guardRes.reason ?? "blocked-by-safety-guard", nil)
            }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: resolved.point,
                targetWidth: resolved.width,
                preset: step.preset,
                label: step.label ?? step.ref ?? "클릭"
            )
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            ctx.compositor.triggerClickEffect(sessionId: sid, at: resolved.point)
            let clickRes = ctx.axBridge.performClick(
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: Double(resolved.point.x),
                y: Double(resolved.point.y),
                ref: step.ref,
                mode: step.mode
            )
            return (clickRes.clicked, clickRes.method, nil)
        }

        registry.register("double_click") { step, sid, batchApp, batchWindowId, ctx, _ in
            let app = step.appName ?? batchApp
            if ctx.coordinator.takeover.state().paused {
                return (false, "paused-by-human", nil)
            }
            if step.mode == "physical" {
                return (false, "blocked-physical-mode-disabled", nil)
            }
            guard let resolved = resolveTarget(
                axBridge: ctx.axBridge,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: step.x,
                y: step.y,
                ref: step.ref
            ) else {
                return (false, resolveRefFailureDetail(refStore: ctx.refStore, ref: step.ref, sessionId: sid, appName: app, windowId: batchWindowId), nil)
            }
            let guardRes = preflightActionAllowed(
                ctx: ctx,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                ref: step.ref,
                point: resolved.point,
                mode: step.mode,
                action: "double_click",
                requireTargetAppWhenNoRef: true
            )
            if !guardRes.allowed {
                return (false, guardRes.reason ?? "blocked-by-safety-guard", nil)
            }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: resolved.point,
                targetWidth: resolved.width,
                preset: step.preset,
                label: step.label ?? step.ref ?? "더블 클릭"
            )
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            ctx.compositor.triggerClickEffect(sessionId: sid, at: resolved.point)
            let res = ctx.axBridge.performDoubleClick(
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: Double(resolved.point.x),
                y: Double(resolved.point.y),
                ref: step.ref,
                mode: step.mode
            )
            return (res.clicked, res.method, nil)
        }

        registry.register("right_click") { step, sid, batchApp, batchWindowId, ctx, _ in
            let app = step.appName ?? batchApp
            if ctx.coordinator.takeover.state().paused {
                return (false, "paused-by-human", nil)
            }
            if step.mode == "physical" {
                return (false, "blocked-physical-mode-disabled", nil)
            }
            guard let resolved = resolveTarget(
                axBridge: ctx.axBridge,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: step.x,
                y: step.y,
                ref: step.ref
            ) else {
                return (false, resolveRefFailureDetail(refStore: ctx.refStore, ref: step.ref, sessionId: sid, appName: app, windowId: batchWindowId), nil)
            }
            let guardRes = preflightActionAllowed(
                ctx: ctx,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                ref: step.ref,
                point: resolved.point,
                mode: step.mode,
                action: "right_click",
                requireTargetAppWhenNoRef: true
            )
            if !guardRes.allowed {
                return (false, guardRes.reason ?? "blocked-by-safety-guard", nil)
            }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: resolved.point,
                targetWidth: resolved.width,
                preset: step.preset,
                label: step.label ?? step.ref ?? "우클릭"
            )
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            ctx.compositor.triggerClickEffect(sessionId: sid, at: resolved.point)
            let res = ctx.axBridge.performRightClick(
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: Double(resolved.point.x),
                y: Double(resolved.point.y),
                ref: step.ref,
                mode: step.mode
            )
            return (res.clicked, res.method, nil)
        }

        registry.register("scroll") { step, sid, batchApp, batchWindowId, ctx, _ in
            let app = step.appName ?? batchApp
            let dx = step.dx ?? 0.0
            let dy = step.dy ?? 0.0
            if dx == 0.0 && dy == 0.0 && (step.ref == nil || step.ref!.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
                return (false, "missing dx/dy", nil)
            }
            let resolved = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: app, windowId: batchWindowId, x: step.x, y: step.y, ref: step.ref)
            if let r = step.ref, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, resolved == nil {
                return (false, resolveRefFailureDetail(refStore: ctx.refStore, ref: r, sessionId: sid, appName: app, windowId: batchWindowId), nil)
            }
            let guardRes = preflightActionAllowed(
                ctx: ctx,
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                ref: step.ref,
                point: resolved?.point,
                mode: step.mode,
                action: "scroll",
                requireTargetAppWhenNoRef: true
            )
            if !guardRes.allowed {
                return (false, guardRes.reason ?? "blocked-by-safety-guard", nil)
            }
            var sx: Double? = step.x
            var sy: Double? = step.y
            if let resolved = resolved {
                sx = Double(resolved.point.x)
                sy = Double(resolved.point.y)
                animateAndWait(
                    compositor: ctx.compositor,
                    sessionId: sid,
                    target: resolved.point,
                    targetWidth: resolved.width,
                    preset: step.preset,
                    label: step.label ?? "스크롤"
                )
                ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            }
            let res = ctx.axBridge.performScroll(
                sessionId: sid,
                appName: app,
                windowId: batchWindowId,
                x: sx,
                y: sy,
                ref: step.ref,
                dx: dx,
                dy: dy,
                steps: step.steps ?? 6,
                mode: step.mode
            )
            return (res.ok, res.detail, nil)
        }

        registry.register("drag") { step, sid, batchApp, batchWindowId, ctx, _ in
            let app = step.appName ?? batchApp
            if ctx.coordinator.takeover.state().paused {
                return (false, "paused-by-human", nil)
            }
            if step.mode == "physical" {
                return (false, "blocked-physical-mode-disabled", nil)
            }
            guard let from = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: app, windowId: batchWindowId, x: step.fromX, y: step.fromY, ref: step.fromRef),
                  let to = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: app, windowId: batchWindowId, x: step.toX, y: step.toY, ref: step.toRef) else {
                return (false, "missing drag from/to", nil)
            }
            let g1 = preflightActionAllowed(ctx: ctx, sessionId: sid, appName: app, windowId: batchWindowId, ref: step.fromRef, point: from.point, mode: step.mode, action: "drag-start")
            if !g1.allowed { return (false, g1.reason ?? "blocked-by-safety-guard", nil) }
            let g2 = preflightActionAllowed(ctx: ctx, sessionId: sid, appName: app, windowId: batchWindowId, ref: step.toRef, point: to.point, mode: step.mode, action: "drag-end")
            if !g2.allowed { return (false, g2.reason ?? "blocked-by-safety-guard", nil) }

            animateAndWait(compositor: ctx.compositor, sessionId: sid, target: from.point, targetWidth: from.width, preset: step.preset, label: step.label ?? "드래그")
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: from.bounds)
            let res = ctx.axBridge.performDrag(sessionId: sid, appName: app, windowId: batchWindowId, fromPt: from.point, toPt: to.point, steps: step.steps ?? 18, mode: step.mode)
            if res.ok {
                animateAndWait(compositor: ctx.compositor, sessionId: sid, target: to.point, targetWidth: to.width, preset: .instant, label: step.label ?? "드롭")
                ctx.compositor.triggerHighlight(sessionId: sid, bounds: to.bounds)
            }
            return (res.ok, res.detail, nil)
        }

        registry.register("type") { step, sid, batchApp, batchWindowId, ctx, _ in
            guard let text = step.text else { return (false, "missing text", nil) }
            let res = ctx.axBridge.typeText(sessionId: sid, ref: step.ref, text: text, appName: step.appName ?? batchApp, windowId: batchWindowId)
            return (res.typed, res.typed ? "typed \(text.count) chars" : (res.reason ?? "type failed"), nil)
        }

        registry.register("key") { step, sid, batchApp, batchWindowId, ctx, _ in
            guard let key = step.key else { return (false, "missing key", nil) }
            let res = ctx.axBridge.pressKey(
                key: key,
                modifiers: step.modifiers ?? [],
                sessionId: sid,
                appName: step.appName ?? batchApp,
                windowId: batchWindowId
            )
            return (res.pressed, res.pressed ? "key \(key)" : (res.reason ?? "key failed"), nil)
        }

        registry.register("wait") { step, _, _, _, _, _ in
            let clampedMs = max(0.0, min(5000.0, step.ms ?? 100.0))
            usleep(useconds_t(clampedMs * 1000.0))
            return (true, "waited \(Int(clampedMs))ms", nil)
        }

        registry.register("wait_for") { step, sid, batchApp, batchWindowId, ctx, isCancelled in
            let outcome = ctx.axBridge.waitForCondition(
                sessionId: sid,
                appName: step.appName ?? batchApp,
                windowId: batchWindowId,
                query: step.query,
                role: step.role,
                state: step.state ?? "present",
                timeoutMs: step.timeoutMs ?? 5000.0,
                pollMs: step.pollMs ?? 150.0,
                maxDepth: step.maxDepth ?? 16,
                isCancelled: isCancelled
            )
            if outcome.satisfied {
                var extra: [String: Any] = [:]
                if let mref = outcome.matchedRef { extra["matchedRef"] = mref }
                if let mb = outcome.matchedBounds { extra["matchedBounds"] = jsonDict(mb) }
                return (true, "wait_for \(outcome.state) in \(Int(outcome.elapsedMs))ms (\(outcome.matchedCount))", extra.isEmpty ? nil : extra)
            }
            return (false, outcome.reason ?? "timeout", nil)
        }

        return registry
    }

    func executeBatch(req: RpcRequest, sessionId sid: String, context: DaemonContext, isCancelled: @escaping () -> Bool) -> RpcResponse {
        guard let actions = req.actions, !actions.isEmpty else {
            return .failure(id: req.id, "Missing or empty actions array")
        }
        if req.afterSnapshot != nil && (req.appName?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true) {
            return .failure(id: req.id, "afterSnapshot requires appName")
        }

        let stopOnError = req.stopOnError ?? true
        var acquiredForBatch = false

        let sumWaitMs = actions.reduce(0.0) { acc, s in
            acc + (s.action.lowercased() == "wait" ? max(0.0, min(5000.0, s.ms ?? 100.0)) : 0.0)
        }
        let sumWaitForMs = actions.reduce(0.0) { acc, s in
            acc + (s.action.lowercased() == "wait_for" ? max(100.0, min(15_000.0, s.timeoutMs ?? 5000.0)) : 0.0)
        }
        let afterBudgetSec = req.afterSnapshot.map { ($0.ocrFallback == true) ? 6.0 : 4.0 } ?? 0.0
        let dynamicTtl = max(15.0, Double(actions.count) * 4.0 + sumWaitMs / 1000.0 + sumWaitForMs / 1000.0 + afterBudgetSec + 5.0)

        if let appName = req.appName, !appName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let lockRes = context.coordinator.locks.acquire(
                appName: appName,
                windowId: req.windowId,
                sessionId: sid,
                ttlSec: dynamicTtl,
                waitMs: req.waitMs ?? 0.0
            )
            if !lockRes.acquired {
                return .failure(
                    id: req.id,
                    "Window locked by session '\(lockRes.holder)' for app '\(lockRes.appKey)'"
                )
            }
            acquiredForBatch = !lockRes.renewed
            context.compositor.notifyLockActivity()
        }

        defer {
            if acquiredForBatch, let appName = req.appName {
                _ = context.coordinator.locks.release(appName: appName, windowId: req.windowId, sessionId: sid, exactScopeOnly: true)
            }
            context.compositor.notifyLockActivity()
        }

        let started = CACurrentMediaTime()
        var results: [[String: Any]] = []
        var succeeded = 0
        var failed = 0
        var haltedForSafety = false

        for (index, step) in actions.enumerated() {
            if context.compositor.isLiveOverlayActive {
                context.coordinator.takeover.samplePhysicalInput()
            }
            if isCancelled() { break }
            let kind = step.action.lowercased()
            let outcome: StepOutcome
            if let handler = handlers[kind] {
                outcome = handler(step, sid, req.appName, req.windowId, context, isCancelled)
            } else {
                outcome = (false, "unknown action: \(kind)", nil)
            }

            if outcome.ok {
                succeeded += 1
            } else {
                failed += 1
                if isSafetyOrHumanHalt(outcome.detail) {
                    haltedForSafety = true
                }
            }
            var row: [String: Any] = [
                "index": index,
                "action": kind,
                "ok": outcome.ok,
                "detail": outcome.detail
            ]
            if let extra = outcome.extra {
                for (k, v) in extra {
                    row[k] = v
                }
            }
            results.append(row)
            if !outcome.ok && stopOnError { break }
        }

        var responsePayload: [String: Any] = [
            "sessionId": sid,
            "total": actions.count,
            "succeeded": succeeded,
            "failed": failed,
            "totalMs": round((CACurrentMediaTime() - started) * 1000.0),
            "results": results
        ]

        // Lock-atomic afterSnapshot (executed BEFORE defer releases lock; skipped on safety/human halt)
        if let afterSpec = req.afterSnapshot,
           let appName = req.appName,
           !haltedForSafety,
           !isCancelled() {
            let snap = context.axBridge.snapshot(
                sessionId: sid,
                appName: appName,
                maxDepth: afterSpec.maxDepth ?? 8,
                maxVisited: afterSpec.maxVisited ?? 2000,
                interactiveOnly: afterSpec.interactiveOnly ?? true,
                ocrFallback: afterSpec.ocrFallback ?? false,
                preferredWindowId: req.windowId
            )
            responsePayload["afterSnapshot"] = snapshotPayload(appName: appName, sessionId: sid, snap: snap)
        }

        responsePayload["totalMs"] = round((CACurrentMediaTime() - started) * 1000.0)
        return .success(id: req.id, responsePayload)
    }
}

/// Command Registry routing NDJSON IPC requests to isolated handlers.
public final class RpcRouter {
    public typealias CommandHandler = (RpcRequest, String, DaemonContext, @escaping () -> Bool) -> RpcResponse

    private let context: DaemonContext
    private var handlers: [String: CommandHandler] = [:]

    public init(context: DaemonContext) {
        self.context = context
    }

    public func register(_ cmd: String, handler: @escaping CommandHandler) {
        handlers[cmd] = handler
    }

    public func dispatch(_ req: RpcRequest, isCancelled: @escaping () -> Bool = { false }) -> RpcResponse {
        let sid = req.sessionId ?? "default"
        if context.compositor.isLiveOverlayActive && req.cmd != "status" && req.cmd != "ping" {
            context.coordinator.takeover.samplePhysicalInput()
        }
        guard let handler = handlers[req.cmd] else {
            return .failure(id: req.id, "Unknown command: \(req.cmd)")
        }
        return handler(req, sid, context, isCancelled)
    }

    public static func makeDefault(context: DaemonContext) -> RpcRouter {
        let router = RpcRouter(context: context)
        let batchRegistry = BatchActionRegistry.makeDefault()

        router.register("status") { req, _, ctx, _ in
            let size = ctx.compositor.primaryScreenSize()
            let takeover = ctx.coordinator.takeover.state()
            let locks = ctx.coordinator.locks.listLocks()
            let cursors = ctx.compositor.listCursors()
            let meta = currentDaemonBinaryMetadata()
            return .success(id: req.id, [
                "daemonVersion": KOFF_POINTER_DAEMON_VERSION,
                "strictNonIntrusive": true,
                "nonIntrusivePolicyVersion": KOFF_POINTER_NON_INTRUSIVE_POLICY_VERSION,
                "daemonBinaryPath": meta.path,
                "binaryFingerprint": meta.fingerprint,
                "socketPath": ctx.socketPath,
                "refreshRateHz": 120,
                "accessibilityGranted": ctx.axBridge.accessibilityGranted(),
                "inputMonitoringGranted": ctx.axBridge.inputMonitoringGranted(),
                "screenRecordingGranted": ctx.axBridge.screenRecordingGranted(),
                "rssMb": ctx.rssProvider(),
                "screenWidth": Double(size.width),
                "screenHeight": Double(size.height),
                "displayCount": ctx.compositor.displayCount(),
                "activeCursorCount": cursors.filter { $0.visible }.count,
                "locks": locks.map { jsonDict($0) },
                "paused": takeover.paused,
                "humanActive": takeover.humanActive,
                "cursors": cursors.map { jsonDict($0) }
            ])
        }

        router.register("request_permissions") { req, _, ctx, _ in
            let res = ctx.axBridge.requestPermissions(
                promptAccessibility: req.promptAccessibility ?? true,
                promptScreenRecording: req.promptScreenRecording ?? false
            )
            return .success(id: req.id, res)
        }

        router.register("set_skin") { req, sid, ctx, _ in
            guard let skin = req.skin else { return .failure(id: req.id, "Missing skin payload") }
            return .success(id: req.id, ["cursor": jsonDict(ctx.compositor.setSkin(sessionId: sid, skin: skin))])
        }

        router.register("show_cursor") { req, sid, ctx, _ in
            let pt = (req.x != nil && req.y != nil) ? CGPoint(x: req.x!, y: req.y!) : nil
            let dto = ctx.compositor.showCursor(sessionId: sid, point: pt, label: req.label, pinned: req.pinned)
            return .success(id: req.id, ["cursor": jsonDict(dto)])
        }

        router.register("hide_cursor") { req, _, ctx, _ in
            ctx.compositor.hideCursor(sessionId: req.sessionId)
            return .success(id: req.id, ["hidden": true, "sessionId": req.sessionId ?? "all"])
        }

        router.register("list_cursors") { req, _, ctx, _ in
            .success(id: req.id, ["cursors": ctx.compositor.listCursors().map { jsonDict($0) }])
        }

        router.register("move") { req, sid, ctx, _ in
            guard let x = req.x, let y = req.y else {
                return .failure(id: req.id, "Missing x or y coordinate")
            }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: CGPoint(x: x, y: y),
                targetWidth: req.targetWidth ?? 44.0,
                preset: req.preset,
                label: req.label
            )
            return .success(id: req.id, ["sessionId": sid, "x": x, "y": y])
        }

        router.register("hover") { req, sid, ctx, _ in
            guard let resolved = resolveTarget(
                axBridge: ctx.axBridge,
                sessionId: sid,
                appName: req.appName,
                windowId: req.windowId,
                x: req.x,
                y: req.y,
                ref: req.ref,
                defaultWidth: req.targetWidth ?? 44.0
            ) else {
                return .failure(id: req.id, resolveRefFailureDetail(refStore: ctx.refStore, ref: req.ref, sessionId: sid, appName: req.appName, windowId: req.windowId))
            }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: resolved.point,
                targetWidth: resolved.width,
                preset: req.preset,
                label: req.label ?? req.ref ?? "hover"
            )
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            return .success(id: req.id, ["sessionId": sid, "x": Double(resolved.point.x), "y": Double(resolved.point.y), "hovered": true])
        }

        router.register("click") { req, sid, ctx, _ in
            if ctx.coordinator.takeover.state().paused {
                return .success(id: req.id, [
                    "sessionId": sid, "x": req.x ?? 0.0, "y": req.y ?? 0.0,
                    "clicked": false, "method": "paused-by-human"
                ])
            }
            if req.mode == "physical" {
                return .success(id: req.id, [
                    "sessionId": sid, "x": req.x ?? 0.0, "y": req.y ?? 0.0,
                    "clicked": false, "method": "blocked-physical-mode-disabled"
                ])
            }
            guard let resolved = resolveTarget(
                axBridge: ctx.axBridge,
                sessionId: sid,
                appName: req.appName,
                windowId: req.windowId,
                x: req.x,
                y: req.y,
                ref: req.ref,
                defaultWidth: req.targetWidth ?? 44.0
            ) else {
                return .failure(id: req.id, resolveRefFailureDetail(refStore: ctx.refStore, ref: req.ref, sessionId: sid, appName: req.appName, windowId: req.windowId))
            }
            let guardRes = preflightActionAllowed(
                ctx: ctx,
                sessionId: sid,
                appName: req.appName,
                windowId: req.windowId,
                ref: req.ref,
                point: resolved.point,
                mode: req.mode,
                action: "click",
                requireTargetAppWhenNoRef: true
            )
            if !guardRes.allowed {
                return .success(id: req.id, [
                    "sessionId": sid, "x": Double(resolved.point.x), "y": Double(resolved.point.y),
                    "clicked": false, "method": guardRes.reason ?? "blocked-by-safety-guard"
                ])
            }
            animateAndWait(
                compositor: ctx.compositor,
                sessionId: sid,
                target: resolved.point,
                targetWidth: resolved.width,
                preset: req.preset,
                label: req.label ?? "클릭"
            )
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            ctx.compositor.triggerClickEffect(sessionId: sid, at: resolved.point)
            let clickRes = ctx.axBridge.performClick(
                sessionId: sid,
                appName: req.appName,
                windowId: req.windowId,
                x: Double(resolved.point.x),
                y: Double(resolved.point.y),
                ref: req.ref,
                mode: req.mode
            )
            return .success(id: req.id, [
                "sessionId": sid, "x": Double(resolved.point.x), "y": Double(resolved.point.y),
                "clicked": clickRes.clicked, "method": clickRes.method
            ])
        }

        router.register("double_click") { req, sid, ctx, _ in
            if ctx.coordinator.takeover.state().paused {
                return .success(id: req.id, ["sessionId": sid, "x": req.x ?? 0.0, "y": req.y ?? 0.0, "clicked": false, "method": "paused-by-human"])
            }
            if req.mode == "physical" {
                return .success(id: req.id, ["sessionId": sid, "x": req.x ?? 0.0, "y": req.y ?? 0.0, "clicked": false, "method": "blocked-physical-mode-disabled"])
            }
            guard let resolved = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: req.appName, windowId: req.windowId, x: req.x, y: req.y, ref: req.ref) else {
                return .failure(id: req.id, resolveRefFailureDetail(refStore: ctx.refStore, ref: req.ref, sessionId: sid, appName: req.appName, windowId: req.windowId))
            }
            let guardRes = preflightActionAllowed(ctx: ctx, sessionId: sid, appName: req.appName, windowId: req.windowId, ref: req.ref, point: resolved.point, mode: req.mode, action: "double_click", requireTargetAppWhenNoRef: true)
            if !guardRes.allowed {
                return .success(id: req.id, ["sessionId": sid, "x": Double(resolved.point.x), "y": Double(resolved.point.y), "clicked": false, "method": guardRes.reason ?? "blocked-by-safety-guard"])
            }
            animateAndWait(compositor: ctx.compositor, sessionId: sid, target: resolved.point, targetWidth: resolved.width, preset: req.preset, label: req.label ?? "더블 클릭")
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            ctx.compositor.triggerClickEffect(sessionId: sid, at: resolved.point)
            let res = ctx.axBridge.performDoubleClick(sessionId: sid, appName: req.appName, windowId: req.windowId, x: Double(resolved.point.x), y: Double(resolved.point.y), ref: req.ref, mode: req.mode)
            return .success(id: req.id, ["sessionId": sid, "x": Double(resolved.point.x), "y": Double(resolved.point.y), "clicked": res.clicked, "method": res.method])
        }

        router.register("right_click") { req, sid, ctx, _ in
            if ctx.coordinator.takeover.state().paused {
                return .success(id: req.id, ["sessionId": sid, "x": req.x ?? 0.0, "y": req.y ?? 0.0, "clicked": false, "method": "paused-by-human"])
            }
            if req.mode == "physical" {
                return .success(id: req.id, ["sessionId": sid, "x": req.x ?? 0.0, "y": req.y ?? 0.0, "clicked": false, "method": "blocked-physical-mode-disabled"])
            }
            guard let resolved = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: req.appName, windowId: req.windowId, x: req.x, y: req.y, ref: req.ref) else {
                return .failure(id: req.id, resolveRefFailureDetail(refStore: ctx.refStore, ref: req.ref, sessionId: sid, appName: req.appName, windowId: req.windowId))
            }
            let guardRes = preflightActionAllowed(ctx: ctx, sessionId: sid, appName: req.appName, windowId: req.windowId, ref: req.ref, point: resolved.point, mode: req.mode, action: "right_click", requireTargetAppWhenNoRef: true)
            if !guardRes.allowed {
                return .success(id: req.id, ["sessionId": sid, "x": Double(resolved.point.x), "y": Double(resolved.point.y), "clicked": false, "method": guardRes.reason ?? "blocked-by-safety-guard"])
            }
            animateAndWait(compositor: ctx.compositor, sessionId: sid, target: resolved.point, targetWidth: resolved.width, preset: req.preset, label: req.label ?? "우클릭")
            ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            ctx.compositor.triggerClickEffect(sessionId: sid, at: resolved.point)
            let res = ctx.axBridge.performRightClick(sessionId: sid, appName: req.appName, windowId: req.windowId, x: Double(resolved.point.x), y: Double(resolved.point.y), ref: req.ref, mode: req.mode)
            return .success(id: req.id, ["sessionId": sid, "x": Double(resolved.point.x), "y": Double(resolved.point.y), "clicked": res.clicked, "method": res.method])
        }

        router.register("scroll") { req, sid, ctx, _ in
            let dx = req.dx ?? 0.0
            let dy = req.dy ?? 0.0
            if dx == 0.0 && dy == 0.0 && (req.ref == nil || req.ref!.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
                return .failure(id: req.id, "Missing non-zero dx/dy")
            }
            let resolved = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: req.appName, windowId: req.windowId, x: req.x, y: req.y, ref: req.ref)
            if let r = req.ref, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, resolved == nil {
                return .failure(id: req.id, resolveRefFailureDetail(refStore: ctx.refStore, ref: r, sessionId: sid, appName: req.appName, windowId: req.windowId))
            }
            let guardRes = preflightActionAllowed(ctx: ctx, sessionId: sid, appName: req.appName, windowId: req.windowId, ref: req.ref, point: resolved?.point, mode: req.mode, action: "scroll", requireTargetAppWhenNoRef: true)
            if !guardRes.allowed {
                return .success(id: req.id, ["sessionId": sid, "scrolled": false, "detail": guardRes.reason ?? "blocked-by-safety-guard"])
            }
            var sx = req.x
            var sy = req.y
            if let resolved = resolved {
                sx = Double(resolved.point.x)
                sy = Double(resolved.point.y)
                animateAndWait(compositor: ctx.compositor, sessionId: sid, target: resolved.point, targetWidth: resolved.width, preset: req.preset, label: req.label ?? "스크롤")
                ctx.compositor.triggerHighlight(sessionId: sid, bounds: resolved.bounds)
            }
            let res = ctx.axBridge.performScroll(sessionId: sid, appName: req.appName, windowId: req.windowId, x: sx, y: sy, ref: req.ref, dx: dx, dy: dy, steps: req.steps ?? 6, mode: req.mode)
            return .success(id: req.id, ["sessionId": sid, "scrolled": res.ok, "detail": res.detail])
        }

        router.register("drag") { req, sid, ctx, _ in
            if ctx.coordinator.takeover.state().paused {
                return .success(id: req.id, ["sessionId": sid, "dragged": false, "detail": "paused-by-human"])
            }
            if req.mode == "physical" {
                return .success(id: req.id, ["sessionId": sid, "dragged": false, "detail": "blocked-physical-mode-disabled"])
            }
            guard let from = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: req.appName, windowId: req.windowId, x: req.fromX, y: req.fromY, ref: req.fromRef),
                  let to = resolveTarget(axBridge: ctx.axBridge, sessionId: sid, appName: req.appName, windowId: req.windowId, x: req.toX, y: req.toY, ref: req.toRef) else {
                return .failure(id: req.id, "Missing drag from/to coordinates or refs")
            }
            let g1 = preflightActionAllowed(ctx: ctx, sessionId: sid, appName: req.appName, windowId: req.windowId, ref: req.fromRef, point: from.point, mode: req.mode, action: "drag-start")
            if !g1.allowed { return .success(id: req.id, ["sessionId": sid, "dragged": false, "detail": g1.reason ?? "blocked-by-safety-guard"]) }
            let g2 = preflightActionAllowed(ctx: ctx, sessionId: sid, appName: req.appName, windowId: req.windowId, ref: req.toRef, point: to.point, mode: req.mode, action: "drag-end")
            if !g2.allowed { return .success(id: req.id, ["sessionId": sid, "dragged": false, "detail": g2.reason ?? "blocked-by-safety-guard"]) }
            animateAndWait(compositor: ctx.compositor, sessionId: sid, target: from.point, targetWidth: from.width, preset: req.preset, label: req.label ?? "드래그")
            let res = ctx.axBridge.performDrag(sessionId: sid, appName: req.appName, windowId: req.windowId, fromPt: from.point, toPt: to.point, steps: req.steps ?? 18, mode: req.mode)
            if res.ok {
                animateAndWait(compositor: ctx.compositor, sessionId: sid, target: to.point, targetWidth: to.width, preset: .instant, label: req.label ?? "드롭")
            }
            return .success(id: req.id, ["sessionId": sid, "dragged": res.ok, "detail": res.detail])
        }

        router.register("wait_for") { req, sid, ctx, isCancelled in
            let outcome = ctx.axBridge.waitForCondition(
                sessionId: sid,
                appName: req.appName,
                windowId: req.windowId,
                query: req.query,
                role: req.role,
                state: req.state ?? "present",
                timeoutMs: req.timeoutMs ?? 5000.0,
                pollMs: req.pollMs ?? 150.0,
                maxDepth: req.maxDepth ?? 16,
                isCancelled: isCancelled
            )
            var payload: [String: Any] = [
                "sessionId": sid,
                "satisfied": outcome.satisfied,
                "state": outcome.state,
                "elapsedMs": outcome.elapsedMs,
                "matchedCount": outcome.matchedCount,
                "reason": outcome.reason ?? ""
            ]
            if let mref = outcome.matchedRef { payload["matchedRef"] = mref }
            if let mb = outcome.matchedBounds { payload["matchedBounds"] = jsonDict(mb) }
            return .success(id: req.id, payload)
        }

        router.register("list_windows") { req, _, ctx, _ in
            guard let name = req.appName, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return .failure(id: req.id, "Missing appName")
            }
            let res = ctx.axBridge.listWindows(appName: name)
            if let err = res.error {
                return .failure(id: req.id, err)
            }
            return .success(id: req.id, [
                "appName": name,
                "windows": res.windows.map { jsonDict($0) }
            ])
        }

        router.register("demo_tour") { req, sid, ctx, _ in
            .success(id: req.id, DemoTourRunner.run(sessionId: sid, multi: req.multi ?? false, compositor: ctx.compositor))
        }

        router.register("list_apps") { req, _, ctx, _ in
            .success(id: req.id, ["apps": ctx.axBridge.listApps().map { jsonDict($0) }])
        }

        router.register("launch_app") { req, _, ctx, _ in
            guard let name = req.appName else { return .failure(id: req.id, "Missing appName") }
            let res = ctx.axBridge.launchApp(name: name, activate: req.activate ?? false)
            return res.launched
                ? .success(id: req.id, ["launched": true, "appName": name])
                : .failure(id: req.id, res.reason ?? "Failed to launch \(name)")
        }

        router.register("snapshot") { req, sid, ctx, _ in
            guard let name = req.appName else { return .failure(id: req.id, "Missing appName") }
            let snap = ctx.axBridge.snapshot(
                sessionId: sid,
                appName: name,
                maxDepth: req.maxDepth ?? 8,
                maxVisited: req.maxVisited ?? 2000,
                interactiveOnly: req.interactiveOnly ?? true,
                ocrFallback: req.ocrFallback ?? false,
                preferredWindowId: req.windowId
            )
            if let err = snap.error { return .failure(id: req.id, err) }
            var payload: [String: Any] = [
                "appName": name,
                "sessionId": sid,
                "count": snap.elements.count,
                "elements": snap.elements.map { jsonDict($0) },
                "ocrFallbackUsed": snap.ocrFallbackUsed,
                "ocrCount": snap.ocrCount
            ]
            if let pid = snap.appPid { payload["appPid"] = Int(pid) }
            if let wid = snap.windowId { payload["windowId"] = wid }
            if let wb = snap.windowBounds { payload["windowBounds"] = jsonDict(wb) }
            if let oerr = snap.ocrError { payload["ocrError"] = oerr }
            return .success(id: req.id, payload)
        }

        router.register("type_text") { req, sid, ctx, _ in
            guard let text = req.text else { return .failure(id: req.id, "Missing text") }
            let res = ctx.axBridge.typeText(sessionId: sid, ref: req.ref, text: text, appName: req.appName, windowId: req.windowId)
            var payload: [String: Any] = ["typed": res.typed]
            if let r = res.reason { payload["reason"] = r }
            return .success(id: req.id, payload)
        }

        router.register("press_key") { req, sid, ctx, _ in
            guard let key = req.key else { return .failure(id: req.id, "Missing key") }
            let res = ctx.axBridge.pressKey(
                key: key,
                modifiers: req.modifiers ?? [],
                sessionId: sid,
                appName: req.appName,
                windowId: req.windowId
            )
            var payload: [String: Any] = ["pressed": res.pressed]
            if let r = res.reason { payload["reason"] = r }
            return .success(id: req.id, payload)
        }

        router.register("lock_app") { req, sid, ctx, _ in
            guard let name = req.appName else { return .failure(id: req.id, "Missing appName") }
            let res = ctx.coordinator.locks.acquire(
                appName: name,
                windowId: req.windowId,
                sessionId: sid,
                ttlSec: req.ttlSec ?? 15.0,
                waitMs: req.waitMs ?? 0.0
            )
            if res.acquired {
                ctx.compositor.notifyLockActivity()
            }
            return .success(id: req.id, [
                "acquired": res.acquired,
                "appKey": res.appKey,
                "holder": res.holder,
                "expiresAt": res.expiresAt,
                "renewed": res.renewed
            ])
        }

        router.register("unlock_app") { req, sid, ctx, _ in
            let count = ctx.coordinator.locks.release(appName: req.appName, windowId: req.windowId, sessionId: sid)
            ctx.compositor.notifyLockActivity()
            return .success(id: req.id, [
                "releasedCount": count,
                "sessionId": sid,
                "appName": req.appName ?? "",
                "windowId": req.windowId ?? ""
            ])
        }

        router.register("list_locks") { req, _, ctx, _ in
            .success(id: req.id, ["locks": ctx.coordinator.locks.listLocks().map { jsonDict($0) }])
        }

        router.register("pause_agents") { req, _, ctx, _ in
            ctx.coordinator.takeover.setPaused(true)
            let st = ctx.coordinator.takeover.state()
            return .success(id: req.id, ["paused": st.paused, "humanActive": st.humanActive])
        }

        router.register("resume_agents") { req, _, ctx, _ in
            ctx.coordinator.takeover.setPaused(false)
            let st = ctx.coordinator.takeover.state()
            return .success(id: req.id, ["paused": st.paused, "humanActive": st.humanActive])
        }

        router.register("batch") { req, sid, ctx, isCancelled in
            batchRegistry.executeBatch(req: req, sessionId: sid, context: ctx, isCancelled: isCancelled)
        }

        router.register("shutdown") { req, sid, ctx, _ in
            ctx.safetyGuard.recordAudit(
                action: "shutdown",
                sessionId: sid,
                target: ctx.socketPath,
                status: "requested"
            )
            if let onShutdown = ctx.onShutdown {
                DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.05) {
                    onShutdown()
                }
            }
            return .success(id: req.id, [
                "stopping": true,
                "socketPath": ctx.socketPath
            ])
        }

        return router
    }
}
