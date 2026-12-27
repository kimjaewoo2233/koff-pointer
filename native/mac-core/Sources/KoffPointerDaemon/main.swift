import AppKit
import Darwin
import Foundation
import KoffPointerCore

private final class ShutdownController {
    private let signalQueue = DispatchQueue(label: "com.koff-pointer.signals")
    private var shuttingDown = false
    private weak var server: UnixSocketServer?
    private weak var safetyGuard: SafetyGuard?

    func attach(server: UnixSocketServer, safetyGuard: SafetyGuard) {
        signalQueue.sync {
            self.server = server
            self.safetyGuard = safetyGuard
        }
    }

    private func performShutdownLocked() {
        guard !shuttingDown else { return }
        shuttingDown = true
        server?.stop()
        safetyGuard?.flushAudit()
        fflush(stdout)
        fflush(stderr)
        exit(0)
    }

    func requestShutdown() {
        signalQueue.async { [weak self] in
            self?.performShutdownLocked()
        }
    }

    func install() -> [DispatchSourceSignal] {
        var sources: [DispatchSourceSignal] = []
        for sig in [SIGINT, SIGTERM] {
            let source = DispatchSource.makeSignalSource(signal: sig, queue: signalQueue)
            source.setEventHandler { [weak self] in
                self?.performShutdownLocked()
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

private let shutdownController = ShutdownController()
let signalSources = shutdownController.install()

let context = DaemonContext(
    socketPath: socketPath,
    compositor: compositor,
    axBridge: axBridge,
    coordinator: coordinator,
    safetyGuard: safetyGuard,
    refStore: refStore,
    ocrBridge: ocrBridge,
    rssProvider: currentProcessRssMb,
    onShutdown: {
        shutdownController.requestShutdown()
    }
)
let router = RpcRouter.makeDefault(context: context)

let server = UnixSocketServer(socketPath: socketPath) { req, isCancelled in
    router.dispatch(req, isCancelled: isCancelled)
}

shutdownController.attach(server: server, safetyGuard: safetyGuard)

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
