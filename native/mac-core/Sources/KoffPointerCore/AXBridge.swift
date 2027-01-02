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
    public let rootRef: String?
    public let elements: [AxElementDTO]
    public let ocrFallbackUsed: Bool
    public let ocrMode: String?
    public let ocrCount: Int
    public let ocrError: String?
    public let ocrSkipReason: String?
    public let axWakeStatus: String?
    public let error: String?

    public init(
        appName: String,
        appPid: pid_t?,
        windowId: String?,
        windowBounds: BoundsDTO?,
        rootRef: String? = nil,
        elements: [AxElementDTO],
        ocrFallbackUsed: Bool,
        ocrMode: String? = nil,
        ocrCount: Int,
        ocrError: String?,
        ocrSkipReason: String? = nil,
        axWakeStatus: String? = nil,
        error: String?
    ) {
        self.appName = appName
        self.appPid = appPid
        self.windowId = windowId
        self.windowBounds = windowBounds
        self.rootRef = rootRef
        self.elements = elements
        self.ocrFallbackUsed = ocrFallbackUsed
        self.ocrMode = ocrMode
        self.ocrCount = ocrCount
        self.ocrError = ocrError
        self.ocrSkipReason = ocrSkipReason
        self.axWakeStatus = axWakeStatus
        self.error = error
    }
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

private struct PhysicalModeGuardStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard request.mode == "physical" else { return nil }
        return ClickExecutionOutcome(clicked: false, method: "blocked-physical-mode-disabled")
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

private struct TargetScopeGuardClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        if let trimmed = request.appName?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
            guard let targetApp = bridge.resolveTargetApp(appName: trimmed), targetApp.processIdentifier > 0 else {
                return ClickExecutionOutcome(clicked: false, method: "app-not-running")
            }
            let appCheck = bridge.safetyGuard.checkAppAllowed(AppIdentity.from(targetApp), action: "click")
            if !appCheck.allowed {
                return ClickExecutionOutcome(clicked: false, method: appCheck.reason ?? "blocked-by-safety-guard")
            }
            return nil
        }
        if request.ref == nil {
            return ClickExecutionOutcome(clicked: false, method: "non-intrusive-unsupported:missing-target-app")
        }
        return nil
    }
}

private struct AxFocusInputClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        if let ref = request.ref {
            guard let target = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId) else {
                return nil
            }
            guard case .ax(let el) = target else { return nil } // Skip AX focus for .ocr targets
            let outcome = bridge.focusTextInputIfApplicable(el, sessionId: request.sessionId)
            if outcome.handled {
                let method = outcome.method == "ax-press" ? "ax-ref" : outcome.method
                return ClickExecutionOutcome(clicked: outcome.focused, method: method)
            }
            return nil
        }
        guard let pid = bridge.resolvedAppPid(appName: request.appName), pid > 0 else {
            return nil
        }
        if let outcome = bridge.focusInputAtPosition(x: request.x, y: request.y, pid: pid, sessionId: request.sessionId) {
            return ClickExecutionOutcome(clicked: outcome.focused, method: outcome.method)
        }
        return nil
    }
}

private struct AxRefClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard let ref = request.ref else { return nil }
        guard case .ax(let el) = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId) else {
            return nil // Skip AX press for .ocr targets
        }
        let outcome = bridge.performSemanticClick(el, defaultMethod: "ax-ref")
        if AXBridge.shouldShortCircuitClickStrategy(method: outcome.method) {
            return ClickExecutionOutcome(clicked: false, method: outcome.method)
        }
        guard outcome.clicked else { return nil }
        return ClickExecutionOutcome(clicked: true, method: outcome.method)
    }
}

private struct AxPositionClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        var targetPid = bridge.resolvedAppPid(appName: request.appName)
        if let ref = request.ref,
           let target = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId) {
            if target.isOcr {
                return nil // Do not let background Canvas swallow .ocr clicks
            }
            if targetPid == nil, case .ax(let el) = target {
                var elPid: pid_t = 0
                if AXUIElementGetPid(el, &elPid) == .success && elPid > 0 {
                    targetPid = elPid
                }
            }
        }
        guard let pid = targetPid, pid > 0 else { return nil }
        let outcome = bridge.pressElementAtPosition(x: request.x, y: request.y, pid: pid)
        if AXBridge.shouldShortCircuitClickStrategy(method: outcome.method) {
            return ClickExecutionOutcome(clicked: false, method: outcome.method)
        }
        guard outcome.clicked else { return nil }
        return ClickExecutionOutcome(clicked: true, method: outcome.method)
    }
}

private struct HumanYieldGuardClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        guard bridge.coordinator.takeover.state().humanActive else { return nil }
        return ClickExecutionOutcome(clicked: false, method: "yielded-to-human")
    }
}

private struct NonIntrusiveUnsupportedClickStrategy: ClickStrategy {
    func attempt(_ request: ClickExecutionRequest, bridge: AXBridge) -> ClickExecutionOutcome? {
        var isOcrTarget = false
        if let ref = request.ref,
           let target = bridge.refStore.target(for: ref, sessionId: request.sessionId, appName: request.appName, windowId: request.windowId),
           target.isOcr {
            isOcrTarget = true
        }
        return ClickExecutionOutcome(
            clicked: false,
            method: isOcrTarget ? "non-intrusive-unsupported:ocr-target" : "non-intrusive-unsupported:click"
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
    private let warpGuardLock = NSLock()
    private var warpedTargetKeys = Set<String>()
    private var focusStealTargetKeys = Set<String>()
    private let axWakeLock = NSLock()
    private var axWokenPidOrder: [pid_t] = []
    private var axWokenPids = Set<pid_t>()
    private let axWakeCacheLimit = 64

    public static let knownChromiumBundlePrefixes: [String] = [
        "com.microsoft.vscode",
        "com.todesktop.",
        "com.tinyspeck.slackmacgap",
        "com.hnc.discord",
        "notion.id",
        "com.figma.desktop",
        "com.linear",
        "com.spotify.client",
        "com.electron.",
        "com.github.atom",
        "md.obsidian",
        "com.postmanlabs.mac",
        "com.google.chrome",
        "com.brave.browser",
        "com.microsoft.edgemac",
        "company.thebrowser.browser",
        "com.vivaldi.vivaldi",
        "com.operasoftware.opera",
        "org.chromium.chromium",
        "com.exafunction.windsurf",
        "com.cursor.cursor",
        "com.google.antigravity"
    ]

    public static func isKnownChromiumBundleId(_ bundleId: String?) -> Bool {
        guard let raw = bundleId?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !raw.isEmpty else {
            return false
        }
        return knownChromiumBundlePrefixes.contains { prefix in
            raw == prefix || raw.hasPrefix(prefix)
        }
    }

    private static let blindContainerRoles: Set<String> = [
        "AXGroup", "AXWebArea", "AXScrollArea", "AXSplitGroup", "AXLayoutArea",
        "AXUnknown", "AXImage", "AXCanvas"
    ]

    private static let editorRoles: Set<String> = [
        "textarea", "textfield", "searchfield", "securetextfield"
    ]

    /// Decides whether `ocrMode: "auto"` should invoke Vision OCR.
    /// Triggers when:
    /// 1) An explicit `ocrRegion` is supplied, OR
    /// 2) AX yielded fewer than 5 elements (sparse/Metal/Canvas window), OR
    /// 3) A large container (>= 45% of window area) contains fewer than 3 interactive elements
    ///    and is not already covered by an accessible text editor (>= 30% of container area).
    public static func shouldTriggerAutoOcr(
        elements: [AxElementDTO],
        windowBounds: BoundsDTO?,
        largeContainerBounds: [BoundsDTO],
        hasRegion: Bool
    ) -> Bool {
        if hasRegion { return true }
        if elements.count < 5 { return true }
        guard let wb = windowBounds else { return false }
        let winArea = wb.width * wb.height
        guard winArea > 1.0 else { return false }

        for container in largeContainerBounds {
            let area = container.width * container.height
            guard area > 1.0, area / winArea >= 0.45 else { continue }
            let cRect = CGRect(x: container.x, y: container.y, width: container.width, height: container.height)
            var insideCount = 0
            var hasLargeEditor = false
            for el in elements {
                guard let b = el.bounds, b.width > 0, b.height > 0 else { continue }
                let cx = b.x + b.width * 0.5
                let cy = b.y + b.height * 0.5
                if cRect.contains(CGPoint(x: cx, y: cy)) {
                    insideCount += 1
                    if editorRoles.contains(el.role.lowercased()) {
                        let elArea = b.width * b.height
                        if elArea / area >= 0.30 {
                            hasLargeEditor = true
                            break
                        }
                    }
                    if insideCount >= 3 { break }
                }
            }
            if !hasLargeEditor && insideCount < 3 {
                return true
            }
        }
        return false
    }

    private func isPidWoken(_ pid: pid_t) -> Bool {
        axWakeLock.lock()
        defer { axWakeLock.unlock() }
        return axWokenPids.contains(pid)
    }

    private func markPidWoken(_ pid: pid_t) {
        axWakeLock.lock()
        defer { axWakeLock.unlock() }
        if axWokenPids.contains(pid) {
            axWokenPidOrder.removeAll { $0 == pid }
            axWokenPidOrder.append(pid)
            return
        }
        axWokenPids.insert(pid)
        axWokenPidOrder.append(pid)
        while axWokenPidOrder.count > axWakeCacheLimit {
            let evicted = axWokenPidOrder.removeFirst()
            axWokenPids.remove(evicted)
        }
    }

    private func attemptElectronAxWake(
        appEl: AXUIElement,
        pid: pid_t,
        forceEnhanced: Bool
    ) -> Bool {
        let manualRes = AXUIElementSetAttributeValue(
            appEl,
            "AXManualAccessibility" as CFString,
            kCFBooleanTrue
        )
        var enhancedOk = false
        if forceEnhanced {
            let enhRes = AXUIElementSetAttributeValue(
                appEl,
                "AXEnhancedUserInterface" as CFString,
                kCFBooleanTrue
            )
            enhancedOk = (enhRes == .success)
        }
        let ok = (manualRes == .success) || enhancedOk
        if ok {
            markPidWoken(pid)
        }
        return ok
    }

    public static func didTargetWarpPhysicalCursor(
        before: CGPoint?,
        after: CGPoint?,
        targetBounds: BoundsDTO?,
        elapsedMs: Double
    ) -> Bool {
        guard let before = before, let after = after, let bounds = targetBounds else { return false }
        guard elapsedMs <= 120.0 else { return false }
        let dist = hypot(Double(after.x - before.x), Double(after.y - before.y))
        guard dist > 2.0 else { return false }
        let rect = CGRect(x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height)
            .insetBy(dx: -4.0, dy: -4.0)
        return rect.contains(after) && !rect.contains(before)
    }

    public static func didTargetStealForegroundFocus(
        beforeFrontPid: pid_t?,
        afterFrontPid: pid_t?,
        targetPid: pid_t,
        elapsedMs: Double
    ) -> Bool {
        guard targetPid > 0, elapsedMs <= 350.0,
              let before = beforeFrontPid, before > 0, before != targetPid,
              let after = afterFrontPid else {
            return false
        }
        return after == targetPid
    }

    private func warpKey(pid: pid_t, bounds: BoundsDTO?) -> String? {
        guard pid > 0, let b = bounds else { return nil }
        return "\(pid):\(Int(b.x / 8.0)):\(Int(b.y / 8.0))"
    }

    private func isTargetWarpBlocked(_ key: String?) -> Bool {
        guard let key = key else { return false }
        warpGuardLock.lock()
        defer { warpGuardLock.unlock() }
        return warpedTargetKeys.contains(key)
    }

    private func recordWarpedTarget(_ key: String?) {
        guard let key = key else { return }
        warpGuardLock.lock()
        warpedTargetKeys.insert(key)
        warpGuardLock.unlock()
    }

    private func isTargetFocusStealBlocked(_ key: String?) -> Bool {
        guard let key = key else { return false }
        warpGuardLock.lock()
        defer { warpGuardLock.unlock() }
        return focusStealTargetKeys.contains(key)
    }

    private func recordFocusStealTarget(_ key: String?) {
        guard let key = key else { return }
        warpGuardLock.lock()
        focusStealTargetKeys.insert(key)
        warpGuardLock.unlock()
    }

    private func currentFrontmostPid() -> pid_t? {
        guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier, pid > 0 else {
            return nil
        }
        return pid
    }

    private func isWindowCurrentlyFocused(pid: pid_t, windowId: String) -> Bool {
        guard pid > 0, !windowId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return false
        }
        guard let targetWin = resolveScrollWindow(pid: pid, windowId: windowId) else {
            return false
        }
        let appEl = AXUIElementCreateApplication(pid)
        var focusedRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &focusedRef) == .success,
              let focusedWin = Self.castAXElement(focusedRef) else {
            return false
        }
        return CFEqual(targetWin, focusedWin)
    }

    private func isUserFrontmostPid(_ pid: pid_t) -> Bool {
        guard pid > 0 else { return false }
        return NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    }

    private let clickPipeline: [ClickStrategy] = [
        PauseGuardClickStrategy(),
        PhysicalModeGuardStrategy(),
        SafetyGuardClickStrategy(),
        TargetScopeGuardClickStrategy(),
        AxFocusInputClickStrategy(),
        AxRefClickStrategy(),
        AxPositionClickStrategy(),
        HumanYieldGuardClickStrategy(),
        NonIntrusiveUnsupportedClickStrategy()
    ]

    private let interactiveRoles: Set<String> = [
        "AXButton", "AXTextField", "AXTextArea", "AXSearchField", "AXSecureTextField",
        "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXComboBox", "AXLink",
        "AXMenuItem", "AXSlider", "AXIncrementor", "AXTab", "AXDisclosureTriangle",
        "AXSegmentedControl", "AXMenuButton", "AXMenuBarItem", "AXSwitch", "AXColorWell"
    ]

    public static func semanticActionOrder(forRole role: String) -> [String] {
        switch role {
        case "AXPopUpButton", "AXMenuButton", "AXMenuBarItem", "AXComboBox":
            // Omit kAXShowMenuAction on regular click to prevent modal Carbon/AppKit mouse capture.
            return [kAXPressAction as String, kAXPickAction as String, kAXConfirmAction as String]
        case "AXMenuItem":
            return [kAXPressAction as String, kAXPickAction as String, kAXConfirmAction as String]
        case "AXSlider", "AXIncrementor":
            return [kAXPressAction as String, kAXIncrementAction as String, kAXConfirmAction as String]
        default:
            return [kAXPressAction as String, kAXConfirmAction as String, kAXPickAction as String]
        }
    }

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

    public func requestPermissions(
        promptAccessibility: Bool = true,
        promptScreenRecording: Bool = false
    ) -> [String: Any] {
        let env = ProcessInfo.processInfo.environment
        let suppress = env["KOFF_POINTER_NO_TCC_PROMPT"] == "1" || env["KOFF_POINTER_HEADLESS"] == "1"
        var promptedAccessibility = false
        var promptedScreenRecording = false

        if promptAccessibility && !accessibilityGranted() && !suppress {
            promptedAccessibility = true
            let runPrompt = {
                let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                _ = AXIsProcessTrustedWithOptions(options)
            }
            if Thread.isMainThread {
                runPrompt()
            } else {
                DispatchQueue.main.sync(execute: runPrompt)
            }
        }

        if promptScreenRecording && !screenRecordingGranted() && !suppress {
            promptedScreenRecording = true
            _ = CGRequestScreenCaptureAccess()
        }

        return [
            "accessibilityGranted": accessibilityGranted(),
            "screenRecordingGranted": screenRecordingGranted(),
            "promptedAccessibility": promptedAccessibility,
            "promptedScreenRecording": promptedScreenRecording,
            "bundleIdentifier": Bundle.main.bundleIdentifier ?? "com.koff-pointer.daemon",
            "bundlePath": Bundle.main.bundlePath,
        ]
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

    public func launchApp(name: String, activate: Bool = false) -> (launched: Bool, reason: String?) {
        if activate {
            return (false, "blocked-foreground-activation")
        }
        let safety = safetyGuard.checkAppQueryAllowed(name, action: "launch_app")
        if !safety.allowed {
            return (false, safety.reason)
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = ["-g", "-a", name]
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

    private func focusedElement(forPid pid: pid_t) -> AXUIElement? {
        guard pid > 0 else { return nil }
        let appEl = AXUIElementCreateApplication(pid)
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appEl, kAXFocusedUIElementAttribute as CFString, &ref) == .success else {
            return nil
        }
        return Self.castAXElement(ref)
    }

    private func elementAtPosition(x: Double, y: Double, pid: pid_t) -> AXUIElement? {
        guard pid > 0 else { return nil }
        let appEl = AXUIElementCreateApplication(pid)
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(appEl, Float(x), Float(y), &hit) == .success else {
            return nil
        }
        return hit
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

    func resolveTargetApp(appName: String?) -> NSRunningApplication? {
        guard let name = appName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else {
            return nil
        }
        return NSWorkspace.shared.runningApplications.first(where: {
            $0.activationPolicy == .regular && matchesApp($0, query: name)
        }) ?? NSWorkspace.shared.runningApplications.first(where: {
            matchesApp($0, query: name)
        })
    }

    public func resolvedAppPid(appName: String?) -> pid_t? {
        guard let app = resolveTargetApp(appName: appName), app.processIdentifier > 0 else {
            return nil
        }
        return app.processIdentifier
    }

    private func validateWindowIfProvided(pid: pid_t, windowId: String?) -> Bool {
        guard let raw = windowId?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return true
        }
        guard let targetWid = CGWindowID(raw) else {
            return false
        }
        return publicWindows(for: pid).contains(where: { $0.id == targetWid })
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
        maxDepth: Int? = nil,
        maxVisited: Int = 2000,
        interactiveOnly: Bool = true,
        ocrFallback: Bool = false,
        preferredWindowId: String? = nil,
        updateLatestApp: Bool = true,
        rootRef: String? = nil,
        ocrMode: String? = nil,
        ocrRegion: BoundsDTO? = nil,
        axWake: String? = nil
    ) -> SnapshotOutcome {
        let trimmedRootRef = rootRef?.trimmingCharacters(in: .whitespacesAndNewlines)
        let isSubtree = (trimmedRootRef?.isEmpty == false)
        let trimmedPref = preferredWindowId?.trimmingCharacters(in: .whitespacesAndNewlines)

        let normalizedOcrMode: String = {
            if let raw = ocrMode?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
               raw == "off" || raw == "auto" || raw == "force" {
                return raw
            }
            if ocrRegion != nil {
                return "force"
            }
            return ocrFallback ? "auto" : "off"
        }()

        let normalizedAxWake: String = {
            if let raw = axWake?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
               raw == "off" || raw == "auto" || raw == "force" {
                return raw
            }
            return "auto"
        }()

        guard accessibilityGranted() else {
            return SnapshotOutcome(
                appName: appName, appPid: nil, windowId: nil, windowBounds: nil,
                rootRef: isSubtree ? trimmedRootRef : nil,
                elements: [], ocrFallbackUsed: false, ocrMode: normalizedOcrMode, ocrCount: 0, ocrError: nil,
                error: "macOS 손쉬운 사용(Accessibility) 권한이 필요합니다. 'koff-pointer permissions'를 실행해 열린 창에서 'KoffPointer' 스위치 1개만 켜 주세요."
            )
        }

        // Fail-closed rootRef validation even before resolving window if ref is OCR or missing.
        var subtreeRootEl: AXUIElement? = nil
        if let rRef = trimmedRootRef, !rRef.isEmpty {
            guard let cached = refStore.target(
                for: rRef,
                sessionId: sessionId,
                appName: appName,
                windowId: trimmedPref
            ) else {
                let reason = refStore.diagnoseMiss(
                    for: rRef,
                    sessionId: sessionId,
                    appName: appName,
                    windowId: trimmedPref
                )
                return SnapshotOutcome(
                    appName: appName, appPid: nil, windowId: trimmedPref, windowBounds: nil,
                    rootRef: rRef,
                    elements: [], ocrFallbackUsed: false, ocrMode: normalizedOcrMode, ocrCount: 0, ocrError: nil,
                    error: "root-ref-\(reason): \(rRef)"
                )
            }
            switch cached {
            case .ax(let axEl):
                subtreeRootEl = axEl
            case .ocr:
                return SnapshotOutcome(
                    appName: appName, appPid: nil, windowId: trimmedPref, windowBounds: nil,
                    rootRef: rRef,
                    elements: [], ocrFallbackUsed: false, ocrMode: normalizedOcrMode, ocrCount: 0, ocrError: nil,
                    error: "root-ref-requires-ax: \(rRef)"
                )
            }
        }

        guard let target = resolveTargetApp(appName: appName) else {
            return SnapshotOutcome(
                appName: appName, appPid: nil, windowId: nil, windowBounds: nil,
                rootRef: isSubtree ? trimmedRootRef : nil,
                elements: [], ocrFallbackUsed: false, ocrMode: normalizedOcrMode, ocrCount: 0, ocrError: nil,
                error: "실행 중인 앱을 찾지 못했습니다: \(appName)"
            )
        }

        let safety = safetyGuard.checkAppAllowed(AppIdentity.from(target), action: "snapshot")
        if !safety.allowed {
            return SnapshotOutcome(
                appName: appName, appPid: target.processIdentifier, windowId: nil, windowBounds: nil,
                rootRef: isSubtree ? trimmedRootRef : nil,
                elements: [], ocrFallbackUsed: false, ocrMode: normalizedOcrMode, ocrCount: 0, ocrError: nil,
                error: safety.reason ?? "blocked-by-safety-guard"
            )
        }

        let appEl = AXUIElementCreateApplication(target.processIdentifier)
        let isChromium = Self.isKnownChromiumBundleId(target.bundleIdentifier)
        let wasWoken = isPidWoken(target.processIdentifier)
        var didWakeNow = false
        var axWakeStatus: String? = nil

        if normalizedAxWake == "force" || (normalizedAxWake == "auto" && isChromium && !wasWoken) {
            if attemptElectronAxWake(
                appEl: appEl,
                pid: target.processIdentifier,
                forceEnhanced: normalizedAxWake == "force"
            ) {
                didWakeNow = true
                axWakeStatus = "woken"
            }
        } else if normalizedAxWake != "off" && wasWoken {
            axWakeStatus = "cached"
        }

        var rootEl: AXUIElement = appEl
        var resolvedWid: String? = nil
        var viewportBounds: BoundsDTO? = nil
        var resolvedWidNum: CGWindowID? = nil

        if let pref = trimmedPref, !pref.isEmpty {
            guard let targetWid = CGWindowID(pref),
                  let cgWin = publicWindows(for: target.processIdentifier).first(where: { $0.id == targetWid }) else {
                return SnapshotOutcome(
                    appName: appName, appPid: target.processIdentifier, windowId: nil, windowBounds: nil,
                    rootRef: isSubtree ? trimmedRootRef : nil,
                    elements: [], ocrFallbackUsed: false, ocrMode: normalizedOcrMode, ocrCount: 0, ocrError: nil,
                    axWakeStatus: axWakeStatus,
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
                    rootRef: isSubtree ? trimmedRootRef : nil,
                    elements: [], ocrFallbackUsed: false, ocrMode: normalizedOcrMode, ocrCount: 0, ocrError: nil,
                    axWakeStatus: axWakeStatus,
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

        let traversalRoot: AXUIElement = subtreeRootEl ?? rootEl
        let subtreeBounds: BoundsDTO? = subtreeRootEl.flatMap { boundsAttr($0) }
        let classifyViewport: BoundsDTO? = {
            guard let sb = subtreeBounds, let wb = viewportBounds else {
                return subtreeBounds ?? viewportBounds
            }
            let inter = CGRect(x: sb.x, y: sb.y, width: sb.width, height: sb.height)
                .intersection(CGRect(x: wb.x, y: wb.y, width: wb.width, height: wb.height))
            if inter.isNull || inter.isEmpty { return wb }
            return BoundsDTO(x: Double(inter.minX), y: Double(inter.minY), width: Double(inter.width), height: Double(inter.height))
        }()

        // Bounded BFS with cycle detection and wall-clock budget (2500ms)
        let effectiveMaxDepth = max(
            1,
            min(24, maxDepth ?? ((isChromium && normalizedAxWake != "off" && !isSubtree) ? 18 : 8))
        )
        let visitCap = max(50, min(8000, maxVisited))
        let elementCap = 260
        let winArea = viewportBounds.map { $0.width * $0.height } ?? 0.0

        func runBfs(budgetSec: Double) -> (
            inViewport: [(AxElementDTO, AXUIElement)],
            outViewport: [(AxElementDTO, AXUIElement)],
            largeContainers: [BoundsDTO]
        ) {
            let deadline = CACurrentMediaTime() + budgetSec
            var queue: [(el: AXUIElement, depth: Int)] = [(traversalRoot, 0)]
            var head = 0
            let seen = NSMutableSet()

            var inViewport: [(AxElementDTO, AXUIElement)] = []
            var outViewport: [(AxElementDTO, AXUIElement)] = []
            var largeContainers: [BoundsDTO] = []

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

                if depth >= 1,
                   winArea > 1.0,
                   largeContainers.count < 12,
                   Self.blindContainerRoles.contains(role),
                   let b = bounds,
                   (b.width * b.height) / winArea >= 0.45 {
                    largeContainers.append(b)
                }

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
                    if rectsIntersect(bounds, classifyViewport) {
                        inViewport.append((dto, el))
                    } else {
                        outViewport.append((dto, el))
                    }
                    if inViewport.count >= elementCap {
                        break
                    }
                }

                if depth < effectiveMaxDepth {
                    for child in childrenOf(el) {
                        if !seen.contains(child) {
                            queue.append((child, depth + 1))
                        }
                    }
                }
            }
            return (inViewport, outViewport, largeContainers)
        }

        var bfs = runBfs(budgetSec: 2.5)

        // Opportunistic & cold-wake bounded backoff (150ms -> 300ms -> 600ms) for Electron/Chromium apps
        if !isSubtree && normalizedAxWake != "off" && (bfs.inViewport.count + bfs.outViewport.count) < 5 {
            if !didWakeNow && !wasWoken {
                if attemptElectronAxWake(
                    appEl: appEl,
                    pid: target.processIdentifier,
                    forceEnhanced: normalizedAxWake == "force"
                ) {
                    didWakeNow = true
                }
            }
            if didWakeNow {
                let backoffsUs: [useconds_t] = [150_000, 300_000, 600_000]
                var materialized = false
                for delayUs in backoffsUs {
                    usleep(delayUs)
                    let retry = runBfs(budgetSec: 1.0)
                    if (retry.inViewport.count + retry.outViewport.count) > (bfs.inViewport.count + bfs.outViewport.count) {
                        bfs = retry
                    }
                    if (bfs.inViewport.count + bfs.outViewport.count) >= 5 {
                        materialized = true
                        break
                    }
                }
                axWakeStatus = materialized ? "woken-materialized" : "woken-empty"
            }
        } else if didWakeNow && (bfs.inViewport.count + bfs.outViewport.count) >= 5 {
            axWakeStatus = "woken-materialized"
        }

        let ordered = Array((bfs.inViewport + bfs.outViewport).prefix(elementCap))
        var results: [AxElementDTO] = []
        var storeEntries: [String: CachedTarget] = [:]
        let refPrefix = isSubtree ? "@s" : "@e"

        for (idx, (dto, el)) in ordered.enumerated() {
            let ref = "\(refPrefix)\(idx + 1)"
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

        let scopeWindowId = preferredWindowId ?? resolvedWid
        if isSubtree {
            refStore.mergeSubtreeEntries(
                sessionId: sessionId,
                appName: appName,
                entries: storeEntries,
                windowId: scopeWindowId,
                setLatest: updateLatestApp
            )
        } else {
            refStore.replaceScope(
                sessionId: sessionId,
                appName: appName,
                entries: storeEntries,
                windowId: scopeWindowId,
                setLatest: updateLatestApp
            )
        }

        var ocrUsed = false
        var ocrCount = 0
        var ocrError: String? = nil
        var ocrSkipReason: String? = nil
        let effectiveOcrRegion: BoundsDTO? = ocrRegion ?? (isSubtree ? subtreeBounds : nil)

        var shouldRunOcr = false
        if normalizedOcrMode == "force" {
            shouldRunOcr = true
        } else if normalizedOcrMode == "auto" {
            shouldRunOcr = Self.shouldTriggerAutoOcr(
                elements: results,
                windowBounds: viewportBounds,
                largeContainerBounds: bfs.largeContainers,
                hasRegion: effectiveOcrRegion != nil
            )
            if !shouldRunOcr {
                ocrSkipReason = "not-needed-dense-ax"
            }
        }

        if shouldRunOcr {
            let prefWidNum = trimmedPref.flatMap { UInt32($0) } ?? resolvedWidNum
            let ocr = ocrBridge.extractTextElements(
                targetPid: target.processIdentifier,
                preferredWindowId: prefWidNum,
                ocrRegion: effectiveOcrRegion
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
                    windowId: scopeWindowId,
                    setLatest: updateLatestApp
                )
            }
        }

        return SnapshotOutcome(
            appName: appName,
            appPid: target.processIdentifier,
            windowId: resolvedWid,
            windowBounds: viewportBounds,
            rootRef: isSubtree ? trimmedRootRef : nil,
            elements: results,
            ocrFallbackUsed: ocrUsed,
            ocrMode: normalizedOcrMode,
            ocrCount: ocrCount,
            ocrError: ocrError,
            ocrSkipReason: ocrSkipReason,
            axWakeStatus: axWakeStatus,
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

    public static func shouldShortCircuitClickStrategy(method: String) -> Bool {
        return method == "blocked-target-warped-cursor" ||
               method.hasPrefix("blocked-") ||
               method == "non-intrusive-unsupported:frontmost-focus-protected"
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
        var elPid: pid_t = 0
        guard AXUIElementGetPid(el, &elPid) == .success, elPid > 0 else {
            return (false, false, "")
        }
        if coordinator.takeover.state().humanActive && isUserFrontmostPid(elPid) {
            return (true, false, "yielded-to-human")
        }
        if isAttrSettable(el, kAXValueAttribute) || isAttrSettable(el, kAXSelectedTextAttribute) {
            return (true, true, "ax-value-ready")
        }
        if isUserFrontmostPid(elPid) {
            return (true, false, "non-intrusive-unsupported:frontmost-focus-protected")
        }
        return (true, true, "ax-pid-input-ready")
    }

    func focusInputAtPosition(x: Double, y: Double, pid: pid_t, sessionId: String) -> (focused: Bool, method: String)? {
        guard let el = elementAtPosition(x: x, y: y, pid: pid) else {
            return nil
        }
        let res = focusTextInputIfApplicable(el, sessionId: sessionId)
        if res.handled {
            let method: String
            if res.method == "ax-focus" {
                method = "ax-focus-position"
            } else if res.method == "ax-press" {
                method = "ax-position"
            } else {
                method = res.method
            }
            return (res.focused, method)
        }
        return nil
    }

    func pressElementAtPosition(x: Double, y: Double, pid: pid_t) -> (clicked: Bool, method: String) {
        guard let el = elementAtPosition(x: x, y: y, pid: pid) else {
            return (false, "")
        }
        return performSemanticClick(el, defaultMethod: "ax-position")
    }

    private func parentElement(of el: AXUIElement) -> AXUIElement? {
        var parentRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXParentAttribute as CFString, &parentRef) == .success else {
            return nil
        }
        return Self.castAXElement(parentRef)
    }

    private func isAttrSettable(_ el: AXUIElement, _ attr: String) -> Bool {
        var settable: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(el, attr as CFString, &settable) == .success && settable.boolValue
    }

    func performSemanticClick(_ startEl: AXUIElement, defaultMethod: String) -> (clicked: Bool, method: String) {
        var elPid: pid_t = 0
        AXUIElementGetPid(startEl, &elPid)
        let elBounds = boundsAttr(startEl)
        let wKey = warpKey(pid: elPid, bounds: elBounds)
        if isTargetWarpBlocked(wKey) {
            return (false, "blocked-target-warped-cursor")
        }
        if isTargetFocusStealBlocked(wKey) {
            return (false, "blocked-target-stole-focus")
        }

        let humanActiveBefore = coordinator.takeover.state().humanActive
        let beforePt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
        let beforeFrontPid = currentFrontmostPid()
        let startMono = CACurrentMediaTime()

        _ = AXUIElementPerformAction(startEl, "AXScrollToVisible" as CFString)

        var outcome: (clicked: Bool, method: String) = (false, "")
        var current: AXUIElement? = startEl
        outerLoop: for _ in 0..<4 {
            guard let el = current else { break }
            let role = stringAttr(el, kAXRoleAttribute)
            let actions = Self.semanticActionOrder(forRole: role)
            for act in actions {
                if AXUIElementPerformAction(el, act as CFString) == .success {
                    if act == (kAXIncrementAction as String) {
                        outcome = (true, "ax-increment")
                    } else {
                        outcome = (true, defaultMethod)
                    }
                    break outerLoop
                }
            }
            current = parentElement(of: el)
        }

        // Attribute-level non-intrusive semantic fallbacks (walk startEl + 2 parents)
        if !outcome.clicked {
            current = startEl
            for _ in 0..<3 {
                guard let el = current else { break }
                let role = stringAttr(el, kAXRoleAttribute)

                if (role == "AXCheckBox" || role == "AXSwitch") && isAttrSettable(el, kAXValueAttribute) {
                    var valRef: CFTypeRef?
                    if AXUIElementCopyAttributeValue(el, kAXValueAttribute as CFString, &valRef) == .success,
                       let num = valRef as? NSNumber {
                        let next = num.intValue == 0 ? 1 : 0
                        if AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, NSNumber(value: next)) == .success {
                            outcome = (true, "ax-toggle")
                            break
                        }
                    }
                }

                if (role == "AXDisclosureTriangle" || role == "AXRow") && isAttrSettable(el, kAXDisclosingAttribute) {
                    var valRef: CFTypeRef?
                    let currentBool = (AXUIElementCopyAttributeValue(el, kAXDisclosingAttribute as CFString, &valRef) == .success)
                        ? ((valRef as? Bool) ?? false)
                        : false
                    let nextVal: CFBoolean = currentBool ? kCFBooleanFalse : kCFBooleanTrue
                    if AXUIElementSetAttributeValue(el, kAXDisclosingAttribute as CFString, nextVal) == .success {
                        outcome = (true, "ax-disclose")
                        break
                    }
                }

                if (role == "AXTab" || role == "AXRadioButton" || role == "AXRow") && isAttrSettable(el, kAXSelectedAttribute) {
                    if AXUIElementSetAttributeValue(el, kAXSelectedAttribute as CFString, kCFBooleanTrue) == .success {
                        outcome = (true, "ax-select")
                        break
                    }
                }

                current = parentElement(of: el)
            }
        }

        let elapsedMs = (CACurrentMediaTime() - startMono) * 1000.0
        let afterPt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
        if Self.didTargetWarpPhysicalCursor(before: beforePt, after: afterPt, targetBounds: elBounds, elapsedMs: elapsedMs) {
            recordWarpedTarget(wKey)
            return (false, "blocked-target-warped-cursor")
        }
        let afterFrontPid = currentFrontmostPid()
        if Self.didTargetStealForegroundFocus(beforeFrontPid: beforeFrontPid, afterFrontPid: afterFrontPid, targetPid: elPid, elapsedMs: elapsedMs) {
            recordFocusStealTarget(wKey)
            return (false, "blocked-target-stole-focus")
        }
        return outcome
    }

    private func performActionWalkingParents(_ startEl: AXUIElement, actions: [String]) -> Bool {
        var current: AXUIElement? = startEl
        for _ in 0..<4 {
            guard let el = current else { break }
            for act in actions {
                if AXUIElementPerformAction(el, act as CFString) == .success {
                    return true
                }
            }
            current = parentElement(of: el)
        }
        return false
    }

    func pressElementWalkingParents(_ startEl: AXUIElement) -> Bool {
        performActionWalkingParents(startEl, actions: [kAXPressAction as String, kAXConfirmAction as String, kAXPickAction as String])
    }

    private func confirmElementWalkingParents(_ startEl: AXUIElement) -> Bool {
        performActionWalkingParents(startEl, actions: [kAXConfirmAction as String, "AXOpen"])
    }

    private func showMenuWalkingParents(_ startEl: AXUIElement) -> Bool {
        performActionWalkingParents(startEl, actions: [kAXShowMenuAction as String])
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
        if mode == "physical" {
            return (false, "blocked-physical-mode-disabled")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "double_click")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        if let ref = ref, case .ax(let el) = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
            let res = safetyGuard.checkElementAllowed(el, action: "double_click")
            if !res.allowed { return (false, res.reason ?? "blocked-by-safety-guard") }
        }
        let ptCheck = checkPointAllowed(x: x, y: y, action: "double_click")
        if !ptCheck.allowed { return (false, ptCheck.reason ?? "blocked-by-safety-guard") }

        var targetPid: pid_t? = nil
        let trimmedApp = appName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedApp.isEmpty {
            guard let targetApp = resolveTargetApp(appName: trimmedApp), targetApp.processIdentifier > 0 else {
                return (false, "app-not-running")
            }
            let appSafety = safetyGuard.checkAppAllowed(AppIdentity.from(targetApp), action: "double_click")
            if !appSafety.allowed { return (false, appSafety.reason ?? "blocked-by-safety-guard") }
            targetPid = targetApp.processIdentifier
        } else if ref == nil {
            return (false, "non-intrusive-unsupported:missing-target-app")
        }

        var isOcrTarget = false
        var targetAxEl: AXUIElement? = nil
        if let ref = ref,
           let target = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
            switch target {
            case .ax(let el):
                targetAxEl = el
            case .ocr:
                isOcrTarget = true
            }
        } else if ref == nil, let pid = targetPid {
            targetAxEl = elementAtPosition(x: x, y: y, pid: pid)
        }

        if let el = targetAxEl {
            var elPid: pid_t = targetPid ?? 0
            if elPid <= 0 { AXUIElementGetPid(el, &elPid) }
            let elBounds = boundsAttr(el)
            let wKey = warpKey(pid: elPid, bounds: elBounds)
            if isTargetWarpBlocked(wKey) {
                return (false, "blocked-target-warped-cursor")
            }
            if isTargetFocusStealBlocked(wKey) {
                return (false, "blocked-target-stole-focus")
            }
            let humanActiveBefore = coordinator.takeover.state().humanActive
            let beforePt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
            let beforeFrontPid = currentFrontmostPid()
            let startMono = CACurrentMediaTime()
            let confirmed = confirmElementWalkingParents(el)
            let elapsedMs = (CACurrentMediaTime() - startMono) * 1000.0
            let afterPt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
            if Self.didTargetWarpPhysicalCursor(before: beforePt, after: afterPt, targetBounds: elBounds, elapsedMs: elapsedMs) {
                recordWarpedTarget(wKey)
                safetyGuard.recordAudit(action: "double_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: "blocked-target-warped-cursor")
                return (false, "blocked-target-warped-cursor")
            }
            if Self.didTargetStealForegroundFocus(beforeFrontPid: beforeFrontPid, afterFrontPid: currentFrontmostPid(), targetPid: elPid, elapsedMs: elapsedMs) {
                recordFocusStealTarget(wKey)
                safetyGuard.recordAudit(action: "double_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: "blocked-target-stole-focus")
                return (false, "blocked-target-stole-focus")
            }
            if confirmed {
                safetyGuard.recordAudit(action: "double_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: "ax-confirm")
                return (true, "ax-confirm")
            }
        }

        if coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        let method = isOcrTarget ? "non-intrusive-unsupported:ocr-target" : "non-intrusive-unsupported:double_click"
        safetyGuard.recordAudit(action: "double_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: method)
        return (false, method)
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
        if mode == "physical" {
            return (false, "blocked-physical-mode-disabled")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "right_click")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        if let ref = ref, case .ax(let el) = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
            let res = safetyGuard.checkElementAllowed(el, action: "right_click")
            if !res.allowed { return (false, res.reason ?? "blocked-by-safety-guard") }
        }
        let ptCheck = checkPointAllowed(x: x, y: y, action: "right_click")
        if !ptCheck.allowed { return (false, ptCheck.reason ?? "blocked-by-safety-guard") }

        var targetPid: pid_t? = nil
        let trimmedApp = appName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedApp.isEmpty {
            guard let targetApp = resolveTargetApp(appName: trimmedApp), targetApp.processIdentifier > 0 else {
                return (false, "app-not-running")
            }
            let appSafety = safetyGuard.checkAppAllowed(AppIdentity.from(targetApp), action: "right_click")
            if !appSafety.allowed { return (false, appSafety.reason ?? "blocked-by-safety-guard") }
            targetPid = targetApp.processIdentifier
        } else if ref == nil {
            return (false, "non-intrusive-unsupported:missing-target-app")
        }

        var isOcrTarget = false
        var targetAxEl: AXUIElement? = nil
        var okMethod = "ax-show-menu"
        if let ref = ref,
           let target = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
            switch target {
            case .ax(let el):
                targetAxEl = el
            case .ocr:
                isOcrTarget = true
            }
        } else if ref == nil, let pid = targetPid {
            okMethod = "ax-show-menu-position"
            targetAxEl = elementAtPosition(x: x, y: y, pid: pid)
        }

        if let el = targetAxEl {
            var elPid: pid_t = targetPid ?? 0
            if elPid <= 0 { AXUIElementGetPid(el, &elPid) }
            let elBounds = boundsAttr(el)
            let wKey = warpKey(pid: elPid, bounds: elBounds)
            if isTargetWarpBlocked(wKey) {
                return (false, "blocked-target-warped-cursor")
            }
            if isTargetFocusStealBlocked(wKey) {
                return (false, "blocked-target-stole-focus")
            }
            let humanActiveBefore = coordinator.takeover.state().humanActive
            let beforePt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
            let beforeFrontPid = currentFrontmostPid()
            let startMono = CACurrentMediaTime()
            let opened = showMenuWalkingParents(el)
            let elapsedMs = (CACurrentMediaTime() - startMono) * 1000.0
            let afterPt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
            if Self.didTargetWarpPhysicalCursor(before: beforePt, after: afterPt, targetBounds: elBounds, elapsedMs: elapsedMs) {
                recordWarpedTarget(wKey)
                safetyGuard.recordAudit(action: "right_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: "blocked-target-warped-cursor")
                return (false, "blocked-target-warped-cursor")
            }
            if Self.didTargetStealForegroundFocus(beforeFrontPid: beforeFrontPid, afterFrontPid: currentFrontmostPid(), targetPid: elPid, elapsedMs: elapsedMs) {
                recordFocusStealTarget(wKey)
                safetyGuard.recordAudit(action: "right_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: "blocked-target-stole-focus")
                return (false, "blocked-target-stole-focus")
            }
            if opened {
                safetyGuard.recordAudit(action: "right_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: okMethod)
                return (true, okMethod)
            }
        }

        if coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        let method = isOcrTarget ? "non-intrusive-unsupported:ocr-target" : "non-intrusive-unsupported:right_click"
        safetyGuard.recordAudit(action: "right_click", sessionId: sessionId, target: ref ?? "(\(Int(x)),\(Int(y)))", status: method)
        return (false, method)
    }

    private func resolveScrollWindow(pid: pid_t, windowId: String?) -> AXUIElement? {
        let appEl = AXUIElementCreateApplication(pid)
        let trimmedWid = windowId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedWid.isEmpty {
            guard let targetWid = CGWindowID(trimmedWid),
                  let cgWin = publicWindows(for: pid).first(where: { $0.id == targetWid }) else {
                return nil
            }
            let axWins = appWindows(appEl)
            let candidates = axWins.map {
                WindowMatchCandidate(bounds: boundsAttr($0), title: stringAttr($0, kAXTitleAttribute))
            }
            if let idx = Self.selectMatchingAxWindowIndex(
                targetBounds: cgWin.bounds,
                targetTitle: cgWin.title,
                candidates: candidates
            ) {
                return axWins[idx]
            }
            return nil
        }

        var winRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &winRef) == .success,
           let w = Self.castAXElement(winRef) {
            return w
        }
        if AXUIElementCopyAttributeValue(appEl, kAXMainWindowAttribute as CFString, &winRef) == .success,
           let w = Self.castAXElement(winRef) {
            return w
        }
        return appWindows(appEl).first
    }

    private func scrollBarAttribute(on el: AXUIElement, vertical: Bool) -> AXUIElement? {
        let attr = vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &ref) == .success else { return nil }
        return Self.castAXElement(ref)
    }

    private func findScrollBar(from anchor: AXUIElement, vertical: Bool) -> AXUIElement? {
        let desiredOrientation = vertical ? "AXVerticalOrientation" : "AXHorizontalOrientation"
        if stringAttr(anchor, kAXRoleAttribute) == "AXScrollBar" {
            let orient = stringAttr(anchor, kAXOrientationAttribute)
            if orient.isEmpty || orient == desiredOrientation {
                return anchor
            }
        }

        var current: AXUIElement? = anchor
        for _ in 0..<8 {
            guard let el = current else { break }
            if let sb = scrollBarAttribute(on: el, vertical: vertical) {
                return sb
            }
            var parentRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(el, kAXParentAttribute as CFString, &parentRef) == .success,
               let p = Self.castAXElement(parentRef) {
                current = p
            } else {
                break
            }
        }

        var queue: [(AXUIElement, Int)] = [(anchor, 0)]
        var head = 0
        let seen = NSMutableSet()
        var fallbackCandidate: AXUIElement? = nil

        while head < queue.count && head < 250 {
            let (el, depth) = queue[head]
            head += 1
            if seen.contains(el) { continue }
            seen.add(el)

            if let sb = scrollBarAttribute(on: el, vertical: vertical) {
                if boolAttr(sb, kAXEnabledAttribute, defaultVal: true) {
                    return sb
                }
                if fallbackCandidate == nil { fallbackCandidate = sb }
            }
            if stringAttr(el, kAXRoleAttribute) == "AXScrollBar" {
                let orient = stringAttr(el, kAXOrientationAttribute)
                if orient.isEmpty || orient == desiredOrientation {
                    if boolAttr(el, kAXEnabledAttribute, defaultVal: true) {
                        return el
                    }
                    if fallbackCandidate == nil { fallbackCandidate = el }
                }
            }
            if depth < 10 {
                for child in childrenOf(el) {
                    if !seen.contains(child) {
                        queue.append((child, depth + 1))
                    }
                }
            }
        }
        return fallbackCandidate
    }

    private func applyScrollBarStep(_ sb: AXUIElement, delta: Double, vertical: Bool) -> Bool {
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(sb, kAXValueAttribute as CFString, &settable) == .success,
           settable.boolValue {
            var valRef: CFTypeRef?
            var current = 0.0
            if AXUIElementCopyAttributeValue(sb, kAXValueAttribute as CFString, &valRef) == .success,
               let num = valRef as? NSNumber {
                current = num.doubleValue
            }
            let rawStep = vertical ? (-delta / 600.0) : (delta / 600.0)
            let mag = max(0.02, min(0.5, abs(rawStep)))
            let signedStep = rawStep >= 0 ? mag : -mag
            let nextVal = max(0.0, min(1.0, current + signedStep))
            if AXUIElementSetAttributeValue(sb, kAXValueAttribute as CFString, NSNumber(value: nextVal)) == .success {
                return true
            }
        }

        let actions: [String]
        if vertical {
            actions = delta < 0
                ? ["AXScrollDownByPage", kAXIncrementAction as String]
                : ["AXScrollUpByPage", kAXDecrementAction as String]
        } else {
            actions = delta > 0
                ? ["AXScrollRightByPage", kAXIncrementAction as String]
                : ["AXScrollLeftByPage", kAXDecrementAction as String]
        }
        for act in actions {
            if AXUIElementPerformAction(sb, act as CFString) == .success {
                return true
            }
        }
        return false
    }

    private func stepRangeElement(_ el: AXUIElement, dx: Double, dy: Double) -> Bool {
        let delta = abs(dy) >= abs(dx) ? dy : dx
        guard delta != 0.0 else { return false }
        let positive = delta > 0.0

        if isAttrSettable(el, kAXValueAttribute) {
            var valRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(el, kAXValueAttribute as CFString, &valRef) == .success,
               let num = valRef as? NSNumber {
                var minVal: Double? = nil
                var maxVal: Double? = nil
                var minRef: CFTypeRef?
                var maxRef: CFTypeRef?
                if AXUIElementCopyAttributeValue(el, kAXMinValueAttribute as CFString, &minRef) == .success,
                   let mn = minRef as? NSNumber {
                    minVal = mn.doubleValue
                }
                if AXUIElementCopyAttributeValue(el, kAXMaxValueAttribute as CFString, &maxRef) == .success,
                   let mx = maxRef as? NSNumber {
                    maxVal = mx.doubleValue
                }
                let rangeStep: Double
                if let mn = minVal, let mx = maxVal, mx > mn {
                    rangeStep = max(0.01, (mx - mn) * 0.05)
                } else {
                    rangeStep = 1.0
                }
                var nextVal = num.doubleValue + (positive ? rangeStep : -rangeStep)
                if let mn = minVal { nextVal = max(mn, nextVal) }
                if let mx = maxVal { nextVal = min(mx, nextVal) }
                if AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, NSNumber(value: nextVal)) == .success {
                    return true
                }
            }
        }

        let act = positive ? (kAXIncrementAction as String) : (kAXDecrementAction as String)
        return AXUIElementPerformAction(el, act as CFString) == .success
    }

    private func tryScrollAreaPageAction(from anchor: AXUIElement, dx: Double, dy: Double) -> Bool {
        var current: AXUIElement? = anchor
        for _ in 0..<6 {
            guard let el = current else { break }
            if stringAttr(el, kAXRoleAttribute) == "AXScrollArea" {
                var didScroll = false
                if dy != 0.0 {
                    let vAct = dy < 0.0 ? "AXScrollDownByPage" : "AXScrollUpByPage"
                    if AXUIElementPerformAction(el, vAct as CFString) == .success {
                        didScroll = true
                    }
                }
                if dx != 0.0 {
                    let hAct = dx > 0.0 ? "AXScrollRightByPage" : "AXScrollLeftByPage"
                    if AXUIElementPerformAction(el, hAct as CFString) == .success {
                        didScroll = true
                    }
                }
                if didScroll { return true }
            }
            current = parentElement(of: el)
        }
        return false
    }

    private func axScroll(
        sessionId: String,
        appName: String?,
        windowId: String?,
        x: Double?,
        y: Double?,
        ref: String?,
        targetPid: pid_t?,
        dx: Double,
        dy: Double
    ) -> (ok: Bool, method: String) {
        var anchor: AXUIElement? = nil
        if let ref = ref,
           case .ax(let el) = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
            anchor = el
        } else if let sx = x, let sy = y, let pid = targetPid {
            anchor = elementAtPosition(x: sx, y: sy, pid: pid) ?? resolveScrollWindow(pid: pid, windowId: windowId)
        } else if let pid = targetPid {
            anchor = resolveScrollWindow(pid: pid, windowId: windowId)
        }
        guard let root = anchor else { return (false, "") }

        let rootRole = stringAttr(root, kAXRoleAttribute)
        if rootRole == "AXSlider" || rootRole == "AXIncrementor" {
            if stepRangeElement(root, dx: dx, dy: dy) {
                return (true, "ax-range-step")
            }
        }

        var anyScrolled = false
        if dy != 0.0, let vBar = findScrollBar(from: root, vertical: true) {
            if applyScrollBarStep(vBar, delta: dy, vertical: true) {
                anyScrolled = true
            }
        }
        if dx != 0.0, let hBar = findScrollBar(from: root, vertical: false) {
            if applyScrollBarStep(hBar, delta: dx, vertical: false) {
                anyScrolled = true
            }
        }
        if anyScrolled {
            return (true, "ax-scroll")
        }

        if tryScrollAreaPageAction(from: root, dx: dx, dy: dy) {
            return (true, "ax-scroll")
        }
        return (false, "")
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
        if mode == "physical" {
            return (false, "blocked-physical-mode-disabled")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "scroll")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        if let ref = ref, case .ax(let el) = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) {
            let elRes = safetyGuard.checkElementAllowed(el, action: "scroll")
            if !elRes.allowed { return (false, elRes.reason ?? "blocked-by-safety-guard") }
        }
        if let sx = x, let sy = y {
            let ptCheck = checkPointAllowed(x: sx, y: sy, action: "scroll")
            if !ptCheck.allowed { return (false, ptCheck.reason ?? "blocked-by-safety-guard") }
        }

        let trimmedApp = appName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if ref == nil && trimmedApp.isEmpty {
            return (false, "non-intrusive-unsupported:missing-target-app")
        }

        var targetPid: pid_t? = nil
        if !trimmedApp.isEmpty {
            guard let targetApp = resolveTargetApp(appName: trimmedApp), targetApp.processIdentifier > 0 else {
                return (false, "app-not-running")
            }
            let appSafety = safetyGuard.checkAppAllowed(AppIdentity.from(targetApp), action: "scroll")
            if !appSafety.allowed { return (false, appSafety.reason ?? "blocked-by-safety-guard") }
            targetPid = targetApp.processIdentifier
        }

        var resolvedAxEl: AXUIElement? = nil
        if let ref = ref {
            guard let target = refStore.target(for: ref, sessionId: sessionId, appName: appName, windowId: windowId) else {
                return (false, refStore.diagnoseMiss(for: ref, sessionId: sessionId, appName: appName, windowId: windowId))
            }
            if target.isOcr {
                return (false, "non-intrusive-unsupported:ocr-target")
            }
            if case .ax(let el) = target {
                resolvedAxEl = el
            }
        } else if let pid = targetPid, !validateWindowIfProvided(pid: pid, windowId: windowId) {
            return (false, "window-not-found")
        }

        // Semantic scroll_into_view when dx == 0 && dy == 0 with an AX ref
        if dx == 0.0 && dy == 0.0 {
            guard let el = resolvedAxEl else {
                return (false, "missing-scroll-delta")
            }
            let targetDesc = ref ?? appName ?? ""
            var pid = targetPid
            if pid == nil {
                var elPid: pid_t = 0
                if AXUIElementGetPid(el, &elPid) == .success && elPid > 0 {
                    pid = elPid
                }
            }
            let elBounds = boundsAttr(el)
            let wKey = warpKey(pid: pid ?? 0, bounds: elBounds)
            if isTargetWarpBlocked(wKey) {
                safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "blocked-target-warped-cursor")
                return (false, "blocked-target-warped-cursor")
            }
            if isTargetFocusStealBlocked(wKey) {
                safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "blocked-target-stole-focus")
                return (false, "blocked-target-stole-focus")
            }

            let humanActiveBefore = coordinator.takeover.state().humanActive
            let beforePt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
            let beforeFrontPid = currentFrontmostPid()
            let startMono = CACurrentMediaTime()

            let scrollIntoViewOk = AXUIElementPerformAction(el, "AXScrollToVisible" as CFString) == .success
            let sivElapsedMs = (CACurrentMediaTime() - startMono) * 1000.0
            let sivAfterPt = humanActiveBefore ? nil : CGEvent(source: nil)?.location
            if Self.didTargetWarpPhysicalCursor(before: beforePt, after: sivAfterPt, targetBounds: elBounds, elapsedMs: sivElapsedMs) {
                recordWarpedTarget(wKey)
                safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "blocked-target-warped-cursor")
                return (false, "blocked-target-warped-cursor")
            }
            if Self.didTargetStealForegroundFocus(beforeFrontPid: beforeFrontPid, afterFrontPid: currentFrontmostPid(), targetPid: pid ?? 0, elapsedMs: sivElapsedMs) {
                recordFocusStealTarget(wKey)
                safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "blocked-target-stole-focus")
                return (false, "blocked-target-stole-focus")
            }
            if scrollIntoViewOk {
                safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "ax-scroll-into-view")
                return (true, "ax-scroll-into-view")
            }
            if let elBounds = elBounds,
               let p = pid,
               let winEl = resolveScrollWindow(pid: p, windowId: windowId),
               let winBounds = boundsAttr(winEl) {
                let winRect = CGRect(x: winBounds.x, y: winBounds.y, width: winBounds.width, height: winBounds.height)
                let elRect = CGRect(x: elBounds.x, y: elBounds.y, width: elBounds.width, height: elBounds.height)
                if winRect.contains(elRect) || winRect.intersects(elRect) {
                    safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "ax-already-visible")
                    return (true, "ax-already-visible")
                }
                let elCenterY = elRect.midY
                let winCenterY = winRect.midY
                let elCenterX = elRect.midX
                let winCenterX = winRect.midX
                let needDy = winCenterY - elCenterY
                let needDx = winCenterX - elCenterX
                let fbStart = CACurrentMediaTime()
                let fbBefore = humanActiveBefore ? nil : CGEvent(source: nil)?.location
                let fallback = axScroll(
                    sessionId: sessionId,
                    appName: appName,
                    windowId: windowId,
                    x: x,
                    y: y,
                    ref: ref,
                    targetPid: pid,
                    dx: needDx,
                    dy: needDy
                )
                let fbElapsedMs = (CACurrentMediaTime() - fbStart) * 1000.0
                let fbAfter = humanActiveBefore ? nil : CGEvent(source: nil)?.location
                if Self.didTargetWarpPhysicalCursor(before: fbBefore, after: fbAfter, targetBounds: elBounds, elapsedMs: fbElapsedMs) {
                    recordWarpedTarget(wKey)
                    safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "blocked-target-warped-cursor")
                    return (false, "blocked-target-warped-cursor")
                }
                if fallback.ok {
                    safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: "ax-scroll-into-view")
                    return (true, "ax-scroll-into-view")
                }
            }
            return (false, "non-intrusive-unsupported:scroll-into-view")
        }

        let scrollAnchorEl: AXUIElement? = resolvedAxEl ?? {
            if let sx = x, let sy = y, let pid = targetPid {
                return elementAtPosition(x: sx, y: sy, pid: pid) ?? resolveScrollWindow(pid: pid, windowId: windowId)
            } else if let pid = targetPid {
                return resolveScrollWindow(pid: pid, windowId: windowId)
            }
            return nil
        }()
        let scrollBounds = scrollAnchorEl.flatMap { boundsAttr($0) }
        let scrollPid: pid_t = targetPid ?? resolvedAxEl.flatMap { el -> pid_t? in
            var p: pid_t = 0
            return (AXUIElementGetPid(el, &p) == .success && p > 0) ? p : nil
        } ?? 0
        let scrollWarpKey = warpKey(pid: scrollPid, bounds: scrollBounds)
        if isTargetWarpBlocked(scrollWarpKey) {
            return (false, "blocked-target-warped-cursor")
        }
        if isTargetFocusStealBlocked(scrollWarpKey) {
            return (false, "blocked-target-stole-focus")
        }
        let scrollHumanActive = coordinator.takeover.state().humanActive
        let scrollBeforePt = scrollHumanActive ? nil : CGEvent(source: nil)?.location
        let scrollBeforeFrontPid = currentFrontmostPid()
        let scrollStartMono = CACurrentMediaTime()

        let scrollRes = axScroll(
            sessionId: sessionId,
            appName: appName,
            windowId: windowId,
            x: x,
            y: y,
            ref: ref,
            targetPid: targetPid,
            dx: dx,
            dy: dy
        )
        let scrollElapsedMs = (CACurrentMediaTime() - scrollStartMono) * 1000.0
        let scrollAfterPt = scrollHumanActive ? nil : CGEvent(source: nil)?.location
        if Self.didTargetWarpPhysicalCursor(before: scrollBeforePt, after: scrollAfterPt, targetBounds: scrollBounds, elapsedMs: scrollElapsedMs) {
            recordWarpedTarget(scrollWarpKey)
            safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: ref ?? appName ?? "", status: "blocked-target-warped-cursor")
            return (false, "blocked-target-warped-cursor")
        }
        if Self.didTargetStealForegroundFocus(beforeFrontPid: scrollBeforeFrontPid, afterFrontPid: currentFrontmostPid(), targetPid: scrollPid, elapsedMs: scrollElapsedMs) {
            recordFocusStealTarget(scrollWarpKey)
            safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: ref ?? appName ?? "", status: "blocked-target-stole-focus")
            return (false, "blocked-target-stole-focus")
        }
        if scrollRes.ok {
            let targetDesc = ref ?? appName ?? "(\(Int(x ?? 0)),\(Int(y ?? 0)))"
            safetyGuard.recordAudit(action: "scroll", sessionId: sessionId, target: targetDesc, status: scrollRes.method)
            return (true, scrollRes.method)
        }

        if coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        return (false, "non-intrusive-unsupported:scroll")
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
        if mode == "physical" {
            return (false, "blocked-physical-mode-disabled")
        }
        if let appName = appName {
            let s = safetyGuard.checkAppQueryAllowed(appName, action: "drag")
            if !s.allowed { return (false, s.reason ?? "blocked-by-safety-guard") }
        }
        let startCheck = checkPointAllowed(x: Double(fromPt.x), y: Double(fromPt.y), action: "drag-start")
        if !startCheck.allowed { return (false, startCheck.reason ?? "blocked-by-safety-guard") }
        let endCheck = checkPointAllowed(x: Double(toPt.x), y: Double(toPt.y), action: "drag-end")
        if !endCheck.allowed { return (false, endCheck.reason ?? "blocked-by-safety-guard") }

        let trimmedApp = appName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedApp.isEmpty {
            guard let targetApp = resolveTargetApp(appName: trimmedApp), targetApp.processIdentifier > 0 else {
                return (false, "app-not-running")
            }
            let appSafety = safetyGuard.checkAppAllowed(AppIdentity.from(targetApp), action: "drag")
            if !appSafety.allowed { return (false, appSafety.reason ?? "blocked-by-safety-guard") }
        }

        if coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        safetyGuard.recordAudit(
            action: "drag",
            sessionId: sessionId,
            target: "(\(Int(fromPt.x)),\(Int(fromPt.y)))->(\(Int(toPt.x)),\(Int(toPt.y)))",
            status: "non-intrusive-unsupported:drag"
        )
        return (false, "non-intrusive-unsupported:drag")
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
        let trimmedApp = appName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedApp.isEmpty {
            let s = safetyGuard.checkAppQueryAllowed(trimmedApp, action: "type_text")
            if !s.allowed { return (false, s.reason) }
        }

        var resolvedAppPid: pid_t? = nil
        if !trimmedApp.isEmpty {
            guard let targetApp = resolveTargetApp(appName: trimmedApp), targetApp.processIdentifier > 0 else {
                return (false, "app-not-running")
            }
            let appSafety = safetyGuard.checkAppAllowed(AppIdentity.from(targetApp), action: "type_text")
            if !appSafety.allowed { return (false, appSafety.reason) }
            resolvedAppPid = targetApp.processIdentifier
        }

        var resolvedEl: AXUIElement? = nil
        var targetPid: pid_t = 0

        if let r = ref {
            guard let target = refStore.target(for: r, sessionId: sessionId, appName: appName, windowId: windowId) else {
                return (false, refStore.diagnoseMiss(for: r, sessionId: sessionId, appName: appName, windowId: windowId))
            }
            switch target {
            case .ocr:
                return (false, "non-intrusive-unsupported:ocr-target")
            case .ax(let el):
                resolvedEl = el
                var elPid: pid_t = 0
                if AXUIElementGetPid(el, &elPid) == .success && elPid > 0 {
                    targetPid = elPid
                } else if let appPid = resolvedAppPid {
                    targetPid = appPid
                } else {
                    return (false, "invalid-ref")
                }
            }
        } else {
            guard let appPid = resolvedAppPid, appPid > 0 else {
                return (false, "non-intrusive-unsupported:missing-target-app")
            }
            if !validateWindowIfProvided(pid: appPid, windowId: windowId) {
                return (false, "window-not-found")
            }
            targetPid = appPid
        }

        let pidCheck = safetyGuard.checkPidAllowed(targetPid, action: "type_text")
        if !pidCheck.allowed { return (false, pidCheck.reason) }

        if let el = resolvedEl {
            let elCheck = safetyGuard.checkElementAllowed(el, action: "type_text")
            if !elCheck.allowed { return (false, elCheck.reason) }
        }

        let isElSecure = resolvedEl.map { isSecureElement($0) } ?? false
        let isFocusedSecure = focusedElement(forPid: targetPid).map { isSecureElement($0) } ?? false
        let secCheck = safetyGuard.checkSecureInputAllowed(
            isSecureField: isElSecure || isFocusedSecure,
            action: "type_text",
            sessionId: sessionId
        )
        if !secCheck.allowed { return (false, secCheck.reason) }

        if coordinator.takeover.state().humanActive && isUserFrontmostPid(targetPid) {
            return (false, "yielded-to-human")
        }

        let normalizedText = text.precomposedStringWithCanonicalMapping

        // Tier 1: direct AXValue / AXSelectedText write with async readback retry (zero focus mutation)
        if let el = resolvedEl {
            let typeBounds = boundsAttr(el)
            let typeKey = warpKey(pid: targetPid, bounds: typeBounds)
            if isTargetWarpBlocked(typeKey) {
                safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: ref ?? trimmedApp, status: "blocked-target-warped-cursor")
                return (false, "blocked-target-warped-cursor")
            }
            if isTargetFocusStealBlocked(typeKey) {
                safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: ref ?? trimmedApp, status: "blocked-target-stole-focus")
                return (false, "blocked-target-stole-focus")
            }
            let typeHumanBefore = coordinator.takeover.state().humanActive
            let typeBeforePt = typeHumanBefore ? nil : CGEvent(source: nil)?.location
            let typeBeforeFrontPid = currentFrontmostPid()
            let typeStartMono = CACurrentMediaTime()
            var tier1Method: String? = nil

            if AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, normalizedText as CFString) == .success {
                let role = stringAttr(el, kAXRoleAttribute)
                var verified = true
                if !isElSecure && !normalizedText.isEmpty && textInputRoles.contains(role) {
                    verified = false
                    for attempt in 0..<3 {
                        if attempt > 0 { usleep(15_000) }
                        let readback = stringAttr(el, kAXValueAttribute).precomposedStringWithCanonicalMapping
                        if !readback.isEmpty && (readback == normalizedText || readback.contains(normalizedText)) {
                            verified = true
                            break
                        }
                    }
                }
                if verified {
                    tier1Method = "ax-value"
                }
            }

            if tier1Method == nil && !isElSecure && isAttrSettable(el, kAXSelectedTextAttribute) {
                if AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute as CFString, normalizedText as CFString) == .success {
                    tier1Method = "ax-selected-text"
                }
            }

            let typeElapsedMs = (CACurrentMediaTime() - typeStartMono) * 1000.0
            let typeAfterPt = typeHumanBefore ? nil : CGEvent(source: nil)?.location
            if Self.didTargetWarpPhysicalCursor(before: typeBeforePt, after: typeAfterPt, targetBounds: typeBounds, elapsedMs: typeElapsedMs) {
                recordWarpedTarget(typeKey)
                safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: ref ?? trimmedApp, status: "blocked-target-warped-cursor")
                return (false, "blocked-target-warped-cursor")
            }
            if Self.didTargetStealForegroundFocus(beforeFrontPid: typeBeforeFrontPid, afterFrontPid: currentFrontmostPid(), targetPid: targetPid, elapsedMs: typeElapsedMs) {
                recordFocusStealTarget(typeKey)
                safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: ref ?? trimmedApp, status: "blocked-target-stole-focus")
                return (false, "blocked-target-stole-focus")
            }
            if let method = tier1Method {
                safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: ref ?? trimmedApp, status: method, typedCharCount: normalizedText.count)
                return (true, nil)
            }
        }

        // Tier 2: PID-scoped non-intrusive keyboard events (zero focus stealing, protect active caret & IME)
        if coordinator.takeover.state().humanActive {
            return (false, "yielded-to-human")
        }
        if isUserFrontmostPid(targetPid) {
            if let wid = windowId?.trimmingCharacters(in: .whitespacesAndNewlines), !wid.isEmpty,
               !isWindowCurrentlyFocused(pid: targetPid, windowId: wid) {
                return (false, "non-intrusive-unsupported:frontmost-focus-protected")
            }
            if let el = resolvedEl {
                guard let curFocused = focusedElement(forPid: targetPid), CFEqual(el, curFocused) else {
                    return (false, "non-intrusive-unsupported:frontmost-focus-protected")
                }
            }
        }

        guard let src = CGEventSource(stateID: .privateState) else { return (false, "no-event-source") }
        let t2FrontBefore = currentFrontmostPid()
        let t2Start = CACurrentMediaTime()
        let utf16 = Array(normalizedText.utf16)
        let chunkSize = 16
        var offset = 0
        while offset < utf16.count {
            let st = coordinator.takeover.state()
            if st.paused {
                return (false, "paused-by-human")
            }
            if st.humanActive {
                return (false, "yielded-to-human")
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
            down.postToPid(targetPid)
            usleep(8_000)
            up.postToPid(targetPid)
            offset = end
            if offset < utf16.count {
                usleep(12_000)
            }
        }
        let t2ElapsedMs = (CACurrentMediaTime() - t2Start) * 1000.0
        if Self.didTargetStealForegroundFocus(beforeFrontPid: t2FrontBefore, afterFrontPid: currentFrontmostPid(), targetPid: targetPid, elapsedMs: t2ElapsedMs) {
            safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: ref ?? trimmedApp, status: "blocked-target-stole-focus")
            return (false, "blocked-target-stole-focus")
        }
        let targetDesc = ref ?? (!trimmedApp.isEmpty ? trimmedApp : "pid:\(targetPid)")
        safetyGuard.recordAudit(action: "type_text", sessionId: sessionId, target: targetDesc, status: "post-to-pid", typedCharCount: text.count)
        return (true, nil)
    }

    public func pressKey(
        key: String,
        modifiers: [String],
        sessionId: String = "default",
        appName: String? = nil,
        windowId: String? = nil
    ) -> (pressed: Bool, reason: String?) {
        let initialState = coordinator.takeover.state()
        if initialState.paused {
            return (false, "paused-by-human")
        }
        if initialState.humanActive {
            return (false, "yielded-to-human")
        }
        guard let trimmedApp = appName?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmedApp.isEmpty else {
            return (false, "non-intrusive-unsupported:missing-target-app")
        }
        let queryCheck = safetyGuard.checkAppQueryAllowed(trimmedApp, action: "press_key")
        if !queryCheck.allowed { return (false, queryCheck.reason) }

        guard let targetApp = resolveTargetApp(appName: trimmedApp), targetApp.processIdentifier > 0 else {
            return (false, "app-not-running")
        }
        let pid = targetApp.processIdentifier
        if !validateWindowIfProvided(pid: pid, windowId: windowId) {
            return (false, "window-not-found")
        }
        if isUserFrontmostPid(pid),
           let wid = windowId?.trimmingCharacters(in: .whitespacesAndNewlines), !wid.isEmpty,
           !isWindowCurrentlyFocused(pid: pid, windowId: wid) {
            return (false, "non-intrusive-unsupported:frontmost-focus-protected")
        }

        let appCheck = safetyGuard.checkAppAllowed(AppIdentity.from(targetApp), action: "press_key")
        if !appCheck.allowed { return (false, appCheck.reason) }

        let focusedSecure = focusedElement(forPid: pid).map { isSecureElement($0) } ?? false
        let secCheck = safetyGuard.checkSecureInputAllowed(isSecureField: focusedSecure, action: "press_key", sessionId: sessionId)
        if !secCheck.allowed { return (false, secCheck.reason) }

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
        down.postToPid(pid)
        usleep(12_000)
        up.postToPid(pid)
        safetyGuard.recordAudit(action: "press_key", sessionId: sessionId, target: trimmedApp, status: "post-to-pid", key: key, modifiers: modifiers)
        return (true, nil)
    }
}
