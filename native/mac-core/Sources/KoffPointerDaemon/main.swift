import AppKit
import Darwin
import Foundation
import KoffPointerCore

private final class ShutdownController {
    private let signalQueue = DispatchQueue(label: "com.koff-pointer.signals")
    private var shuttingDown = false

    func install(server: UnixSocketServer, safetyGuard: SafetyGuard) -> [DispatchSourceSignal] {
        var sources: [DispatchSourceSignal] = []
        for sig in [SIGINT, SIGTERM] {
            let source = DispatchSource.makeSignalSource(signal: sig, queue: signalQueue)
            source.setEventHandler { [weak self] in
                guard let self = self, !self.shuttingDown else { return }
                self.shuttingDown = true
                server.stop()
                safetyGuard.flushAudit()
                fflush(stdout)
                fflush(stderr)
                exit(0)
            }
            source.resume()
            sources.append(source)
        }
        return sources
    }
}

signal(SIGPIPE, SIG_IGN)
signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)

let socketPath = ProcessInfo.processInfo.environment["KOFF_POINTER_SOCKET"] ?? "/tmp/koff-pointer.sock"

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let coordinator = SessionCoordinator.shared
let safetyGuard = SafetyGuard()
let refStore = RefStore()
let ocrBridge = VisionOcrBridge()
let compositor = OverlayCompositor(coordinator: coordinator)
compositor.setupWindowOnMain()

let axBridge = AXBridge(
    coordinator: coordinator,
    safetyGuard: safetyGuard,
    refStore: refStore,
    ocrBridge: ocrBridge
)

let context = DaemonContext(
    socketPath: socketPath,
    compositor: compositor,
    axBridge: axBridge,
    coordinator: coordinator,
    safetyGuard: safetyGuard,
    refStore: refStore,
    ocrBridge: ocrBridge,
    rssProvider: currentProcessRssMb
)
let router = RpcRouter.makeDefault(context: context)

let server = UnixSocketServer(socketPath: socketPath) { req, isCancelled in
    router.dispatch(req, isCancelled: isCancelled)
}

private let shutdownController = ShutdownController()
let signalSources = shutdownController.install(server: server, safetyGuard: safetyGuard)

do {
    try server.start()
    fputs("[koff-pointer-daemon] Ready on \(socketPath) (120Hz virtual cursor overlay)\n", stdout)
    fflush(stdout)
} catch {
    fputs("[koff-pointer-daemon] Fatal: \(error.localizedDescription)\n", stderr)
    fflush(stderr)
    safetyGuard.flushAudit()
    exit(1)
}

withExtendedLifetime(signalSources) {
    app.run()
}
