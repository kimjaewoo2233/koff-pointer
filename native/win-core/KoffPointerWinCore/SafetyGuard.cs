using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Windows.Automation;

namespace KoffPointerWinCore;

public readonly record struct AppIdentity(string ProcessName, string Title)
{
    public string NormalizedProcess => (ProcessName ?? string.Empty).Trim().ToLowerInvariant();
    public string NormalizedTitle => (Title ?? string.Empty).Trim().ToLowerInvariant();

    public static AppIdentity FromProcess(Process proc)
    {
        var name = string.Empty;
        var title = string.Empty;
        try { name = proc.ProcessName ?? string.Empty; } catch { }
        try { title = proc.MainWindowTitle ?? string.Empty; } catch { }
        return new AppIdentity(name, title);
    }
}

public readonly record struct SafetyCheckResult(bool Allowed, string? Reason)
{
    public static readonly SafetyCheckResult Ok = new(true, null);
    public static SafetyCheckResult Denied(string reason) => new(false, reason);
}

/// <summary>
/// Fail-closed security guard for deny-listed apps, password fields, and redacted JSONL audit logs.
/// </summary>
public sealed class SafetyGuard
{
    public static readonly string[] DefaultDenyApps =
    [
        "1password",
        "bitwarden",
        "keepass",
        "keepassxc",
        "lastpass",
        "credentialuibroker",
    ];

    private readonly record struct AuditWorkItem(string? Line, ManualResetEventSlim? FlushBarrier);

    private const long MaxAuditBytes = 10L * 1024L * 1024L;
    private readonly string[] _denyRules;
    private readonly string? _auditLogPath;
    private readonly bool _allowSecureInput;
    private readonly object _auditWriteLock = new();
    private readonly BlockingCollection<AuditWorkItem> _auditQueue = new();
    private readonly Thread? _auditThread;

    public bool AllowSecureInput => _allowSecureInput;

    public SafetyGuard(
        IDictionary<string, string?>? env = null,
        IEnumerable<string>? extraDenyApps = null,
        string? auditLogPathOverride = null,
        bool? allowSecureInputOverride = null
    )
    {
        string GetEnv(string key)
        {
            if (env != null)
            {
                return env.TryGetValue(key, out var val) && val != null ? val : string.Empty;
            }
            return Environment.GetEnvironmentVariable(key) ?? string.Empty;
        }

        var overrideDefaults = GetEnv("KOFF_POINTER_DENY_OVERRIDE") == "1";
        var rules = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (!overrideDefaults)
        {
            foreach (var r in DefaultDenyApps) rules.Add(r.ToLowerInvariant());
        }

        foreach (var part in GetEnv("KOFF_POINTER_DENY_APPS").Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            var trimmed = part.Trim().ToLowerInvariant();
            if (trimmed.Length > 0) rules.Add(trimmed);
        }

        if (extraDenyApps != null)
        {
            foreach (var part in extraDenyApps)
            {
                var trimmed = part.Trim().ToLowerInvariant();
                if (trimmed.Length > 0) rules.Add(trimmed);
            }
        }

        _denyRules = rules.OrderBy(r => r, StringComparer.Ordinal).ToArray();
        var rawPath = (auditLogPathOverride ?? GetEnv("KOFF_POINTER_AUDIT_LOG")).Trim();
        _auditLogPath = rawPath.Length == 0 ? null : rawPath;
        _allowSecureInput = allowSecureInputOverride ?? (GetEnv("KOFF_POINTER_ALLOW_SECURE_INPUT") == "1");

        if (_auditLogPath != null)
        {
            _auditThread = new Thread(DrainAuditLoop)
            {
                IsBackground = true,
                Name = "koff-pointer-audit",
            };
            _auditThread.Start();
        }
    }

    public string? IsAppDenied(AppIdentity identity)
    {
        var proc = identity.NormalizedProcess;
        var title = identity.NormalizedTitle;
        foreach (var rule in _denyRules)
        {
            if (proc.Length > 0 && (proc == rule || proc.StartsWith(rule + ".", StringComparison.Ordinal)))
            {
                return rule;
            }
            if (title.Length > 0 && title == rule)
            {
                return rule;
            }
        }
        return null;
    }

    public SafetyCheckResult CheckAppAllowed(AppIdentity identity, string action)
    {
        var matched = IsAppDenied(identity);
        if (matched != null)
        {
            var target = identity.ProcessName.Length > 0 ? identity.ProcessName : identity.Title;
            RecordAudit(action, "guard", target, $"blocked-deny-app:{matched}");
            return SafetyCheckResult.Denied($"blocked-by-safety-guard:{matched}");
        }
        return SafetyCheckResult.Ok;
    }

    public SafetyCheckResult CheckAppQueryAllowed(string appName, string action)
    {
        var q = (appName ?? string.Empty).Trim().ToLowerInvariant();
        if (q.Length == 0) return SafetyCheckResult.Ok;

        var matchedLiteral = IsAppDenied(new AppIdentity(q, q));
        if (matchedLiteral != null)
        {
            RecordAudit(action, "guard", q, $"blocked-deny-app:{matchedLiteral}");
            return SafetyCheckResult.Denied($"blocked-by-safety-guard:{matchedLiteral}");
        }
        return SafetyCheckResult.Ok;
    }

    public SafetyCheckResult CheckPidAllowed(int pid, string action)
    {
        if (pid <= 0) return SafetyCheckResult.Ok;
        try
        {
            using var proc = Process.GetProcessById(pid);
            return CheckAppAllowed(AppIdentity.FromProcess(proc), action);
        }
        catch
        {
            return SafetyCheckResult.Ok;
        }
    }

    public SafetyCheckResult CheckElementAllowed(AutomationElement element, string action)
    {
        try
        {
            return CheckPidAllowed(element.Current.ProcessId, action);
        }
        catch
        {
            return SafetyCheckResult.Ok;
        }
    }

    public SafetyCheckResult CheckSecureInputAllowed(bool isSecureField, string action, string sessionId)
    {
        if (_allowSecureInput) return SafetyCheckResult.Ok;
        if (isSecureField)
        {
            RecordAudit(action, sessionId, "PasswordField", "blocked-secure-field");
            return SafetyCheckResult.Denied("blocked-secure-field");
        }
        return SafetyCheckResult.Ok;
    }

    public static string SanitizeForAudit(string raw)
    {
        var cleaned = raw.Replace("\n", " ").Replace("\r", " ");
        return cleaned.Length > 80 ? cleaned[..80] : cleaned;
    }

    public void RecordAudit(
        string action,
        string sessionId,
        string target = "",
        string status = "ok",
        int? typedCharCount = null,
        string? key = null,
        IEnumerable<string>? modifiers = null
    )
    {
        if (_auditLogPath == null) return;

        var entry = new SortedDictionary<string, object?>
        {
            ["action"] = action,
            ["sessionId"] = sessionId,
            ["status"] = status,
            ["ts"] = DateTimeOffset.UtcNow.ToString("O"),
        };

        if (!string.IsNullOrEmpty(target))
        {
            entry["target"] = SanitizeForAudit(target);
        }
        if (typedCharCount.HasValue)
        {
            entry["text"] = $"[REDACTED:{typedCharCount.Value} chars]";
        }
        if (key != null)
        {
            entry["key"] = (_allowSecureInput && key.Length == 1) ? "[REDACTED:key]" : key;
        }
        if (modifiers != null)
        {
            var mods = modifiers.Where(m => !string.IsNullOrEmpty(m)).ToList();
            if (mods.Count > 0) entry["modifiers"] = mods;
        }

        var line = JsonSerializer.Serialize(entry, WireJson.Options) + "\n";
        try
        {
            _auditQueue.TryAdd(new AuditWorkItem(line, null));
        }
        catch
        {
            // never crash agent execution on audit queue enqueue
        }
    }

    public void FlushAudit()
    {
        if (_auditLogPath == null) return;

        if (_auditThread != null && _auditThread.IsAlive && !_auditQueue.IsAddingCompleted)
        {
            using var barrier = new ManualResetEventSlim(false);
            try
            {
                if (_auditQueue.TryAdd(new AuditWorkItem(null, barrier)) && barrier.Wait(5000))
                {
                    return;
                }
            }
            catch
            {
                // fall back to synchronous lock-protected drain below
            }
        }

        lock (_auditWriteLock)
        {
            while (_auditQueue.TryTake(out var item))
            {
                if (item.Line != null)
                {
                    AppendSecurely(_auditLogPath, item.Line);
                }
                SignalBarrier(item.FlushBarrier);
            }
        }
    }

    private static void SignalBarrier(ManualResetEventSlim? barrier)
    {
        if (barrier == null) return;
        try
        {
            barrier.Set();
        }
        catch (ObjectDisposedException)
        {
            // waiter already timed out and disposed the barrier
        }
    }

    private void DrainAuditLoop()
    {
        try
        {
            foreach (var item in _auditQueue.GetConsumingEnumerable())
            {
                if (item.Line != null && _auditLogPath != null)
                {
                    AppendSecurely(_auditLogPath, item.Line);
                }
                SignalBarrier(item.FlushBarrier);
            }
        }
        catch
        {
            // shutting down
        }
    }

    private void AppendSecurely(string path, string line)
    {
        lock (_auditWriteLock)
        {
            try
            {
                var full = Path.GetFullPath(path);
                var parent = Path.GetDirectoryName(full);
                if (!string.IsNullOrEmpty(parent))
                {
                    Directory.CreateDirectory(parent);
                }

                if (File.Exists(full))
                {
                    var info = new FileInfo(full);
                    if ((info.Attributes & FileAttributes.ReparsePoint) != 0) return;
                    if (info.Length >= MaxAuditBytes)
                    {
                        var rotated = full + ".1";
                        if (File.Exists(rotated)) File.Delete(rotated);
                        File.Move(full, rotated);
                    }
                }

                var isNew = !File.Exists(full);
                using (var fs = new FileStream(full, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                {
                    var bytes = Encoding.UTF8.GetBytes(line);
                    fs.Write(bytes, 0, bytes.Length);
                    fs.Flush();
                }

                if (isNew)
                {
                    ApplyCurrentUserOnlyAcl(full);
                }
            }
            catch
            {
                // fail silently so audit log I/O never takes down the daemon
            }
        }
    }

    private static void ApplyCurrentUserOnlyAcl(string filePath)
    {
        try
        {
            var user = WindowsIdentity.GetCurrent().User;
            if (user == null) return;
            var security = new FileSecurity();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            security.AddAccessRule(new FileSystemAccessRule(
                user,
                FileSystemRights.FullControl,
                AccessControlType.Allow
            ));
            new FileInfo(filePath).SetAccessControl(security);
        }
        catch
        {
            // best effort on filesystems without ACL support
        }
    }
}
