using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using KoffPointerWinCore;

namespace KoffPointerWinTests;

internal static class Program
{
    private static int _passed;

    private static void AssertTrue(bool cond, string msg)
    {
        if (!cond) throw new Exception($"Assertion failed: {msg}");
    }

    private static void AssertEqual<T>(T actual, T expected, string msg)
    {
        if (!EqualityComparer<T>.Default.Equals(actual, expected))
        {
            throw new Exception($"Assertion failed: {msg} (expected={expected}, actual={actual})");
        }
    }

    private static void Run(string name, Action test)
    {
        test();
        _passed++;
        Console.WriteLine($"  [PASS] {name}");
    }

    private static void TestMotionPhysics()
    {
        AssertEqual(MotionPhysics.MinimumJerk(0), 0.0, "mj(0)");
        AssertEqual(MotionPhysics.MinimumJerk(1), 1.0, "mj(1)");
        AssertTrue(MotionPhysics.ComputeDurationMs(900, 40, MotionPreset.Human) > MotionPhysics.ComputeDurationMs(120, 40, MotionPreset.Human), "Fitts monotonic");
        var pts = MotionPhysics.GeneratePath(new PointD(100, 200), new PointD(700, 200), MotionPreset.Human, 44, 120, 1.0, 0.0);
        AssertTrue(pts.Count > 20, "curved path count");
        var maxDev = 0.0;
        foreach (var s in pts) maxDev = Math.Max(maxDev, Math.Abs(s.Point.Y - 200));
        AssertTrue(maxDev > 15.0, "curved deviation > 15");
    }

    private static void TestRefStore()
    {
        var store = new RefStore();
        store.MergeOcrEntries("s1", "Blender", new Dictionary<string, BoundsDTO> { ["@v1"] = new(10, 20, 100, 40) });
        store.MergeOcrEntries("s1", "Chrome", new Dictionary<string, BoundsDTO> { ["@v1"] = new(300, 400, 80, 30) });
        var b = store.GetTarget("@v1", "s1", "Blender") as CachedTarget.Ocr;
        var c = store.GetTarget("@v1", "s1", "Chrome") as CachedTarget.Ocr;
        AssertTrue(b != null && b.Bounds.X == 10, "Blender OCR ref");
        AssertTrue(c != null && c.Bounds.X == 300, "Chrome OCR ref");
        AssertTrue(store.GetTarget("@v1", "s2", "Blender") == null, "cross-session isolation");
    }

    private static void TestWindowLockScheduler()
    {
        var scheduler = new WindowLockScheduler();
        var a = scheduler.Acquire("Chrome", "s1", 5, "101");
        AssertTrue(a.Acquired && a.AppKey == "chrome#101", "lock 101");
        var b = scheduler.Acquire("Chrome", "s2", 5, "202");
        AssertTrue(b.Acquired, "lock 202 concurrent");
        var c = scheduler.Acquire("Chrome", "s3", 5);
        AssertTrue(!c.Acquired, "app-wide conflict");

        using var done = new ManualResetEventSlim(false);
        var woke = false;
        Task.Run(() =>
        {
            var r = scheduler.Acquire("Chrome", "s4", 5, "101", 2000);
            woke = r.Acquired;
            done.Set();
        });
        Thread.Sleep(120);
        scheduler.Release("Chrome", "101", "s1");
        AssertTrue(done.Wait(1500) && woke, "waiter wakes on release");
    }

    private static void TestHumanTakeoverRefCount()
    {
        var mon = new HumanTakeoverMonitor();
        AssertTrue(!mon.IsSyntheticInputActive(), "initially inactive");
        mon.BeginSyntheticInput();
        mon.BeginSyntheticInput();
        AssertTrue(mon.IsSyntheticInputActive(), "depth 2");
        mon.EndSyntheticInput();
        AssertTrue(mon.IsSyntheticInputActive(), "depth 1");
        mon.EndSyntheticInput();
        AssertTrue(!mon.IsSyntheticInputActive(), "depth 0");
    }

    private static void TestSafetyGuard()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), $"kp-win-audit-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpDir);
        try
        {
            var logFile = Path.Combine(tmpDir, "audit.jsonl");
            var env = new Dictionary<string, string?> { ["KOFF_POINTER_DENY_APPS"] = "com.example.secret" };
            var g = new SafetyGuard(env, auditLogPathOverride: logFile);
            AssertTrue(g.IsAppDenied(new AppIdentity("1Password", "1Password")) != null, "1Password denied");
            AssertTrue(g.IsAppDenied(new AppIdentity("com.example.secret.helper", "Helper")) != null, "dot boundary denied");
            AssertTrue(g.IsAppDenied(new AppIdentity("com.example.secretive", "Secretive")) == null, "no false positive");
            g.RecordAudit("type_text", "s1", "@e1", "ok", typedCharCount: 12);
            g.FlushAudit();
            var content = File.ReadAllText(logFile);
            AssertTrue(content.Contains("[REDACTED:12 chars]"), "audit redacted");

            for (var i = 0; i < 25; i++)
            {
                g.RecordAudit("click", "s1", $"@e{i}", "ok");
            }
            g.FlushAudit();
            var lines = File.ReadAllLines(logFile);
            AssertEqual(lines.Length, 26, "all burst audit entries flushed deterministically");
        }
        finally
        {
            try { Directory.Delete(tmpDir, true); } catch { }
        }
    }

    private static void TestKeyboardKeyMap()
    {
        foreach (var ch in "abcdefghijklmnopqrstuvwxyz0123456789")
        {
            AssertTrue(KeyboardKeyMap.KeyCodes.ContainsKey(ch.ToString()), $"key {ch}");
        }
        foreach (var k in new[] { "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "backspace", "forwarddelete", "delete", "return", "escape", "tab", "space" })
        {
            AssertTrue(KeyboardKeyMap.KeyCodes.ContainsKey(k), $"key {k}");
        }
        for (var f = 1; f <= 12; f++)
        {
            AssertTrue(KeyboardKeyMap.KeyCodes.ContainsKey($"f{f}"), $"f{f}");
        }
    }

    private static string SendRawPipe(string pipeName, string payload)
    {
        using var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut);
        client.Connect(2000);
        var bytes = Encoding.UTF8.GetBytes(payload);
        client.Write(bytes, 0, bytes.Length);
        client.Flush();
        using var reader = new StreamReader(client, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, bufferSize: 4096, leaveOpen: true);
        return reader.ReadToEnd();
    }

    private static void TestNamedPipeServerAndRouter()
    {
        var pipeName = $"kp-test-{Guid.NewGuid():N}";
        var fullPipe = $@"\\.\pipe\{pipeName}";
        var tmpDir = Path.Combine(Path.GetTempPath(), $"kp-pipe-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpDir);
        try
        {
            var auditFile = Path.Combine(tmpDir, "audit.jsonl");
            var shutdownCalled = new ManualResetEventSlim(false);
            var coord = new SessionCoordinator();
            var guardObj = new SafetyGuard(new Dictionary<string, string?>(), auditLogPathOverride: auditFile);
            var refStore = new RefStore();
            var ocr = new WindowsOcrBridge();
            using var comp = new OverlayCompositor(coord, headless: true);
            var uia = new UiaBridge(coord, guardObj, refStore, ocr);
            var ctx = new DaemonContext(fullPipe, comp, uia, coord, guardObj, refStore, ocr, () => 12.0, () => shutdownCalled.Set());
            var router = RpcRouter.MakeDefault(ctx);

            var largeBlob = new string('Z', 262_144);
            using var server = new NamedPipeServer(fullPipe, (req, isCancelled) =>
            {
                if (req.Cmd == "big") return RpcResponse.Success(req.Id, new Dictionary<string, object?> { ["blob"] = largeBlob });
                return router.Dispatch(req, isCancelled);
            }, maxLineBytes: 1024);

            server.Start();

            // Duplicate server refusal
            var threwDup = false;
            try
            {
                using var dup = new NamedPipeServer(fullPipe, req => RpcResponse.Success(req.Id, new Dictionary<string, object?>()));
                dup.Start();
            }
            catch (IOException)
            {
                threwDup = true;
            }
            AssertTrue(threwDup, "duplicate server refused");

            // Oversized with newline
            var overResp = SendRawPipe(pipeName, new string('a', 1025) + "\n");
            AssertTrue(overResp.Contains("exceeds maximum size"), $"oversized newline: {overResp}");

            // Oversized without newline
            var overNoNlResp = SendRawPipe(pipeName, new string('b', 1500));
            AssertTrue(overNoNlResp.Contains("exceeds maximum size"), $"oversized no-nl: {overNoNlResp}");

            // Pipelined dual valid lines > maxLineBytes combined
            using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
            {
                client.Connect(2000);
                var pad = new string('x', 540);
                var combined = $"{{\"id\":\"p1\",\"cmd\":\"status\",\"label\":\"{pad}\"}}\n{{\"id\":\"p2\",\"cmd\":\"status\",\"label\":\"{pad}\"}}\n";
                AssertTrue(combined.Length > 1024, "combined > 1024");
                var outBytes = Encoding.UTF8.GetBytes(combined);
                client.Write(outBytes, 0, outBytes.Length);
                client.Flush();
                using var reader = new StreamReader(client, Encoding.UTF8);
                var l1 = reader.ReadLine() ?? "";
                var l2 = reader.ReadLine() ?? "";
                AssertTrue(l1.Contains("\"p1\"") && l1.Contains("\"ok\":true"), $"p1 ok: {l1}");
                AssertTrue(l2.Contains("\"p2\"") && l2.Contains("\"ok\":true"), $"p2 ok: {l2}");
            }

            // Large 256KB payload round-trip
            using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
            {
                client.Connect(2000);
                var bytes = Encoding.UTF8.GetBytes("{\"id\":\"b1\",\"cmd\":\"big\"}\n");
                client.Write(bytes, 0, bytes.Length);
                client.Flush();
                using var reader = new StreamReader(client, Encoding.UTF8);
                var line = reader.ReadLine() ?? "";
                using var doc = JsonDocument.Parse(line);
                var blob = doc.RootElement.GetProperty("data").GetProperty("blob").GetString();
                AssertEqual(blob?.Length ?? 0, 262_144, "256KB blob intact");
            }

            // Shutdown RPC + audit flush
            using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
            {
                client.Connect(2000);
                var bytes = Encoding.UTF8.GetBytes("{\"id\":\"s1\",\"cmd\":\"shutdown\"}\n");
                client.Write(bytes, 0, bytes.Length);
                client.Flush();
                using var reader = new StreamReader(client, Encoding.UTF8);
                var line = reader.ReadLine() ?? "";
                AssertTrue(line.Contains("\"stopping\":true"), $"shutdown resp: {line}");
            }
            AssertTrue(shutdownCalled.Wait(1500), "shutdown callback fired");
            guardObj.FlushAudit();
            AssertTrue(File.ReadAllText(auditFile).Contains("\"action\":\"shutdown\""), "audit contains shutdown");
        }
        finally
        {
            try { Directory.Delete(tmpDir, true); } catch { }
        }
    }

    private static int Main()
    {
        Console.WriteLine("Running KoffPointerWinTests...");
        Run("MotionPhysics", TestMotionPhysics);
        Run("RefStore", TestRefStore);
        Run("WindowLockScheduler", TestWindowLockScheduler);
        Run("HumanTakeoverRefCount", TestHumanTakeoverRefCount);
        Run("SafetyGuard", TestSafetyGuard);
        Run("KeyboardKeyMap", TestKeyboardKeyMap);
        Run("NamedPipeServerAndRouter", TestNamedPipeServerAndRouter);
        Console.WriteLine($"Executed {_passed} tests, with 0 failures.");
        return 0;
    }
}
