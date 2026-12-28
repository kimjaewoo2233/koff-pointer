import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import QuartzCore

public struct ClickExecutionRequest {
    public let sessionId: String
    public let appName: String?
    public let windowId: String?
    public let x: Double
    public let y: Double
    public let ref: String?
    public let mode: String?

    public init(
        sessionId: String,
        appName: String? = nil,
        windowId: String? = nil,
        x: Double,
        y: Double,
        ref: String? = nil,
        mode: String? = nil
    ) {
        self.sessionId = sessionId
        self.appName = appName
        self.windowId = windowId
        self.x = x
        self.y = y
        self.ref = ref
        self.mode = mode
    }
}

public struct ClickExecutionOutcome {
    public let clicked: Bool
    public let method: String
}

public struct SnapshotOutcome {
    public let appName: String
    public let appPid: pid_t?
    public let windowId: String?
    public let windowBounds: BoundsDTO?
    public let elements: [AxElementDTO]
    public let ocrFallbackUsed: Bool
    public let ocrCount: Int
    public let ocrError: String?
    public let error: String?
}

public struct WaitForOutcome {
    public let satisfied: Bool
    public let state: String
    public let elapsedMs: Double
    public let matchedCount: Int
    public let reason: String?
    public let matchedRef: String?
    public let matchedBounds: BoundsDTO?

    public init(
        satisfied: Bool,
        state: String,
        elapsedMs: Double,
        matchedCount: Int,
        reason: String?,
        matchedRef: String? = nil,
        matchedBounds: BoundsDTO? = nil
    ) {
        self.satisfied = satisfied
        self.state = state
        self.elapsedMs = elapsedMs
        self.matchedCount = matchedCount
        self.reason = reason
        self.matchedRef = matchedRef
        self.matchedBounds = matchedBounds
    }
}

public struct WindowMatchCandidate {
    public let bounds: BoundsDTO?
    public let title: String

    public init(bounds: BoundsDTO?, title: String) {
        self.bounds = bounds
        self.title = title
    }
}

protocol ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome?
}

private struct PauseGuardClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard bridge.coordinator.takeover.state().paused else { return nil }
        return ClickExecutionOutcome(clicked: false, method: "paused-by-human")
    }
}

private struct SafetyGuardClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        if let appName = request.appName {
            let res = bridge.safetyGuard.checkAppQueryAllowed(appName, action: "click")
            if !res.allowed {
                return ClickExecutionOutcome(clicked: false, method: res.reason ?? "blocked-by-safety-guard")
            }
        }
        if let ref = request.ref, case .ax(let el) = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId) {
            let res = bridge.safetyGuard.checkElementAllowed(el, action: "click")
            if !res.allowed {
                return ClickExecutionOutcome(clicked: false, method: res.reason ?? "blocked-by-safety-guard")
            }
        }
        let ptRes = bridge.checkPointAllowed(x: request.x, y: request.y, action: "click")
        if !ptRes.allowed {
            return ClickExecutionOutcome(clicked: false, method: ptRes.reason ?? "blocked-by-safety-guard")
        }
        return nil
    }
}

private struct AxFocusInputClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard request.mode != "physical" else { return nil }
        if let ref = request.ref {
            guard let target = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId) else {
                return nil
            }
            guard case .ax(let el) = target else { return nil } // Skip AX focus for .ocr targets
            let outcome = bridge.focusTextInputIfApplicable(el, sessionId: request.sessionId)
            if outcome.handled {
                return ClickExecutionOutcome(clicked: outcome.focused, method: outcome.method)
            }
            return nil
        }
        if let outcome = bridge.focusInputAtPosition(x: request.x, y: request.y, sessionId: request.sessionId) {
            return ClickExecutionOutcome(clicked: outcome.focused, method: outcome.method)
        }
        return nil
    }
}

private struct AxRefClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard request.mode != "physical", let ref = request.ref else { return nil }
        guard case .ax(let el) = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId) else {
            return nil // Skip AX press for .ocr targets
        }
        guard bridge.pressElementWalkingParents(el) else { return nil }
        return ClickExecutionOutcome(clicked: true, method: "ax-ref")
    }
}

private struct AxPositionClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard request.mode != "physical" else { return nil }
        if let ref = request.ref,
           let target = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId),
           target.isOcr {
            return nil // Do not let background Canvas swallow .ocr clicks
        }
        guard bridge.pressElementAtPosition(x: request.x, y: request.y) else { return nil }
        return ClickExecutionOutcome(clicked: true, method: "ax-position")
    }
}

private struct HumanYieldGuardClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard request.mode != "physical" else { return nil }
        guard bridge.coordinator.takeover.state().humanActive else { return nil }
        return ClickExecutionOutcome(clicked: false, method: "yielded-to-human")
    }
}

private struct CGEventFallbackClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        let ptRes = bridge.checkPointAllowed(x: request.x, y: request.y, action: "click-fallback")
        if !ptRes.allowed {
            return ClickExecutionOutcome(clicked: false, method: ptRes.reason ?? "blocked-by-safety-guard")
        }
        guard bridge.coordinator.focusGuard.tryEnter(sessionId: request.sessionId) else {
            return ClickExecutionOutcome(clicked: false, method: "focus-locked-by-other-session")
        }
        defer { bridge.coordinator.focusGuard.exit(sessionId: request.sessionId) }
        guard let src = CGEventSource(stateID: .hidSystemState) else {
            return ClickExecutionOutcome(clicked: false, method: "none")
        }
        let savedPos = CGEvent(source: src)?.location
        let pt = CGPoint(x: request.x, y: request.y)

        bridge.coordinator.takeover.beginSyntheticInput()
        defer { bridge.coordinator.takeover.endSyntheticInput() }

        let down = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: pt, mouseButton: .left)
        let up = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: pt, mouseButton: .left)
        down?.post(tap: .cghidEventTap)
        usleep(12_000)
        up?.post(tap: .cghidEventTap)
        if let saved = savedPos, request.mode != "physical" {
            usleep(4_000)
            CGWarpMouseCursorPosition(saved)
        }
        return ClickExecutionOutcome(
            clicked: true,
            method: request.mode == "physical" ? "physical" : "cgevent-restored"
        )
    }
}

public enum KeyboardKeyMap {
    public static let keyCodes: [String: CGKeyCode] = [
        // Letters (US ANSI kVK_ANSI_*)
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32,
        "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
        // Digits
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
        // Punctuation (word names + single-char aliases)
        "minus": 27, "-": 27,
        "equal": 24, "=": 24,
        "leftbracket": 33, "[": 33,
        "rightbracket": 30, "]": 30,
        "backslash": 42, "\\": 42,
        "semicolon": 41, ";": 41,
        "quote": 39, "'": 39,
        "comma": 43, ",": 43,
        "period": 47, ".": 47,
        "slash": 44, "/": 44,
        "grave": 50, "`": 50,
        // Navigation & editing (`delete` kept at 117 for backward compatibility; use `backspace` for 51)
        "up": 126, "down": 125, "left": 123, "right": 124,
        "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
        "backspace": 51, "forwarddelete": 117, "delete": 117,
        "return": 36, "enter": 36, "escape": 53, "esc": 53, "tab": 48, "space": 49,
        // Function keys
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
        "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111
    ]
}

public final class AXBridge {
    public static let shared = AXBridge()

    let coordinator: SessionCoordinator
    let safetyGuard: SafetyGuard
    let refStore: RefStore
    let ocrBridge: VisionOcrBridge
    private let waitForSemaphore = DispatchSemaphore(value: 8)

    private let clickPipeline: [ClickStrategy] = [
        PauseGuardClickStrategy(),
        SafetyGuardClickStrategy(),
        AxFocusInputClickStrategy(),
        AxRefClickStrategy(),
        AxPositionClickStrategy(),
        HumanYieldGuardClickStrategy(),
        CGEventFallbackClickStrategy()
    ]

    private let interactiveRoles: Set<String> = [
        "AXButton", "AXTextField", "AXTextArea", "AXSearchField", "AXSecureTextField",
        "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXComboBox", "AXLink",
        "AXMenuItem", "AXSlider", "AXIncrementor", "AXTab", "AXDisclosureTriangle",
        "AXSegmentedControl"
    ]

    private let textInputRoles: Set<String> = [
        "AXTextField", "AXSearchField", "AXTextArea", "AXComboBox", "AXSecureTextField"
    ]

    public init(
        coordinator: SessionCoordinator = .shared,
        safetyGuard: SafetyGuard = SafetyGuard(),
        refStore: RefStore = RefStore(),
        ocrBridge: VisionOcrBridge = VisionOcrBridge()
    ) {
        self.coordinator = coordinator
        self.safetyGuard = safetyGuard
        self.refStore = refStore
        self.ocrBridge = ocrBridge
    }

    public func accessibilityGranted() -> Bool {
        AXIsProcessTrusted()
    }

    public func inputMonitoringGranted() -> Bool {
        CGPreflightListenEventAccess()
    }

    public func screenRecordingGranted() -> Bool {
        ocrBridge.screenRecordingGranted()
    }

    public func listApps() -> [RunningAppDTO] {
        NSWorkspace.shared.runningApplications
            .filter { $0.activationPolicy == .regular && ($0.localizedName?.isEmpty == false) }
            .sorted { ($0.localizedName ?? "") < ($1.localizedName ?? "") }
            .map { app in
                RunningAppDTO(
                    name: app.localizedName ?? "Unknown",
                    bundleId: app.bundleIdentifier ?? "",
                    pid: app.processIdentifier,
                    isActive: app.isActive
                )
            }
    }

    public func launchApp(name: String, activate: Bool = true) -> (launched: Bool, reason: String?) {
        let safety = safetyGuard.checkAppQueryAllowed(name, action: "launch_app")
        if !safety.allowed {
            return (false, safety.reason)
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = activate ? ["-a", name] : ["-g", "-a", name]
        do {
            try proc.run()
            proc.waitUntilExit()
            return (proc.terminationStatus == 0, proc.terminationStatus == 0 ? nil : "open-failed")
        } catch {
            return (false, error.localizedDescription)
        }
    }

    private func stringAttr(_ el: AXUIElement, _ attr: String) -> String {
        var val: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &val) == .success,
              let v = val else { return "" }
        if let s = v as? String { return s }
        if let n = v as? NSNumber { return n.stringValue }
        return ""
    }

    private func boolAttr(_ el: AXUIElement, _ attr: String, defaultVal: Bool = true) -> Bool {
        var val: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &val) == .success,
              let b = val as? Bool else { return defaultVal }
        return b
    }

    public static func castAXValue(_ ref: CFTypeRef?) -> AXValue? {
        guard let ref = ref, CFGetTypeID(ref) == AXValueGetTypeID() else { return nil }
        return unsafeBitCast(ref, to: AXValue.self)
    }

    public static func castAXElement(_ ref: CFTypeRef?) -> AXUIElement? {
        guard let ref = ref, CFGetTypeID(ref) == AXUIElementGetTypeID() else { return nil }
        return unsafeBitCast(ref, to: AXUIElement.self)
    }

    /// Cross-platform scroll sign alignment: dy < 0 scrolls down, dx > 0 scrolls right.
    /// macOS CGEvent wheel2 uses positive=left, so horizontal delta is negated.
    public static func scrollWheelAxes(dx: Int, dy: Int) -> (wheel1: Int32, wheel2: Int32) {
        (Int32(dy), Int32(-dx))
    }

    private func boundsAttr(_ el: AXUIElement) -> BoundsDTO? {
        var posRef: CFTypeRef?
        var sizeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeRef) == .success,
              let pv = Self.castAXValue(posRef),
              let sv = Self.castAXValue(sizeRef) else { return nil }
        var pos = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(pv, .cgPoint, &pos),
              AXValueGetValue(sv, .cgSize, &size),
              size.width > 1, size.height > 1 else { return nil }
        return BoundsDTO(
            x: Double(pos.x),
            y: Double(pos.y),
            width: Double(size.width),
            height: Double(size.height)
        )
    }

    private func childrenOf(_ el: AXUIElement) -> [AXUIElement] {
        var val: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &val) == .success,
              let arr = val as? [AXUIElement] else { return [] }
        return arr
    }

    public func isSecureElement(_ el: AXUIElement) -> Bool {
        let role = stringAttr(el, kAXRoleAttribute)
        if role == "AXSecureTextField" { return true }
        let subrole = stringAttr(el, kAXSubroleAttribute)
        return subrole == "AXSecureTextField"
    }

    private func focusedSystemElement() -> AXUIElement? {
        let sysWide = AXUIElementCreateSystemWide()
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(sysWide, kAXFocusedUIElementAttribute as CFString, &ref) == .success else {
            return nil
        }
        return Self.castAXElement(ref)
    }

    private func matchesApp(_ app: NSRunningApplication, query: String) -> Bool {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return false }
        let localized = (app.localizedName ?? "").lowercased()
        if localized == q || localized.contains(q) { return true }
        let bundleName = (app.bundleURL?.deletingPathExtension().lastPathComponent ?? "").lowercased()
        if !bundleName.isEmpty && (bundleName == q || bundleName.contains(q)) { return true }
        let bundleId = (app.bundleIdentifier ?? "").lowercased()
        if !bundleId.isEmpty && (bundleId == q || bundleId.contains(q)) { return true }
        return false
    }

    private func resolveTargetApp(appName: String?) -> NSRunningApplication? {
        if let name = appName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return NSWorkspace.shared.runningApplications.first(where: {
                $0.activationPolicy == .regular && matchesApp($0, query: name)
            }) ?? NSWorkspace.shared.runningApplications.first(where: {
                matchesApp($0, query: name)
            })
        }
        return NSWorkspace.shared.frontmostApplication
    }

    /// Pure matcher selecting the AX window corresponding to a public CGWindowListCopyWindowInfo entry.
    public static func selectMatchingAxWindowIndex(
        targetBounds: BoundsDTO,
        targetTitle: String?,
        candidates: [WindowMatchCandidate]
    ) -> Int? {
        guard !candidates.isEmpty else { return nil }
        let targetRect = CGRect(
            x: targetBounds.x,
            y: targetBounds.y,
            width: targetBounds.width,
            height: targetBounds.height
        )
        let normTargetTitle = (targetTitle ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        var bestIdx: Int? = nil
        var bestScore: Double = 0.0

        for (idx, cand) in candidates.enumerated() {
            var score: Double = 0.0
            let normCandTitle = cand.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

            if let b = cand.bounds {
                let dx = abs(b.x - targetBounds.x)
                let dy = abs(b.y - targetBounds.y)
                let dw = abs(b.width - targetBounds.width)
                let dh = abs(b.height - targetBounds.height)
                if dx <= 4.0 && dy <= 4.0 && dw <= 4.0 && dh <= 4.0 {
                    score = 100.0 - (dx + dy + dw + dh)
                } else {
                    let candRect = CGRect(x: b.x, y: b.y, width: b.width, height: b.height)
                    let inter = candRect.intersection(targetRect)
                    if !inter.isNull {
                        let interArea = Double(inter.width * inter.height)
                        let unionArea = Double(candRect.width * candRect.height + targetRect.width * targetRect.height) - interArea
                        if unionArea > 0 {
                            let iou = interArea / unionArea
                            if iou >= 0.5 {
                                score = 50.0 * iou
                            }
                        }
                    }
                }
            }

            if !normTargetTitle.isEmpty && !normCandTitle.isEmpty {
                if normCandTitle == normTargetTitle {
                    score += (score > 0 ? 25.0 : 40.0)
                } else if normCandTitle.contains(normTargetTitle) || normTargetTitle.contains(normCandTitle) {
                    score += (score > 0 ? 10.0 : 0.0)
                }
            }

            if score > bestScore {
                bestScore = score
                bestIdx = idx
            }
        }

        return bestIdx
    }

    private func publicWindows(for pid: pid_t) -> [(id: CGWindowID, title: String, bounds: BoundsDTO)] {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return []
        }
        return list.compactMap { entry in
            guard let ownerPid = entry[kCGWindowOwnerPID as String] as? Int32, ownerPid == pid,
                  let layer = entry[kCGWindowLayer as String] as? Int, layer == 0,
                  let wid = entry[kCGWindowNumber as String] as? UInt32,
                  let bDict = entry[kCGWindowBounds as String] as? [String: Any],
                  let rect = CGRect(dictionaryRepresentation: bDict as CFDictionary),
                  rect.width > 10, rect.height > 10 else {
                return nil
            }
            let title = (entry[kCGWindowName as String] as? String) ?? ""
            let bounds = BoundsDTO(
                x: Double(rect.minX),
                y: Double(rect.minY),
                width: Double(rect.width),
                height: Double(rect.height)
            )
            return (wid, title, bounds)
        }
    }

    private func appWindows(_ appEl: AXUIElement) -> [AXUIElement] {
        var val: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &val) == .success,
              let rawArray = val as? [AnyObject] else {
            return []
        }
        return rawArray.compactMap { Self.castAXElement($0) }
    }

    public func listWindows(appName: String) -> (windows: [AppWindowDTO], error: String?) {
        guard let target = resolveTargetApp(appName: appName) else {
            return ([], "실행 중인 앱을 찾지 못했습니다: \(appName)")
        }
        let safety = safetyGuard.checkAppAllowed(AppIdentity.from(target), action: "list_windows")
        if !safety.allowed {
            return ([], safety.reason ?? "blocked-by-safety-guard")
        }
        let cgWins = publicWindows(for: target.processIdentifier)
        let axWins = accessibilityGranted() ? appWindows(AXUIElementCreateApplication(target.processIdentifier)) : []
        let candidates = axWins.map { WindowMatchCandidate(bounds: boundsAttr($0), title: stringAttr($0, kAXTitleAttribute)) }

        let dtos: [AppWindowDTO] = cgWins.map { w in
            var title = w.title
            if title.isEmpty,
               let idx = Self.selectMatchingAxWindowIndex(targetBounds: w.bounds, targetTitle: w.title, candidates: candidates) {
                title = candidates[idx].title
            }
            return AppWindowDTO(windowId: String(w.id), title: title, bounds: w.bounds)
        }
        return (dtos, nil)
    }

    /// Public API CGWindowID resolution matching owning PID, layer 0, and best bounds overlap.
    private func resolvePublicWindowInfo(pid: pid_t, axBounds: BoundsDTO?) -> (windowId: CGWindowID?, bounds: BoundsDTO?) {
        let candidates = publicWindows(for: pid)
        guard !candidates.isEmpty else { return (nil, axBounds) }

        if let b = axBounds {
            let target = CGRect(x: b.x, y: b.y, width: b.width, height: b.height)
            let best = candidates.max { a, c in
                let aRect = CGRect(x: a.bounds.x, y: a.bounds.y, width: a.bounds.width, height: a.bounds.height)
                let cRect = CGRect(x: c.bounds.x, y: c.bounds.y, width: c.bounds.width, height: c.bounds.height)
                let interA = aRect.intersection(target)
                let interC = cRect.intersection(target)
                let areaA = interA.isNull ? 0 : interA.width * interA.height
                let areaC = interC.isNull ? 0 : interC.width * interC.height
                return areaA < areaC
            }
            if let chosen = best {
                return (chosen.id, chosen.bounds)
            }
        }
        let largest = candidates.max { ($0.bounds.width * $0.bounds.height) < ($1.bounds.width * $1.bounds.height) }!
        return (largest.id, largest.bounds)
    }

    private func topmostWindowOwnerPid(at point: CGPoint) -> pid_t? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        for entry in list {
            guard let layer = entry[kCGWindowLayer as String] as? Int, layer == 0,
                  let alpha = entry[kCGWindowAlpha as String] as? Double, alpha > 0.05,
                  let bDict = entry[kCGWindowBounds as String] as? [String: Any],
                  let rect = CGRect(dictionaryRepresentation: bDict as CFDictionary),
                  rect.contains(point),
                  let pid = entry[kCGWindowOwnerPID as String] as? Int32 else {
                continue
            }
            return pid
        }
        return nil
    }

    public func checkPointAllowed(x: Double, y: Double, action: String) -> SafetyCheckResult {
        let sysWide = AXUIElementCreateSystemWide()
        var hit: AXUIElement?
        if AXUIElementCopyElementAtPosition(sysWide, Float(x), Float(y), &hit) == .success, let el = hit {
            let res = safetyGuard.checkElementAllowed(el, action: action)
            if !res.allowed { return res }
        }
        if let pid = topmostWindowOwnerPid(at: CGPoint(x: x, y: y)) {
            return safetyGuard.checkPidAllowed(pid, action: action)
        }
        return .ok
    }

    private func rectsIntersect(_ a: BoundsDTO?, _ b: BoundsDTO?) -> Bool {
        guard let a = a, let b = b else { return true }
        let ra = CGRect(x: a.x, y: a.y, width: a.width, height: a.height)
        let rb = CGRect(x: b.x, y: b.y, width: b.width, height: b.height).insetBy(dx: -16, dy: -16)
        return ra.intersects(rb)
    }

    public func snapshot(
        sessionId: String = "default",
        appName: String,
        maxDepth: Int = 8,
        maxVisited: Int = 2000,
        interactiveOnly: Bool = true,
        ocrFallback: Bool = false,
        preferredWindowId: String? = nil,
        updateLatestApp: Bool = true
    ) -> SnapshotOutcome {
        guard accessibilityGranted() else {
            return SnapshotOutcome(
                appName: appName, appPid: nil, windowId: nil, windowBounds: nil,
                elements: [], ocrFallbackUsed: false, ocrCount: 0, ocrError: nil,
                error: "macOS 접근성(Accessibility) 권한이 허용되지 않았습니다."
            )
        }
        guard let target = resolveTargetApp(appName: appName) else {
            return SnapshotOutcome(
                appName: appName, appPid: nil, windowId: nil, windowBounds: nil,
                elements: [], ocrFallbackUsed: false, ocrCount: 0, ocrError: nil,
                error: "실행 중인 앱을 찾지 못했습니다: \(appName)"
            )
        }

        let safety = safetyGuard.checkAppAllowed(AppIdentity.from(target), action: "snapshot")
        if !safety.allowed {
            return SnapshotOutcome(
                appName: appName, appPid: target.processIdentifier, windowId: nil, windowBounds: nil,
                elements: [], ocrFallbackUsed: false, ocrCount: 0, ocrError: nil,
                error: safety.reason ?? "blocked-by-safety-guard"
            )
        }

        let appEl = AXUIElementCreateApplication(target.processIdentifier)
        var rootEl: AXUIElement = appEl
        var resolvedWid: String? = nil
        var viewportBounds: BoundsDTO? = nil
        var resolvedWidNum: CGWindowID? = nil
        let trimmedPref = preferredWindowId?.trimmingCharacters(in: .whitespacesAndNewlines)

        if let pref = trimmedPref, !pref.isEmpty {
            guard let targetWid = CGWindowID(pref),
                  let cgWin = publicWindows(for: target.processIdentifier).first(where: { $0.id == targetWid }) else {
                return SnapshotOutcome(
                    appName: appName, appPid: target.processIdentifier, windowId: nil, windowBounds: nil,
                    elements: [], ocrFallbackUsed: false, ocrCount: 0, ocrError: nil,
                    error: "window-not-found: \(pref)"
                )
            }
            let axWins = appWindows(appEl)
            let candidates = axWins.map {
                WindowMatchCandidate(bounds: boundsAttr($0), title: stringAttr($0, kAXTitleAttribute))
            }
            guard let matchedIdx = Self.selectMatchingAxWindowIndex(
                targetBounds: cgWin.bounds,
                targetTitle: cgWin.title,
                candidates: candidates
            ) else {
                return SnapshotOutcome(
                    appName: appName, appPid: target.processIdentifier, windowId: nil, windowBounds: nil,
                    elements: [], ocrFallbackUsed: false, ocrCount: 0, ocrError: nil,
                    error: "window-not-found: \(pref)"
                )
            }
            rootEl = axWins[matchedIdx]
            resolvedWid = String(cgWin.id)
            resolvedWidNum = cgWin.id
            viewportBounds = cgWin.bounds
        } else {
            var winRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &winRef) == .success,
               let w = Self.castAXElement(winRef) {
                rootEl = w
            } else if AXUIElementCopyAttributeValue(appEl, kAXMainWindowAttribute as CFString, &winRef) == .success,
                      let w = Self.castAXElement(winRef) {
                rootEl = w
            }
            let axWindowBounds = boundsAttr(rootEl)
            let pubWin = resolvePublicWindowInfo(pid: target.processIdentifier, axBounds: axWindowBounds)
            resolvedWid = pubWin.windowId.map { String($0) }
            resolvedWidNum = pubWin.windowId
            viewportBounds = pubWin.bounds ?? axWindowBounds
        }

        // Bounded BFS with cycle detection and wall-clock budget (2500ms)
        let visitCap = max(50, min(8000, maxVisited))
        let elementCap = 260
        let deadline = CACurrentMediaTime() + 2.5

        var queue: [(el: AXUIElement, depth: Int)] = [(rootEl, 0)]
        var head = 0
        let seen = NSMutableSet()

        var inViewport: [(AxElementDTO, AXUIElement)] = []
        var outViewport: [(AxElementDTO, AXUIElement)] = []

        while head < queue.count && (head < visitCap) && CACurrentMediaTime() < deadline {
            let (el, depth) = queue[head]
            head += 1

            if seen.contains(el) { continue }
            seen.add(el)

            let role = stringAttr(el, kAXRoleAttribute)
            let isSecure = (role == "AXSecureTextField" || stringAttr(el, kAXSubroleAttribute) == "AXSecureTextField")
            let title = stringAttr(el, kAXTitleAttribute)
            let desc = stringAttr(el, kAXDescriptionAttribute)
            let rawVal = isSecure ? "[REDACTED]" : stringAttr(el, kAXValueAttribute)
            let name = !title.isEmpty ? title : (!desc.isEmpty ? desc : (isSecure ? "Secure Field" : rawVal))
            let enabled = boolAttr(el, kAXEnabledAttribute)
            let bounds = boundsAttr(el)

            let include = !interactiveOnly || interactiveRoles.contains(role) || isSecure
            if include && (!name.isEmpty || interactiveRoles.contains(role) || isSecure) {
                let dto = AxElementDTO(
                    ref: "",
                    role: isSecure ? "securetextfield" : role.replacingOccurrences(of: "AX", with: "").lowercased(),
                    name: String(name.prefix(80)),
                    value: String(rawVal.prefix(80)),
                    enabled: enabled,
                    bounds: bounds
                )
                if rectsIntersect(bounds, viewportBounds) {
                    inViewport.append((dto, el))
                } else {
                    outViewport.append((dto, el))
                }
                if inViewport.count >= elementCap {
                    break
                }
            }

            if depth < maxDepth {
                for child in childrenOf(el) {
                    if !seen.contains(child) {
                        queue.append((child, depth + 1))
                    }
                }
            }
        }

        let ordered = Array((inViewport + outViewport).prefix(elementCap))
        var results: [AxElementDTO] = []
        var storeEntries: [String: CachedTarget] = [:]

        for (idx, (dto, el)) in ordered.enumerated() {
            let ref = "@e\(idx + 1)"
            storeEntries[ref] = .ax(el)
            results.append(
                AxElementDTO(
                    ref: ref,
                    role: dto.role,
                    name: dto.name,
                    value: dto.value,
                    enabled: dto.enabled,
                    bounds: dto.bounds
                )
            )
        }

        refStore.replaceScope(
            sessionId: sessionId,
            appName: appName,
            entries: storeEntries,
            windowId: preferredWindowId ?? resolvedWid,
            setLatest: updateLatestApp
        )

        var ocrUsed = false
        var ocrCount = 0
        var ocrError: String? = nil

        if ocrFallback && results.count < 5 {
            let prefWidNum = trimmedPref.flatMap { UInt32($0) } ?? resolvedWidNum
            let ocr = ocrBridge.extractTextElements(
                targetPid: target.processIdentifier,
                preferredWindowId: prefWidNum
            )
            if let err = ocr.error {
                ocrError = err
            } else {
                ocrUsed = true
                ocrCount = ocr.elements.count
                results.append(contentsOf: ocr.elements)
                refStore.mergeOcrEntries(
                    sessionId: sessionId,
                    appName: appName,
                    ocrEntries: ocr.boundsByRef,
                    windowId: preferredWindowId ?? resolvedWid,
                    setLatest: updateLatestApp
                )
            }
        }

        return SnapshotOutcome(
            appName: appName,
            appPid: target.processIdentifier,
            windowId: resolvedWid,
            windowBounds: viewportBounds,
            elements: results,
            ocrFallbackUsed: ocrUsed,
            ocrCount: ocrCount,
            ocrError: ocrError,
            error: nil
        )
    }

    public func boundsForRef(_ ref: String, sessionId: String = "default", appName: String? = nil, windowId: String? = nil) -> BoundsDTO? {
        guard let target = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) else {
            return nil
        }
        switch target {
        case .ax(let el):
            return boundsAttr(el)
        case .ocr(let bounds):
            return bounds
        }
    }

    private func activateOwnerAndRaiseWindow(of el: AXUIElement) {
        var pid: pid_t = 0
        guard AXUIElementGetPid(el, &pid) == .success && pid > 0 else { return }
        let appEl = AXUIElementCreateApplication(pid)
        let runningApp = NSRunningApplication(processIdentifier: pid)
        let wasActive = runningApp?.isActive ?? false

        if !wasActive {
            _ = AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
            if !(runningApp?.isActive ?? false), let bundleId = runningApp?.bundleIdentifier, !bundleId.isEmpty {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
                proc.arguments = ["-b", bundleId]
                try? proc.run()
                proc.waitUntilExit()
            }
            for _ in 0..<8 {
                if runningApp?.isActive == true { break }
                usleep(25_000)
            }
        }

        var winRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(el, kAXWindowAttribute as CFString, &winRef) == .success,
           let w = Self.castAXElement(winRef) {
            _ = AXUIElementPerformAction(w, kAXRaiseAction as CFString)
        }
    }

    func focusTextInputIfApplicable(_ el: AXUIElement, sessionId: String) -> (handled: Bool, focused: Bool, method: String) {
        let role = stringAttr(el, kAXRoleAttribute)
        let isSecure = isSecureElement(el)
        guard textInputRoles.contains(role) || isSecure else {
            return (false, false, "")
        }
        let sec = safetyGuard.checkSecureInputAllowed(isSecureField: isSecure, action: "focus", sessionId: sessionId)
        if !sec.allowed {
            return (true, false, sec.reason ?? "blocked-secure-field")
        }
        activateOwnerAndRaiseWindow(of: el)
        _ = AXUIElementPerformAction(el, "AXScrollToVisible" as CFString)
        let res = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        return (true, res == .success, "ax-focus")
    }

    func focusInputAtPosition(x: Double, y: Double, sessionId: String) -> (focused: Bool, method: String)? {
        let sysWide = AXUIElementCreateSystemWide()
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(sysWide, Float(x), Float(y), &hit) == .success,
              let el = hit else {
            return nil
        }
        let res = focusTextInputIfApplicable(el, sessionId: sessionId)
        if res.handled {
            return (res.focused, res.method == "ax-focus" ? "ax-focus-position" : res.method)
        }
        return nil
    }

    func pressElementAtPosition(x: Double, y: Double) -> Bool {
        let sysWide = AXUIElementCreateSystemWide()
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(sysWide, Float(x), Float(y), &hit) == .success,
              let el = hit else {
            return false
        }
        return pressElementWalkingParents(el)
    }

    func pressElementWalkingParents(_ startEl: AXUIElement) -> Bool {
        var current: AXUIElement? = startEl
        for _ in 0..<4 {
            guard let el = current else { break }
            if AXUIElementPerformAction(el, kAXPressAction as CFString) == .success {
                return true
            }
            if AXUIElementPerformAction(el, "AXConfirm" as CFString) == .success {
                return true
            }
            var parentRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(el, kAXParentAttribute as CFString, &parentRef) == .success,
               let p = Self.castAXElement(parentRef) {
                current = p
            } else {
                break
            }
        }
        return false
    }

    public func performClick(
        sessionId: String = "default",
        appName: String? = nil,
        windowId: String? = nil,
        x: Double,
        y: Double,
        ref: String?,
        mode: String?
    ) -> (clicked: Bool, method: String) {
        let request = ClickExecutionRequest(sessionId: sessionId, appName: appName, windowId: windowId, x: x, y: y, ref: ref, mode: mode)
        for strategy in clickPipeline {
            if let outcome = strategy.attempt(request, bridge: self) {
                safetyGuard.recordAudit(action: "click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: outcome.method)
                return (outcome.clicked, outcome.method)
            }
        }
        return (false, "none")
    }

    public func performDoubleClick(
        sessionId: String = "default",
        appName: String? = nil,
        windowId: String? = nil,
        x: Double,
        y: Double,
        ref: String?,
        mode: String?
    ) -> (clicked: Bool, method: String) {
        if coordinator.takeover.state().paused {
            return (false, "paused-by-human")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "double_click")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        let ptCheck = checkPointAllowed(x: x, y: y, action: "double_click")
        if !ptCheck.allowed { return (false, ptCheck.reason ?? "blocked-by-safety-guard") }
        if mode != "physical" && coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        guard coordinator.focusGuard.tryEnter(sessionId: sessionId) else {
            return (false, "focus-locked-by-other-session")
        }
        defer { coordinator.focusGuard.exit(sessionId: sessionId) }
        guard let src = CGEventSource(stateID: .hidSystemState) else { return (false, "none") }
        let savedPos = CGEvent(source: src)?.location
        let pt = CGPoint(x: x, y: y)

        coordinator.takeover.beginSyntheticInput()
        defer { coordinator.takeover.endSyntheticInput() }

        for clickState in [Int64(1), Int64(2)] {
            if let down = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: pt, mouseButton: .left),
               let up = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: pt, mouseButton: .left) {
                down.setIntegerValueField(.mouseEventClickState, value: clickState)
                up.setIntegerValueField(.mouseEventClickState, value: clickState)
                down.post(tap: .cghidEventTap)
                usleep(12_000)
                up.post(tap: .cghidEventTap)
            }
            if clickState == 1 { usleep(35_000) }
        }

        if let saved = savedPos, mode != "physical" {
            usleep(4_000)
            CGWarpMouseCursorPosition(saved)
        }
        let method = mode == "physical" ? "double-click-physical" : "double-click-restored"
        safetyGuard.recordAudit(action: "double_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: method)
        return (true, method)
    }

    public func performRightClick(
        sessionId: String = "default",
        appName: String? = nil,
        windowId: String? = nil,
        x: Double,
        y: Double,
        ref: String?,
        mode: String?
    ) -> (clicked: Bool, method: String) {
        if coordinator.takeover.state().paused {
            return (false, "paused-by-human")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "right_click")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        let ptCheck = checkPointAllowed(x: x, y: y, action: "right_click")
        if !ptCheck.allowed { return (false, ptCheck.reason ?? "blocked-by-safety-guard") }

        // Prefer zero-cursor AXShowMenu for .ax targets in virtual mode
        if mode != "physical", let ref = ref,
           case .ax(let el) = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
            if AXUIElementPerformAction(el, "AXShowMenu" as CFString) == .success {
                safetyGuard.recordAudit(action: "right_click", sessionId: sessionId, target: ref, status: "ax-show-menu")
                return (true, "ax-show-menu")
            }
        }

        if mode != "physical" && coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        guard coordinator.focusGuard.tryEnter(sessionId: sessionId) else {
            return (false, "focus-locked-by-other-session")
        }
        defer { coordinator.focusGuard.exit(sessionId: sessionId) }
        guard let src = CGEventSource(stateID: .hidSystemState) else { return (false, "none") }
        let savedPos = CGEvent(source: src)?.location
        let pt = CGPoint(x: x, y: y)

        coordinator.takeover.beginSyntheticInput()
        defer { coordinator.takeover.endSyntheticInput() }

        let down = CGEvent(mouseEventSource: src, mouseType: .rightMouseDown, mouseCursorPosition: pt, mouseButton: .right)
        let up = CGEvent(mouseEventSource: src, mouseType: .rightMouseUp, mouseCursorPosition: pt, mouseButton: .right)
        down?.post(tap: .cghidEventTap)
        usleep(12_000)
        up?.post(tap: .cghidEventTap)
        if let saved = savedPos, mode != "physical" {
            usleep(4_000)
            CGWarpMouseCursorPosition(saved)
        }
        let method = mode == "physical" ? "right-click-physical" : "right-click-restored"
        safetyGuard.recordAudit(action: "right_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: method)
        return (true, method)
    }

    public func performScroll(
        sessionId: String = "default",
        appName: String? = nil,
        windowId: String? = nil,
        x: Double?,
        y: Double?,
        ref: String?,
        dx: Double,
        dy: Double,
        steps: Int = 6,
        mode: String? = nil
    ) -> (ok: Bool, detail: String) {
        if coordinator.takeover.state().paused {
            return (false, "paused-by-human")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "scroll")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        if mode != "physical" && coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        guard coordinator.focusGuard.tryEnter(sessionId: sessionId) else {
            return (false, "focus-locked-by-other-session")
        }
        defer { coordinator.focusGuard.exit(sessionId: sessionId) }
        guard let src = CGEventSource(stateID: .hidSystemState) else { return (false, "no-event-source") }
        let savedPos = CGEvent(source: src)?.location
        let targetPt: CGPoint
        if let tx = x, let ty = y {
            targetPt = CGPoint(x: tx, y: ty)
        } else if let saved = savedPos {
            targetPt = saved
        } else {
            return (false, "missing-scroll-target")
        }

        let ptCheck = checkPointAllowed(x: Double(targetPt.x), y: Double(targetPt.y), action: "scroll")
        if !ptCheck.allowed { return (false, ptCheck.reason ?? "blocked-by-safety-guard") }

        let totalSteps = max(1, min(20, steps))
        coordinator.takeover.beginSyntheticInput()
        defer { coordinator.takeover.endSyntheticInput() }

        let movedCursor = (x != nil && y != nil)
        if movedCursor {
            CGWarpMouseCursorPosition(targetPt)
            usleep(6_000)
        }

        // Cumulative remainder distribution avoids truncating small deltas (|dy| < steps) to 0
        var sentX = 0
        var sentY = 0
        let targetX = Int(round(dx))
        let targetY = Int(round(dy))

        for i in 1...totalSteps {
            if coordinator.takeover.state().paused {
                if let saved = savedPos, movedCursor && mode != "physical" {
                    CGWarpMouseCursorPosition(saved)
                }
                return (false, "paused-by-human")
            }
            let cumX = Int(round(Double(targetX) * Double(i) / Double(totalSteps)))
            let cumY = Int(round(Double(targetY) * Double(i) / Double(totalSteps)))
            let stepX = cumX - sentX
            let stepY = cumY - sentY
            sentX = cumX
            sentY = cumY

            let axes = Self.scrollWheelAxes(dx: stepX, dy: stepY)
            if let evt = CGEvent(
                scrollWheelEvent2Source: src,
                units: .pixel,
                wheelCount: UInt32(2),
                wheel1: axes.wheel1,
                wheel2: axes.wheel2,
                wheel3: Int32(0)
            ) {
                evt.location = targetPt
                evt.post(tap: .cghidEventTap)
            }
            if i < totalSteps {
                usleep(12_000)
            }
        }

        if let saved = savedPos, movedCursor && mode != "physical" {
            usleep(4_000)
            CGWarpMouseCursorPosition(saved)
        }
        let detail = "scrolled (\(targetX),\(targetY)) in \(totalSteps) steps"
        safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: ref ?? "(\(Int(targetPt.x)),\(Int(targetPt.y)))", status: "ok")
        return (true, detail)
    }

    public func performDrag(
        sessionId: String = "default",
        appName: String? = nil,
        windowId: String? = nil,
        fromPt: CGPoint,
        toPt: CGPoint,
        steps: Int = 18,
        mode: String? = nil
    ) -> (ok: Bool, detail: String) {
        if coordinator.takeover.state().paused {
            return (false, "paused-by-human")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "drag")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        let startCheck = checkPointAllowed(x: Double(fromPt.x), y: Double(fromPt.y), action: "drag-start")
        if !startCheck.allowed { return (false, startCheck.reason ?? "blocked-by-safety-guard") }
        let endCheck = checkPointAllowed(x: Double(toPt.x), y: Double(toPt.y), action: "drag-end")
        if !endCheck.allowed { return (false, endCheck.reason ?? "blocked-by-safety-guard") }
        if mode != "physical" && coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }

        if hypot(Double(toPt.x - fromPt.x), Double(toPt.y - fromPt.y)) < 1.0 {
            return (true, "drag-noop")
        }

        guard coordinator.focusGuard.tryEnter(sessionId: sessionId) else {
            return (false, "focus-locked-by-other-session")
        }
        defer { coordinator.focusGuard.exit(sessionId: sessionId) }

        guard let src = CGEventSource(stateID: .hidSystemState) else { return (false, "no-event-source") }
        let savedPos = CGEvent(source: src)?.location
        let totalSteps = max(6, min(40, steps))

        var mouseDownPosted = false
        var curPt = fromPt

        coordinator.takeover.beginSyntheticInput()
        defer {
            if mouseDownPosted,
               let up = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: curPt, mouseButton: .left) {
                up.post(tap: .cghidEventTap)
            }
            if let saved = savedPos, mode != "physical" {
                usleep(4_000)
                CGWarpMouseCursorPosition(saved)
            }
            coordinator.takeover.endSyntheticInput()
        }

        guard let down = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: fromPt, mouseButton: .left) else {
            return (false, "event-alloc-failed")
        }
        down.post(tap: .cghidEventTap)
        mouseDownPosted = true
        usleep(18_000)

        for i in 1...totalSteps {
            if coordinator.takeover.state().paused {
                return (false, "paused-by-human")
            }
            let t = CGFloat(MotionPhysics.minimumJerk(Double(i) / Double(totalSteps)))
            curPt = CGPoint(
                x: fromPt.x + (toPt.x - fromPt.x) * t,
                y: fromPt.y + (toPt.y - fromPt.y) * t
            )
            let midCheck = checkPointAllowed(x: Double(curPt.x), y: Double(curPt.y), action: "drag-mid")
            if !midCheck.allowed {
                return (false, midCheck.reason ?? "blocked-by-safety-guard")
            }
            if let dragEvt = CGEvent(mouseEventSource: src, mouseType: .leftMouseDragged, mouseCursorPosition: curPt, mouseButton: .left) {
                dragEvt.post(tap: .cghidEventTap)
            }
            usleep(8_000)
        }

        safetyGuard.recordAudit(
            action: "drag",
            sessionId: sessionId,
            target: "(\(Int(fromPt.x)),\(Int(fromPt.y)))->(\(Int(toPt.x)),\(Int(toPt.y)))",
            status: "ok"
        )
        return (true, "dragged (\(Int(fromPt.x)),\(Int(fromPt.y)))->(\(Int(toPt.x)),\(Int(toPt.y)))")
    }

    public func waitForCondition(
        sessionId: String,
        appName: String?,
        windowId: String? = nil,
        query: String?,
        role: String?,
        state: String,
        timeoutMs: Double,
        pollMs: Double,
        maxDepth: Int = 16,
        isCancelled: () -> Bool
    ) -> WaitForOutcome {
        let clampedTimeout = max(100.0, min(15_000.0, timeoutMs)) / 1000.0
        let clampedPoll = max(100.0, min(500.0, pollMs))
        let clampedDepth = max(1, min(24, maxDepth))
        let startMono = CACurrentMediaTime()
        let deadline = startMono + clampedTimeout

        guard waitForSemaphore.wait(timeout: .now() + 0.05) == .success else {
            return WaitForOutcome(satisfied: false, state: state, elapsedMs: 0, matchedCount: 0, reason: "wait-for-busy")
        }
        defer { waitForSemaphore.signal() }

        let targetAppName: String
        if let appName = appName?.trimmingCharacters(in: .whitespacesAndNewlines), !appName.isEmpty {
            targetAppName = appName
        } else if let front = NSWorkspace.shared.frontmostApplication?.localizedName {
            targetAppName = front
        } else {
            return WaitForOutcome(satisfied: false, state: state, elapsedMs: 0, matchedCount: 0, reason: "no-frontmost-app")
        }

        let normQuery = (query ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let normRole = (role ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let desiredState = state.lowercased()
        var baselineSignature: String? = nil

        while true {
            if isCancelled() {
                return WaitForOutcome(satisfied: false, state: desiredState, elapsedMs: (CACurrentMediaTime() - startMono) * 1000.0, matchedCount: 0, reason: "client-disconnected")
            }
            if coordinator.takeover.state().paused {
                return WaitForOutcome(satisfied: false, state: desiredState, elapsedMs: (CACurrentMediaTime() - startMono) * 1000.0, matchedCount: 0, reason: "paused-by-human")
            }

            let activeTargetName = (appName?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                ? (NSWorkspace.shared.frontmostApplication?.localizedName ?? targetAppName)
                : targetAppName

            let appSafety = safetyGuard.checkAppQueryAllowed(activeTargetName, action: "wait_for")
            if !appSafety.allowed {
                return WaitForOutcome(satisfied: false, state: desiredState, elapsedMs: (CACurrentMediaTime() - startMono) * 1000.0, matchedCount: 0, reason: appSafety.reason ?? "blocked-by-safety-guard")
            }

            let snap = snapshot(
                sessionId: sessionId,
                appName: activeTargetName,
                maxDepth: clampedDepth,
                maxVisited: 2000,
                interactiveOnly: true,
                ocrFallback: false,
                preferredWindowId: windowId,
                updateLatestApp: true
            )
            if let err = snap.error {
                let reason = err.contains("찾지 못했습니다") ? "app-not-running" : err
                return WaitForOutcome(satisfied: false, state: desiredState, elapsedMs: (CACurrentMediaTime() - startMono) * 1000.0, matchedCount: 0, reason: reason)
            }

            let matches = snap.elements.filter { el in
                let qOk = normQuery.isEmpty || el.name.lowercased().contains(normQuery) || el.value.lowercased().contains(normQuery)
                let rOk = normRole.isEmpty || el.role.lowercased() == normRole
                return qOk && rOk
            }

            if desiredState == "present" && !matches.isEmpty {
                let elapsed = round((CACurrentMediaTime() - startMono) * 1000.0)
                safetyGuard.recordAudit(action: "wait_for", sessionId: sessionId, target: "\(activeTargetName):\(normQuery)", status: "present")
                return WaitForOutcome(
                    satisfied: true,
                    state: "present",
                    elapsedMs: elapsed,
                    matchedCount: matches.count,
                    reason: nil,
                    matchedRef: matches[0].ref,
                    matchedBounds: matches[0].bounds
                )
            }
            if desiredState == "absent" && matches.isEmpty {
                let elapsed = round((CACurrentMediaTime() - startMono) * 1000.0)
                safetyGuard.recordAudit(action: "wait_for", sessionId: sessionId, target: "\(activeTargetName):\(normQuery)", status: "absent")
                return WaitForOutcome(satisfied: true, state: "absent", elapsedMs: elapsed, matchedCount: 0, reason: nil)
            }
            if desiredState == "changed" {
                let sig = snap.elements.map { el in
                    let bx = el.bounds.map { "\(Int($0.x / 4))" } ?? ""
                    let by = el.bounds.map { "\(Int($0.y / 4))" } ?? ""
                    return "\(el.role)|\(el.name)|\(el.value)|\(el.enabled)|\(bx),\(by)"
                }.joined(separator: ";")
                if let base = baselineSignature {
                    if sig != base {
                        let elapsed = round((CACurrentMediaTime() - startMono) * 1000.0)
                        safetyGuard.recordAudit(action: "wait_for", sessionId: sessionId, target: activeTargetName, status: "changed")
                        return WaitForOutcome(
                            satisfied: true,
                            state: "changed",
                            elapsedMs: elapsed,
                            matchedCount: matches.count,
                            reason: nil,
                            matchedRef: matches.first?.ref,
                            matchedBounds: matches.first?.bounds
                        )
                    }
                } else {
                    baselineSignature = sig
                }
            }

            let now = CACurrentMediaTime()
            if now >= deadline {
                return WaitForOutcome(satisfied: false, state: desiredState, elapsedMs: round((now - startMono) * 1000.0), matchedCount: matches.count, reason: "timeout")
            }
            let remainingMs = (deadline - now) * 1000.0
            usleep(useconds_t(min(clampedPoll, max(10.0, remainingMs)) * 1000.0))
        }
    }

    public func typeText(sessionId: String = "default", ref: String?, text: String, appName: String? = nil, windowId: String? = nil) -> (typed: Bool, reason: String?) {
        if coordinator.takeover.state().paused {
            return (false, "paused-by-human")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "type_text")
            if !s.allowed { return (false, s.reason) }
        }

        if let r = ref, let target = refStore.target(for: r, sessionId: sessionId, appName: appName, windowId: windowId), case .ax(let el) = target {
            let appCheck = safetyGuard.checkElementAllowed(el, action: "type_text")
            if !appCheck.allowed { return (false, appCheck.reason) }
            let secCheck = safetyGuard.checkSecureInputAllowed(isSecureField: isSecureElement(el), action: "type_text", sessionId: sessionId)
            if !secCheck.allowed { return (false, secCheck.reason) }

            if AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, text as CFString) == .success {
                safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: r, status: "ax-value", typedCharCount: text.count)
                return (true, nil)
            }
        } else {
            let frontCheck = safetyGuard.checkFrontmostAllowed(action: "type_text")
            if !frontCheck.allowed { return (false, frontCheck.reason) }
            let focusedSecure = focusedSystemElement().map { isSecureElement($0) } ?? false
            let secCheck = safetyGuard.checkSecureInputAllowed(isSecureField: focusedSecure, action: "type_text", sessionId: sessionId)
            if !secCheck.allowed { return (false, secCheck.reason) }
        }

        guard coordinator.focusGuard.tryEnter(sessionId: sessionId) else {
            return (false, "focus-locked-by-other-session")
        }
        defer { coordinator.focusGuard.exit(sessionId: sessionId) }

        guard let src = CGEventSource(stateID: .privateState) else { return (false, "no-event-source") }
        let utf16 = Array(text.utf16)
        let chunkSize = 16
        var offset = 0
        while offset < utf16.count {
            if coordinator.takeover.state().paused {
                return (false, "paused-by-human")
            }
            let end = min(offset + chunkSize, utf16.count)
            let chunk = Array(utf16[offset..<end])
            guard let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false) else {
                return (false, "event-alloc-failed")
            }
            down.flags = []
            up.flags = []
            down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            down.post(tap: .cghidEventTap)
            usleep(8_000)
            up.post(tap: .cghidEventTap)
            offset = end
            if offset < utf16.count {
                usleep(12_000)
            }
        }
        safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: ref ?? "focused", status: "ok", typedCharCount: text.count)
        return (true, nil)
    }

    public func pressKey(key: String, modifiers: [String], sessionId: String = "default") -> (pressed: Bool, reason: String?) {
        if coordinator.takeover.state().paused {
            return (false, "paused-by-human")
        }
        let frontCheck = safetyGuard.checkFrontmostAllowed(action: "press_key")
        if !frontCheck.allowed { return (false, frontCheck.reason) }
        let focusedSecure = focusedSystemElement().map { isSecureElement($0) } ?? false
        let secCheck = safetyGuard.checkSecureInputAllowed(isSecureField: focusedSecure, action: "press_key", sessionId: sessionId)
        if !secCheck.allowed { return (false, secCheck.reason) }

        guard coordinator.focusGuard.tryEnter(sessionId: sessionId) else {
            return (false, "focus-locked-by-other-session")
        }
        defer { coordinator.focusGuard.exit(sessionId: sessionId) }

        guard let code = KeyboardKeyMap.keyCodes[key.lowercased()],
              let src = CGEventSource(stateID: .privateState),
              let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false) else {
            return (false, "unknown-key:\(key)")
        }
        var flags: CGEventFlags = []
        for m in modifiers {
            switch m.lowercased() {
            case "cmd", "command", "meta": flags.insert(.maskCommand)
            case "shift": flags.insert(.maskShift)
            case "alt", "option": flags.insert(.maskAlternate)
            case "ctrl", "control": flags.insert(.maskControl)
            default: break
            }
        }
        down.flags = flags
        up.flags = flags
        down.post(tap: .cghidEventTap)
        usleep(12_000)
        up.post(tap: .cghidEventTap)
        safetyGuard.recordAudit(action: "press_key", sessionId: sessionId, status: "ok", key: key, modifiers: modifiers)
        return (true, nil)
    }
}
