using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace KoffPointerWinCore;

internal sealed class ClientSlotCounter
{
    private readonly object _lock = new();
    private readonly int _limit;
    private int _active;

    public ClientSlotCounter(int limit) => _limit = Math.Max(1, limit);

    public bool TryAcquire()
    {
        lock (_lock)
        {
            if (_active >= _limit) return false;
            _active++;
            return true;
        }
    }

    public void Release()
    {
        lock (_lock)
        {
            if (_active > 0) _active--;
        }
    }
}

/// <summary>
/// Hardened CurrentUser-SID-ACL Windows Named Pipe NDJSON server
/// matching UnixSocketServer.swift semantics (1 MiB framing, 32 clients, timeouts, single-instance mutex).
/// </summary>
public sealed class NamedPipeServer : IDisposable
{
    private const string PipePrefix = @"\\.\pipe\";
    private static readonly byte[] BusyResponseBytes =
        Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"Server busy: too many concurrent connections\"}\n");
    private static readonly byte[] EncodeErrorBytes =
        Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"Failed to encode response\"}\n");

    private readonly string _pipeName;
    private readonly string _fullPipePath;
    private readonly Func<RpcRequest, Func<bool>, RpcResponse> _handler;
    private readonly int _maxLineBytes;
    private readonly int _readTimeoutMs;
    private readonly int _writeTimeoutMs;
    private readonly ClientSlotCounter _clientSlots;
    private readonly object _stateLock = new();

    private Mutex? _instanceMutex;
    private CancellationTokenSource? _cts;
    private Task? _acceptTask;
    private bool _running;

    public string SocketPath => _fullPipePath;

    public NamedPipeServer(
        string socketPath,
        Func<RpcRequest, Func<bool>, RpcResponse> handler,
        int maxLineBytes = 1_048_576,
        double readTimeoutSec = 30.0,
        double writeTimeoutSec = 5.0,
        int maxConcurrentClients = 32
    )
    {
        if (string.IsNullOrWhiteSpace(socketPath))
        {
            throw new ArgumentException("Pipe path must not be empty.", nameof(socketPath));
        }

        var trimmed = socketPath.Trim();
        _pipeName = trimmed.StartsWith(PipePrefix, StringComparison.OrdinalIgnoreCase)
            ? trimmed[PipePrefix.Length..]
            : trimmed;
        if (string.IsNullOrWhiteSpace(_pipeName) || _pipeName.Contains('\\') || _pipeName.Contains('/'))
        {
            throw new ArgumentException($"Invalid Windows named pipe name: '{socketPath}'", nameof(socketPath));
        }

        _fullPipePath = PipePrefix + _pipeName;
        _handler = handler;
        _maxLineBytes = Math.Max(64, maxLineBytes);
        _readTimeoutMs = (int)Math.Round((double.IsFinite(readTimeoutSec) ? Math.Min(86_400.0, Math.Max(0.05, readTimeoutSec)) : 30.0) * 1000.0);
        _writeTimeoutMs = (int)Math.Round((double.IsFinite(writeTimeoutSec) ? Math.Min(86_400.0, Math.Max(0.05, writeTimeoutSec)) : 5.0) * 1000.0);
        _clientSlots = new ClientSlotCounter(Math.Max(1, maxConcurrentClients));
    }

    public NamedPipeServer(
        string socketPath,
        Func<RpcRequest, RpcResponse> handler,
        int maxLineBytes = 1_048_576,
        double readTimeoutSec = 30.0,
        double writeTimeoutSec = 5.0,
        int maxConcurrentClients = 32
    ) : this(socketPath, (req, _) => handler(req), maxLineBytes, readTimeoutSec, writeTimeoutSec, maxConcurrentClients)
    {
    }

    private static PipeSecurity CreateCurrentUserPipeSecurity()
    {
        var security = new PipeSecurity();
        var currentUser = WindowsIdentity.GetCurrent().User;
        if (currentUser != null)
        {
            security.AddAccessRule(new PipeAccessRule(
                currentUser,
                PipeAccessRights.FullControl,
                AccessControlType.Allow
            ));
        }
        return security;
    }

    private NamedPipeServerStream CreateServerInstance()
    {
        var security = CreateCurrentUserPipeSecurity();
        return NamedPipeServerStreamAcl.Create(
            _pipeName,
            PipeDirection.InOut,
            NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous,
            inBufferSize: 8192,
            outBufferSize: 65536,
            pipeSecurity: security
        );
    }

    public void Start()
    {
        lock (_stateLock)
        {
            if (_running)
            {
                throw new InvalidOperationException($"NamedPipeServer is already running on {_fullPipePath}");
            }

            var mutexName = @"Local\KoffPointerPipe_" + _pipeName.Replace('.', '_');
            var mutex = new Mutex(initiallyOwned: true, mutexName, out var createdNew);
            if (!createdNew)
            {
                mutex.Dispose();
                throw new IOException($"Another daemon is already listening on {_fullPipePath}");
            }

            _instanceMutex = mutex;
            _cts = new CancellationTokenSource();
            _running = true;
            var token = _cts.Token;
            _acceptTask = Task.Run(() => AcceptLoopAsync(token), token);
        }
    }

    public void Stop()
    {
        CancellationTokenSource? cts;
        Task? acceptTask;
        Mutex? mutex;

        lock (_stateLock)
        {
            if (!_running && _instanceMutex == null) return;
            _running = false;
            cts = _cts;
            acceptTask = _acceptTask;
            mutex = _instanceMutex;
            _cts = null;
            _acceptTask = null;
            _instanceMutex = null;
        }

        try { cts?.Cancel(); } catch { }
        try { acceptTask?.Wait(TimeSpan.FromSeconds(1)); } catch { }
        try { cts?.Dispose(); } catch { }
        try
        {
            mutex?.ReleaseMutex();
        }
        catch
        {
            // may have been released on another thread
        }
        try { mutex?.Dispose(); } catch { }
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            NamedPipeServerStream? pipe = null;
            try
            {
                pipe = CreateServerInstance();
                await pipe.WaitForConnectionAsync(ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                pipe?.Dispose();
                break;
            }
            catch
            {
                pipe?.Dispose();
                if (ct.IsCancellationRequested) break;
                await Task.Delay(50, ct).ConfigureAwait(false);
                continue;
            }

            if (!_clientSlots.TryAcquire())
            {
                var busyPipe = pipe;
                _ = Task.Run(async () =>
                {
                    try
                    {
                        using var writeCts = new CancellationTokenSource(_writeTimeoutMs);
                        await busyPipe.WriteAsync(BusyResponseBytes, writeCts.Token).ConfigureAwait(false);
                        await busyPipe.FlushAsync(writeCts.Token).ConfigureAwait(false);
                    }
                    catch { }
                    finally { busyPipe.Dispose(); }
                });
                continue;
            }

            var accepted = pipe;
            _ = Task.Run(async () =>
            {
                try
                {
                    await HandleClientAsync(accepted, ct).ConfigureAwait(false);
                }
                finally
                {
                    accepted.Dispose();
                    _clientSlots.Release();
                }
            });
        }
    }

    private static byte[] EncodeResponse(RpcResponse response)
    {
        try
        {
            var json = JsonSerializer.Serialize(response, WireJson.Options);
            return Encoding.UTF8.GetBytes(json + "\n");
        }
        catch
        {
            return EncodeErrorBytes;
        }
    }

    private async Task<bool> WriteWithTimeoutAsync(NamedPipeServerStream pipe, byte[] data, CancellationToken ct)
    {
        try
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct);
            linked.CancelAfter(_writeTimeoutMs);
            await pipe.WriteAsync(data, linked.Token).ConfigureAwait(false);
            await pipe.FlushAsync(linked.Token).ConfigureAwait(false);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private async Task HandleClientAsync(NamedPipeServerStream pipe, CancellationToken serverCt)
    {
        var chunk = new byte[4096];
        using var acc = new MemoryStream();

        while (pipe.IsConnected && !serverCt.IsCancellationRequested)
        {
            int n;
            try
            {
                using var readCts = CancellationTokenSource.CreateLinkedTokenSource(serverCt);
                readCts.CancelAfter(_readTimeoutMs);
                n = await pipe.ReadAsync(chunk, readCts.Token).ConfigureAwait(false);
            }
            catch
            {
                break;
            }

            if (n <= 0) break;
            acc.Write(chunk, 0, n);

            var data = acc.GetBuffer();
            var len = (int)acc.Length;
            var searchFrom = 0;

            while (true)
            {
                var nlIdx = Array.IndexOf(data, (byte)0x0A, searchFrom, len - searchFrom);
                if (nlIdx < 0) break;

                var lineLen = nlIdx - searchFrom;
                if (lineLen > _maxLineBytes)
                {
                    var errBytes = EncodeResponse(RpcResponse.Failure(
                        null,
                        $"Request exceeds maximum size of {_maxLineBytes} bytes"
                    ));
                    await WriteWithTimeoutAsync(pipe, errBytes, serverCt).ConfigureAwait(false);
                    return;
                }

                var lineStr = Encoding.UTF8.GetString(data, searchFrom, lineLen);
                searchFrom = nlIdx + 1;

                if (lineStr.Length == 0) continue;

                RpcResponse resp;
                try
                {
                    var req = JsonSerializer.Deserialize<RpcRequest>(lineStr, WireJson.Options);
                    if (req == null)
                    {
                        resp = RpcResponse.Failure(null, "Invalid JSON request: null payload");
                    }
                    else
                    {
                        resp = _handler(req, () => !pipe.IsConnected || serverCt.IsCancellationRequested);
                    }
                }
                catch (Exception ex)
                {
                    resp = RpcResponse.Failure(null, $"Invalid JSON request: {ex.Message}");
                }

                var encoded = EncodeResponse(resp);
                if (!await WriteWithTimeoutAsync(pipe, encoded, serverCt).ConfigureAwait(false))
                {
                    return;
                }
            }

            var remaining = len - searchFrom;
            if (remaining > _maxLineBytes)
            {
                var errBytes = EncodeResponse(RpcResponse.Failure(
                    null,
                    $"Request exceeds maximum size of {_maxLineBytes} bytes"
                ));
                await WriteWithTimeoutAsync(pipe, errBytes, serverCt).ConfigureAwait(false);
                return;
            }

            if (searchFrom > 0)
            {
                if (remaining == 0)
                {
                    acc.SetLength(0);
                }
                else
                {
                    Buffer.BlockCopy(data, searchFrom, data, 0, remaining);
                    acc.SetLength(remaining);
                }
            }
        }
    }

    public void Dispose() => Stop();
}
