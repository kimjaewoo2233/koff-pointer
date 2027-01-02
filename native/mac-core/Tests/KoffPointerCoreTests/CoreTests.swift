import AppKit
import CoreGraphics
import Darwin
import Foundation
import QuartzCore
import XCTest
@testable import KoffPointerCore

final class KoffPointerCoreTests: XCTestCase {
    func testVisionCoordinateFlipBottomLeftToTopLeftCG() {
        let winFrame = CGRect(x: -1920, y: -45, width: 1920, height: 1080)
        // Top-left quadrant in Vision normalized coordinates (y=0.75..1.0)
        let box = CGRect(x: 0.1, y: 0.75, width: 0.2, height: 0.25)
        let cg = VisionCoordinateMapper.toGlobalCGBounds(normalizedBox: box, windowFrame: winFrame)
        XCTAssertEqual(cg.x, -1920 + 192, accuracy: 0.01)
        XCTAssertEqual(cg.y, -45.0, accuracy: 0.01)
        XCTAssertEqual(cg.width, 384.0, accuracy: 0.01)
        XCTAssertEqual(cg.height, 270.0, accuracy: 0.01)
    }

    func testRefStoreCoexistenceAndCrossAppIsolation() {
        let store = RefStore()
        let b1 = BoundsDTO(x: 10, y: 20, width: 100, height: 40)
        let b2 = BoundsDTO(x: 300, y: 400, width: 80, height: 30)
        store.replaceScope(sessionId: "s1", appName: "Blender", entries: [:], setLatest: true)
        store.mergeOcrEntries(sessionId: "s1", appName: "Blender", ocrEntries: ["@v1": b1], setLatest: true)
        store.mergeOcrEntries(sessionId: "s1", appName: "Chrome", ocrEntries: ["@v1": b2], setLatest: true)

        if case .ocr(let gotBlender) = store.target(for: "@v1", sessionId: "s1", appName: "Blender") {
            XCTAssertEqual(gotBlender.x, 10)
        } else {
            XCTFail("Expected Blender OCR target")
        }
        if case .ocr(let gotChrome) = store.target(for: "@v1", sessionId: "s1", appName: "Chrome") {
            XCTAssertEqual(gotChrome.x, 300)
        } else {
            XCTFail("Expected Chrome OCR target")
        }
    }

    func testWindowLockSchedulerAppVsWindowConflictAndEarlyWake() {
        let scheduler = WindowLockScheduler()
        let a = scheduler.acquire(appName: "Chrome", windowId: "101", sessionId: "s1", ttlSec: 5)
        XCTAssertTrue(a.acquired)
        XCTAssertEqual(a.appKey, "chrome#101")

        // Different window on same app allowed
        let b = scheduler.acquire(appName: "Chrome", windowId: "202", sessionId: "s2", ttlSec: 5)
        XCTAssertTrue(b.acquired)

        // App-wide lock conflicts with active window lock
        let c = scheduler.acquire(appName: "Chrome", sessionId: "s3", ttlSec: 5)
        XCTAssertFalse(c.acquired)

        // Waiting session wakes immediately when owners release
        let exp = expectation(description: "waiter wakes on release")
        DispatchQueue.global().async {
            let res = scheduler.acquire(appName: "Chrome", windowId: "101", sessionId: "s4", ttlSec: 5, waitMs: 2000)
            XCTAssertTrue(res.acquired)
            exp.fulfill()
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.12) {
            _ = scheduler.release(appName: "Chrome", windowId: "101", sessionId: "s1")
        }
        wait(for: [exp], timeout: 1.5)
    }

    func testHumanTakeoverSyntheticInputRefCount() {
        let mon = HumanTakeoverMonitor()
        XCTAssertFalse(mon.isSyntheticInputActive())
        mon.beginSyntheticInput()
        mon.beginSyntheticInput()
        XCTAssertTrue(mon.isSyntheticInputActive())
        mon.endSyntheticInput()
        XCTAssertTrue(mon.isSyntheticInputActive())
        mon.endSyntheticInput()
        XCTAssertFalse(mon.isSyntheticInputActive())
    }

    func testSafetyGuardDefaultDenyDotBoundaryAndRedactedAudit() throws {
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("kp-audit-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let logFile = tmpDir.appendingPathComponent("audit.jsonl").path

        let guardObj = SafetyGuard(env: ["KOFF_POINTER_DENY_APPS": "com.example.secret"], auditLogPathOverride: logFile)
        XCTAssertNotNil(guardObj.isAppDenied(AppIdentity(bundleId: "com.1password.1password", localizedName: "1Password")))
        XCTAssertNotNil(guardObj.isAppDenied(AppIdentity(bundleId: "com.example.secret.helper", localizedName: "Helper")))
        // Must NOT false-positive without dot boundary
        XCTAssertNil(guardObj.isAppDenied(AppIdentity(bundleId: "com.example.secretive", localizedName: "Secretive")))

        guardObj.recordAudit(action: "type_text", sessionId: "t1", target: "@e1", status: "ok", typedCharCount: 12)
        guardObj.flushAuditForTesting()

        let content = try String(contentsOfFile: logFile, encoding: .utf8)
        XCTAssertTrue(content.contains("[REDACTED:12 chars]"))
        let attrs = try FileManager.default.attributesOfItem(atPath: logFile)
        let perms = (attrs[.posixPermissions] as? NSNumber)?.intValue ?? 0
        XCTAssertEqual(perms & 0o777, 0o600)
    }

    func testKeyboardKeyMapCompletenessAndNoMissingNavOrFn() {
        for c in "abcdefghijklmnopqrstuvwxyz0123456789" {
            XCTAssertNotNil(KeyboardKeyMap.keyCodes[String(c)], "Missing key \(c)")
        }
        for k in ["up", "down", "left", "right", "home", "end", "pageup", "pagedown", "backspace", "forwarddelete", "delete", "return", "escape", "tab", "space", "minus", "equal", "comma", "period", "slash"] {
            XCTAssertNotNil(KeyboardKeyMap.keyCodes[k], "Missing key \(k)")
        }
        for f in 1...12 {
            XCTAssertNotNil(KeyboardKeyMap.keyCodes["f\(f)"], "Missing f\(f)")
        }
        XCTAssertEqual(KeyboardKeyMap.keyCodes["backspace"], 51)
        XCTAssertEqual(KeyboardKeyMap.keyCodes["forwarddelete"], 117)
    }

    // MARK: - UnixSocketServer Hardening Tests

    private func makeShortSocketDir() throws -> (dir: String, sockPath: String) {
        let dir = "/tmp/kp-\(UUID().uuidString.prefix(8))"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return (dir, "\(dir)/s.sock")
    }

    private func connectTestClient(socketPath: String, timeoutSec: Double = 2.0) -> Int32 {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return -1 }

        var one: Int32 = 1
        _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

        var tv = timeval(tv_sec: Int(floor(timeoutSec)), tv_usec: Int32(round((timeoutSec - floor(timeoutSec)) * 1_000_000)))
        _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = socketPath.utf8CString
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
        guard bytes.count <= maxLen else {
            close(fd)
            return -1
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: maxLen) { dest in
                bytes.withUnsafeBufferPointer { src in
                    dest.initialize(from: src.baseAddress!, count: src.count)
                }
            }
        }

        let res = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        if res != 0 {
            close(fd)
            return -1
        }
        return fd
    }

    @discardableResult
    private func writeClient(_ fd: Int32, data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return false }
            var offset = 0
            while offset < raw.count {
                let n = write(fd, base.advanced(by: offset), raw.count - offset)
                if n > 0 {
                    offset += n
                } else if n < 0 && errno == EINTR {
                    continue
                } else {
                    return false
                }
            }
            return true
        }
    }

    private func readAllClient(_ fd: Int32) -> Data {
        var out = Data()
        var buf = [UInt8](repeating: 0, count: 16_384)
        while true {
            let n = read(fd, &buf, buf.count)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { break }
            out.append(buf, count: n)
        }
        return out
    }

    private func readLineClient(_ fd: Int32, buffer: inout Data) -> Data? {
        while true {
            if let nl = buffer.firstIndex(of: 0x0A) {
                let line = buffer.subdata(in: buffer.startIndex..<nl)
                buffer.removeSubrange(buffer.startIndex...nl)
                return line
            }
            var chunk = [UInt8](repeating: 0, count: 4096)
            let n = read(fd, &chunk, chunk.count)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { return nil }
            buffer.append(chunk, count: n)
        }
    }

    private func decodeJsonObject(_ data: Data) -> [String: Any]? {
        try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    func testUnixSocketServerFramingOversizedPipeliningAndRecovery() throws {
        let (dir, sockPath) = try makeShortSocketDir()
        defer { try? FileManager.default.removeItem(atPath: dir) }

        let server = UnixSocketServer(socketPath: sockPath, maxLineBytes: 1024) { req in
            RpcResponse.success(id: req.id, ["echo": req.label ?? ""])
        }
        try server.start()
        defer { server.stop() }

        // (a) Oversized line WITH newline (1025B + \n)
        do {
            let fd = connectTestClient(socketPath: sockPath)
            XCTAssertGreaterThanOrEqual(fd, 0)
            defer { close(fd) }
            var oversized = Data(repeating: 0x61, count: 1025)
            oversized.append(0x0A)
            _ = writeClient(fd, data: oversized)
            let raw = readAllClient(fd)
            let text = String(data: raw, encoding: .utf8) ?? ""
            XCTAssertTrue(text.contains("exceeds maximum size"), "Unexpected response: \(text)")
            XCTAssertTrue(text.contains("\"ok\":false"))
        }

        // (b) Oversized payload WITHOUT newline (2048B)
        do {
            let fd = connectTestClient(socketPath: sockPath)
            XCTAssertGreaterThanOrEqual(fd, 0)
            defer { close(fd) }
            let oversizedNoNl = Data(repeating: 0x62, count: 2048)
            _ = writeClient(fd, data: oversizedNoNl)
            let raw = readAllClient(fd)
            let text = String(data: raw, encoding: .utf8) ?? ""
            XCTAssertTrue(text.contains("exceeds maximum size"), "Unexpected response: \(text)")
        }

        // (c) Pipelined valid lines totaling > 1024B (each <= 1024B) BOTH succeed
        do {
            let fd = connectTestClient(socketPath: sockPath)
            XCTAssertGreaterThanOrEqual(fd, 0)
            defer { close(fd) }
            let pad = String(repeating: "x", count: 540)
            let line1 = "{\"id\":\"p1\",\"cmd\":\"ping\",\"label\":\"\(pad)\"}\n"
            let line2 = "{\"id\":\"p2\",\"cmd\":\"ping\",\"label\":\"\(pad)\"}\n"
            let combined = Data((line1 + line2).utf8)
            XCTAssertGreaterThan(combined.count, 1024)
            XCTAssertTrue(writeClient(fd, data: combined))
            var rx = Data()
            let r1 = readLineClient(fd, buffer: &rx).flatMap { decodeJsonObject($0) }
            let r2 = readLineClient(fd, buffer: &rx).flatMap { decodeJsonObject($0) }
            XCTAssertEqual(r1?["ok"] as? Bool, true)
            XCTAssertEqual(r1?["id"] as? String, "p1")
            XCTAssertEqual(r2?["ok"] as? Bool, true)
            XCTAssertEqual(r2?["id"] as? String, "p2")
        }

        // (d) Bare empty line skipped cleanly + (e) fresh client recovery
        do {
            let fd = connectTestClient(socketPath: sockPath)
            XCTAssertGreaterThanOrEqual(fd, 0)
            defer { close(fd) }
            XCTAssertTrue(writeClient(fd, data: Data("\n{\"id\":\"ok1\",\"cmd\":\"ping\"}\n".utf8)))
            var rx = Data()
            let r = readLineClient(fd, buffer: &rx).flatMap { decodeJsonObject($0) }
            XCTAssertEqual(r?["ok"] as? Bool, true)
            XCTAssertEqual(r?["id"] as? String, "ok1")
        }
    }

    func testUnixSocketServerSurvivesClientDisconnectDuringLargeWrite() throws {
        let (dir, sockPath) = try makeShortSocketDir()
        defer { try? FileManager.default.removeItem(atPath: dir) }

        let handlerEntered = DispatchSemaphore(value: 0)
        let clientClosed = DispatchSemaphore(value: 0)
        let largePayload = String(repeating: "A", count: 524_288)

        let server = UnixSocketServer(socketPath: sockPath) { req in
            if req.cmd == "big" {
                handlerEntered.signal()
                _ = clientClosed.wait(timeout: .now() + 2.0)
                return RpcResponse.success(id: req.id, ["blob": largePayload])
            }
            return RpcResponse.success(id: req.id, ["alive": true])
        }
        try server.start()
        defer { server.stop() }

        let fd = connectTestClient(socketPath: sockPath)
        XCTAssertGreaterThanOrEqual(fd, 0)
        XCTAssertTrue(writeClient(fd, data: Data("{\"id\":\"big1\",\"cmd\":\"big\"}\n".utf8)))
        XCTAssertEqual(handlerEntered.wait(timeout: .now() + 2.0), .success)
        close(fd)
        clientClosed.signal()

        // Allow server writeAll to hit EPIPE and unwind cleanly without SIGPIPE crash.
        usleep(150_000)

        let checkFd = connectTestClient(socketPath: sockPath)
        XCTAssertGreaterThanOrEqual(checkFd, 0)
        defer { close(checkFd) }
        XCTAssertTrue(writeClient(checkFd, data: Data("{\"id\":\"after\",\"cmd\":\"ping\"}\n".utf8)))
        var rx = Data()
        let resp = readLineClient(checkFd, buffer: &rx).flatMap { decodeJsonObject($0) }
        XCTAssertEqual(resp?["ok"] as? Bool, true)
        XCTAssertEqual(resp?["id"] as? String, "after")
    }

    func testUnixSocketServerWriteAllDeliversLargeResponseIntact() throws {
        let (dir, sockPath) = try makeShortSocketDir()
        defer { try? FileManager.default.removeItem(atPath: dir) }

        let expected = String(repeating: "Z", count: 524_288)
        let server = UnixSocketServer(socketPath: sockPath) { req in
            RpcResponse.success(id: req.id, ["blob": expected])
        }
        try server.start()
        defer { server.stop() }

        let fd = connectTestClient(socketPath: sockPath, timeoutSec: 5.0)
        XCTAssertGreaterThanOrEqual(fd, 0)
        defer { close(fd) }
        XCTAssertTrue(writeClient(fd, data: Data("{\"id\":\"large\",\"cmd\":\"get\"}\n".utf8)))
        var rx = Data()
        let line = readLineClient(fd, buffer: &rx)
        XCTAssertNotNil(line)
        let json = line.flatMap { decodeJsonObject($0) }
        XCTAssertEqual(json?["ok"] as? Bool, true)
        let dataObj = json?["data"] as? [String: Any]
        let blob = dataObj?["blob"] as? String
        XCTAssertEqual(blob?.count, 524_288)
        XCTAssertEqual(blob, expected)
    }

    func testUnixSocketServerStartSafetyRefusesSymlinkRegularFileLiveSocketAndRecoversStale() throws {
        let (dir, sockPath) = try makeShortSocketDir()
        defer { try? FileManager.default.removeItem(atPath: dir) }

        // 1. Refuse existing regular file without deleting it
        let regularPath = "\(dir)/regular.sock"
        XCTAssertTrue(FileManager.default.createFile(atPath: regularPath, contents: Data("keep".utf8)))
        let regServer = UnixSocketServer(socketPath: regularPath) { req in RpcResponse.success(id: req.id, [:]) }
        XCTAssertThrowsError(try regServer.start())
        XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: regularPath)), Data("keep".utf8))

        // 2. Refuse symlink without deleting target or symlink
        let targetPath = "\(dir)/target.txt"
        let linkPath = "\(dir)/link.sock"
        XCTAssertTrue(FileManager.default.createFile(atPath: targetPath, contents: Data("safe".utf8)))
        try FileManager.default.createSymbolicLink(atPath: linkPath, withDestinationPath: targetPath)
        let symServer = UnixSocketServer(socketPath: linkPath) { req in RpcResponse.success(id: req.id, [:]) }
        XCTAssertThrowsError(try symServer.start())
        let attrs = try FileManager.default.attributesOfItem(atPath: linkPath)
        XCTAssertEqual(attrs[.type] as? FileAttributeType, .typeSymbolicLink)
        XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: targetPath)), Data("safe".utf8))

        // 3. Live server prevents second server from clobbering socket
        let live1 = UnixSocketServer(socketPath: sockPath) { req in RpcResponse.success(id: req.id, ["from": "live1"]) }
        try live1.start()
        let live2 = UnixSocketServer(socketPath: sockPath) { req in RpcResponse.success(id: req.id, ["from": "live2"]) }
        XCTAssertThrowsError(try live2.start())

        // Confirm live1 still answers
        let fd1 = connectTestClient(socketPath: sockPath)
        XCTAssertGreaterThanOrEqual(fd1, 0)
        XCTAssertTrue(writeClient(fd1, data: Data("{\"id\":\"1\",\"cmd\":\"ping\"}\n".utf8)))
        var rx1 = Data()
        let resp1 = readLineClient(fd1, buffer: &rx1).flatMap { decodeJsonObject($0) }
        close(fd1)
        XCTAssertEqual((resp1?["data"] as? [String: Any])?["from"] as? String, "live1")

        // 4. Double stop() must not unlink a newly started server's socket
        live1.stop()
        let replacement = UnixSocketServer(socketPath: sockPath) { req in RpcResponse.success(id: req.id, ["from": "new"]) }
        try replacement.start()
        live1.stop() // Must be a no-op!
        var newSt = stat()
        XCTAssertEqual(lstat(sockPath, &newSt), 0)
        XCTAssertEqual(newSt.st_mode & 0o777, 0o600)
        replacement.stop()

        // 5. Dead stale socket owned by current uid is recovered cleanly with 0600 permissions
        let deadFd = socket(AF_UNIX, SOCK_STREAM, 0)
        XCTAssertGreaterThanOrEqual(deadFd, 0)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = sockPath.utf8CString
        let sunPathCap = MemoryLayout.size(ofValue: addr.sun_path)
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: sunPathCap) { dest in
                pathBytes.withUnsafeBufferPointer { src in
                    dest.initialize(from: src.baseAddress!, count: src.count)
                }
            }
        }
        let bindRes = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(deadFd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        XCTAssertEqual(bindRes, 0)
        close(deadFd)

        let recovered = UnixSocketServer(socketPath: sockPath) { req in RpcResponse.success(id: req.id, ["recovered": true]) }
        try recovered.start()
        defer { recovered.stop() }
        var recSt = stat()
        XCTAssertEqual(lstat(sockPath, &recSt), 0)
        XCTAssertEqual(recSt.st_mode & 0o777, 0o600)

        let fdRec = connectTestClient(socketPath: sockPath)
        XCTAssertGreaterThanOrEqual(fdRec, 0)
        defer { close(fdRec) }
        XCTAssertTrue(writeClient(fdRec, data: Data("{\"id\":\"r1\",\"cmd\":\"ping\"}\n".utf8)))
        var rxRec = Data()
        let respRec = readLineClient(fdRec, buffer: &rxRec).flatMap { decodeJsonObject($0) }
        XCTAssertEqual(respRec?["ok"] as? Bool, true)
    }

    func testUnixSocketServerStalledReaderTimesOutCleanly() throws {
        let (dir, sockPath) = try makeShortSocketDir()
        defer { try? FileManager.default.removeItem(atPath: dir) }

        let handlerEntered = DispatchSemaphore(value: 0)
        let largePayload = String(repeating: "Q", count: 524_288)

        let server = UnixSocketServer(
            socketPath: sockPath,
            writeTimeoutSec: 0.3,
            maxConcurrentClients: 1
        ) { req in
            if req.cmd == "big" {
                handlerEntered.signal()
                return RpcResponse.success(id: req.id, ["blob": largePayload])
            }
            return RpcResponse.success(id: req.id, ["alive": true])
        }
        try server.start()
        defer { server.stop() }

        // Stalled client holds the single slot and never reads from its FD.
        let stalledFd = connectTestClient(socketPath: sockPath, timeoutSec: 2.0)
        XCTAssertGreaterThanOrEqual(stalledFd, 0)
        defer { close(stalledFd) }
        XCTAssertTrue(writeClient(stalledFd, data: Data("{\"id\":\"stall\",\"cmd\":\"big\"}\n".utf8)))
        XCTAssertEqual(handlerEntered.wait(timeout: .now() + 2.0), .success)

        let start = CACurrentMediaTime()
        usleep(100_000)

        var sawBusy = false
        var recovered = false
        while CACurrentMediaTime() - start < 2.0 {
            let pollFd = connectTestClient(socketPath: sockPath, timeoutSec: 0.5)
            if pollFd < 0 {
                usleep(25_000)
                continue
            }
            let wrote = writeClient(pollFd, data: Data("{\"id\":\"p\",\"cmd\":\"ping\"}\n".utf8))
            var rx = Data()
            let line = readLineClient(pollFd, buffer: &rx)
            close(pollFd)

            if let json = line.flatMap({ decodeJsonObject($0) }) {
                if json["ok"] as? Bool == true {
                    recovered = true
                    break
                }
                if (json["error"] as? String)?.contains("busy") == true {
                    sawBusy = true
                }
            } else if !wrote {
                // Busy socket may close before write completes; retry.
                sawBusy = true
            }
            usleep(25_000)
        }

        let elapsed = CACurrentMediaTime() - start
        XCTAssertTrue(recovered, "Single-slot server did not recover after stalled-reader timeout (sawBusy=\(sawBusy))")
        XCTAssertGreaterThanOrEqual(elapsed, 0.2)
        XCTAssertLessThan(elapsed, 2.0)
    }

    func testRpcRouterShutdownInvokesInjectedCallbackAndRecordsAudit() throws {
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("kp-shut-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let logFile = tmpDir.appendingPathComponent("audit.jsonl").path

        let exp = expectation(description: "onShutdown callback invoked")
        let coord = SessionCoordinator()
        let guardObj = SafetyGuard(env: [:], auditLogPathOverride: logFile)
        let refStore = RefStore()
        let ocr = VisionOcrBridge()
        let comp = OverlayCompositor(coordinator: coord)
        let ax = AXBridge(coordinator: coord, safetyGuard: guardObj, refStore: refStore, ocrBridge: ocr)

        let ctx = DaemonContext(
            socketPath: "/tmp/kp-test-shut.sock",
            compositor: comp,
            axBridge: ax,
            coordinator: coord,
            safetyGuard: guardObj,
            refStore: refStore,
            ocrBridge: ocr,
            rssProvider: { 12.3 },
            onShutdown: { exp.fulfill() }
        )
        let router = RpcRouter.makeDefault(context: ctx)

        let reqJson = "{\"id\":\"s1\",\"cmd\":\"shutdown\"}".data(using: .utf8)!
        let req = try JSONDecoder().decode(RpcRequest.self, from: reqJson)
        let resp = router.dispatch(req)

        XCTAssertTrue(resp.ok)
        XCTAssertEqual(resp.data?["stopping"]?.value as? Bool, true)
        wait(for: [exp], timeout: 1.0)

        guardObj.flushAudit()
        let content = try String(contentsOfFile: logFile, encoding: .utf8)
        XCTAssertTrue(content.contains("\"action\":\"shutdown\""))
        XCTAssertTrue(content.contains("\"status\":\"requested\""))
    }

    func testAXBridgeSafeCastingAndHorizontalScrollSign() {
        let badString: CFTypeRef = "not-an-ax-object" as CFString
        let badBool: CFTypeRef = kCFBooleanTrue
        XCTAssertNil(AXBridge.castAXValue(badString))
        XCTAssertNil(AXBridge.castAXValue(badBool))
        XCTAssertNil(AXBridge.castAXElement(badString))
        XCTAssertNil(AXBridge.castAXElement(badBool))

        // Contract: dx > 0 scrolls right, dy < 0 scrolls down -> macOS wheel2 must be negated
        let axes = AXBridge.scrollWheelAxes(dx: 120, dy: -80)
        XCTAssertEqual(axes.wheel1, -80)
        XCTAssertEqual(axes.wheel2, -120)
    }

    func testWindowLockExactScopePreservesWindowLockAcrossAppBatch() {
        let scheduler = WindowLockScheduler()
        let w1 = scheduler.acquire(appName: "Chrome", windowId: "w1", sessionId: "s1", ttlSec: 10)
        XCTAssertTrue(w1.acquired)
        let appWide = scheduler.acquire(appName: "Chrome", windowId: nil, sessionId: "s1", ttlSec: 10)
        XCTAssertTrue(appWide.acquired)
        XCTAssertFalse(appWide.renewed)

        // Exact release of app-wide batch lock MUST preserve s1's chrome#w1 lock
        let removed = scheduler.release(appName: "Chrome", windowId: nil, sessionId: "s1", exactScopeOnly: true)
        XCTAssertEqual(removed, 1)
        let remaining = scheduler.listLocks()
        XCTAssertEqual(remaining.count, 1)
        XCTAssertEqual(remaining[0].appKey, "chrome#w1")
    }

    func testRefStoreWindowIsolationNoCrossAppFallbackAndEviction() {
        let store = RefStore(ttlSec: 10.0, maxSessions: 2)
        let b1 = BoundsDTO(x: 1, y: 2, width: 10, height: 10)
        let b2 = BoundsDTO(x: 100, y: 200, width: 20, height: 20)
        let baseNow = 1000.0

        store.mergeOcrEntries(sessionId: "s1", appName: "Chrome", ocrEntries: ["@v1": b1], windowId: "w1", now: baseNow)
        store.mergeOcrEntries(sessionId: "s1", appName: "Chrome", ocrEntries: ["@v1": b2], windowId: "w2", now: baseNow)

        if case .ocr(let got1) = store.target(for: "@v1", sessionId: "s1", appName: "Chrome", windowId: "w1", now: baseNow) {
            XCTAssertEqual(got1.x, 1)
        } else { XCTFail("Expected w1 ref") }
        if case .ocr(let got2) = store.target(for: "@v1", sessionId: "s1", appName: "Chrome", windowId: "w2", now: baseNow) {
            XCTAssertEqual(got2.x, 100)
        } else { XCTFail("Expected w2 ref") }

        // Explicit appName MUST NOT fall back to another app
        XCTAssertNil(store.target(for: "@v1", sessionId: "s1", appName: "Safari", now: baseNow))

        // LRU eviction when > maxSessions (2 non-default sessions)
        store.mergeOcrEntries(sessionId: "s2", appName: "App", ocrEntries: ["@v1": b1], now: baseNow + 1)
        store.mergeOcrEntries(sessionId: "s3", appName: "App", ocrEntries: ["@v1": b2], now: baseNow + 2)
        XCTAssertNil(store.target(for: "@v1", sessionId: "s1", appName: "Chrome", windowId: "w1", now: baseNow + 2))
        XCTAssertNotNil(store.target(for: "@v1", sessionId: "s3", appName: "App", now: baseNow + 2))

        // TTL eviction
        store.evictExpired(now: baseNow + 20.0)
        XCTAssertEqual(store.scopeCount(), 0)
    }

    func testOverlayCompositorIdleSessionEvictionPreservesDefaultAndPinned() {
        let comp = OverlayCompositor(coordinator: SessionCoordinator())
        let farFuture = CACurrentMediaTime() + 400.0
        _ = comp.showCursor(sessionId: "temp1", point: CGPoint(x: 10, y: 10), label: "t", pinned: false)
        comp.hideCursor(sessionId: "temp1")
        _ = comp.showCursor(sessionId: "pinned1", point: CGPoint(x: 20, y: 20), label: "p", pinned: true)

        XCTAssertEqual(comp.sessionCount(), 3) // default, temp1, pinned1
        comp.evictIdleSessions(now: farFuture)
        XCTAssertEqual(comp.sessionCount(), 2) // default, pinned1 remain
        let ids = Set(comp.listCursors().map(\.sessionId))
        XCTAssertTrue(ids.contains("default"))
        XCTAssertTrue(ids.contains("pinned1"))
        XCTAssertFalse(ids.contains("temp1"))
    }

    func testHumanTakeoverIndependentStateThresholdAndFocusGuard() {
        let mon = HumanTakeoverMonitor(env: [:])
        XCTAssertEqual(mon.thresholdPx(), 24.0)
        mon.recordPhysicalSample(point: CGPoint(x: 100, y: 100), now: 10.0)
        mon.recordPhysicalSample(point: CGPoint(x: 120, y: 100), now: 10.1) // 20px < 24px
        XCTAssertFalse(mon.state(withinSec: 1.25, now: 10.2).humanActive)

        mon.recordPhysicalSample(point: CGPoint(x: 130, y: 100), now: 10.3) // 30px >= 24px
        let sActive = mon.state(withinSec: 1.25, now: 10.4)
        XCTAssertFalse(sActive.paused)
        XCTAssertTrue(sActive.humanActive)
        XCTAssertTrue(mon.shouldBlockAgentInput(withinSec: 1.25, now: 10.4))

        // paused must remain independent of humanActive after hold expires
        mon.setPaused(true)
        let sPaused = mon.state(withinSec: 1.25, now: 20.0)
        XCTAssertTrue(sPaused.paused)
        XCTAssertFalse(sPaused.humanActive)
        XCTAssertTrue(mon.shouldBlockAgentInput(withinSec: 1.25, now: 20.0))

        // Env override
        let custom = HumanTakeoverMonitor(env: ["KOFF_POINTER_TAKEOVER_PX": "48"])
        XCTAssertEqual(custom.thresholdPx(), 48.0)

        // ForegroundFocusGuard reentrant for same session, exclusive across sessions
        let fg = ForegroundFocusGuard()
        XCTAssertTrue(fg.tryEnter(sessionId: "a"))
        XCTAssertTrue(fg.tryEnter(sessionId: "a"))
        XCTAssertFalse(fg.tryEnter(sessionId: "b"))
        fg.exit(sessionId: "a")
        XCTAssertFalse(fg.tryEnter(sessionId: "b"))
        fg.exit(sessionId: "a")
        XCTAssertTrue(fg.tryEnter(sessionId: "b"))
    }

    func testWindowMatchingAndBatchAfterSnapshotContracts() throws {
        // 1. Exact bounds match
        let cands = [
            WindowMatchCandidate(bounds: BoundsDTO(x: 0, y: 0, width: 600, height: 400), title: "Doc Alpha"),
            WindowMatchCandidate(bounds: BoundsDTO(x: 650, y: 0, width: 600, height: 400), title: "Doc Beta"),
        ]
        XCTAssertEqual(
            AXBridge.selectMatchingAxWindowIndex(
                targetBounds: BoundsDTO(x: 651, y: 1, width: 600, height: 400),
                targetTitle: nil,
                candidates: cands
            ),
            1
        )

        // 2. Stacked identical-bounds windows tie-break via title
        let stacked = [
            WindowMatchCandidate(bounds: BoundsDTO(x: 100, y: 100, width: 500, height: 400), title: "First"),
            WindowMatchCandidate(bounds: BoundsDTO(x: 100, y: 100, width: 500, height: 400), title: "Second"),
        ]
        XCTAssertEqual(
            AXBridge.selectMatchingAxWindowIndex(
                targetBounds: BoundsDTO(x: 100, y: 100, width: 500, height: 400),
                targetTitle: "Second",
                candidates: stacked
            ),
            1
        )

        // 3. Non-overlapping & different title returns nil (fail-closed)
        XCTAssertNil(
            AXBridge.selectMatchingAxWindowIndex(
                targetBounds: BoundsDTO(x: 2500, y: 2500, width: 400, height: 300),
                targetTitle: "Ghost",
                candidates: cands
            )
        )

        // 4. Batch rejects afterSnapshot without appName, and omits afterSnapshot on safety/human halt
        let coord = SessionCoordinator()
        let guardObj = SafetyGuard(env: [:])
        let refStore = RefStore()
        let ocr = VisionOcrBridge()
        let comp = OverlayCompositor(coordinator: coord)
        let ax = AXBridge(coordinator: coord, safetyGuard: guardObj, refStore: refStore, ocrBridge: ocr)
        let ctx = DaemonContext(
            socketPath: "/tmp/kp-test-batch.sock",
            compositor: comp,
            axBridge: ax,
            coordinator: coord,
            safetyGuard: guardObj,
            refStore: refStore,
            ocrBridge: ocr,
            rssProvider: { 10.0 }
        )
        let router = RpcRouter.makeDefault(context: ctx)

        let noAppReq = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"b1\",\"cmd\":\"batch\",\"actions\":[{\"action\":\"wait\",\"ms\":10}],\"afterSnapshot\":{\"mode\":\"auto\"}}".data(using: .utf8)!
        )
        let noAppResp = router.dispatch(noAppReq)
        XCTAssertFalse(noAppResp.ok)
        XCTAssertTrue((noAppResp.error ?? "").contains("afterSnapshot requires appName"))

        coord.takeover.setPaused(true)
        let pausedReq = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"b2\",\"cmd\":\"batch\",\"appName\":\"TextEdit\",\"actions\":[{\"action\":\"type\",\"text\":\"hi\"}],\"afterSnapshot\":{\"mode\":\"auto\"}}".data(using: .utf8)!
        )
        let pausedResp = router.dispatch(pausedReq)
        XCTAssertTrue(pausedResp.ok)
        XCTAssertNil(pausedResp.data?["afterSnapshot"])
    }

    func testMotionPhysicsSubFrameInterpolationAndContinuity() {
        let path = MotionPhysics.generatePath(
            from: CGPoint(x: 100, y: 200),
            to: CGPoint(x: 700, y: 200),
            preset: .human,
            targetWidth: 44.0,
            fps: 120.0,
            curveSignOverride: 1.0,
            phaseOverride: 0.0
        )
        XCTAssertGreaterThan(path.count, 20)
        let maxLateral = path.map { abs($0.point.y - 200.0) }.max() ?? 0.0
        XCTAssertGreaterThan(maxLateral, 15.0)

        var hint = 0
        let sampleA = path[4]
        let sampleB = path[5]
        let midT = (sampleA.tSec + sampleB.tSec) * 0.5
        let mid = MotionPhysics.samplePath(path, at: midT, hintIndex: &hint)
        XCTAssertFalse(mid.finished)
        XCTAssertEqual(hint, 5)
        XCTAssertEqual(mid.point.x, (sampleA.point.x + sampleB.point.x) * 0.5, accuracy: 0.01)
        XCTAssertEqual(mid.point.y, (sampleA.point.y + sampleB.point.y) * 0.5, accuracy: 0.01)

        // Monotonic forward advance & terminal exactness
        let later = MotionPhysics.samplePath(path, at: path[path.count - 3].tSec, hintIndex: &hint)
        XCTAssertFalse(later.finished)
        XCTAssertGreaterThanOrEqual(hint, path.count - 3)

        let endSample = MotionPhysics.samplePath(path, at: path.last!.tSec + 0.5, hintIndex: &hint)
        XCTAssertTrue(endSample.finished)
        XCTAssertEqual(endSample.point.x, 700.0, accuracy: 0.001)
        XCTAssertEqual(endSample.point.y, 200.0, accuracy: 0.001)

        // Incoming momentum bends early trajectory smoothly toward initial velocity vector
        let flat = MotionPhysics.generatePath(
            from: CGPoint(x: 100, y: 200),
            to: CGPoint(x: 500, y: 200),
            preset: .human,
            targetWidth: 44.0,
            fps: 120.0,
            initialVelocity: .zero,
            curveSignOverride: 1.0,
            phaseOverride: 0.0
        )
        let momentum = MotionPhysics.generatePath(
            from: CGPoint(x: 100, y: 200),
            to: CGPoint(x: 500, y: 200),
            preset: .human,
            targetWidth: 44.0,
            fps: 120.0,
            initialVelocity: CGPoint(x: 0, y: -900),
            curveSignOverride: 1.0,
            phaseOverride: 0.0
        )
        XCTAssertLessThan(momentum[3].point.y, flat[3].point.y)
    }

    func testOverlayCompositorSupersededCompletionAndSpriteCache() {
        let comp = OverlayCompositor(coordinator: SessionCoordinator())
        let supersededExp = expectation(description: "superseded move completion fired")
        let hiddenExp = expectation(description: "hideCursor completion fired")

        comp.animateMove(sessionId: "s-smooth", to: CGPoint(x: 800, y: 500), targetWidth: 44, presetOverride: .human, label: "first") {
            supersededExp.fulfill()
        }
        comp.animateMove(sessionId: "s-smooth", to: CGPoint(x: 300, y: 200), targetWidth: 44, presetOverride: .human, label: "second") {
            hiddenExp.fulfill()
        }
        wait(for: [supersededExp], timeout: 1.0)
        comp.hideCursor(sessionId: "s-smooth")
        wait(for: [hiddenExp], timeout: 1.0)

        let before = CursorRenderer.spriteCacheCountForTesting()
        let s1 = CursorRenderer.renderCursorSprite(skin: .default, activeLabel: "sprite-test-uniq", backingScale: 2.0)
        let afterFirst = CursorRenderer.spriteCacheCountForTesting()
        let s2 = CursorRenderer.renderCursorSprite(skin: .default, activeLabel: "sprite-test-uniq", backingScale: 2.0)
        let afterSecond = CursorRenderer.spriteCacheCountForTesting()
        XCTAssertNotNil(s1)
        XCTAssertNotNil(s2)
        XCTAssertGreaterThan(s1!.image.width, 60)
        XCTAssertEqual(afterFirst, before + 1)
        XCTAssertEqual(afterSecond, afterFirst)
    }

    // MARK: - Non-Intrusive R1 Contract Tests (Milestone 3)

    private func makeTestBridgeContext() -> (
        coord: SessionCoordinator,
        guardObj: SafetyGuard,
        refStore: RefStore,
        comp: OverlayCompositor,
        ax: AXBridge,
        router: RpcRouter
    ) {
        let coord = SessionCoordinator()
        let guardObj = SafetyGuard(env: [:])
        let refStore = RefStore()
        let ocr = VisionOcrBridge()
        let comp = OverlayCompositor(coordinator: coord)
        let ax = AXBridge(coordinator: coord, safetyGuard: guardObj, refStore: refStore, ocrBridge: ocr)
        let ctx = DaemonContext(
            socketPath: "/tmp/kp-test-r1.sock",
            compositor: comp,
            axBridge: ax,
            coordinator: coord,
            safetyGuard: guardObj,
            refStore: refStore,
            ocrBridge: ocr,
            rssProvider: { 10.0 }
        )
        let router = RpcRouter.makeDefault(context: ctx)
        return (coord, guardObj, refStore, comp, ax, router)
    }

    private func firstNonDeniedRegularAppName(guardObj: SafetyGuard) -> String? {
        NSWorkspace.shared.runningApplications.first { app in
            app.activationPolicy == .regular &&
                !(app.localizedName ?? "").isEmpty &&
                guardObj.isAppDenied(AppIdentity.from(app)) == nil
        }?.localizedName
    }

    func testNonIntrusivePhysicalModeDisabledAndOcrTargetRejected() {
        let (_, _, refStore, _, ax, _) = makeTestBridgeContext()
        let beforeFrontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
        let missingApp = "__KoffPointerNonExistentApp__"

        let physClick = ax.performClick(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, mode: "physical")
        XCTAssertFalse(physClick.clicked)
        XCTAssertEqual(physClick.method, "blocked-physical-mode-disabled")

        let physClickNoApp = ax.performClick(sessionId: "s1", appName: nil, x: 100, y: 100, ref: nil, mode: "physical")
        XCTAssertFalse(physClickNoApp.clicked)
        XCTAssertEqual(physClickNoApp.method, "blocked-physical-mode-disabled")

        let physDbl = ax.performDoubleClick(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, mode: "physical")
        XCTAssertFalse(physDbl.clicked)
        XCTAssertEqual(physDbl.method, "blocked-physical-mode-disabled")

        let physRight = ax.performRightClick(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, mode: "physical")
        XCTAssertFalse(physRight.clicked)
        XCTAssertEqual(physRight.method, "blocked-physical-mode-disabled")

        let physScroll = ax.performScroll(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, dx: 0, dy: -40, mode: "physical")
        XCTAssertFalse(physScroll.ok)
        XCTAssertEqual(physScroll.detail, "blocked-physical-mode-disabled")

        let physDrag = ax.performDrag(sessionId: "s1", appName: missingApp, fromPt: CGPoint(x: 100, y: 100), toPt: CGPoint(x: 200, y: 200), mode: "physical")
        XCTAssertFalse(physDrag.ok)
        XCTAssertEqual(physDrag.detail, "blocked-physical-mode-disabled")

        refStore.mergeOcrEntries(
            sessionId: "s1",
            appName: "CanvasApp",
            ocrEntries: ["@v1": BoundsDTO(x: 50, y: 50, width: 40, height: 20)],
            setLatest: true
        )
        let ocrClick = ax.performClick(sessionId: "s1", appName: nil, x: 70, y: 60, ref: "@v1", mode: "virtual")
        XCTAssertFalse(ocrClick.clicked)
        XCTAssertEqual(ocrClick.method, "non-intrusive-unsupported:ocr-target")

        let ocrScroll = ax.performScroll(sessionId: "s1", appName: nil, x: 70, y: 60, ref: "@v1", dx: 0, dy: -40, mode: "virtual")
        XCTAssertFalse(ocrScroll.ok)
        XCTAssertEqual(ocrScroll.detail, "non-intrusive-unsupported:ocr-target")

        let afterFrontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
        XCTAssertEqual(afterFrontPid, beforeFrontPid)
    }

    func testNonIntrusiveMissingTargetAppAndAppNotRunningFailClosed() {
        let (_, _, _, _, ax, _) = makeTestBridgeContext()
        let missingApp = "__KoffPointerNonExistentApp__"

        // Coordinate/target actions without appName or ref must fail closed instead of hitting live desktop windows
        let clickNil = ax.performClick(sessionId: "s1", appName: nil, x: 100, y: 100, ref: nil, mode: nil)
        XCTAssertFalse(clickNil.clicked)
        XCTAssertEqual(clickNil.method, "non-intrusive-unsupported:missing-target-app")

        let dblNil = ax.performDoubleClick(sessionId: "s1", appName: nil, x: 100, y: 100, ref: nil, mode: nil)
        XCTAssertFalse(dblNil.clicked)
        XCTAssertEqual(dblNil.method, "non-intrusive-unsupported:missing-target-app")

        let rightNil = ax.performRightClick(sessionId: "s1", appName: nil, x: 100, y: 100, ref: nil, mode: nil)
        XCTAssertFalse(rightNil.clicked)
        XCTAssertEqual(rightNil.method, "non-intrusive-unsupported:missing-target-app")

        let scrollNil = ax.performScroll(sessionId: "s1", appName: nil, x: 100, y: 100, ref: nil, dx: 0, dy: -40, mode: nil)
        XCTAssertFalse(scrollNil.ok)
        XCTAssertEqual(scrollNil.detail, "non-intrusive-unsupported:missing-target-app")

        let dragNil = ax.performDrag(sessionId: "s1", appName: nil, fromPt: CGPoint(x: 100, y: 100), toPt: CGPoint(x: 200, y: 200), mode: nil)
        XCTAssertFalse(dragNil.ok)
        XCTAssertEqual(dragNil.detail, "non-intrusive-unsupported:drag")

        let typeNil = ax.typeText(sessionId: "s1", ref: nil, text: "hello", appName: nil)
        XCTAssertFalse(typeNil.typed)
        XCTAssertEqual(typeNil.reason, "non-intrusive-unsupported:missing-target-app")

        let keyNil = ax.pressKey(key: "return", modifiers: [], sessionId: "s1", appName: nil, windowId: nil)
        XCTAssertFalse(keyNil.pressed)
        XCTAssertEqual(keyNil.reason, "non-intrusive-unsupported:missing-target-app")

        // Unresolvable appName must fail closed with app-not-running across all actions
        let clickMissing = ax.performClick(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, mode: nil)
        XCTAssertFalse(clickMissing.clicked)
        XCTAssertEqual(clickMissing.method, "app-not-running")

        let dblMissing = ax.performDoubleClick(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, mode: nil)
        XCTAssertFalse(dblMissing.clicked)
        XCTAssertEqual(dblMissing.method, "app-not-running")

        let rightMissing = ax.performRightClick(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, mode: nil)
        XCTAssertFalse(rightMissing.clicked)
        XCTAssertEqual(rightMissing.method, "app-not-running")

        let scrollMissing = ax.performScroll(sessionId: "s1", appName: missingApp, x: 100, y: 100, ref: nil, dx: 0, dy: -40, mode: nil)
        XCTAssertFalse(scrollMissing.ok)
        XCTAssertEqual(scrollMissing.detail, "app-not-running")

        let dragMissing = ax.performDrag(sessionId: "s1", appName: missingApp, fromPt: CGPoint(x: 100, y: 100), toPt: CGPoint(x: 200, y: 200), mode: nil)
        XCTAssertFalse(dragMissing.ok)
        XCTAssertEqual(dragMissing.detail, "app-not-running")

        let typeMissing = ax.typeText(sessionId: "s1", ref: nil, text: "hello", appName: missingApp)
        XCTAssertFalse(typeMissing.typed)
        XCTAssertEqual(typeMissing.reason, "app-not-running")

        let keyMissing = ax.pressKey(key: "return", modifiers: [], sessionId: "s1", appName: missingApp, windowId: nil)
        XCTAssertFalse(keyMissing.pressed)
        XCTAssertEqual(keyMissing.reason, "app-not-running")
    }

    func testNonIntrusiveTypeTextRefFailClosedAndPauseOnlyBlocking() {
        let (coord, guardObj, refStore, _, ax, _) = makeTestBridgeContext()
        let missingApp = "__KoffPointerNonExistentApp__"

        let invalidRefNoApp = ax.typeText(sessionId: "s1", ref: "@e99", text: "hi", appName: nil)
        XCTAssertFalse(invalidRefNoApp.typed)
        XCTAssertEqual(invalidRefNoApp.reason, "invalid-ref")

        refStore.mergeOcrEntries(
            sessionId: "s1",
            appName: "CanvasApp",
            ocrEntries: ["@v1": BoundsDTO(x: 10, y: 10, width: 20, height: 20)],
            setLatest: true
        )
        let ocrRefNoApp = ax.typeText(sessionId: "s1", ref: "@v1", text: "hi", appName: nil)
        XCTAssertFalse(ocrRefNoApp.typed)
        XCTAssertEqual(ocrRefNoApp.reason, "non-intrusive-unsupported:ocr-target")

        if let runningApp = firstNonDeniedRegularAppName(guardObj: guardObj) {
            let invalidRefWithApp = ax.typeText(sessionId: "s1", ref: "@e99", text: "hi", appName: runningApp)
            XCTAssertFalse(invalidRefWithApp.typed)
            XCTAssertEqual(invalidRefWithApp.reason, "invalid-ref")

            refStore.mergeOcrEntries(
                sessionId: "s1",
                appName: runningApp,
                ocrEntries: ["@v1": BoundsDTO(x: 10, y: 10, width: 20, height: 20)],
                setLatest: true
            )
            let ocrRefWithApp = ax.typeText(sessionId: "s1", ref: "@v1", text: "hi", appName: runningApp)
            XCTAssertFalse(ocrRefWithApp.typed)
            XCTAssertEqual(ocrRefWithApp.reason, "non-intrusive-unsupported:ocr-target")
        }

        // humanActive alone (when paused == false) must NOT block PID-targeted typeText/pressKey
        let now = CACurrentMediaTime()
        coord.takeover.recordPhysicalSample(point: CGPoint(x: 100, y: 100), now: now)
        coord.takeover.recordPhysicalSample(point: CGPoint(x: 140, y: 100), now: now)
        let st = coord.takeover.state()
        XCTAssertTrue(st.humanActive)
        XCTAssertFalse(st.paused)

        let typeWhileHuman = ax.typeText(sessionId: "s1", ref: nil, text: "hi", appName: missingApp)
        XCTAssertFalse(typeWhileHuman.typed)
        XCTAssertEqual(typeWhileHuman.reason, "app-not-running")

        let keyWhileHuman = ax.pressKey(key: "return", modifiers: [], sessionId: "s1", appName: missingApp, windowId: nil)
        XCTAssertFalse(keyWhileHuman.pressed)
        XCTAssertEqual(keyWhileHuman.reason, "yielded-to-human")

        // Explicit paused state blocks both typeText and pressKey immediately
        coord.takeover.setPaused(true)
        let typePaused = ax.typeText(sessionId: "s1", ref: nil, text: "hi", appName: missingApp)
        XCTAssertFalse(typePaused.typed)
        XCTAssertEqual(typePaused.reason, "paused-by-human")

        let keyPaused = ax.pressKey(key: "return", modifiers: [], sessionId: "s1", appName: missingApp, windowId: nil)
        XCTAssertFalse(keyPaused.pressed)
        XCTAssertEqual(keyPaused.reason, "paused-by-human")
    }

    func testNonIntrusiveLaunchAppBlocksForegroundActivation() throws {
        let (_, _, _, _, ax, router) = makeTestBridgeContext()
        let direct = ax.launchApp(name: "TextEdit", activate: true)
        XCTAssertFalse(direct.launched)
        XCTAssertEqual(direct.reason, "blocked-foreground-activation")

        let req = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"la1\",\"cmd\":\"launch_app\",\"appName\":\"TextEdit\",\"activate\":true}".data(using: .utf8)!
        )
        let resp = router.dispatch(req)
        XCTAssertFalse(resp.ok)
        XCTAssertEqual(resp.error, "blocked-foreground-activation")
    }

    func testHumanTakeoverSeedSampleBaselinePreservesFreshAndRebaselinesStale() {
        let freshMon = HumanTakeoverMonitor(env: [:])
        freshMon.recordPhysicalSample(point: CGPoint(x: 100, y: 100), now: 10.0)
        freshMon.seedSampleBaselineIfNeeded(now: 11.0) // <= defaultHoldSec (1.25s): preserves (100, 100)
        XCTAssertFalse(freshMon.state(withinSec: 1.25, now: 11.0).humanActive)
        freshMon.recordPhysicalSample(point: CGPoint(x: 130, y: 100), now: 11.1)
        XCTAssertTrue(freshMon.state(withinSec: 1.25, now: 11.2).humanActive)

        let staleMon = HumanTakeoverMonitor(env: [:])
        staleMon.recordPhysicalSample(point: CGPoint(x: 100, y: 100), now: 10.0)
        staleMon.seedSampleBaselineIfNeeded(now: 12.0) // > defaultHoldSec: silently re-baselines without setting humanActive
        XCTAssertFalse(staleMon.state(withinSec: 1.25, now: 12.0).humanActive)
        if let cur = CGEvent(source: nil)?.location {
            staleMon.recordPhysicalSample(point: CGPoint(x: cur.x + 10, y: cur.y), now: 12.1)
            XCTAssertFalse(staleMon.state(withinSec: 1.25, now: 12.1).humanActive)
            staleMon.recordPhysicalSample(point: CGPoint(x: cur.x + 30, y: cur.y), now: 12.2)
            XCTAssertTrue(staleMon.state(withinSec: 1.25, now: 12.2).humanActive)
        }
    }

    func testRpcRouterPreflightShortCircuitsAndSkipsAfterSnapshotOnR1Halts() throws {
        let (coord, guardObj, _, comp, _, router) = makeTestBridgeContext()
        let showReq = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"sc1\",\"cmd\":\"show_cursor\",\"sessionId\":\"s-pre\",\"x\":50,\"y\":50}".data(using: .utf8)!
        )
        let showResp = router.dispatch(showReq)
        XCTAssertTrue(showResp.ok)

        let physReq = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"c-phys\",\"cmd\":\"click\",\"sessionId\":\"s-pre\",\"appName\":\"__KoffPointerNonExistentApp__\",\"x\":900,\"y\":700,\"mode\":\"physical\"}".data(using: .utf8)!
        )
        let physResp = router.dispatch(physReq)
        XCTAssertTrue(physResp.ok)
        XCTAssertEqual(physResp.data?["clicked"]?.value as? Bool, false)
        XCTAssertEqual(physResp.data?["method"]?.value as? String, "blocked-physical-mode-disabled")
        let cursorAfterPhys = comp.listCursors().first(where: { $0.sessionId == "s-pre" })
        XCTAssertEqual(cursorAfterPhys?.x ?? -1, 50.0, accuracy: 0.1)
        XCTAssertEqual(cursorAfterPhys?.y ?? -1, 50.0, accuracy: 0.1)

        coord.takeover.setPaused(true)
        let pausedReq = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"c-paused\",\"cmd\":\"click\",\"sessionId\":\"s-pre\",\"appName\":\"__KoffPointerNonExistentApp__\",\"x\":900,\"y\":700}".data(using: .utf8)!
        )
        let pausedResp = router.dispatch(pausedReq)
        XCTAssertTrue(pausedResp.ok)
        XCTAssertEqual(pausedResp.data?["clicked"]?.value as? Bool, false)
        XCTAssertEqual(pausedResp.data?["method"]?.value as? String, "paused-by-human")
        let cursorAfterPaused = comp.listCursors().first(where: { $0.sessionId == "s-pre" })
        XCTAssertEqual(cursorAfterPaused?.x ?? -1, 50.0, accuracy: 0.1)
        XCTAssertEqual(cursorAfterPaused?.y ?? -1, 50.0, accuracy: 0.1)

        coord.takeover.setPaused(false)
        let batchTargetApp = firstNonDeniedRegularAppName(guardObj: guardObj) ?? "__KoffPointerNonExistentApp__"

        let batchPhysReq = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"b-phys\",\"cmd\":\"batch\",\"sessionId\":\"s-pre\",\"appName\":\"\(batchTargetApp)\",\"actions\":[{\"action\":\"click\",\"x\":100,\"y\":100,\"mode\":\"physical\"}],\"afterSnapshot\":{\"mode\":\"auto\"}}".data(using: .utf8)!
        )
        let batchPhysResp = router.dispatch(batchPhysReq)
        XCTAssertTrue(batchPhysResp.ok)
        XCTAssertEqual(batchPhysResp.data?["failed"]?.value as? Int, 1)
        XCTAssertNil(batchPhysResp.data?["afterSnapshot"])

        if let runningApp = firstNonDeniedRegularAppName(guardObj: guardObj) {
            let batchDragReq = try JSONDecoder().decode(
                RpcRequest.self,
                from: "{\"id\":\"b-drag\",\"cmd\":\"batch\",\"sessionId\":\"s-pre\",\"appName\":\"\(runningApp)\",\"actions\":[{\"action\":\"drag\",\"fromX\":100,\"fromY\":100,\"toX\":200,\"toY\":200}],\"afterSnapshot\":{\"mode\":\"auto\"}}".data(using: .utf8)!
            )
            let batchDragResp = router.dispatch(batchDragReq)
            XCTAssertTrue(batchDragResp.ok)
            XCTAssertEqual(batchDragResp.data?["failed"]?.value as? Int, 1)
            XCTAssertNil(batchDragResp.data?["afterSnapshot"])
        }
    }

    func testRefStoreDiagnoseMissWindowSessionStaleAndInvalid() {
        let store = RefStore(ttlSec: 60.0, maxSessions: 8)
        let b = BoundsDTO(x: 10, y: 20, width: 50, height: 30)

        // No scopes exist -> invalid-ref
        XCTAssertEqual(store.diagnoseMiss(for: "@e99", sessionId: "s1", appName: "Chrome", windowId: "w1", now: 100), "invalid-ref")

        // Populate s1/Chrome#w1 with @v1 and s2/Chrome#w2 with @v2
        store.mergeOcrEntries(sessionId: "s1", appName: "Chrome", ocrEntries: ["@v1": b], windowId: "w1", now: 100)
        store.mergeOcrEntries(sessionId: "s2", appName: "Chrome", ocrEntries: ["@v2": b], windowId: "w2", now: 100)

        // Same session + same app, different windowId has @v1 -> window-mismatch
        XCTAssertEqual(store.diagnoseMiss(for: "@v1", sessionId: "s1", appName: "Chrome", windowId: "w2", now: 101), "window-mismatch")
        // Other session has @v2 -> session-mismatch (must not leak sessionId)
        let sessMiss = store.diagnoseMiss(for: "@v2", sessionId: "s1", appName: "Chrome", windowId: "w1", now: 101)
        XCTAssertEqual(sessMiss, "session-mismatch")
        XCTAssertFalse(sessMiss.contains("s2"))
        // Requested scope exists without @v99 -> stale-ref
        XCTAssertEqual(store.diagnoseMiss(for: "@v99", sessionId: "s1", appName: "Chrome", windowId: "w1", now: 101), "stale-ref")
        // Uncached app -> invalid-ref
        XCTAssertEqual(store.diagnoseMiss(for: "@v99", sessionId: "s1", appName: "UnseenApp", windowId: nil, now: 101), "invalid-ref")
    }

    func testAXBridgeSemanticActionOrderAndScrollIntoViewContracts() {
        XCTAssertEqual(
            AXBridge.semanticActionOrder(forRole: "AXPopUpButton"),
            [kAXPressAction as String, kAXPickAction as String, kAXConfirmAction as String]
        )
        XCTAssertEqual(
            AXBridge.semanticActionOrder(forRole: "AXMenuButton"),
            [kAXPressAction as String, kAXPickAction as String, kAXConfirmAction as String]
        )
        XCTAssertFalse(AXBridge.semanticActionOrder(forRole: "AXPopUpButton").contains(kAXShowMenuAction as String))
        XCTAssertEqual(
            AXBridge.semanticActionOrder(forRole: "AXMenuItem"),
            [kAXPressAction as String, kAXPickAction as String, kAXConfirmAction as String]
        )
        XCTAssertEqual(
            AXBridge.semanticActionOrder(forRole: "AXSlider"),
            [kAXPressAction as String, kAXIncrementAction as String, kAXConfirmAction as String]
        )
        XCTAssertEqual(
            AXBridge.semanticActionOrder(forRole: "AXButton"),
            [kAXPressAction as String, kAXConfirmAction as String, kAXPickAction as String]
        )

        let (_, _, refStore, _, ax, _) = makeTestBridgeContext()
        refStore.mergeOcrEntries(
            sessionId: "s1",
            appName: "CanvasApp",
            ocrEntries: ["@v1": BoundsDTO(x: 20, y: 20, width: 50, height: 20)],
            setLatest: true
        )

        // dx=0, dy=0 with nil ref and valid app -> missing-scroll-delta (or app-not-running if missing)
        let missingAppScroll = ax.performScroll(sessionId: "s1", appName: nil, x: 10, y: 10, ref: nil, dx: 0, dy: 0)
        XCTAssertFalse(missingAppScroll.ok)
        XCTAssertEqual(missingAppScroll.detail, "non-intrusive-unsupported:missing-target-app")

        // dx=0, dy=0 with OCR ref -> non-intrusive-unsupported:ocr-target
        let ocrScrollIntoView = ax.performScroll(sessionId: "s1", appName: nil, x: nil, y: nil, ref: "@v1", dx: 0, dy: 0)
        XCTAssertFalse(ocrScrollIntoView.ok)
        XCTAssertEqual(ocrScrollIntoView.detail, "non-intrusive-unsupported:ocr-target")

        // dx=0, dy=0 with unknown ref in populated scope -> stale-ref; in empty session -> invalid-ref
        let staleRefScroll = ax.performScroll(sessionId: "s1", appName: nil, x: nil, y: nil, ref: "@e99", dx: 0, dy: 0)
        XCTAssertFalse(staleRefScroll.ok)
        XCTAssertEqual(staleRefScroll.detail, "stale-ref")

        let badRefScroll = ax.performScroll(sessionId: "s-empty", appName: nil, x: nil, y: nil, ref: "@e99", dx: 0, dy: 0)
        XCTAssertFalse(badRefScroll.ok)
        XCTAssertEqual(badRefScroll.detail, "invalid-ref")
    }

    func testPhysicalCursorWarpTripwireAndStatusPolicyMetadata() throws {
        let target = BoundsDTO(x: 400, y: 300, width: 120, height: 40)
        // Jumps from outside directly into target bounds within 120ms -> true
        XCTAssertTrue(
            AXBridge.didTargetWarpPhysicalCursor(
                before: CGPoint(x: 100, y: 100),
                after: CGPoint(x: 450, y: 320),
                targetBounds: target,
                elapsedMs: 18.0
            )
        )
        // Motionless -> false
        XCTAssertFalse(
            AXBridge.didTargetWarpPhysicalCursor(
                before: CGPoint(x: 100, y: 100),
                after: CGPoint(x: 101, y: 100),
                targetBounds: target,
                elapsedMs: 18.0
            )
        )
        // Too slow (> 120ms) -> false
        XCTAssertFalse(
            AXBridge.didTargetWarpPhysicalCursor(
                before: CGPoint(x: 100, y: 100),
                after: CGPoint(x: 450, y: 320),
                targetBounds: target,
                elapsedMs: 250.0
            )
        )
        // Ended outside target bounds -> false
        XCTAssertFalse(
            AXBridge.didTargetWarpPhysicalCursor(
                before: CGPoint(x: 100, y: 100),
                after: CGPoint(x: 900, y: 700),
                targetBounds: target,
                elapsedMs: 15.0
            )
        )

        let (_, _, _, _, _, router) = makeTestBridgeContext()
        let statusReq = try JSONDecoder().decode(RpcRequest.self, from: "{\"id\":\"st1\",\"cmd\":\"status\"}".data(using: .utf8)!)
        let resp = router.dispatch(statusReq)
        XCTAssertTrue(resp.ok)
        XCTAssertEqual(resp.data?["strictNonIntrusive"]?.value as? Bool, true)
        XCTAssertEqual(resp.data?["nonIntrusivePolicyVersion"]?.value as? Int, 2)
        XCTAssertNotNil(resp.data?["binaryFingerprint"]?.value as? String)

        // Click strategy halt short-circuit prevents falling through after warp/focus/security blocks
        XCTAssertTrue(AXBridge.shouldShortCircuitClickStrategy(method: "blocked-target-warped-cursor"))
        XCTAssertTrue(AXBridge.shouldShortCircuitClickStrategy(method: "blocked-target-stole-focus"))
        XCTAssertTrue(AXBridge.shouldShortCircuitClickStrategy(method: "blocked-secure-field"))
        XCTAssertTrue(AXBridge.shouldShortCircuitClickStrategy(method: "non-intrusive-unsupported:frontmost-focus-protected"))
        XCTAssertFalse(AXBridge.shouldShortCircuitClickStrategy(method: ""))
        XCTAssertFalse(AXBridge.shouldShortCircuitClickStrategy(method: "non-intrusive-unsupported:click"))

        // ForegroundFocusTripwire detects background target stealing OS focus
        XCTAssertTrue(AXBridge.didTargetStealForegroundFocus(beforeFrontPid: 100, afterFrontPid: 200, targetPid: 200, elapsedMs: 40.0))
        XCTAssertFalse(AXBridge.didTargetStealForegroundFocus(beforeFrontPid: 200, afterFrontPid: 200, targetPid: 200, elapsedMs: 40.0))
        XCTAssertFalse(AXBridge.didTargetStealForegroundFocus(beforeFrontPid: 100, afterFrontPid: 300, targetPid: 200, elapsedMs: 40.0))
        XCTAssertFalse(AXBridge.didTargetStealForegroundFocus(beforeFrontPid: 100, afterFrontPid: 200, targetPid: 200, elapsedMs: 500.0))
    }

    func testHumanTakeoverKeyboardCounterDetectionAndStaleRebaseline() {
        let mon = HumanTakeoverMonitor(env: [:])
        mon.recordPhysicalKeyCounter(10, idleSec: 5.0, now: 100.0)
        XCTAssertFalse(mon.state(withinSec: 1.25, now: 100.1).humanActive)

        // Fresh key press within hold window -> humanActive true
        mon.recordPhysicalKeyCounter(11, idleSec: 0.1, now: 101.0)
        XCTAssertTrue(mon.state(withinSec: 1.25, now: 101.1).humanActive)
        XCTAssertFalse(mon.state(withinSec: 1.25, now: 102.5).humanActive)

        // Stale counter change (idleSec >= 1.25s) re-baselines silently without flagging humanActive
        mon.recordPhysicalKeyCounter(12, idleSec: 5.0, now: 110.0)
        XCTAssertFalse(mon.state(withinSec: 1.25, now: 110.0).humanActive)
    }

    func testRequestPermissionsRpcContractWithoutPrompt() throws {
        let (_, _, _, _, _, router) = makeTestBridgeContext()
        let req = try JSONDecoder().decode(
            RpcRequest.self,
            from: "{\"id\":\"rp1\",\"cmd\":\"request_permissions\",\"promptAccessibility\":false,\"promptScreenRecording\":false}".data(using: .utf8)!
        )
        let resp = router.dispatch(req)
        XCTAssertTrue(resp.ok)
        XCTAssertNotNil(resp.data?["accessibilityGranted"]?.value as? Bool)
        XCTAssertNotNil(resp.data?["screenRecordingGranted"]?.value as? Bool)
        XCTAssertEqual(resp.data?["promptedAccessibility"]?.value as? Bool, false)
        XCTAssertEqual(resp.data?["promptedScreenRecording"]?.value as? Bool, false)
        XCTAssertNotNil(resp.data?["bundleIdentifier"]?.value as? String)
    }

    func testRefStoreMergeSubtreeEntriesPreservesParentAndReplacesOnlySubtreeRefs() {
        let store = RefStore()
        let parentEl = AXUIElementCreateApplication(getpid())
        let subEl1 = AXUIElementCreateApplication(getpid())
        let subEl2 = AXUIElementCreateApplication(getpid())
        let ocrBounds = BoundsDTO(x: 50, y: 60, width: 80, height: 24)

        store.replaceScope(sessionId: "s1", appName: "Chrome", entries: ["@e1": .ax(parentEl), "@e14": .ax(parentEl)], windowId: "w1")
        store.mergeOcrEntries(sessionId: "s1", appName: "Chrome", ocrEntries: ["@v1": ocrBounds], windowId: "w1")
        store.mergeSubtreeEntries(sessionId: "s1", appName: "Chrome", entries: ["@s1": .ax(subEl1), "@s2": .ax(subEl1)], windowId: "w1")

        // Parent @e14 and OCR @v1 MUST survive subtree merge
        XCTAssertNotNil(store.target(for: "@e14", sessionId: "s1", appName: "Chrome", windowId: "w1"))
        XCTAssertNotNil(store.target(for: "@v1", sessionId: "s1", appName: "Chrome", windowId: "w1"))
        XCTAssertNotNil(store.target(for: "@s1", sessionId: "s1", appName: "Chrome", windowId: "w1"))
        XCTAssertNotNil(store.target(for: "@s2", sessionId: "s1", appName: "Chrome", windowId: "w1"))

        // Second subtree merge replaces old @s* entries while preserving @e14 and @v1
        store.mergeSubtreeEntries(sessionId: "s1", appName: "Chrome", entries: ["@s1": .ax(subEl2)], windowId: "w1")
        XCTAssertNotNil(store.target(for: "@e14", sessionId: "s1", appName: "Chrome", windowId: "w1"))
        XCTAssertNotNil(store.target(for: "@v1", sessionId: "s1", appName: "Chrome", windowId: "w1"))
        XCTAssertNotNil(store.target(for: "@s1", sessionId: "s1", appName: "Chrome", windowId: "w1"))
        XCTAssertNil(store.target(for: "@s2", sessionId: "s1", appName: "Chrome", windowId: "w1"))
    }

    func testVisionCoordinateMapperRetinaCropAndReverseMapping() {
        let winFrame = CGRect(x: -1920, y: 40, width: 1000, height: 600)

        // 1x, 2x, 3x Retina scale round-trip accuracy <= 0.5px
        for scale in [CGFloat(1.0), CGFloat(2.0), CGFloat(3.0)] {
            let imgW = Int(winFrame.width * scale)
            let imgH = Int(winFrame.height * scale)
            let region = BoundsDTO(x: -1720, y: 140, width: 400, height: 200)
            guard let crop = VisionCoordinateMapper.computeCrop(
                region: region,
                windowFrame: winFrame,
                scale: scale,
                imageWidth: imgW,
                imageHeight: imgH
            ) else {
                XCTFail("Expected valid crop at scale \(scale)")
                continue
            }
            XCTAssertEqual(crop.pixelRect.minX, 200 * scale, accuracy: 0.5)
            XCTAssertEqual(crop.pixelRect.minY, 100 * scale, accuracy: 0.5)
            XCTAssertEqual(crop.pixelRect.width, 400 * scale, accuracy: 0.5)
            XCTAssertEqual(crop.pixelRect.height, 200 * scale, accuracy: 0.5)

            // Vision normalized box at top-left quarter of crop (y=0.75..1.0)
            let global = VisionCoordinateMapper.toGlobalCGBounds(
                normalizedBox: CGRect(x: 0.25, y: 0.75, width: 0.5, height: 0.25),
                windowFrame: crop.croppedFrame
            )
            XCTAssertEqual(global.x, -1720 + 100, accuracy: 0.5)
            XCTAssertEqual(global.y, 140, accuracy: 0.5)
            XCTAssertEqual(global.width, 200, accuracy: 0.5)
            XCTAssertEqual(global.height, 50, accuracy: 0.5)
        }

        // Completely disjoint region returns nil
        let outside = BoundsDTO(x: 500, y: 500, width: 200, height: 200)
        XCTAssertNil(
            VisionCoordinateMapper.computeCrop(
                region: outside,
                windowFrame: winFrame,
                scale: 2.0,
                imageWidth: 2000,
                imageHeight: 1200
            )
        )
    }

    func testAutoOcrBlindContainerHeuristicAndChromiumBundleDetection() {
        let win = BoundsDTO(x: 0, y: 0, width: 1000, height: 800)
        // 6 toolbar buttons at top (y=0..40) + giant 75% canvas at y=80..760 with 0 interactive children inside
        let toolbar: [AxElementDTO] = (1...6).map { i in
            AxElementDTO(
                ref: "@e\(i)", role: "button", name: "Tool \(i)", value: "", enabled: true,
                bounds: BoundsDTO(x: Double(i * 60), y: 10, width: 50, height: 30)
            )
        }
        let blindCanvas = BoundsDTO(x: 0, y: 80, width: 1000, height: 680)
        XCTAssertTrue(
            AXBridge.shouldTriggerAutoOcr(
                elements: toolbar,
                windowBounds: win,
                largeContainerBounds: [blindCanvas],
                hasRegion: false
            )
        )

        // Same window, but 4 buttons inside the container -> dense AX, do NOT trigger auto OCR
        let denseElements = toolbar + (1...4).map { i in
            AxElementDTO(
                ref: "@e\(i + 6)", role: "button", name: "Card \(i)", value: "", enabled: true,
                bounds: BoundsDTO(x: Double(i * 150), y: 200, width: 100, height: 40)
            )
        }
        XCTAssertFalse(
            AXBridge.shouldTriggerAutoOcr(
                elements: denseElements,
                windowBounds: win,
                largeContainerBounds: [blindCanvas],
                hasRegion: false
            )
        )

        // Text editor (large textarea inside scroll area) -> do NOT trigger auto OCR
        let editorElements = toolbar + [
            AxElementDTO(
                ref: "@e7", role: "textarea", name: "Document", value: "hello", enabled: true,
                bounds: BoundsDTO(x: 10, y: 90, width: 980, height: 660)
            )
        ]
        XCTAssertFalse(
            AXBridge.shouldTriggerAutoOcr(
                elements: editorElements,
                windowBounds: win,
                largeContainerBounds: [blindCanvas],
                hasRegion: false
            )
        )

        // Explicit ocrRegion always triggers
        XCTAssertTrue(
            AXBridge.shouldTriggerAutoOcr(
                elements: denseElements,
                windowBounds: win,
                largeContainerBounds: [],
                hasRegion: true
            )
        )

        // Chromium/Electron bundle ID matching
        XCTAssertTrue(AXBridge.isKnownChromiumBundleId("com.microsoft.VSCode"))
        XCTAssertTrue(AXBridge.isKnownChromiumBundleId("com.todesktop.230313mzl4w4u92"))
        XCTAssertTrue(AXBridge.isKnownChromiumBundleId("com.figma.Desktop"))
        XCTAssertTrue(AXBridge.isKnownChromiumBundleId("com.google.Chrome"))
        XCTAssertFalse(AXBridge.isKnownChromiumBundleId("com.apple.calculator"))
        XCTAssertFalse(AXBridge.isKnownChromiumBundleId(nil))
    }

    func testSnapshotRootRefFailClosedForOcrAndMissingRefs() {
        let (_, _, refStore, _, ax, _) = makeTestBridgeContext()
        refStore.mergeOcrEntries(
            sessionId: "s1",
            appName: "Finder",
            ocrEntries: ["@v1": BoundsDTO(x: 10, y: 10, width: 50, height: 20)]
        )

        if ax.accessibilityGranted() {
            let ocrRes = ax.snapshot(sessionId: "s1", appName: "Finder", rootRef: "@v1")
            XCTAssertNotNil(ocrRes.error)
            XCTAssertTrue(ocrRes.error?.contains("root-ref-requires-ax") == true, "Got: \(ocrRes.error ?? "")")

            let missingRes = ax.snapshot(sessionId: "s1", appName: "Finder", rootRef: "@e999")
            XCTAssertNotNil(missingRes.error)
            XCTAssertTrue(missingRes.error?.hasPrefix("root-ref-") == true, "Got: \(missingRes.error ?? "")")
        }
    }

    func testAnyCodablePreservesZeroAndOneNumbersWithoutCoercingToBool() throws {
        let win = AppWindowDTO(windowId: "57", title: "Main", bounds: BoundsDTO(x: 0, y: 1, width: 1512, height: 949))
        let resp = RpcResponse.success(id: "enc1", [
            "window": jsonDict(win),
            "zeroInt": 0,
            "oneInt": 1,
            "zeroDouble": 0.0,
            "flagFalse": false,
            "flagTrue": true
        ])
        let data = try JSONEncoder().encode(resp)
        let text = String(data: data, encoding: .utf8) ?? ""
        // Bounds x=0 and y=1 MUST encode as JSON numbers, NOT booleans false/true!
        XCTAssertTrue(text.contains("\"x\":0"), "Expected numeric x:0 in \(text)")
        XCTAssertTrue(text.contains("\"y\":1"), "Expected numeric y:1 in \(text)")
        XCTAssertTrue(text.contains("\"zeroInt\":0"), "Expected numeric zeroInt:0 in \(text)")
        XCTAssertTrue(text.contains("\"oneInt\":1"), "Expected numeric oneInt:1 in \(text)")
        XCTAssertTrue(text.contains("\"flagFalse\":false"), "Expected boolean flagFalse:false in \(text)")
        XCTAssertTrue(text.contains("\"flagTrue\":true"), "Expected boolean flagTrue:true in \(text)")
    }
}
