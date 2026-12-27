import Darwin
import Foundation

private final class ClientSlotCounter {
    private let lock = NSLock()
    private let limit: Int
    private var active: Int = 0

    init(limit: Int) {
        self.limit = max(1, limit)
    }

    func tryAcquire() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if active >= limit {
            return false
        }
        active += 1
        return true
    }

    func release() {
        lock.lock()
        if active > 0 {
            active -= 1
        }
        lock.unlock()
    }
}

public final class UnixSocketServer {
    private static let bindUmaskLock = NSLock()
    private static let busyResponseData = Data(
        "{\"ok\":false,\"error\":\"Server busy: too many concurrent connections\"}\n".utf8
    )
    private static let encodeErrorData = Data(
        "{\"ok\":false,\"error\":\"Failed to encode response\"}\n".utf8
    )

    private let socketPath: String
    private let handler: (RpcRequest, @escaping () -> Bool) -> RpcResponse
    private let maxLineBytes: Int
    private let readTimeoutSec: Double
    private let writeTimeoutSec: Double
    private let clientSlots: ClientSlotCounter

    private let stateLock = NSLock()
    private let acceptQueue = DispatchQueue(label: "com.koff-pointer.ipc.accept")
    private let acceptQueueKey = DispatchSpecificKey<UInt8>()
    private let clientQueue = DispatchQueue(label: "com.koff-pointer.ipc.clients", attributes: .concurrent)

    private var serverFd: Int32 = -1
    private var acceptSource: DispatchSourceRead?
    private var cancelSem: DispatchSemaphore?
    private var didBind = false
    private var boundInode: (dev: dev_t, ino: ino_t)?
    private var isRunning = false

    public init(
        socketPath: String,
        maxLineBytes: Int = 1_048_576,
        readTimeoutSec: Double = 30.0,
        writeTimeoutSec: Double = 5.0,
        maxConcurrentClients: Int = 32,
        handler: @escaping (RpcRequest, @escaping () -> Bool) -> RpcResponse
    ) {
        self.socketPath = socketPath
        self.maxLineBytes = max(64, maxLineBytes)
        self.readTimeoutSec = readTimeoutSec.isFinite ? min(86_400.0, max(0.05, readTimeoutSec)) : 30.0
        self.writeTimeoutSec = writeTimeoutSec.isFinite ? min(86_400.0, max(0.05, writeTimeoutSec)) : 5.0
        self.clientSlots = ClientSlotCounter(limit: max(1, maxConcurrentClients))
        self.handler = handler
        acceptQueue.setSpecific(key: acceptQueueKey, value: 1)
    }

    public convenience init(
        socketPath: String,
        maxLineBytes: Int = 1_048_576,
        readTimeoutSec: Double = 30.0,
        writeTimeoutSec: Double = 5.0,
        maxConcurrentClients: Int = 32,
        handler: @escaping (RpcRequest) -> RpcResponse
    ) {
        self.init(
            socketPath: socketPath,
            maxLineBytes: maxLineBytes,
            readTimeoutSec: readTimeoutSec,
            writeTimeoutSec: writeTimeoutSec,
            maxConcurrentClients: maxConcurrentClients
        ) { req, _ in
            handler(req)
        }
    }

    deinit {
        stop()
    }

    private static func makeError(code: Int32, _ message: String) -> NSError {
        NSError(domain: "KoffPointerIPC", code: Int(code), userInfo: [NSLocalizedDescriptionKey: message])
    }

    private static func setCloexec(_ fd: Int32) -> Bool {
        let flags = fcntl(fd, F_GETFD, 0)
        guard flags >= 0 else { return false }
        return fcntl(fd, F_SETFD, flags | FD_CLOEXEC) == 0
    }

    private static func setNonBlocking(_ fd: Int32, enabled: Bool) -> Bool {
        let flags = fcntl(fd, F_GETFL, 0)
        guard flags >= 0 else { return false }
        let next = enabled ? (flags | O_NONBLOCK) : (flags & ~O_NONBLOCK)
        return fcntl(fd, F_SETFL, next) == 0
    }

    private static func setNoSigPipe(_ fd: Int32) -> Bool {
        var one: Int32 = 1
        return setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size)) == 0
    }

    private static func makeTimeval(_ seconds: Double) -> timeval {
        let safe = seconds.isFinite ? min(86_400.0, max(0.05, seconds)) : 5.0
        var secs = Int(floor(safe))
        var usecs = Int32(round((safe - Double(secs)) * 1_000_000.0))
        if usecs >= 1_000_000 {
            secs += 1
            usecs -= 1_000_000
        }
        if usecs < 0 {
            usecs = 0
        }
        return timeval(tv_sec: secs, tv_usec: usecs)
    }

    private static func setSocketTimeout(_ fd: Int32, option: Int32, seconds: Double) -> Bool {
        var tv = makeTimeval(seconds)
        return setsockopt(fd, SOL_SOCKET, option, &tv, socklen_t(MemoryLayout<timeval>.size)) == 0
    }

    private static func makeUnixAddress(for path: String) throws -> sockaddr_un {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw makeError(code: EINVAL, "Socket path must not be empty")
        }
        guard !path.utf8.contains(0) else {
            throw makeError(code: EINVAL, "Socket path must not contain NUL bytes")
        }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = path.utf8CString
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
        guard pathBytes.count <= maxLen else {
            throw makeError(code: ENAMETOOLONG, "Socket path too long (max \(maxLen - 1) UTF-8 bytes)")
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: maxLen) { dest in
                pathBytes.withUnsafeBufferPointer { src in
                    dest.initialize(from: src.baseAddress!, count: src.count)
                }
            }
        }
        return addr
    }

    private static func probeAndCleanupExistingSocket(path: String, addr: inout sockaddr_un) throws {
        var st = stat()
        if lstat(path, &st) != 0 {
            if errno == ENOENT {
                return
            }
            throw makeError(code: errno, "Failed to inspect existing path at \(path): \(String(cString: strerror(errno)))")
        }

        guard (st.st_mode & S_IFMT) == S_IFSOCK else {
            throw makeError(code: EEXIST, "Refusing to overwrite non-socket file or symlink at \(path)")
        }
        guard st.st_uid == geteuid() else {
            throw makeError(code: EPERM, "Refusing to replace socket owned by another user (uid \(st.st_uid)) at \(path)")
        }

        let probeFd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard probeFd >= 0 else {
            throw makeError(code: errno, "Failed to create probe socket for \(path)")
        }
        defer { close(probeFd) }
        _ = setCloexec(probeFd)
        _ = setNonBlocking(probeFd, enabled: true)

        var connectRes: Int32 = -1
        repeat {
            connectRes = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    connect(probeFd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
                }
            }
        } while connectRes < 0 && errno == EINTR

        if connectRes == 0 || errno == EINPROGRESS || errno == EAGAIN {
            throw makeError(code: EADDRINUSE, "Another daemon is already listening on \(path)")
        }

        if errno == ECONNREFUSED || errno == ENOENT {
            var recheck = stat()
            if lstat(path, &recheck) != 0 {
                if errno == ENOENT {
                    return
                }
                throw makeError(code: errno, "Failed to re-check stale socket at \(path)")
            }
            guard (recheck.st_mode & S_IFMT) == S_IFSOCK,
                  recheck.st_dev == st.st_dev,
                  recheck.st_ino == st.st_ino else {
                throw makeError(code: EEXIST, "Socket path changed concurrently at \(path)")
            }
            if unlink(path) != 0 && errno != ENOENT {
                throw makeError(code: errno, "Failed to remove stale socket at \(path)")
            }
            return
        }

        throw makeError(code: errno, "Unable to probe existing socket at \(path): \(String(cString: strerror(errno)))")
    }

    private static func unlinkIfMatchingInode(path: String, inode: (dev: dev_t, ino: ino_t)) {
        var cur = stat()
        guard lstat(path, &cur) == 0,
              (cur.st_mode & S_IFMT) == S_IFSOCK,
              cur.st_dev == inode.dev,
              cur.st_ino == inode.ino else {
            return
        }
        _ = unlink(path)
    }

    public func start() throws {
        stateLock.lock()
        defer { stateLock.unlock() }

        guard !isRunning else {
            throw Self.makeError(code: EALREADY, "UnixSocketServer is already running on \(socketPath)")
        }

        var addr = try Self.makeUnixAddress(for: socketPath)
        try Self.probeAndCleanupExistingSocket(path: socketPath, addr: &addr)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw Self.makeError(code: errno, "Failed to create AF_UNIX socket")
        }

        var boundLocally = false
        var localInode: (dev: dev_t, ino: ino_t)?

        func cleanupOnFailure() {
            close(fd)
            if boundLocally, let inode = localInode {
                Self.unlinkIfMatchingInode(path: socketPath, inode: inode)
            }
        }

        guard Self.setCloexec(fd), Self.setNonBlocking(fd, enabled: true) else {
            let err = errno
            cleanupOnFailure()
            throw Self.makeError(code: err, "Failed to configure listening socket flags")
        }

        var bindRes: Int32 = -1
        var bindErrno: Int32 = 0
        Self.bindUmaskLock.lock()
        let prevUmask = umask(0o077)
        bindRes = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        bindErrno = errno
        umask(prevUmask)
        Self.bindUmaskLock.unlock()

        guard bindRes == 0 else {
            cleanupOnFailure()
            throw Self.makeError(code: bindErrno, "Failed to bind socket at \(socketPath): \(String(cString: strerror(bindErrno)))")
        }

        var boundSt = stat()
        guard lstat(socketPath, &boundSt) == 0,
              (boundSt.st_mode & S_IFMT) == S_IFSOCK,
              boundSt.st_uid == geteuid() else {
            let err = errno
            close(fd)
            throw Self.makeError(code: err, "Bound socket verification failed at \(socketPath)")
        }

        // Record ownership immediately after bind() so subsequent chmod/listen failures unlink safely.
        localInode = (boundSt.st_dev, boundSt.st_ino)
        boundLocally = true

        guard chmod(socketPath, 0o600) == 0 else {
            let err = errno
            cleanupOnFailure()
            throw Self.makeError(code: err, "Failed to chmod 0600 on \(socketPath)")
        }

        var postSt = stat()
        guard lstat(socketPath, &postSt) == 0,
              let expectedInode = localInode,
              postSt.st_dev == expectedInode.dev,
              postSt.st_ino == expectedInode.ino,
              (postSt.st_mode & 0o777) == 0o600 else {
            cleanupOnFailure()
            throw Self.makeError(code: EPERM, "Socket permission verification failed at \(socketPath)")
        }

        guard listen(fd, 64) == 0 else {
            let err = errno
            cleanupOnFailure()
            throw Self.makeError(code: err, "Failed to listen on socket at \(socketPath)")
        }

        let sem = DispatchSemaphore(value: 0)
        let src = DispatchSource.makeReadSource(fileDescriptor: fd, queue: acceptQueue)
        src.setEventHandler { [weak self] in
            self?.acceptPending(listenFd: fd)
        }
        src.setCancelHandler {
            close(fd)
            sem.signal()
        }

        serverFd = fd
        acceptSource = src
        cancelSem = sem
        didBind = true
        boundInode = localInode
        isRunning = true
        src.resume()
    }

    public func stop() {
        stateLock.lock()
        let src = acceptSource
        let sem = cancelSem
        let shouldUnlink = didBind
        let inode = boundInode
        acceptSource = nil
        cancelSem = nil
        serverFd = -1
        didBind = false
        boundInode = nil
        isRunning = false
        stateLock.unlock()

        if let src = src {
            src.cancel()
            if let sem = sem, DispatchQueue.getSpecific(key: acceptQueueKey) == nil {
                _ = sem.wait(timeout: .now() + 1.0)
            }
        }

        if shouldUnlink, let inode = inode {
            Self.unlinkIfMatchingInode(path: socketPath, inode: inode)
        }
    }

    private func acceptPending(listenFd: Int32) {
        while true {
            let clientFd = accept(listenFd, nil, nil)
            if clientFd < 0 {
                if errno == EINTR || errno == ECONNABORTED {
                    continue
                }
                if errno == EAGAIN || errno == EWOULDBLOCK {
                    break
                }
                if errno == EMFILE || errno == ENFILE {
                    usleep(50_000)
                    break
                }
                break
            }

            guard Self.setCloexec(clientFd), Self.setNoSigPipe(clientFd) else {
                close(clientFd)
                continue
            }

            // Darwin inherits O_NONBLOCK from listenFd: reject excess clients before blocking.
            guard clientSlots.tryAcquire() else {
                Self.busyResponseData.withUnsafeBytes { raw in
                    if let base = raw.baseAddress {
                        _ = write(clientFd, base, raw.count)
                    }
                }
                _ = shutdown(clientFd, SHUT_WR)
                close(clientFd)
                continue
            }

            guard Self.setNonBlocking(clientFd, enabled: false),
                  Self.setSocketTimeout(clientFd, option: SO_RCVTIMEO, seconds: readTimeoutSec),
                  Self.setSocketTimeout(clientFd, option: SO_SNDTIMEO, seconds: writeTimeoutSec) else {
                close(clientFd)
                clientSlots.release()
                continue
            }

            let slots = clientSlots
            let requestHandler = handler
            let lineCap = maxLineBytes
            clientQueue.async {
                defer {
                    close(clientFd)
                    slots.release()
                }
                Self.handleClient(clientFd, maxLineBytes: lineCap, handler: requestHandler)
            }
        }
    }

    private static func isClientDisconnected(_ fd: Int32) -> Bool {
        var pfd = pollfd(fd: fd, events: Int16(POLLIN | POLLHUP | POLLERR), revents: 0)
        let pr = poll(&pfd, 1, 0)
        if pr < 0 { return errno != EINTR }
        if (pfd.revents & Int16(POLLHUP | POLLERR | POLLNVAL)) != 0 {
            return true
        }
        if (pfd.revents & Int16(POLLIN)) != 0 {
            var byte: UInt8 = 0
            let r = recv(fd, &byte, 1, MSG_PEEK | MSG_DONTWAIT)
            if r == 0 { return true }
            if r < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR {
                return true
            }
        }
        return false
    }

    private static func writeAll(_ fd: Int32, data: Data) -> Bool {
        guard !data.isEmpty else { return true }
        return data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return false }
            var offset = 0
            while offset < raw.count {
                let written = write(fd, base.advanced(by: offset), raw.count - offset)
                if written > 0 {
                    offset += written
                } else if written == 0 {
                    return false
                } else {
                    if errno == EINTR {
                        continue
                    }
                    return false
                }
            }
            return true
        }
    }

    private static func encodeResponse(_ response: RpcResponse, encoder: JSONEncoder) -> Data {
        if var encoded = try? encoder.encode(response) {
            encoded.append(0x0A)
            return encoded
        }
        return encodeErrorData
    }

    private static func rejectOversizedLine(_ fd: Int32, maxLineBytes: Int, encoder: JSONEncoder) {
        let resp = RpcResponse.failure(id: nil, "Request exceeds maximum size of \(maxLineBytes) bytes")
        let encoded = encodeResponse(resp, encoder: encoder)
        _ = writeAll(fd, data: encoded)
        _ = shutdown(fd, SHUT_WR)
    }

    private static func handleClient(
        _ fd: Int32,
        maxLineBytes: Int,
        handler: (RpcRequest, @escaping () -> Bool) -> RpcResponse
    ) {
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        let encoder = JSONEncoder()
        let decoder = JSONDecoder()

        while true {
            let n = read(fd, &chunk, chunk.count)
            if n < 0 && errno == EINTR {
                continue
            }
            if n <= 0 {
                break
            }
            buffer.append(chunk, count: n)

            while let nlIdx = buffer.firstIndex(of: 0x0A) {
                let lineLen = nlIdx - buffer.startIndex
                if lineLen > maxLineBytes {
                    rejectOversizedLine(fd, maxLineBytes: maxLineBytes, encoder: encoder)
                    return
                }

                let lineData = buffer.subdata(in: buffer.startIndex..<nlIdx)
                buffer.removeSubrange(buffer.startIndex...nlIdx)
                if buffer.isEmpty {
                    buffer.removeAll(keepingCapacity: false)
                }
                if lineData.isEmpty {
                    continue
                }

                let response: RpcResponse
                do {
                    let req = try decoder.decode(RpcRequest.self, from: lineData)
                    response = handler(req) { isClientDisconnected(fd) }
                } catch {
                    response = .failure(id: nil, "Invalid JSON request: \(error.localizedDescription)")
                }

                let encoded = encodeResponse(response, encoder: encoder)
                if !writeAll(fd, data: encoded) {
                    return
                }
            }

            if buffer.count > maxLineBytes {
                rejectOversizedLine(fd, maxLineBytes: maxLineBytes, encoder: encoder)
                return
            }
        }
    }
}
