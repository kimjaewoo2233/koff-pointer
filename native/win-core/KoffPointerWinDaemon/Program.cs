using System;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using KoffPointerWinCore;

namespace KoffPointerWinDaemon;

internal static class Program
{
    private static string ResolveDefaultPipePath()
    {
        var rawEnv = Environment.GetEnvironmentVariable("KOFF_POINTER_SOCKET");
        if (!string.IsNullOrWhiteSpace(rawEnv)) return rawEnv.Trim();
        var user = Environment.UserName;
        if (string.IsNullOrWhiteSpace(user)) user = "user";
        var safeUser = Regex.Replace(user, @"[^A-Za-z0-9_.-]", "_");
        return $@"\\.\pipe\koff-pointer-{safeUser}";
    }

    [STAThread]
    private static int Main(string[] args)
    {
        OverlayCompositor.EnsurePerMonitorV2DpiAwareness();
        var headless = args.Any(a => a == "--headless") ||
                       Environment.GetEnvironmentVariable("KOFF_POINTER_HEADLESS") == "1";
        var socketPath = ResolveDefaultPipePath();

        var coordinator = SessionCoordinator.Shared;
        var safetyGuard = new SafetyGuard();
        var refStore = new RefStore();
        var ocrBridge = new WindowsOcrBridge();
        using var compositor = new OverlayCompositor(coordinator, headless);
        compositor.Start();

        var uiaBridge = new UiaBridge(coordinator, safetyGuard, refStore, ocrBridge);
        using var shutdownEvent = new ManualResetEventSlim(false);
        var shuttingDown = 0;

        NamedPipeServer? server = null;

        void PerformShutdown()
        {
            if (Interlocked.Exchange(ref shuttingDown, 1) != 0) return;
            try { server?.Stop(); } catch { }
            try { safetyGuard.FlushAudit(); } catch { }
            shutdownEvent.Set();
        }

        var ctx = new DaemonContext(
            socketPath,
            compositor,
            uiaBridge,
            coordinator,
            safetyGuard,
            refStore,
            ocrBridge,
            DaemonContext.CurrentProcessRssMb,
            PerformShutdown
        );
        var router = RpcRouter.MakeDefault(ctx);
        server = new NamedPipeServer(socketPath, (req, isCancelled) => router.Dispatch(req, isCancelled));

        Console.CancelKeyPress += (_, e) =>
        {
            e.Cancel = true;
            PerformShutdown();
        };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => PerformShutdown();

        try
        {
            server.Start();
            Console.Out.WriteLine($"[koff-pointer-daemon] Ready on {server.SocketPath} (120Hz virtual cursor overlay{(compositor.IsHeadless ? ", headless" : "")})");
            Console.Out.Flush();
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[koff-pointer-daemon] Fatal: {ex.Message}");
            Console.Error.Flush();
            safetyGuard.FlushAudit();
            return 1;
        }

        shutdownEvent.Wait();
        return 0;
    }
}
