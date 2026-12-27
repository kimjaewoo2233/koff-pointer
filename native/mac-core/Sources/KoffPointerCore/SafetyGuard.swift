import AppKit
import ApplicationServices
import Carbon
import Darwin
import Foundation

public struct AppIdentity: Equatable {
    public let bundleId: String
    public let localizedName: String
    public let bundleName: String

    public init(bundleId: String, localizedName: String, bundleName: String = "") {
        self.bundleId = bundleId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self.localizedName = localizedName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self.bundleName = bundleName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    public static func from(_ app: NSRunningApplication) -> AppIdentity {
        let bName = app.bundleURL?.deletingPathExtension().lastPathComponent ?? ""
        return AppIdentity(
            bundleId: app.bundleIdentifier ?? "",
            localizedName: app.localizedName ?? "",
            bundleName: bName
        )
    }
}

public struct SafetyCheckResult: Equatable {
    public let allowed: Bool
    public let reason: String?

    public static let ok = SafetyCheckResult(allowed: true, reason: nil)

    public static func denied(_ reason: String) -> SafetyCheckResult {
        SafetyCheckResult(allowed: false, reason: reason)
    }
}

/// Fail-closed security guard for deny-listed apps, secure input fields, and redacted 0600 JSONL audit logs.
public final class SafetyGuard {
    public static let defaultDenyApps: [String] = [
        "com.1password.1password",
        "com.agilebits.onepassword7",
        "com.apple.keychainaccess",
        "com.apple.Passwords",
        "com.bitwarden.desktop",
        "com.lastpass.LastPass"
    ]

    public let allowSecureInput: Bool
    private let denyRules: [String]
    private let auditLogPath: String?
    private let auditQueue = DispatchQueue(label: "com.koff-pointer.audit")
    private let maxAuditBytes: off_t = 10 * 1024 * 1024
    private let noFollowAnyFlag: Int32 = 0x20000000 // Darwin O_NOFOLLOW_ANY

    public init(
        env: [String: String] = ProcessInfo.processInfo.environment,
        extraDenyApps: [String] = [],
        auditLogPathOverride: String? = nil,
        allowSecureInputOverride: Bool? = nil
    ) {
        let overrideDefaults = env["KOFF_POINTER_DENY_OVERRIDE"] == "1"
        let envDenyRaw = env["KOFF_POINTER_DENY_APPS"] ?? ""
        let envRules = envDenyRaw
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }

        var combined: [String] = overrideDefaults ? [] : Self.defaultDenyApps.map { $0.lowercased() }
        combined.append(contentsOf: envRules)
        combined.append(contentsOf: extraDenyApps.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }.filter { !$0.isEmpty })
        self.denyRules = Array(Set(combined)).sorted()

        let pathRaw = auditLogPathOverride ?? env["KOFF_POINTER_AUDIT_LOG"] ?? ""
        let trimmedPath = pathRaw.trimmingCharacters(in: .whitespacesAndNewlines)
        self.auditLogPath = trimmedPath.isEmpty ? nil : trimmedPath
        self.allowSecureInput = allowSecureInputOverride ?? (env["KOFF_POINTER_ALLOW_SECURE_INPUT"] == "1")
    }

    public func isAppDenied(_ identity: AppIdentity) -> String? {
        for rule in denyRules {
            if !identity.bundleId.isEmpty && (identity.bundleId == rule || identity.bundleId.hasPrefix(rule + ".")) {
                return rule
            }
            if !identity.localizedName.isEmpty && identity.localizedName == rule {
                return rule
            }
            if !identity.bundleName.isEmpty && identity.bundleName == rule {
                return rule
            }
        }
        return nil
    }

    public func checkAppAllowed(_ identity: AppIdentity, action: String) -> SafetyCheckResult {
        if let matched = isAppDenied(identity) {
            recordAudit(action: action, sessionId: "guard", target: identity.bundleId.isEmpty ? identity.localizedName : identity.bundleId, status: "blocked-deny-app:\(matched)")
            return .denied("blocked-by-safety-guard:\(matched)")
        }
        return .ok
    }

    public func checkAppQueryAllowed(_ appName: String, action: String) -> SafetyCheckResult {
        let q = appName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return .ok }
        if let app = NSWorkspace.shared.runningApplications.first(where: {
            let id = AppIdentity.from($0)
            return id.localizedName == q || id.bundleName == q || id.bundleId == q || id.localizedName.contains(q) || id.bundleName.contains(q)
        }) {
            return checkAppAllowed(AppIdentity.from(app), action: action)
        }
        // Check literal query directly against deny rules even if app is not running yet (e.g. launch_app)
        if let matched = isAppDenied(AppIdentity(bundleId: q, localizedName: q, bundleName: q)) {
            recordAudit(action: action, sessionId: "guard", target: q, status: "blocked-deny-app:\(matched)")
            return .denied("blocked-by-safety-guard:\(matched)")
        }
        return .ok
    }

    public func checkPidAllowed(_ pid: pid_t, action: String) -> SafetyCheckResult {
        guard pid > 0, let app = NSRunningApplication(processIdentifier: pid) else {
            return .ok
        }
        return checkAppAllowed(AppIdentity.from(app), action: action)
    }

    public func checkFrontmostAllowed(action: String) -> SafetyCheckResult {
        guard let app = NSWorkspace.shared.frontmostApplication else {
            return .ok
        }
        return checkAppAllowed(AppIdentity.from(app), action: action)
    }

    public func checkElementAllowed(_ el: AXUIElement, action: String) -> SafetyCheckResult {
        var pid: pid_t = 0
        if AXUIElementGetPid(el, &pid) == .success && pid > 0 {
            return checkPidAllowed(pid, action: action)
        }
        return .ok
    }

    public func checkSecureInputAllowed(isSecureField: Bool, action: String, sessionId: String) -> SafetyCheckResult {
        if allowSecureInput { return .ok }
        if isSecureField {
            recordAudit(action: action, sessionId: sessionId, target: "AXSecureTextField", status: "blocked-secure-field")
            return .denied("blocked-secure-field")
        }
        if IsSecureEventInputEnabled() {
            recordAudit(action: action, sessionId: sessionId, target: "SecureEventInput", status: "blocked-secure-event-input")
            return .denied("blocked-secure-event-input")
        }
        return .ok
    }

    public static func sanitizeQueryForAudit(_ raw: String) -> String {
        let cleaned = raw
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
        return String(cleaned.prefix(80))
    }

    public func recordAudit(
        action: String,
        sessionId: String,
        target: String = "",
        status: String = "ok",
        typedCharCount: Int? = nil,
        key: String? = nil,
        modifiers: [String]? = nil
    ) {
        guard let path = auditLogPath else { return }
        let safeKey: String?
        if let k = key {
            safeKey = allowSecureInput && k.count == 1 ? "[REDACTED:key]" : k
        } else {
            safeKey = nil
        }

        var entry: [String: Any] = [
            "ts": ISO8601DateFormatter().string(from: Date()),
            "action": action,
            "sessionId": sessionId,
            "status": status
        ]
        if !target.isEmpty {
            entry["target"] = Self.sanitizeQueryForAudit(target)
        }
        if let count = typedCharCount {
            entry["text"] = "[REDACTED:\(count) chars]"
        }
        if let sk = safeKey {
            entry["key"] = sk
        }
        if let mods = modifiers, !mods.isEmpty {
            entry["modifiers"] = mods
        }

        guard let data = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]) else { return }
        var line = data
        line.append(0x0A)

        auditQueue.async { [weak self] in
            self?.appendSecurely(path: path, data: line)
        }
    }

    public func flushAudit() {
        auditQueue.sync {}
    }

    public func flushAuditForTesting() {
        flushAudit()
    }

    private func appendSecurely(path: String, data: Data) {
        // Expand system symlinks (e.g. /var -> /private/var) on the parent dir using POSIX realpath,
        // while keeping O_NOFOLLOW_ANY strictly guarding the leaf file.
        let url = URL(fileURLWithPath: path)
        let leaf = url.lastPathComponent
        let rawParent = url.deletingLastPathComponent().path
        var resolvedParent = rawParent
        if let cPath = realpath(rawParent, nil) {
            resolvedParent = String(cString: cPath)
            free(cPath)
        }
        let safePath = URL(fileURLWithPath: resolvedParent).appendingPathComponent(leaf).path

        let fd = open(safePath, O_WRONLY | O_CREAT | O_APPEND | noFollowAnyFlag, 0o600)
        guard fd >= 0 else { return }
        defer { close(fd) }

        _ = fchmod(fd, 0o600)

        var st = stat()
        if fstat(fd, &st) == 0 && st.st_size >= maxAuditBytes {
            let rotated = "\(safePath).1"
            unlink(rotated)
            _ = rename(safePath, rotated)
            let newFd = open(safePath, O_WRONLY | O_CREAT | O_APPEND | noFollowAnyFlag, 0o600)
            if newFd >= 0 {
                _ = fchmod(newFd, 0o600)
                data.withUnsafeBytes { raw in
                    if let base = raw.baseAddress {
                        _ = write(newFd, base, data.count)
                    }
                }
                close(newFd)
                return
            }
        }

        data.withUnsafeBytes { raw in
            if let base = raw.baseAddress {
                _ = write(fd, base, data.count)
            }
        }
    }
}
