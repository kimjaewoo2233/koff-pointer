using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

namespace KoffPointerWinCore;

public sealed record ClickExecutionOutcome(bool Clicked, string Method);

public sealed record SnapshotOutcome(
    string AppName,
    int? AppPid,
    string? WindowId,
    BoundsDTO? WindowBounds,
    List<AxElementDTO> Elements,
    bool OcrFallbackUsed,
    int OcrCount,
    string? OcrError,
    string? Error,
    string? RootRef = null,
    string? OcrMode = null,
    string? OcrSkipReason = null,
    string? AxWakeStatus = null
);

public sealed record WaitForOutcome(
    bool Satisfied,
    string State,
    double ElapsedMs,
    int MatchedCount,
    string? Reason,
    string? MatchedRef = null,
    BoundsDTO? MatchedBounds = null
);

public static class KeyboardKeyMap
{
    // Full US ANSI Windows Virtual-Key (VK_*) map
    public static readonly Dictionary<string, ushort> KeyCodes = new(StringComparer.OrdinalIgnoreCase)
    {
        // Letters
        ["a"] = 0x41, ["b"] = 0x42, ["c"] = 0x43, ["d"] = 0x44, ["e"] = 0x45, ["f"] = 0x46, ["g"] = 0x47,
        ["h"] = 0x48, ["i"] = 0x49, ["j"] = 0x4A, ["k"] = 0x4B, ["l"] = 0x4C, ["m"] = 0x4D, ["n"] = 0x4E,
        ["o"] = 0x4F, ["p"] = 0x50, ["q"] = 0x51, ["r"] = 0x52, ["s"] = 0x53, ["t"] = 0x54, ["u"] = 0x55,
        ["v"] = 0x56, ["w"] = 0x57, ["x"] = 0x58, ["y"] = 0x59, ["z"] = 0x5A,
        // Digits
        ["0"] = 0x30, ["1"] = 0x31, ["2"] = 0x32, ["3"] = 0x33, ["4"] = 0x34,
        ["5"] = 0x35, ["6"] = 0x36, ["7"] = 0x37, ["8"] = 0x38, ["9"] = 0x39,
        // Punctuation (word names + single-char aliases)
        ["minus"] = 0xBD, ["-"] = 0xBD,
        ["equal"] = 0xBB, ["="] = 0xBB,
        ["leftbracket"] = 0xDB, ["["] = 0xDB,
        ["rightbracket"] = 0xDD, ["]"] = 0xDD,
        ["backslash"] = 0xDC, ["\\"] = 0xDC,
        ["semicolon"] = 0xBA, [";"] = 0xBA,
        ["quote"] = 0xDE, ["'"] = 0xDE,
        ["comma"] = 0xBC, [","] = 0xBC,
        ["period"] = 0xBE, ["."] = 0xBE,
        ["slash"] = 0xBF, ["/"] = 0xBF,
        ["grave"] = 0xC0, ["`"] = 0xC0,
        // Navigation & editing
        ["up"] = 0x26, ["down"] = 0x28, ["left"] = 0x25, ["right"] = 0x27,
        ["home"] = 0x24, ["end"] = 0x23, ["pageup"] = 0x21, ["pagedown"] = 0x22,
        ["backspace"] = 0x08, ["forwarddelete"] = 0x2E, ["delete"] = 0x2E,
        ["return"] = 0x0D, ["enter"] = 0x0D, ["escape"] = 0x1B, ["esc"] = 0x1B,
        ["tab"] = 0x09, ["space"] = 0x20,
        // Function keys
        ["f1"] = 0x70, ["f2"] = 0x71, ["f3"] = 0x72, ["f4"] = 0x73, ["f5"] = 0x74, ["f6"] = 0x75,
        ["f7"] = 0x76, ["f8"] = 0x77, ["f9"] = 0x78, ["f10"] = 0x79, ["f11"] = 0x7A, ["f12"] = 0x7B,
    };
}

/// <summary>
/// Windows UI Automation (UIA) bridge enforcing strict non-intrusive execution:
/// zero physical cursor movement, zero foreground focus stealing, rich UIA semantic
/// patterns, bounded BFS + viewport-prioritized snapshots, and HWND PostMessageW fallbacks.
/// </summary>
public sealed class UiaBridge
{
    private const uint WM_KEYDOWN = 0x0100;
    private const uint WM_KEYUP = 0x0101;
    private const uint WM_CHAR = 0x0102;
    private const uint WM_SYSKEYDOWN = 0x0104;
    private const uint WM_SYSKEYUP = 0x0105;
    private const uint WM_GETOBJECT = 0x003D;
    private const uint SMTO_ABORTIFHUNG = 0x0002;
    private const int ERROR_ACCESS_DENIED = 5;
    private const int ERROR_TIMEOUT = 1460;
    private static readonly IntPtr OBJID_CLIENT = new(unchecked((int)0xFFFFFFFC));
    private const uint MAPVK_VK_TO_VSC = 0;
    private const double WheelDeltaPerStep = 120.0;
    private const double PixelsPerWheelNotch = 40.0;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    private const uint GA_ROOT = 2;

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutW(
        IntPtr hWnd,
        uint msg,
        IntPtr wParam,
        IntPtr lParam,
        uint fuFlags,
        uint uTimeout,
        out IntPtr lpdwResult
    );
    [DllImport("user32.dll")] private static extern uint MapVirtualKeyW(uint uCode, uint uMapType);

    private static readonly HashSet<string> InteractiveRoles = new(StringComparer.OrdinalIgnoreCase)
    {
        "button", "textfield", "searchfield", "securetextfield", "textarea",
        "checkbox", "radiobutton", "popupbutton", "combobox", "link",
        "menuitem", "slider", "incrementor", "tab", "disclosuretriangle", "segmentedcontrol",
        "menubutton", "menubaritem", "switch", "colorwell",
    };

    private static readonly HashSet<string> TextInputRoles = new(StringComparer.OrdinalIgnoreCase)
    {
        "textfield", "searchfield", "textarea", "combobox", "securetextfield",
    };

    private readonly SessionCoordinator _coordinator;
    private readonly SafetyGuard _safetyGuard;
    private readonly RefStore _refStore;
    private readonly WindowsOcrBridge _ocrBridge;
    private readonly Func<bool> _focusedPasswordProbe;
    private readonly Func<string, (int Pid, IntPtr Hwnd)?>? _targetAppResolver;
    private readonly SemaphoreSlim _waitForSemaphore = new(8, 8);
    private readonly object _warpGuardLock = new();
    private readonly HashSet<string> _warpedTargetKeys = new(StringComparer.Ordinal);
    private readonly HashSet<string> _focusStealTargetKeys = new(StringComparer.Ordinal);
    private readonly object _axWakeLock = new();
    private readonly List<int> _axWokenPidOrder = new();
    private readonly HashSet<int> _axWokenPids = new();
    private const int AxWakeCacheLimit = 64;

    private static readonly string[] KnownChromiumProcesses =
    {
        "code", "cursor", "windsurf", "slack", "discord", "notion", "figma",
        "linear", "spotify", "obsidian", "postman", "chrome", "msedge",
        "brave", "vivaldi", "opera", "electron", "teams", "ms-teams", "antigravity",
    };

    private static readonly HashSet<string> BlindContainerRoles = new(StringComparer.OrdinalIgnoreCase)
    {
        "pane", "group", "document", "custom", "image", "window",
    };

    private static readonly HashSet<string> EditorRoles = new(StringComparer.OrdinalIgnoreCase)
    {
        "textarea", "textfield", "searchfield", "securetextfield",
    };

    public static bool IsKnownChromiumProcessName(string? processName)
    {
        if (string.IsNullOrWhiteSpace(processName)) return false;
        var q = processName.Trim().ToLowerInvariant();
        if (q.EndsWith(".exe", StringComparison.Ordinal)) q = q[..^4];
        foreach (var known in KnownChromiumProcesses)
        {
            if (q == known ||
                q.StartsWith(known + "-", StringComparison.Ordinal) ||
                q.StartsWith(known + "_", StringComparison.Ordinal))
            {
                return true;
            }
        }
        return false;
    }

    public static string ClassifyWin32WakeError(int win32Error) => win32Error switch
    {
        ERROR_ACCESS_DENIED => "uipi-access-denied",
        ERROR_TIMEOUT => "window-hung-timeout",
        _ => "wake-failed",
    };

    public static bool ShouldTriggerAutoOcr(
        IReadOnlyList<AxElementDTO> elements,
        BoundsDTO? windowBounds,
        IReadOnlyList<BoundsDTO> largeContainerBounds,
        bool hasRegion
    )
    {
        if (hasRegion) return true;
        if (elements.Count < 5) return true;
        if (windowBounds == null) return false;
        var winArea = windowBounds.Width * windowBounds.Height;
        if (winArea <= 1.0) return false;

        foreach (var container in largeContainerBounds)
        {
            var area = container.Width * container.Height;
            if (area <= 1.0 || area / winArea < 0.45) continue;
            var insideCount = 0;
            var hasLargeEditor = false;
            foreach (var el in elements)
            {
                var b = el.Bounds;
                if (b == null || b.Width <= 0 || b.Height <= 0) continue;
                var cx = b.X + b.Width * 0.5;
                var cy = b.Y + b.Height * 0.5;
                if (cx >= container.X && cx <= container.X + container.Width &&
                    cy >= container.Y && cy <= container.Y + container.Height)
                {
                    insideCount++;
                    if (EditorRoles.Contains(el.Role))
                    {
                        var elArea = b.Width * b.Height;
                        if (elArea / area >= 0.30)
                        {
                            hasLargeEditor = true;
                            break;
                        }
                    }
                    if (insideCount >= 3) break;
                }
            }
            if (!hasLargeEditor && insideCount < 3) return true;
        }
        return false;
    }

    private bool IsPidWoken(int pid)
    {
        lock (_axWakeLock) return _axWokenPids.Contains(pid);
    }

    private void MarkPidWoken(int pid)
    {
        lock (_axWakeLock)
        {
            if (_axWokenPids.Contains(pid))
            {
                _axWokenPidOrder.Remove(pid);
                _axWokenPidOrder.Add(pid);
                return;
            }
            _axWokenPids.Add(pid);
            _axWokenPidOrder.Add(pid);
            while (_axWokenPidOrder.Count > AxWakeCacheLimit)
            {
                var evicted = _axWokenPidOrder[0];
                _axWokenPidOrder.RemoveAt(0);
                _axWokenPids.Remove(evicted);
            }
        }
    }

    private string ProbeWindowAccessibilityWake(IntPtr hwnd, int pid, uint timeoutMs = 400)
    {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return "wake-failed";
        var ret = SendMessageTimeoutW(
            hwnd,
            WM_GETOBJECT,
            IntPtr.Zero,
            OBJID_CLIENT,
            SMTO_ABORTIFHUNG,
            timeoutMs,
            out _
        );
        if (ret != IntPtr.Zero)
        {
            MarkPidWoken(pid);
            return "woken";
        }
        var err = Marshal.GetLastWin32Error();
        return ClassifyWin32WakeError(err);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lpPoint);

    private static readonly AutomationProperty? ProviderDescriptionProperty = TryLookupAutomationProperty(30107);

    private static AutomationProperty? TryLookupAutomationProperty(int propertyId)
    {
        try
        {
            return AutomationProperty.LookupById(propertyId);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>
    /// Detects legacy MSAA / non-client UIA proxies whose Invoke() synthesizes physical mouse clicks.
    /// </summary>
    public static bool IsCursorRiskUiaProvider(
        string? providerDescription,
        string? automationId,
        string? className,
        string? frameworkId = null,
        string? controlTypeName = null
    )
    {
        var desc = providerDescription ?? string.Empty;
        var aid = (automationId ?? string.Empty).Trim();
        var cls = (className ?? string.Empty).Trim();
        var fw = (frameworkId ?? string.Empty).Trim();
        var ct = (controlTypeName ?? string.Empty).Trim();

        if (cls == "#32768" || cls == "SysShadow")
        {
            return true;
        }
        if (desc.IndexOf("NonClient", StringComparison.OrdinalIgnoreCase) >= 0 ||
            desc.IndexOf("non-client", StringComparison.OrdinalIgnoreCase) >= 0)
        {
            return true;
        }

        var isNonClientSystemId =
            string.Equals(aid, "Minimize", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(aid, "Maximize", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(aid, "Restore", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(aid, "Close", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(aid, "Help", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(aid, "SystemMenuBar", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(aid, "MenuBar", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(aid, "TitleBar", StringComparison.OrdinalIgnoreCase);

        var isLegacyProxy = desc.IndexOf("MSAA Proxy", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            desc.IndexOf("OLEACC", StringComparison.OrdinalIgnoreCase) >= 0;
        if (isLegacyProxy && isNonClientSystemId)
        {
            return true;
        }

        // Fallback when WPF UIAutomationClient omits ProviderDescription (30107):
        // Windows NonClient Area Provider reports TitleBar control type or empty/Win32 framework with empty ClassName.
        if (string.Equals(ct, "ControlType.TitleBar", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }
        if (string.IsNullOrEmpty(desc) &&
            isNonClientSystemId &&
            (string.IsNullOrEmpty(fw) || string.Equals(fw, "Win32", StringComparison.OrdinalIgnoreCase)) &&
            (string.IsNullOrEmpty(cls) || cls == "#32768"))
        {
            return true;
        }
        return false;
    }

    public static bool DidTargetWarpPhysicalCursor(
        (int X, int Y)? beforePt,
        (int X, int Y)? afterPt,
        BoundsDTO? targetBounds,
        double elapsedMs
    )
    {
        if (!beforePt.HasValue || !afterPt.HasValue || targetBounds == null) return false;
        if (elapsedMs > 120.0) return false;
        var dx = (double)(afterPt.Value.X - beforePt.Value.X);
        var dy = (double)(afterPt.Value.Y - beforePt.Value.Y);
        if (Math.Sqrt(dx * dx + dy * dy) <= 2.0) return false;

        var left = targetBounds.X - 4.0;
        var top = targetBounds.Y - 4.0;
        var right = targetBounds.X + targetBounds.Width + 4.0;
        var bottom = targetBounds.Y + targetBounds.Height + 4.0;

        bool Contains(int px, int py) => px >= left && px <= right && py >= top && py <= bottom;
        return Contains(afterPt.Value.X, afterPt.Value.Y) && !Contains(beforePt.Value.X, beforePt.Value.Y);
    }

    private string? WarpKey(int pid, BoundsDTO? bounds)
    {
        if (bounds == null || pid <= 0) return null;
        return $"{pid}:{(int)(bounds.X / 8.0)}:{(int)(bounds.Y / 8.0)}";
    }

    private bool IsTargetWarpBlocked(string? key)
    {
        if (key == null) return false;
        lock (_warpGuardLock) return _warpedTargetKeys.Contains(key);
    }

    private void RecordWarpedTarget(string? key)
    {
        if (key == null) return;
        lock (_warpGuardLock) _warpedTargetKeys.Add(key);
    }

    public static bool DidTargetStealForegroundFocus(
        int beforeFgPid,
        int afterFgPid,
        int targetPid,
        double elapsedMs
    )
    {
        if (targetPid <= 0 || elapsedMs > 350.0) return false;
        if (beforeFgPid <= 0 || beforeFgPid == targetPid) return false;
        return afterFgPid == targetPid;
    }

    private bool IsTargetFocusStealBlocked(string? key)
    {
        if (key == null) return false;
        lock (_warpGuardLock) return _focusStealTargetKeys.Contains(key);
    }

    private void RecordFocusStealTarget(string? key)
    {
        if (key == null) return;
        lock (_warpGuardLock) _focusStealTargetKeys.Add(key);
    }

    private static int SampleForegroundPid()
    {
        try
        {
            var fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return 0;
            GetWindowThreadProcessId(fg, out var pid);
            return (int)pid;
        }
        catch
        {
            return 0;
        }
    }

    private static bool IsSameRootForegroundWindow(IntPtr targetHwnd)
    {
        if (targetHwnd == IntPtr.Zero) return false;
        try
        {
            var fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            var targetRoot = GetAncestor(targetHwnd, GA_ROOT);
            var fgRoot = GetAncestor(fg, GA_ROOT);
            return targetRoot != IntPtr.Zero && targetRoot == fgRoot;
        }
        catch
        {
            return false;
        }
    }

    private (int X, int Y)? SamplePhysicalCursorPoint()
    {
        try
        {
            return GetCursorPos(out var pt) ? (pt.X, pt.Y) : null;
        }
        catch
        {
            return null;
        }
    }

    private static bool CheckCursorRisk(AutomationElement el)
    {
        try
        {
            string? providerDesc = null;
            if (ProviderDescriptionProperty != null)
            {
                var raw = el.GetCurrentPropertyValue(ProviderDescriptionProperty, true);
                if (raw is string s) providerDesc = s;
            }
            var cur = el.Current;
            return IsCursorRiskUiaProvider(
                providerDesc,
                cur.AutomationId,
                cur.ClassName,
                cur.FrameworkId,
                cur.ControlType?.ProgrammaticName
            );
        }
        catch
        {
            return false;
        }
    }

    public UiaBridge(
        SessionCoordinator? coordinator = null,
        SafetyGuard? safetyGuard = null,
        RefStore? refStore = null,
        WindowsOcrBridge? ocrBridge = null,
        Func<bool>? focusedPasswordProbe = null,
        Func<string, (int Pid, IntPtr Hwnd)?>? targetAppResolver = null
    )
    {
        _coordinator = coordinator ?? SessionCoordinator.Shared;
        _safetyGuard = safetyGuard ?? new SafetyGuard();
        _refStore = refStore ?? new RefStore();
        _ocrBridge = ocrBridge ?? new WindowsOcrBridge();
        _focusedPasswordProbe = focusedPasswordProbe ?? DefaultFocusedPasswordProbe;
        _targetAppResolver = targetAppResolver;
    }

    public static IReadOnlyList<string> SemanticPatternOrder(string role) =>
        (role ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "checkbox" or "switch" => new[] { "Toggle", "Invoke", "SelectionItem", "ExpandCollapse" },
            "tab" or "radiobutton" => new[] { "SelectionItem", "Invoke", "Toggle", "ExpandCollapse" },
            "combobox" or "popupbutton" or "menubutton" or "menubaritem" or "disclosuretriangle" => new[] { "ExpandCollapse", "Invoke", "SelectionItem", "Toggle" },
            "slider" or "incrementor" => new[] { "RangeValue", "Invoke", "Toggle", "SelectionItem" },
            _ => new[] { "Invoke", "Toggle", "SelectionItem", "ExpandCollapse" },
        };

    public static (IntPtr DownLParam, IntPtr UpLParam) BuildKeyMessageLParams(ushort vk, uint scanCode, bool isSysKey)
    {
        uint down = 1u | ((scanCode & 0xFFu) << 16);
        uint up = 1u | ((scanCode & 0xFFu) << 16) | (1u << 30) | (1u << 31);
        if (isSysKey)
        {
            down |= 1u << 29;
            up |= 1u << 29;
        }
        return (new IntPtr(unchecked((int)down)), new IntPtr(unchecked((int)up)));
    }

    private static bool DefaultFocusedPasswordProbe()
    {
        try
        {
            var focused = AutomationElement.FocusedElement;
            return focused != null && focused.Current.IsPassword;
        }
        catch
        {
            // Transient UIA failure: treat as non-password only when element cannot be resolved
            return false;
        }
    }

    public static (int AbsX, int AbsY) ToVirtualAbsoluteCoords(double x, double y, int vx, int vy, int vw, int vh)
    {
        var width = Math.Max(2, vw);
        var height = Math.Max(2, vh);
        var normX = (x - vx) * 65535.0 / (width - 1);
        var normY = (y - vy) * 65535.0 / (height - 1);
        var absX = (int)Math.Max(0, Math.Min(65535, Math.Round(normX)));
        var absY = (int)Math.Max(0, Math.Min(65535, Math.Round(normY)));
        return (absX, absY);
    }

    /// <summary>
    /// Converts pixel scroll deltas (dx > 0 right, dy < 0 down) into cumulative Win32 WHEEL_DELTA steps.
    /// </summary>
    public static List<(int StepX, int StepY)> ComputeWheelStepDeltas(double dx, double dy, int totalSteps)
    {
        var steps = Math.Max(1, Math.Min(20, totalSteps));
        var scale = WheelDeltaPerStep / PixelsPerWheelNotch;
        var targetX = (int)Math.Round(dx * scale);
        var targetY = (int)Math.Round(dy * scale);
        var sentX = 0;
        var sentY = 0;
        var result = new List<(int StepX, int StepY)>(steps);
        for (var i = 1; i <= steps; i++)
        {
            var cumX = (int)Math.Round((double)targetX * i / steps);
            var cumY = (int)Math.Round((double)targetY * i / steps);
            result.Add((cumX - sentX, cumY - sentY));
            sentX = cumX;
            sentY = cumY;
        }
        return result;
    }

    public static List<string> FilterUniqueVisitKeys(IEnumerable<string> keys)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var kept = new List<string>();
        foreach (var k in keys)
        {
            if (seen.Add(k)) kept.Add(k);
        }
        return kept;
    }

    private static string BuildElementVisitKey(AutomationElement el)
    {
        try
        {
            var rid = el.GetRuntimeId();
            if (rid != null && rid.Length > 0)
            {
                return $"rid:{string.Join(",", rid)}";
            }
        }
        catch { }

        try
        {
            var hwnd = el.Current.NativeWindowHandle;
            var r = el.Current.BoundingRectangle;
            var ct = el.Current.ControlType?.ProgrammaticName ?? "";
            return $"fb:{hwnd}:{ct}:{(int)r.X},{(int)r.Y},{(int)r.Width},{(int)r.Height}";
        }
        catch
        {
            return $"obj:{el.GetHashCode()}";
        }
    }

    public bool AccessibilityGranted() => true;
    public bool InputMonitoringGranted() => true;
    public bool ScreenRecordingGranted() => _ocrBridge.ScreenRecordingGranted();

    public List<RunningAppDTO> ListApps()
    {
        var fg = GetForegroundWindow();
        uint fgPid = 0;
        if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out fgPid);

        var apps = new List<RunningAppDTO>();
        foreach (var proc in Process.GetProcesses())
        {
            using (proc)
            {
                try
                {
                    if (proc.MainWindowHandle == IntPtr.Zero) continue;
                    var name = proc.ProcessName;
                    apps.Add(new RunningAppDTO(
                        name,
                        proc.ProcessName,
                        proc.Id,
                        proc.Id == (int)fgPid
                    ));
                }
                catch
                {
                    // skip inaccessible system processes
                }
            }
        }
        return apps.OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    public (bool Launched, string? Reason) LaunchApp(string name, bool activate = false)
    {
        if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
        if (_coordinator.Takeover.State().HumanActive) return (false, "yielded-to-human");
        if (activate) return (false, "blocked-foreground-activation");
        var safety = _safetyGuard.CheckAppQueryAllowed(name, "launch_app");
        if (!safety.Allowed) return (false, safety.Reason);

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = name,
                UseShellExecute = true,
                WindowStyle = ProcessWindowStyle.Minimized,
            };
            Process.Start(psi);
            return (true, null);
        }
        catch (Exception ex)
        {
            return (false, ex.Message);
        }
    }

    private (int Pid, IntPtr Hwnd)? ResolveTargetApp(string? appName, string? windowId = null)
    {
        if (string.IsNullOrWhiteSpace(appName)) return null;
        if (_targetAppResolver != null)
        {
            var injected = _targetAppResolver(appName);
            if (injected == null) return null;
            if (!string.IsNullOrWhiteSpace(windowId))
            {
                if (!TryParseWindowHandle(windowId, out var parsed) ||
                    (injected.Value.Hwnd != IntPtr.Zero && parsed != injected.Value.Hwnd))
                {
                    return null;
                }
                return (injected.Value.Pid, parsed);
            }
            return injected;
        }

        var trimmedWid = windowId?.Trim();
        if (!string.IsNullOrEmpty(trimmedWid))
        {
            if (!TryParseWindowHandle(trimmedWid, out var parsedHwnd) || !IsWindow(parsedHwnd))
            {
                return null;
            }
            GetWindowThreadProcessId(parsedHwnd, out var ownerPid);
            if (ownerPid == 0) return null;
            var matchingPids = new HashSet<int>(ResolveMatchingPids(appName));
            if (!matchingPids.Contains((int)ownerPid)) return null;
            return ((int)ownerPid, parsedHwnd);
        }

        using var proc = ResolveTargetProcess(appName);
        if (proc == null) return null;
        return (proc.Id, proc.MainWindowHandle);
    }

    private HashSet<int> ResolveTargetPidSet(string appName, int fallbackPid)
    {
        var set = new HashSet<int>(ResolveMatchingPids(appName));
        if (fallbackPid > 0) set.Add(fallbackPid);
        return set;
    }

    private static Process? ResolveTargetProcess(string? appName)
    {
        if (string.IsNullOrWhiteSpace(appName))
        {
            var fg = GetForegroundWindow();
            if (fg != IntPtr.Zero)
            {
                GetWindowThreadProcessId(fg, out var fgPid);
                if (fgPid > 0)
                {
                    try { return Process.GetProcessById((int)fgPid); } catch { }
                }
            }
            return null;
        }

        var q = appName.Trim().ToLowerInvariant();
        foreach (var p in Process.GetProcesses())
        {
            try
            {
                if (p.MainWindowHandle == IntPtr.Zero) { p.Dispose(); continue; }
                var pname = (p.ProcessName ?? string.Empty).ToLowerInvariant();
                var title = (p.MainWindowTitle ?? string.Empty).ToLowerInvariant();
                if (pname == q || title == q || pname.Contains(q) || title.Contains(q))
                {
                    return p;
                }
                p.Dispose();
            }
            catch
            {
                p.Dispose();
            }
        }
        return null;
    }

    private static string MapRole(AutomationElement el, bool isPassword)
    {
        if (isPassword) return "securetextfield";
        try
        {
            var ct = el.Current.ControlType;
            if (ct == ControlType.Button) return "button";
            if (ct == ControlType.Edit) return "textfield";
            if (ct == ControlType.Document) return "textarea";
            if (ct == ControlType.CheckBox) return "checkbox";
            if (ct == ControlType.RadioButton) return "radiobutton";
            if (ct == ControlType.ComboBox) return "combobox";
            if (ct == ControlType.MenuItem) return "menuitem";
            if (ct == ControlType.TabItem) return "tab";
            if (ct == ControlType.Hyperlink) return "link";
            if (ct == ControlType.Slider) return "slider";
            if (ct == ControlType.Spinner) return "incrementor";
            if (ct == ControlType.SplitButton) return "menubutton";
            if (ct == ControlType.Text) return "statictext";
            return ct.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant();
        }
        catch
        {
            return "unknown";
        }
    }

    private static BoundsDTO? BoundsOf(AutomationElement el)
    {
        try
        {
            var r = el.Current.BoundingRectangle;
            if (r.IsEmpty || double.IsInfinity(r.Width) || double.IsInfinity(r.Height)) return null;
            if (r.Width <= 1 || r.Height <= 1) return null;
            return new BoundsDTO(r.X, r.Y, r.Width, r.Height);
        }
        catch
        {
            return null;
        }
    }

    private static string ValueOf(AutomationElement el, bool isPassword)
    {
        if (isPassword) return "[REDACTED]";
        try
        {
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out var pat) && pat is ValuePattern vp)
            {
                var v = vp.Current.Value ?? string.Empty;
                if (v.Length > 0) return v;
            }
        }
        catch { }
        try
        {
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out var tog) && tog is TogglePattern tp)
            {
                return tp.Current.ToggleState switch
                {
                    ToggleState.On => "on",
                    ToggleState.Off => "off",
                    ToggleState.Indeterminate => "indeterminate",
                    _ => string.Empty,
                };
            }
        }
        catch { }
        try
        {
            if (el.TryGetCurrentPattern(RangeValuePattern.Pattern, out var rng) && rng is RangeValuePattern rvp)
            {
                return rvp.Current.Value.ToString(CultureInfo.InvariantCulture);
            }
        }
        catch { }
        try
        {
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var sel) && sel is SelectionItemPattern sip)
            {
                return sip.Current.IsSelected ? "selected" : string.Empty;
            }
        }
        catch { }
        try
        {
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var exp) && exp is ExpandCollapsePattern ecp)
            {
                return ecp.Current.ExpandCollapseState switch
                {
                    ExpandCollapseState.Expanded => "expanded",
                    ExpandCollapseState.Collapsed => "collapsed",
                    ExpandCollapseState.PartiallyExpanded => "partial",
                    _ => string.Empty,
                };
            }
        }
        catch { }
        return string.Empty;
    }

    private static bool RectsIntersect(BoundsDTO? a, BoundsDTO? b)
    {
        if (a == null || b == null) return true;
        return !(a.X + a.Width < b.X - 16 || a.X > b.X + b.Width + 16 ||
                 a.Y + a.Height < b.Y - 16 || a.Y > b.Y + b.Height + 16);
    }

    public static bool TryParseWindowHandle(string? raw, out IntPtr hwnd)
    {
        hwnd = IntPtr.Zero;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        if (!long.TryParse(raw.Trim(), System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out var val))
        {
            return false;
        }
        if (val <= 0) return false;
        hwnd = new IntPtr(val);
        return true;
    }

    private static List<int> ResolveMatchingPids(string appName)
    {
        var pids = new List<int>();
        if (string.IsNullOrWhiteSpace(appName)) return pids;
        var q = appName.Trim().ToLowerInvariant();
        foreach (var p in Process.GetProcesses())
        {
            using (p)
            {
                try
                {
                    var pname = (p.ProcessName ?? string.Empty).ToLowerInvariant();
                    var title = (p.MainWindowTitle ?? string.Empty).ToLowerInvariant();
                    if (pname == q || title == q || pname.Contains(q) || title.Contains(q))
                    {
                        pids.Add(p.Id);
                    }
                }
                catch { }
            }
        }
        return pids;
    }

    public (List<AppWindowDTO> Windows, string? Error) ListWindows(string appName)
    {
        using var proc = ResolveTargetProcess(appName);
        if (proc == null)
        {
            return (new List<AppWindowDTO>(), $"Running app not found: {appName}");
        }
        var safety = _safetyGuard.CheckAppAllowed(AppIdentity.FromProcess(proc), "list_windows");
        if (!safety.Allowed)
        {
            return (new List<AppWindowDTO>(), safety.Reason ?? "blocked-by-safety-guard");
        }
        var pidSet = new HashSet<int>(ResolveMatchingPids(appName)) { proc.Id };
        var windows = new List<AppWindowDTO>();

        EnumWindows((hwnd, _) =>
        {
            if (!IsWindowVisible(hwnd)) return true;
            GetWindowThreadProcessId(hwnd, out var pid);
            if (!pidSet.Contains((int)pid)) return true;
            if (!GetWindowRect(hwnd, out var rect)) return true;
            var w = rect.Right - rect.Left;
            var h = rect.Bottom - rect.Top;
            if (w <= 10 || h <= 10) return true;
            var len = GetWindowTextLength(hwnd);
            var sb = new System.Text.StringBuilder(Math.Max(1, len + 1));
            if (len > 0) GetWindowText(hwnd, sb, sb.Capacity);
            windows.Add(new AppWindowDTO(
                hwnd.ToInt64().ToString(),
                sb.ToString(),
                new BoundsDTO(rect.Left, rect.Top, w, h)
            ));
            return true;
        }, IntPtr.Zero);

        return (windows, null);
    }

    public SnapshotOutcome Snapshot(
        string sessionId,
        string appName,
        int? maxDepth = null,
        int maxVisited = 2000,
        bool interactiveOnly = true,
        bool ocrFallback = false,
        string? preferredWindowId = null,
        bool updateLatestApp = true,
        string? rootRef = null,
        string? ocrMode = null,
        BoundsDTO? ocrRegion = null,
        string? axWake = null
    )
    {
        var trimmedPref = preferredWindowId?.Trim();
        var trimmedRootRef = rootRef?.Trim();
        var isSubtree = !string.IsNullOrEmpty(trimmedRootRef);

        var normOcrModeRaw = ocrMode?.Trim().ToLowerInvariant();
        var normalizedOcrMode = normOcrModeRaw is "off" or "auto" or "force"
            ? normOcrModeRaw
            : (ocrRegion != null ? "force" : (ocrFallback ? "auto" : "off"));

        var normAxWakeRaw = axWake?.Trim().ToLowerInvariant();
        var normalizedAxWake = normAxWakeRaw is "off" or "auto" or "force"
            ? normAxWakeRaw
            : "auto";

        AutomationElement? subtreeRoot = null;
        if (isSubtree)
        {
            var cached = _refStore.GetTarget(trimmedRootRef!, sessionId, appName, trimmedPref);
            if (cached == null)
            {
                var miss = _refStore.DiagnoseMiss(trimmedRootRef!, sessionId, appName, trimmedPref);
                return new SnapshotOutcome(
                    appName, null, trimmedPref, null, new List<AxElementDTO>(),
                    false, 0, null, $"root-ref-{miss}: {trimmedRootRef}",
                    RootRef: trimmedRootRef, OcrMode: normalizedOcrMode
                );
            }
            if (cached is CachedTarget.Ocr)
            {
                return new SnapshotOutcome(
                    appName, null, trimmedPref, null, new List<AxElementDTO>(),
                    false, 0, null, $"root-ref-requires-ax: {trimmedRootRef}",
                    RootRef: trimmedRootRef, OcrMode: normalizedOcrMode
                );
            }
            if (cached is CachedTarget.Uia uiaTarget)
            {
                subtreeRoot = uiaTarget.Element;
            }
        }

        IntPtr targetHwnd = IntPtr.Zero;
        int resolvedPid = 0;
        string? resolvedProcessName = null;

        if (!string.IsNullOrEmpty(trimmedPref))
        {
            if (!TryParseWindowHandle(trimmedPref, out var parsedHwnd) || !IsWindow(parsedHwnd))
            {
                return new SnapshotOutcome(
                    appName, null, null, null, new List<AxElementDTO>(),
                    false, 0, null, $"window-not-found: {trimmedPref}",
                    RootRef: isSubtree ? trimmedRootRef : null, OcrMode: normalizedOcrMode
                );
            }
            GetWindowThreadProcessId(parsedHwnd, out var ownerPid);
            if (ownerPid == 0)
            {
                return new SnapshotOutcome(
                    appName, null, null, null, new List<AxElementDTO>(),
                    false, 0, null, $"window-not-found: {trimmedPref}",
                    RootRef: isSubtree ? trimmedRootRef : null, OcrMode: normalizedOcrMode
                );
            }
            if (!string.IsNullOrWhiteSpace(appName))
            {
                var matchingPids = new HashSet<int>(ResolveMatchingPids(appName));
                if (!matchingPids.Contains((int)ownerPid))
                {
                    return new SnapshotOutcome(
                        appName, null, null, null, new List<AxElementDTO>(),
                        false, 0, null, $"window-not-found: {trimmedPref}",
                        RootRef: isSubtree ? trimmedRootRef : null, OcrMode: normalizedOcrMode
                    );
                }
            }
            var pidSafety = _safetyGuard.CheckPidAllowed((int)ownerPid, "snapshot");
            if (!pidSafety.Allowed)
            {
                return new SnapshotOutcome(
                    appName, (int)ownerPid, null, null, new List<AxElementDTO>(),
                    false, 0, null, pidSafety.Reason ?? "blocked-by-safety-guard",
                    RootRef: isSubtree ? trimmedRootRef : null, OcrMode: normalizedOcrMode
                );
            }
            targetHwnd = parsedHwnd;
            resolvedPid = (int)ownerPid;
            try { using var p = Process.GetProcessById(resolvedPid); resolvedProcessName = p.ProcessName; } catch { }
        }
        else
        {
            using var proc = ResolveTargetProcess(appName);
            if (proc == null)
            {
                return new SnapshotOutcome(
                    appName, null, null, null, new List<AxElementDTO>(),
                    false, 0, null, $"Running app not found: {appName}",
                    RootRef: isSubtree ? trimmedRootRef : null, OcrMode: normalizedOcrMode
                );
            }

            var safety = _safetyGuard.CheckAppAllowed(AppIdentity.FromProcess(proc), "snapshot");
            if (!safety.Allowed)
            {
                return new SnapshotOutcome(
                    appName, proc.Id, null, null, new List<AxElementDTO>(),
                    false, 0, null, safety.Reason ?? "blocked-by-safety-guard",
                    RootRef: isSubtree ? trimmedRootRef : null, OcrMode: normalizedOcrMode
                );
            }
            targetHwnd = proc.MainWindowHandle;
            resolvedPid = proc.Id;
            resolvedProcessName = proc.ProcessName;
        }

        var isChromium = IsKnownChromiumProcessName(resolvedProcessName) || IsKnownChromiumProcessName(appName);
        var wasWoken = IsPidWoken(resolvedPid);
        var didWakeNow = false;
        string? axWakeStatus = null;

        if (!isSubtree &&
            (normalizedAxWake == "force" || (normalizedAxWake == "auto" && isChromium && !wasWoken)))
        {
            axWakeStatus = ProbeWindowAccessibilityWake(targetHwnd, resolvedPid);
            if (axWakeStatus == "woken") didWakeNow = true;
        }
        else if (!isSubtree && normalizedAxWake != "off" && wasWoken)
        {
            axWakeStatus = "cached";
        }

        AutomationElement? root = null;
        try
        {
            root = AutomationElement.FromHandle(targetHwnd);
        }
        catch (Exception ex)
        {
            return new SnapshotOutcome(
                appName, resolvedPid, null, null, new List<AxElementDTO>(),
                false, 0, null, $"Failed to read UIA root: {ex.Message}",
                RootRef: isSubtree ? trimmedRootRef : null, OcrMode: normalizedOcrMode, AxWakeStatus: axWakeStatus
            );
        }

        var windowId = targetHwnd.ToInt64().ToString();
        var viewportBounds = BoundsOf(root);
        var traversalRoot = subtreeRoot ?? root;
        var subtreeBounds = subtreeRoot != null ? BoundsOf(subtreeRoot) : null;
        var classifyViewport = subtreeBounds ?? viewportBounds;
        var visitCap = Math.Max(50, Math.Min(8000, maxVisited));
        var defaultDepth = (isChromium && normalizedAxWake != "off" && !isSubtree) ? 18 : 8;
        var depthCap = Math.Max(1, Math.Min(24, maxDepth ?? defaultDepth));
        const int elementCap = 260;
        var winArea = viewportBounds != null ? viewportBounds.Width * viewportBounds.Height : 0.0;

        (List<(AxElementDTO Dto, AutomationElement El)> InViewport, List<(AxElementDTO Dto, AutomationElement El)> OutViewport, List<BoundsDTO> LargeContainers) RunBfs(long budgetMs)
        {
            var deadline = Stopwatch.StartNew();
            var walker = TreeWalker.ControlViewWalker;
            var queue = new Queue<(AutomationElement El, int Depth)>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            seen.Add(BuildElementVisitKey(traversalRoot));
            queue.Enqueue((traversalRoot, 0));
            var visited = 0;

            var inViewport = new List<(AxElementDTO Dto, AutomationElement El)>();
            var outViewport = new List<(AxElementDTO Dto, AutomationElement El)>();
            var largeContainers = new List<BoundsDTO>();

            while (queue.Count > 0 && visited < visitCap && deadline.ElapsedMilliseconds < budgetMs)
            {
                var (el, depth) = queue.Dequeue();
                visited++;

                bool isPassword = false;
                bool enabled = true;
                string name = string.Empty;
                try
                {
                    isPassword = el.Current.IsPassword;
                    enabled = el.Current.IsEnabled;
                    name = el.Current.Name ?? string.Empty;
                }
                catch
                {
                    continue;
                }

                var role = MapRole(el, isPassword);
                var val = ValueOf(el, isPassword);
                if (name.Length == 0) name = isPassword ? "Secure Field" : val;
                var bounds = BoundsOf(el);

                if (depth >= 1 &&
                    winArea > 1.0 &&
                    largeContainers.Count < 12 &&
                    BlindContainerRoles.Contains(role) &&
                    bounds != null &&
                    (bounds.Width * bounds.Height) / winArea >= 0.45)
                {
                    largeContainers.Add(bounds);
                }

                var include = !interactiveOnly || InteractiveRoles.Contains(role) || isPassword;
                if (include && (name.Length > 0 || InteractiveRoles.Contains(role) || isPassword))
                {
                    var safeName = name.Length > 80 ? name[..80] : name;
                    var safeVal = val.Length > 80 ? val[..80] : val;
                    var dto = new AxElementDTO("", role, safeName, safeVal, enabled, bounds);
                    if (RectsIntersect(bounds, classifyViewport))
                    {
                        inViewport.Add((dto, el));
                    }
                    else
                    {
                        outViewport.Add((dto, el));
                    }
                    if (inViewport.Count >= elementCap) break;
                }

                if (depth < depthCap)
                {
                    try
                    {
                        var child = walker.GetFirstChild(el);
                        while (child != null)
                        {
                            var visitKey = BuildElementVisitKey(child);
                            if (seen.Add(visitKey))
                            {
                                queue.Enqueue((child, depth + 1));
                            }
                            child = walker.GetNextSibling(child);
                        }
                    }
                    catch
                    {
                        // skip transient UIA children
                    }
                }
            }
            return (inViewport, outViewport, largeContainers);
        }

        var bfs = RunBfs(2500);

        if (!isSubtree && normalizedAxWake != "off" && (bfs.InViewport.Count + bfs.OutViewport.Count) < 5)
        {
            if (!didWakeNow && !wasWoken && axWakeStatus == null)
            {
                axWakeStatus = ProbeWindowAccessibilityWake(targetHwnd, resolvedPid);
                if (axWakeStatus == "woken") didWakeNow = true;
            }
            if (didWakeNow)
            {
                Thread.Sleep(200);
                var retry = RunBfs(1200);
                if (retry.InViewport.Count + retry.OutViewport.Count > bfs.InViewport.Count + bfs.OutViewport.Count)
                {
                    bfs = retry;
                }
                axWakeStatus = (bfs.InViewport.Count + bfs.OutViewport.Count) >= 5
                    ? "woken-materialized"
                    : "woken-empty";
            }
        }
        else if (didWakeNow && (bfs.InViewport.Count + bfs.OutViewport.Count) >= 5)
        {
            axWakeStatus = "woken-materialized";
        }

        var ordered = bfs.InViewport.Concat(bfs.OutViewport).Take(elementCap).ToList();
        var results = new List<AxElementDTO>(ordered.Count);
        var entries = new Dictionary<string, CachedTarget>(ordered.Count);
        var refPrefix = isSubtree ? "@s" : "@e";
        for (var i = 0; i < ordered.Count; i++)
        {
            var r = $"{refPrefix}{i + 1}";
            var (dto, el) = ordered[i];
            entries[r] = new CachedTarget.Uia(el);
            results.Add(dto with { Ref = r });
        }

        if (isSubtree)
        {
            _refStore.MergeSubtreeEntries(sessionId, appName, entries, updateLatestApp, windowId);
        }
        else
        {
            _refStore.ReplaceScope(sessionId, appName, entries, updateLatestApp, windowId);
        }

        var ocrUsed = false;
        var ocrCount = 0;
        string? ocrError = null;
        string? ocrSkipReason = null;
        var effectiveOcrRegion = ocrRegion ?? (isSubtree ? subtreeBounds : null);

        var shouldRunOcr = false;
        if (normalizedOcrMode == "force")
        {
            shouldRunOcr = true;
        }
        else if (normalizedOcrMode == "auto")
        {
            shouldRunOcr = ShouldTriggerAutoOcr(
                results,
                viewportBounds,
                bfs.LargeContainers,
                effectiveOcrRegion != null
            );
            if (!shouldRunOcr) ocrSkipReason = "not-needed-dense-ax";
        }

        if (shouldRunOcr)
        {
            var ocr = _ocrBridge.ExtractTextElements(resolvedPid, windowId, effectiveOcrRegion);
            if (ocr.Error != null)
            {
                ocrError = ocr.Error;
            }
            else
            {
                ocrUsed = true;
                ocrCount = ocr.Elements.Count;
                results.AddRange(ocr.Elements);
                _refStore.MergeOcrEntries(sessionId, appName, ocr.BoundsByRef, updateLatestApp, windowId);
            }
        }

        return new SnapshotOutcome(
            appName, resolvedPid, windowId, viewportBounds, results,
            ocrUsed, ocrCount, ocrError, null,
            RootRef: isSubtree ? trimmedRootRef : null,
            OcrMode: normalizedOcrMode,
            OcrSkipReason: ocrSkipReason,
            AxWakeStatus: axWakeStatus
        );
    }

    public BoundsDTO? BoundsForRef(string reference, string sessionId, string? appName = null, string? windowId = null)
    {
        var target = _refStore.GetTarget(reference, sessionId, appName, windowId);
        return target switch
        {
            CachedTarget.Uia u => BoundsOf(u.Element),
            CachedTarget.Ocr o => o.Bounds,
            _ => null,
        };
    }

    public SafetyCheckResult PreflightTargetAllowed(
        string sessionId,
        string? appName,
        string? reference,
        string? windowId,
        double x,
        double y,
        string action,
        bool requireTargetAppWhenNoRef = false
    )
    {
        if (_coordinator.Takeover.State().Paused)
        {
            return SafetyCheckResult.Denied("paused-by-human");
        }
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var appCheck = _safetyGuard.CheckAppQueryAllowed(appName, action);
            if (!appCheck.Allowed) return appCheck;

            var target = ResolveTargetApp(appName);
            if (target == null)
            {
                return SafetyCheckResult.Denied("app-not-running");
            }
            var pidCheck = _safetyGuard.CheckPidAllowed(target.Value.Pid, action);
            if (!pidCheck.Allowed) return pidCheck;
        }
        else if (requireTargetAppWhenNoRef && string.IsNullOrWhiteSpace(reference))
        {
            return SafetyCheckResult.Denied("non-intrusive-unsupported:missing-target-app");
        }
        if (!string.IsNullOrWhiteSpace(reference) &&
            _refStore.GetTarget(reference, sessionId, appName, windowId) is CachedTarget.Uia uiaTarget)
        {
            var elCheck = _safetyGuard.CheckElementAllowed(uiaTarget.Element, action);
            if (!elCheck.Allowed) return elCheck;
        }
        return CheckPointAllowed(x, y, action);
    }

    private SafetyCheckResult CheckPointAllowed(double x, double y, string action)
    {
        try
        {
            var el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
            if (el != null)
            {
                return _safetyGuard.CheckElementAllowed(el, action);
            }
        }
        catch
        {
            // ignore
        }
        return SafetyCheckResult.Ok;
    }

    private static AutomationElement? ElementAtPointForPids(double x, double y, HashSet<int> allowedPids)
    {
        try
        {
            var el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
            if (el == null) return null;
            if (allowedPids.Count > 0 && !allowedPids.Contains(el.Current.ProcessId))
            {
                return null;
            }
            return el;
        }
        catch
        {
            return null;
        }
    }

    private static bool IsWindowForegroundForPid(int pid)
    {
        if (pid <= 0) return false;
        var fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        GetWindowThreadProcessId(fg, out var fgPid);
        return (int)fgPid == pid;
    }

    private static IntPtr ResolveElementHwnd(AutomationElement? el, IntPtr fallbackHwnd)
    {
        if (el != null)
        {
            var current = el;
            var walker = TreeWalker.ControlViewWalker;
            for (var i = 0; i < 6 && current != null; i++)
            {
                try
                {
                    var native = current.Current.NativeWindowHandle;
                    if (native != 0) return new IntPtr(native);
                    current = walker.GetParent(current);
                }
                catch
                {
                    break;
                }
            }
        }
        return fallbackHwnd;
    }

    private static (bool Clicked, string Method) TrySemanticInvoke(AutomationElement el, string defaultMethod)
    {
        if (CheckCursorRisk(el))
        {
            return (false, "non-intrusive-unsupported:legacy-proxy-cursor-risk");
        }
        try
        {
            if (el.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var sipObj) && sipObj is ScrollItemPattern sip)
            {
                sip.ScrollIntoView();
            }
        }
        catch { }

        var current = el;
        var walker = TreeWalker.ControlViewWalker;
        for (var i = 0; i < 4 && current != null; i++)
        {
            try
            {
                if (CheckCursorRisk(current))
                {
                    return (false, "non-intrusive-unsupported:legacy-proxy-cursor-risk");
                }
                var isPwd = false;
                try { isPwd = current.Current.IsPassword; } catch { }
                var role = MapRole(current, isPwd);
                foreach (var patName in SemanticPatternOrder(role))
                {
                    switch (patName)
                    {
                        case "Invoke":
                            if (current.TryGetCurrentPattern(InvokePattern.Pattern, out var inv) && inv is InvokePattern ip)
                            {
                                ip.Invoke();
                                return (true, defaultMethod);
                            }
                            break;
                        case "Toggle":
                            if (current.TryGetCurrentPattern(TogglePattern.Pattern, out var tog) && tog is TogglePattern tp)
                            {
                                tp.Toggle();
                                return (true, "uia-toggle");
                            }
                            break;
                        case "SelectionItem":
                            if (current.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var sel) && sel is SelectionItemPattern sp)
                            {
                                sp.Select();
                                return (true, "uia-select");
                            }
                            break;
                        case "ExpandCollapse":
                            if (current.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var exp) && exp is ExpandCollapsePattern ep)
                            {
                                if (ep.Current.ExpandCollapseState == ExpandCollapseState.Collapsed)
                                {
                                    ep.Expand();
                                    return (true, "uia-expand");
                                }
                                ep.Collapse();
                                return (true, "uia-collapse");
                            }
                            break;
                    }
                }
                current = walker.GetParent(current);
            }
            catch
            {
                break;
            }
        }
        return (false, string.Empty);
    }

    public ClickExecutionOutcome PerformClick(
        string sessionId,
        string? appName,
        double x,
        double y,
        string? reference,
        string? mode,
        string? windowId = null
    )
    {
        if (_coordinator.Takeover.State().Paused)
        {
            return new ClickExecutionOutcome(false, "paused-by-human");
        }
        if (mode == "physical")
        {
            return new ClickExecutionOutcome(false, "blocked-physical-mode-disabled");
        }
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var s = _safetyGuard.CheckAppQueryAllowed(appName, "click");
            if (!s.Allowed) return new ClickExecutionOutcome(false, s.Reason ?? "blocked-by-safety-guard");
        }

        var ptCheck = CheckPointAllowed(x, y, "click");
        if (!ptCheck.Allowed) return new ClickExecutionOutcome(false, ptCheck.Reason ?? "blocked-by-safety-guard");

        var trimmedApp = appName?.Trim() ?? string.Empty;
        (int Pid, IntPtr Hwnd)? resolvedApp = null;
        if (trimmedApp.Length > 0)
        {
            resolvedApp = ResolveTargetApp(trimmedApp, windowId);
            if (resolvedApp == null)
            {
                var appExists = ResolveTargetApp(trimmedApp) != null;
                return new ClickExecutionOutcome(false, appExists ? "window-not-found" : "app-not-running");
            }
            var pidCheck = _safetyGuard.CheckPidAllowed(resolvedApp.Value.Pid, "click");
            if (!pidCheck.Allowed) return new ClickExecutionOutcome(false, pidCheck.Reason ?? "blocked-by-safety-guard");
        }
        else if (reference == null)
        {
            return new ClickExecutionOutcome(false, "non-intrusive-unsupported:missing-target-app");
        }

        AutomationElement? targetEl = null;
        var defaultMethod = "uia-ref";
        if (reference != null)
        {
            var cached = _refStore.GetTarget(reference, sessionId, appName, windowId);
            if (cached == null)
            {
                return new ClickExecutionOutcome(false, _refStore.DiagnoseMiss(reference, sessionId, appName, windowId));
            }
            if (cached is CachedTarget.Ocr)
            {
                return new ClickExecutionOutcome(false, "non-intrusive-unsupported:ocr-target");
            }
            if (cached is CachedTarget.Uia uiaTarget)
            {
                targetEl = uiaTarget.Element;
            }
        }
        else if (resolvedApp != null)
        {
            defaultMethod = "uia-position";
            var allowedPids = ResolveTargetPidSet(trimmedApp, resolvedApp.Value.Pid);
            targetEl = ElementAtPointForPids(x, y, allowedPids);
        }

        if (targetEl != null)
        {
            var elCheck = _safetyGuard.CheckElementAllowed(targetEl, "click");
            if (!elCheck.Allowed) return new ClickExecutionOutcome(false, elCheck.Reason ?? "blocked-by-safety-guard");

            if (CheckCursorRisk(targetEl))
            {
                _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", "non-intrusive-unsupported:legacy-proxy-cursor-risk");
                return new ClickExecutionOutcome(false, "non-intrusive-unsupported:legacy-proxy-cursor-risk");
            }

            var isPwd = false;
            var elPid = resolvedApp?.Pid ?? 0;
            string role = "";
            try
            {
                isPwd = targetEl.Current.IsPassword;
                if (elPid == 0) elPid = targetEl.Current.ProcessId;
                role = MapRole(targetEl, isPwd);
            }
            catch { }

            var elBounds = BoundsOf(targetEl);
            var warpKey = WarpKey(elPid, elBounds);
            if (IsTargetWarpBlocked(warpKey))
            {
                return new ClickExecutionOutcome(false, "blocked-target-warped-cursor");
            }
            if (IsTargetFocusStealBlocked(warpKey))
            {
                return new ClickExecutionOutcome(false, "blocked-target-stole-focus");
            }

            // Never call SetFocus() on Windows (prevents SPI_GETSNAPTODEFBUTTON cursor jumps & caret theft).
            if (TextInputRoles.Contains(role) || isPwd)
            {
                var sec = _safetyGuard.CheckSecureInputAllowed(isPwd, "focus", sessionId);
                if (!sec.Allowed) return new ClickExecutionOutcome(false, sec.Reason ?? "blocked-secure-field");

                try
                {
                    if (targetEl.TryGetCurrentPattern(ValuePattern.Pattern, out var pat) && pat is ValuePattern vp && !vp.Current.IsReadOnly)
                    {
                        _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", "uia-value-ready");
                        return new ClickExecutionOutcome(true, "uia-value-ready");
                    }
                }
                catch { }
                if (ResolveElementHwnd(targetEl, IntPtr.Zero) != IntPtr.Zero)
                {
                    _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", "hwnd-input-ready");
                    return new ClickExecutionOutcome(true, "hwnd-input-ready");
                }
                return new ClickExecutionOutcome(false, "non-intrusive-unsupported:focus");
            }

            var humanActiveBefore = _coordinator.Takeover.State().HumanActive;
            var beforePt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            var beforeFgPid = SampleForegroundPid();
            var sw = Stopwatch.StartNew();
            var inv = TrySemanticInvoke(targetEl, defaultMethod);
            sw.Stop();
            var afterPt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            if (DidTargetWarpPhysicalCursor(beforePt, afterPt, elBounds, sw.Elapsed.TotalMilliseconds))
            {
                RecordWarpedTarget(warpKey);
                _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", "blocked-target-warped-cursor");
                return new ClickExecutionOutcome(false, "blocked-target-warped-cursor");
            }
            if (DidTargetStealForegroundFocus(beforeFgPid, SampleForegroundPid(), elPid, sw.Elapsed.TotalMilliseconds))
            {
                RecordFocusStealTarget(warpKey);
                _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", "blocked-target-stole-focus");
                return new ClickExecutionOutcome(false, "blocked-target-stole-focus");
            }

            if (inv.Clicked)
            {
                _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", inv.Method);
                return new ClickExecutionOutcome(true, inv.Method);
            }
            if (inv.Method == "non-intrusive-unsupported:legacy-proxy-cursor-risk")
            {
                _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", inv.Method);
                return new ClickExecutionOutcome(false, inv.Method);
            }
        }

        if (_coordinator.Takeover.State().HumanActive)
        {
            return new ClickExecutionOutcome(false, "yielded-to-human");
        }
        _safetyGuard.RecordAudit("click", sessionId, reference ?? $"({(int)x},{(int)y})", "non-intrusive-unsupported:click");
        return new ClickExecutionOutcome(false, "non-intrusive-unsupported:click");
    }

    public ClickExecutionOutcome PerformDoubleClick(string sessionId, string? appName, double x, double y, string? reference, string? mode, string? windowId = null)
    {
        if (_coordinator.Takeover.State().Paused) return new ClickExecutionOutcome(false, "paused-by-human");
        if (mode == "physical") return new ClickExecutionOutcome(false, "blocked-physical-mode-disabled");
        var pre = PreflightTargetAllowed(sessionId, appName, reference, windowId, x, y, "double_click", requireTargetAppWhenNoRef: true);
        if (!pre.Allowed) return new ClickExecutionOutcome(false, pre.Reason ?? "blocked-by-safety-guard");

        AutomationElement? targetEl = null;
        var trimmedApp = appName?.Trim() ?? string.Empty;
        var elPid = 0;
        if (reference != null)
        {
            var cached = _refStore.GetTarget(reference, sessionId, appName, windowId);
            if (cached == null) return new ClickExecutionOutcome(false, _refStore.DiagnoseMiss(reference, sessionId, appName, windowId));
            if (cached is CachedTarget.Ocr) return new ClickExecutionOutcome(false, "non-intrusive-unsupported:ocr-target");
            if (cached is CachedTarget.Uia uiaTarget) targetEl = uiaTarget.Element;
        }
        else if (trimmedApp.Length > 0)
        {
            var appInfo = ResolveTargetApp(trimmedApp, windowId);
            if (appInfo == null) return new ClickExecutionOutcome(false, ResolveTargetApp(trimmedApp) != null ? "window-not-found" : "app-not-running");
            elPid = appInfo.Value.Pid;
            targetEl = ElementAtPointForPids(x, y, ResolveTargetPidSet(trimmedApp, elPid));
        }

        if (targetEl != null)
        {
            try { if (elPid == 0) elPid = targetEl.Current.ProcessId; } catch { }
            var elBounds = BoundsOf(targetEl);
            var warpKey = WarpKey(elPid, elBounds);
            if (IsTargetWarpBlocked(warpKey)) return new ClickExecutionOutcome(false, "blocked-target-warped-cursor");
            if (IsTargetFocusStealBlocked(warpKey)) return new ClickExecutionOutcome(false, "blocked-target-stole-focus");

            var humanActiveBefore = _coordinator.Takeover.State().HumanActive;
            var beforePt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            var beforeFgPid = SampleForegroundPid();
            var sw = Stopwatch.StartNew();
            var current = targetEl;
            var walker = TreeWalker.ControlViewWalker;
            string? riskReason = null;
            string? successMethod = null;
            for (var i = 0; i < 4 && current != null; i++)
            {
                try
                {
                    if (CheckCursorRisk(current))
                    {
                        riskReason = "non-intrusive-unsupported:legacy-proxy-cursor-risk";
                        break;
                    }
                    if (current.TryGetCurrentPattern(InvokePattern.Pattern, out var inv) && inv is InvokePattern ip)
                    {
                        ip.Invoke();
                        successMethod = "uia-invoke";
                        break;
                    }
                    if (current.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var exp) && exp is ExpandCollapsePattern ep)
                    {
                        if (ep.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ep.Expand();
                        else ep.Collapse();
                        successMethod = "uia-expand";
                        break;
                    }
                    current = walker.GetParent(current);
                }
                catch { break; }
            }
            sw.Stop();
            var afterPt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            if (DidTargetWarpPhysicalCursor(beforePt, afterPt, elBounds, sw.Elapsed.TotalMilliseconds))
            {
                RecordWarpedTarget(warpKey);
                _safetyGuard.RecordAudit("double_click", sessionId, reference ?? $"({(int)x},{(int)y})", "blocked-target-warped-cursor");
                return new ClickExecutionOutcome(false, "blocked-target-warped-cursor");
            }
            if (DidTargetStealForegroundFocus(beforeFgPid, SampleForegroundPid(), elPid, sw.Elapsed.TotalMilliseconds))
            {
                RecordFocusStealTarget(warpKey);
                _safetyGuard.RecordAudit("double_click", sessionId, reference ?? $"({(int)x},{(int)y})", "blocked-target-stole-focus");
                return new ClickExecutionOutcome(false, "blocked-target-stole-focus");
            }
            if (riskReason != null)
            {
                _safetyGuard.RecordAudit("double_click", sessionId, reference ?? $"({(int)x},{(int)y})", riskReason);
                return new ClickExecutionOutcome(false, riskReason);
            }
            if (successMethod != null)
            {
                _safetyGuard.RecordAudit("double_click", sessionId, reference ?? $"({(int)x},{(int)y})", successMethod);
                return new ClickExecutionOutcome(true, successMethod);
            }
        }

        if (_coordinator.Takeover.State().HumanActive) return new ClickExecutionOutcome(false, "yielded-to-human");
        _safetyGuard.RecordAudit("double_click", sessionId, reference ?? $"({(int)x},{(int)y})", "non-intrusive-unsupported:double_click");
        return new ClickExecutionOutcome(false, "non-intrusive-unsupported:double_click");
    }

    public ClickExecutionOutcome PerformRightClick(string sessionId, string? appName, double x, double y, string? reference, string? mode, string? windowId = null)
    {
        if (_coordinator.Takeover.State().Paused) return new ClickExecutionOutcome(false, "paused-by-human");
        if (mode == "physical") return new ClickExecutionOutcome(false, "blocked-physical-mode-disabled");
        var pre = PreflightTargetAllowed(sessionId, appName, reference, windowId, x, y, "right_click", requireTargetAppWhenNoRef: true);
        if (!pre.Allowed) return new ClickExecutionOutcome(false, pre.Reason ?? "blocked-by-safety-guard");

        AutomationElement? targetEl = null;
        var trimmedApp = appName?.Trim() ?? string.Empty;
        var elPid = 0;
        if (reference != null)
        {
            var cached = _refStore.GetTarget(reference, sessionId, appName, windowId);
            if (cached == null) return new ClickExecutionOutcome(false, _refStore.DiagnoseMiss(reference, sessionId, appName, windowId));
            if (cached is CachedTarget.Ocr) return new ClickExecutionOutcome(false, "non-intrusive-unsupported:ocr-target");
            if (cached is CachedTarget.Uia uiaTarget) targetEl = uiaTarget.Element;
        }
        else if (trimmedApp.Length > 0)
        {
            var appInfo = ResolveTargetApp(trimmedApp, windowId);
            if (appInfo == null) return new ClickExecutionOutcome(false, ResolveTargetApp(trimmedApp) != null ? "window-not-found" : "app-not-running");
            elPid = appInfo.Value.Pid;
            targetEl = ElementAtPointForPids(x, y, ResolveTargetPidSet(trimmedApp, elPid));
        }

        if (targetEl != null)
        {
            try { if (elPid == 0) elPid = targetEl.Current.ProcessId; } catch { }
            var elBounds = BoundsOf(targetEl);
            var warpKey = WarpKey(elPid, elBounds);
            if (IsTargetWarpBlocked(warpKey)) return new ClickExecutionOutcome(false, "blocked-target-warped-cursor");
            if (IsTargetFocusStealBlocked(warpKey)) return new ClickExecutionOutcome(false, "blocked-target-stole-focus");

            var humanActiveBefore = _coordinator.Takeover.State().HumanActive;
            var beforePt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            var beforeFgPid = SampleForegroundPid();
            var sw = Stopwatch.StartNew();
            var current = targetEl;
            var walker = TreeWalker.ControlViewWalker;
            string? riskReason = null;
            string? successMethod = null;
            for (var i = 0; i < 4 && current != null; i++)
            {
                try
                {
                    if (CheckCursorRisk(current))
                    {
                        riskReason = "non-intrusive-unsupported:legacy-proxy-cursor-risk";
                        break;
                    }
                    if (current.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var exp) && exp is ExpandCollapsePattern ep)
                    {
                        if (ep.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ep.Expand();
                        else ep.Collapse();
                        successMethod = "uia-expand";
                        break;
                    }
                    current = walker.GetParent(current);
                }
                catch { break; }
            }
            sw.Stop();
            var afterPt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            if (DidTargetWarpPhysicalCursor(beforePt, afterPt, elBounds, sw.Elapsed.TotalMilliseconds))
            {
                RecordWarpedTarget(warpKey);
                _safetyGuard.RecordAudit("right_click", sessionId, reference ?? $"({(int)x},{(int)y})", "blocked-target-warped-cursor");
                return new ClickExecutionOutcome(false, "blocked-target-warped-cursor");
            }
            if (DidTargetStealForegroundFocus(beforeFgPid, SampleForegroundPid(), elPid, sw.Elapsed.TotalMilliseconds))
            {
                RecordFocusStealTarget(warpKey);
                _safetyGuard.RecordAudit("right_click", sessionId, reference ?? $"({(int)x},{(int)y})", "blocked-target-stole-focus");
                return new ClickExecutionOutcome(false, "blocked-target-stole-focus");
            }
            if (riskReason != null)
            {
                _safetyGuard.RecordAudit("right_click", sessionId, reference ?? $"({(int)x},{(int)y})", riskReason);
                return new ClickExecutionOutcome(false, riskReason);
            }
            if (successMethod != null)
            {
                _safetyGuard.RecordAudit("right_click", sessionId, reference ?? $"({(int)x},{(int)y})", successMethod);
                return new ClickExecutionOutcome(true, successMethod);
            }
        }

        if (_coordinator.Takeover.State().HumanActive) return new ClickExecutionOutcome(false, "yielded-to-human");
        _safetyGuard.RecordAudit("right_click", sessionId, reference ?? $"({(int)x},{(int)y})", "non-intrusive-unsupported:right_click");
        return new ClickExecutionOutcome(false, "non-intrusive-unsupported:right_click");
    }

    private static bool TryStepRangeValue(AutomationElement el, double dx, double dy)
    {
        var delta = Math.Abs(dy) >= Math.Abs(dx) ? dy : dx;
        if (delta == 0.0) return false;
        try
        {
            if (el.TryGetCurrentPattern(RangeValuePattern.Pattern, out var pat) && pat is RangeValuePattern rvp && !rvp.Current.IsReadOnly)
            {
                var min = rvp.Current.Minimum;
                var max = rvp.Current.Maximum;
                var step = rvp.Current.SmallChange;
                if (!double.IsFinite(step) || step <= 0.0)
                {
                    step = (max > min) ? Math.Max(0.01, (max - min) * 0.05) : 1.0;
                }
                var next = rvp.Current.Value + (delta > 0 ? step : -step);
                if (double.IsFinite(min)) next = Math.Max(min, next);
                if (double.IsFinite(max)) next = Math.Min(max, next);
                rvp.SetValue(next);
                return true;
            }
        }
        catch { }
        return false;
    }

    private static ScrollPattern? FindScrollPattern(AutomationElement anchor)
    {
        var current = anchor;
        var walker = TreeWalker.ControlViewWalker;
        for (var i = 0; i < 8 && current != null; i++)
        {
            try
            {
                if (!CheckCursorRisk(current) &&
                    current.TryGetCurrentPattern(ScrollPattern.Pattern, out var pat) &&
                    pat is ScrollPattern sp)
                {
                    if (sp.Current.VerticallyScrollable || sp.Current.HorizontallyScrollable)
                    {
                        return sp;
                    }
                }
                current = walker.GetParent(current);
            }
            catch { break; }
        }

        // Bounded BFS with cycle guard inside anchor (max 250 visited, depth 10)
        var queue = new Queue<(AutomationElement El, int Depth)>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        seen.Add(BuildElementVisitKey(anchor));
        queue.Enqueue((anchor, 0));
        var visited = 0;
        while (queue.Count > 0 && visited < 250)
        {
            var (el, depth) = queue.Dequeue();
            visited++;
            try
            {
                if (!CheckCursorRisk(el) &&
                    el.TryGetCurrentPattern(ScrollPattern.Pattern, out var pat) &&
                    pat is ScrollPattern sp)
                {
                    if (sp.Current.VerticallyScrollable || sp.Current.HorizontallyScrollable)
                    {
                        return sp;
                    }
                }
                if (depth < 10)
                {
                    var child = walker.GetFirstChild(el);
                    while (child != null)
                    {
                        var key = BuildElementVisitKey(child);
                        if (seen.Add(key))
                        {
                            queue.Enqueue((child, depth + 1));
                        }
                        child = walker.GetNextSibling(child);
                    }
                }
            }
            catch { }
        }
        return null;
    }

    private static bool ApplyUiaScroll(ScrollPattern sp, double dx, double dy)
    {
        var didScroll = false;
        try
        {
            var canV = dy != 0.0 && sp.Current.VerticallyScrollable;
            var canH = dx != 0.0 && sp.Current.HorizontallyScrollable;
            if (canV || canH)
            {
                var nextH = sp.Current.HorizontalScrollPercent;
                var nextV = sp.Current.VerticalScrollPercent;
                if (canH && nextH >= 0)
                {
                    var stepH = Math.Max(2.0, Math.Min(50.0, Math.Abs(dx) / 6.0));
                    nextH = Math.Max(0.0, Math.Min(100.0, nextH + (dx > 0 ? stepH : -stepH)));
                }
                if (canV && nextV >= 0)
                {
                    var stepV = Math.Max(2.0, Math.Min(50.0, Math.Abs(dy) / 6.0));
                    // dy < 0 scrolls down -> vertical scroll percent increases
                    nextV = Math.Max(0.0, Math.Min(100.0, nextV + (dy < 0 ? stepV : -stepV)));
                }
                try
                {
                    sp.SetScrollPercent(
                        canH && nextH >= 0 ? nextH : ScrollPattern.NoScroll,
                        canV && nextV >= 0 ? nextV : ScrollPattern.NoScroll
                    );
                    didScroll = true;
                }
                catch
                {
                    if (canV)
                    {
                        var vAmt = Math.Abs(dy) >= 240.0
                            ? (dy < 0 ? ScrollAmount.LargeIncrement : ScrollAmount.LargeDecrement)
                            : (dy < 0 ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement);
                        sp.ScrollVertical(vAmt);
                        didScroll = true;
                    }
                    if (canH)
                    {
                        var hAmt = Math.Abs(dx) >= 240.0
                            ? (dx > 0 ? ScrollAmount.LargeIncrement : ScrollAmount.LargeDecrement)
                            : (dx > 0 ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement);
                        sp.ScrollHorizontal(hAmt);
                        didScroll = true;
                    }
                }
            }
        }
        catch { }
        return didScroll;
    }

    public (bool Ok, string Detail) PerformScroll(
        string sessionId,
        string? appName,
        double? x,
        double? y,
        string? reference,
        double dx,
        double dy,
        int steps = 6,
        string? mode = null,
        string? windowId = null
    )
    {
        if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
        if (mode == "physical") return (false, "blocked-physical-mode-disabled");
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var s = _safetyGuard.CheckAppQueryAllowed(appName, "scroll");
            if (!s.Allowed) return (false, s.Reason ?? "blocked-by-safety-guard");
        }
        if (x.HasValue && y.HasValue)
        {
            var ptCheck = CheckPointAllowed(x.Value, y.Value, "scroll");
            if (!ptCheck.Allowed) return (false, ptCheck.Reason ?? "blocked-by-safety-guard");
        }

        var trimmedApp = appName?.Trim() ?? string.Empty;
        if (reference == null && trimmedApp.Length == 0)
        {
            return (false, "non-intrusive-unsupported:missing-target-app");
        }

        (int Pid, IntPtr Hwnd)? resolvedApp = null;
        if (trimmedApp.Length > 0)
        {
            resolvedApp = ResolveTargetApp(trimmedApp, windowId);
            if (resolvedApp == null)
            {
                return (false, ResolveTargetApp(trimmedApp) != null ? "window-not-found" : "app-not-running");
            }
            var pidCheck = _safetyGuard.CheckPidAllowed(resolvedApp.Value.Pid, "scroll");
            if (!pidCheck.Allowed) return (false, pidCheck.Reason ?? "blocked-by-safety-guard");
        }

        AutomationElement? anchor = null;
        if (reference != null)
        {
            var cached = _refStore.GetTarget(reference, sessionId, appName, windowId);
            if (cached == null)
            {
                return (false, _refStore.DiagnoseMiss(reference, sessionId, appName, windowId));
            }
            if (cached is CachedTarget.Ocr)
            {
                return (false, "non-intrusive-unsupported:ocr-target");
            }
            if (cached is CachedTarget.Uia uiaTarget)
            {
                var elCheck = _safetyGuard.CheckElementAllowed(uiaTarget.Element, "scroll");
                if (!elCheck.Allowed) return (false, elCheck.Reason ?? "blocked-by-safety-guard");
                anchor = uiaTarget.Element;
            }
        }
        else if (resolvedApp != null)
        {
            if (x.HasValue && y.HasValue)
            {
                anchor = ElementAtPointForPids(x.Value, y.Value, ResolveTargetPidSet(trimmedApp, resolvedApp.Value.Pid));
            }
            if (anchor == null && resolvedApp.Value.Hwnd != IntPtr.Zero)
            {
                try { anchor = AutomationElement.FromHandle(resolvedApp.Value.Hwnd); } catch { }
            }
        }

        if (anchor != null && CheckCursorRisk(anchor))
        {
            _safetyGuard.RecordAudit("scroll", sessionId, reference ?? appName ?? "", "non-intrusive-unsupported:legacy-proxy-cursor-risk");
            return (false, "non-intrusive-unsupported:legacy-proxy-cursor-risk");
        }

        // Semantic scroll_into_view when dx == 0 && dy == 0 with a UIA ref
        if (dx == 0.0 && dy == 0.0)
        {
            if (reference == null || anchor == null)
            {
                return (false, "missing-scroll-delta");
            }
            var sivPid = resolvedApp?.Pid ?? 0;
            if (sivPid == 0) { try { sivPid = anchor.Current.ProcessId; } catch { } }
            var sivBounds = BoundsOf(anchor);
            var sivKey = WarpKey(sivPid, sivBounds);
            if (IsTargetWarpBlocked(sivKey))
            {
                _safetyGuard.RecordAudit("scroll", sessionId, reference, "blocked-target-warped-cursor");
                return (false, "blocked-target-warped-cursor");
            }
            if (IsTargetFocusStealBlocked(sivKey))
            {
                _safetyGuard.RecordAudit("scroll", sessionId, reference, "blocked-target-stole-focus");
                return (false, "blocked-target-stole-focus");
            }

            var sivHumanBefore = _coordinator.Takeover.State().HumanActive;
            var sivBeforePt = sivHumanBefore ? null : SamplePhysicalCursorPoint();
            var sivBeforeFgPid = SampleForegroundPid();
            var sivSw = Stopwatch.StartNew();
            var scrolledIntoView = false;
            try
            {
                if (anchor.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var sipObj) && sipObj is ScrollItemPattern sip)
                {
                    sip.ScrollIntoView();
                    scrolledIntoView = true;
                }
            }
            catch { }
            sivSw.Stop();
            var sivAfterPt = sivHumanBefore ? null : SamplePhysicalCursorPoint();
            if (DidTargetWarpPhysicalCursor(sivBeforePt, sivAfterPt, sivBounds, sivSw.Elapsed.TotalMilliseconds))
            {
                RecordWarpedTarget(sivKey);
                _safetyGuard.RecordAudit("scroll", sessionId, reference, "blocked-target-warped-cursor");
                return (false, "blocked-target-warped-cursor");
            }
            if (DidTargetStealForegroundFocus(sivBeforeFgPid, SampleForegroundPid(), sivPid, sivSw.Elapsed.TotalMilliseconds))
            {
                RecordFocusStealTarget(sivKey);
                _safetyGuard.RecordAudit("scroll", sessionId, reference, "blocked-target-stole-focus");
                return (false, "blocked-target-stole-focus");
            }
            if (scrolledIntoView)
            {
                _safetyGuard.RecordAudit("scroll", sessionId, reference, "uia-scroll-into-view");
                return (true, "uia-scroll-into-view");
            }
            return (false, "non-intrusive-unsupported:scroll-into-view");
        }

        if (anchor != null)
        {
            var anchorPid = resolvedApp?.Pid ?? 0;
            if (anchorPid == 0) { try { anchorPid = anchor.Current.ProcessId; } catch { } }
            var anchorBounds = BoundsOf(anchor);
            var wKey = WarpKey(anchorPid, anchorBounds);
            if (IsTargetWarpBlocked(wKey)) return (false, "blocked-target-warped-cursor");
            if (IsTargetFocusStealBlocked(wKey)) return (false, "blocked-target-stole-focus");

            var humanActiveBefore = _coordinator.Takeover.State().HumanActive;
            var beforePt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            var beforeFgPid = SampleForegroundPid();
            var sw = Stopwatch.StartNew();
            if (TryStepRangeValue(anchor, dx, dy))
            {
                sw.Stop();
                var afterRangePt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
                if (DidTargetWarpPhysicalCursor(beforePt, afterRangePt, anchorBounds, sw.Elapsed.TotalMilliseconds))
                {
                    RecordWarpedTarget(wKey);
                    _safetyGuard.RecordAudit("scroll", sessionId, reference ?? appName ?? "", "blocked-target-warped-cursor");
                    return (false, "blocked-target-warped-cursor");
                }
                if (DidTargetStealForegroundFocus(beforeFgPid, SampleForegroundPid(), anchorPid, sw.Elapsed.TotalMilliseconds))
                {
                    RecordFocusStealTarget(wKey);
                    _safetyGuard.RecordAudit("scroll", sessionId, reference ?? appName ?? "", "blocked-target-stole-focus");
                    return (false, "blocked-target-stole-focus");
                }
                _safetyGuard.RecordAudit("scroll", sessionId, reference ?? appName ?? "", "uia-range-step");
                return (true, "uia-range-step");
            }
            var sp = FindScrollPattern(anchor);
            var scrolled = sp != null && ApplyUiaScroll(sp, dx, dy);
            sw.Stop();
            var afterPt = humanActiveBefore ? null : SamplePhysicalCursorPoint();
            if (DidTargetWarpPhysicalCursor(beforePt, afterPt, anchorBounds, sw.Elapsed.TotalMilliseconds))
            {
                RecordWarpedTarget(wKey);
                _safetyGuard.RecordAudit("scroll", sessionId, reference ?? appName ?? "", "blocked-target-warped-cursor");
                return (false, "blocked-target-warped-cursor");
            }
            if (DidTargetStealForegroundFocus(beforeFgPid, SampleForegroundPid(), anchorPid, sw.Elapsed.TotalMilliseconds))
            {
                RecordFocusStealTarget(wKey);
                _safetyGuard.RecordAudit("scroll", sessionId, reference ?? appName ?? "", "blocked-target-stole-focus");
                return (false, "blocked-target-stole-focus");
            }
            if (scrolled)
            {
                _safetyGuard.RecordAudit("scroll", sessionId, reference ?? appName ?? "", "uia-scroll");
                return (true, "uia-scroll");
            }
        }

        if (_coordinator.Takeover.State().HumanActive) return (false, "yielded-to-human");
        return (false, "non-intrusive-unsupported:scroll");
    }

    public (bool Ok, string Detail) PerformDrag(
        string sessionId,
        string? appName,
        PointD fromPt,
        PointD toPt,
        int steps = 18,
        string? mode = null,
        string? windowId = null
    )
    {
        if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
        if (mode == "physical") return (false, "blocked-physical-mode-disabled");
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var s = _safetyGuard.CheckAppQueryAllowed(appName, "drag");
            if (!s.Allowed) return (false, s.Reason ?? "blocked-by-safety-guard");
            var target = ResolveTargetApp(appName, windowId);
            if (target == null)
            {
                return (false, ResolveTargetApp(appName) != null ? "window-not-found" : "app-not-running");
            }
            var pidCheck = _safetyGuard.CheckPidAllowed(target.Value.Pid, "drag");
            if (!pidCheck.Allowed) return (false, pidCheck.Reason ?? "blocked-by-safety-guard");
        }
        var g1 = CheckPointAllowed(fromPt.X, fromPt.Y, "drag-start");
        if (!g1.Allowed) return (false, g1.Reason ?? "blocked-by-safety-guard");
        var g2 = CheckPointAllowed(toPt.X, toPt.Y, "drag-end");
        if (!g2.Allowed) return (false, g2.Reason ?? "blocked-by-safety-guard");
        if (_coordinator.Takeover.State().HumanActive) return (false, "yielded-to-human");

        _safetyGuard.RecordAudit("drag", sessionId, $"({(int)fromPt.X},{(int)fromPt.Y})->({(int)toPt.X},{(int)toPt.Y})", "non-intrusive-unsupported:drag");
        return (false, "non-intrusive-unsupported:drag");
    }

    public WaitForOutcome WaitForCondition(
        string sessionId,
        string? appName,
        string? query,
        string? role,
        string state,
        double timeoutMs,
        double pollMs,
        int maxDepth = 16,
        Func<bool>? isCancelled = null,
        string? windowId = null
    )
    {
        var clampedTimeoutMs = Math.Max(100.0, Math.Min(15_000.0, double.IsFinite(timeoutMs) ? timeoutMs : 5000.0));
        var clampedPollMs = Math.Max(100.0, Math.Min(500.0, double.IsFinite(pollMs) ? pollMs : 150.0));
        var clampedDepth = Math.Max(1, Math.Min(24, maxDepth));
        var sw = Stopwatch.StartNew();

        if (!_waitForSemaphore.Wait(50))
        {
            return new WaitForOutcome(false, state, 0, 0, "wait-for-busy");
        }
        try
        {
            var normQuery = (query ?? string.Empty).Trim().ToLowerInvariant();
            var normRole = (role ?? string.Empty).Trim().ToLowerInvariant();
            var desired = (state ?? "present").Trim().ToLowerInvariant();
            string? baseline = null;

            while (true)
            {
                if (isCancelled?.Invoke() == true)
                {
                    return new WaitForOutcome(false, desired, sw.Elapsed.TotalMilliseconds, 0, "client-disconnected");
                }
                if (_coordinator.Takeover.State().Paused)
                {
                    return new WaitForOutcome(false, desired, sw.Elapsed.TotalMilliseconds, 0, "paused-by-human");
                }

                var snap = Snapshot(
                    sessionId,
                    appName ?? string.Empty,
                    maxDepth: clampedDepth,
                    maxVisited: 2000,
                    interactiveOnly: true,
                    ocrFallback: false,
                    preferredWindowId: windowId,
                    updateLatestApp: true
                );
                if (snap.Error != null)
                {
                    return new WaitForOutcome(false, desired, sw.Elapsed.TotalMilliseconds, 0, snap.Error);
                }

                var matches = snap.Elements.Where(el =>
                {
                    var qOk = normQuery.Length == 0 ||
                              el.Name.ToLowerInvariant().Contains(normQuery) ||
                              el.Value.ToLowerInvariant().Contains(normQuery);
                    var rOk = normRole.Length == 0 || el.Role.Equals(normRole, StringComparison.OrdinalIgnoreCase);
                    return qOk && rOk;
                }).ToList();

                if (desired == "present" && matches.Count > 0)
                {
                    return new WaitForOutcome(
                        true, "present", Math.Round(sw.Elapsed.TotalMilliseconds),
                        matches.Count, null, matches[0].Ref, matches[0].Bounds
                    );
                }
                if (desired == "absent" && matches.Count == 0)
                {
                    return new WaitForOutcome(true, "absent", Math.Round(sw.Elapsed.TotalMilliseconds), 0, null);
                }
                if (desired == "changed")
                {
                    var sig = string.Join(";", snap.Elements.Select(el =>
                    {
                        var bx = el.Bounds != null ? ((int)(el.Bounds.X / 4)).ToString() : "";
                        var by = el.Bounds != null ? ((int)(el.Bounds.Y / 4)).ToString() : "";
                        return $"{el.Role}|{el.Name}|{el.Value}|{el.Enabled}|{bx},{by}";
                    }));
                    if (baseline != null && sig != baseline)
                    {
                        var first = matches.FirstOrDefault();
                        return new WaitForOutcome(
                            true, "changed", Math.Round(sw.Elapsed.TotalMilliseconds),
                            matches.Count, null, first?.Ref, first?.Bounds
                        );
                    }
                    baseline ??= sig;
                }

                var remaining = clampedTimeoutMs - sw.Elapsed.TotalMilliseconds;
                if (remaining <= 0)
                {
                    return new WaitForOutcome(false, desired, Math.Round(sw.Elapsed.TotalMilliseconds), matches.Count, "timeout");
                }
                Thread.Sleep((int)Math.Min(clampedPollMs, Math.Max(10, remaining)));
            }
        }
        finally
        {
            _waitForSemaphore.Release();
        }
    }

    public (bool Typed, string? Reason) TypeText(string sessionId, string? reference, string text, string? appName = null, string? windowId = null)
    {
        if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
        var trimmedApp = appName?.Trim() ?? string.Empty;
        if (trimmedApp.Length > 0)
        {
            var s = _safetyGuard.CheckAppQueryAllowed(trimmedApp, "type_text");
            if (!s.Allowed) return (false, s.Reason);
        }

        AutomationElement? uiaEl = null;
        IntPtr targetHwnd = IntPtr.Zero;
        int targetPid = 0;

        if (reference != null)
        {
            var cached = _refStore.GetTarget(reference, sessionId, appName, windowId);
            if (cached == null)
            {
                return (false, _refStore.DiagnoseMiss(reference, sessionId, appName, windowId));
            }
            if (cached is CachedTarget.Ocr)
            {
                return (false, "non-intrusive-unsupported:ocr-target");
            }
            if (cached is CachedTarget.Uia uiaTarget)
            {
                uiaEl = uiaTarget.Element;
                var appCheck = _safetyGuard.CheckElementAllowed(uiaEl, "type_text");
                if (!appCheck.Allowed) return (false, appCheck.Reason);

                var isPwd = false;
                try
                {
                    isPwd = uiaEl.Current.IsPassword;
                    targetPid = uiaEl.Current.ProcessId;
                }
                catch { }
                var sec = _safetyGuard.CheckSecureInputAllowed(isPwd, "type_text", sessionId);
                if (!sec.Allowed) return (false, sec.Reason);

                targetHwnd = ResolveElementHwnd(uiaEl, IntPtr.Zero);
            }
        }
        else
        {
            if (trimmedApp.Length == 0)
            {
                return (false, "non-intrusive-unsupported:missing-target-app");
            }
            var resolvedApp = ResolveTargetApp(trimmedApp, windowId);
            if (resolvedApp == null)
            {
                return (false, ResolveTargetApp(trimmedApp) != null ? "window-not-found" : "app-not-running");
            }
            targetPid = resolvedApp.Value.Pid;
            targetHwnd = resolvedApp.Value.Hwnd;
            var pidCheck = _safetyGuard.CheckPidAllowed(targetPid, "type_text");
            if (!pidCheck.Allowed) return (false, pidCheck.Reason);

            var focusedPwd = _focusedPasswordProbe();
            var sec = _safetyGuard.CheckSecureInputAllowed(focusedPwd, "type_text", sessionId);
            if (!sec.Allowed) return (false, sec.Reason ?? "blocked-secure-field");
        }

        if (_coordinator.Takeover.State().HumanActive && IsWindowForegroundForPid(targetPid))
        {
            return (false, "yielded-to-human");
        }

        var normalizedText = text.Normalize(NormalizationForm.FormC);

        // Tier 1: direct UIA ValuePattern / RangeValuePattern with async readback retry
        if (uiaEl != null)
        {
            if (CheckCursorRisk(uiaEl))
            {
                _safetyGuard.RecordAudit("type_text", sessionId, reference ?? trimmedApp, "non-intrusive-unsupported:legacy-proxy-cursor-risk");
                return (false, "non-intrusive-unsupported:legacy-proxy-cursor-risk");
            }

            var typePid = targetPid;
            if (typePid == 0) { try { typePid = uiaEl.Current.ProcessId; } catch { } }
            var typeBounds = BoundsOf(uiaEl);
            var typeWarpKey = WarpKey(typePid, typeBounds);
            if (IsTargetWarpBlocked(typeWarpKey))
            {
                _safetyGuard.RecordAudit("type_text", sessionId, reference ?? trimmedApp, "blocked-target-warped-cursor");
                return (false, "blocked-target-warped-cursor");
            }
            if (IsTargetFocusStealBlocked(typeWarpKey))
            {
                _safetyGuard.RecordAudit("type_text", sessionId, reference ?? trimmedApp, "blocked-target-stole-focus");
                return (false, "blocked-target-stole-focus");
            }

            var typeHumanBefore = _coordinator.Takeover.State().HumanActive;
            var typeBeforePt = typeHumanBefore ? null : SamplePhysicalCursorPoint();
            var typeBeforeFgPid = SampleForegroundPid();
            var typeSw = Stopwatch.StartNew();
            string? tier1Method = null;

            try
            {
                if (uiaEl.TryGetCurrentPattern(ValuePattern.Pattern, out var pat) && pat is ValuePattern vp && !vp.Current.IsReadOnly)
                {
                    vp.SetValue(normalizedText);
                    var verified = true;
                    var isPwd = false;
                    try { isPwd = uiaEl.Current.IsPassword; } catch { }
                    if (!isPwd && normalizedText.Length > 0)
                    {
                        verified = false;
                        for (var attempt = 0; attempt < 3; attempt++)
                        {
                            if (attempt > 0) Thread.Sleep(15);
                            var readback = (vp.Current.Value ?? string.Empty).Normalize(NormalizationForm.FormC);
                            if (readback.Length > 0 && (string.Equals(readback, normalizedText, StringComparison.Ordinal) || readback.Contains(normalizedText, StringComparison.Ordinal)))
                            {
                                verified = true;
                                break;
                            }
                        }
                    }
                    if (verified)
                    {
                        tier1Method = "uia-value";
                    }
                }
            }
            catch { }

            if (tier1Method == null)
            {
                try
                {
                    if (uiaEl.TryGetCurrentPattern(RangeValuePattern.Pattern, out var rpat) &&
                        rpat is RangeValuePattern rvp &&
                        !rvp.Current.IsReadOnly &&
                        double.TryParse(normalizedText, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsedNum))
                    {
                        var clamped = Math.Max(rvp.Current.Minimum, Math.Min(rvp.Current.Maximum, parsedNum));
                        rvp.SetValue(clamped);
                        tier1Method = "uia-range-value";
                    }
                }
                catch { }
            }

            typeSw.Stop();
            var typeAfterPt = typeHumanBefore ? null : SamplePhysicalCursorPoint();
            if (DidTargetWarpPhysicalCursor(typeBeforePt, typeAfterPt, typeBounds, typeSw.Elapsed.TotalMilliseconds))
            {
                RecordWarpedTarget(typeWarpKey);
                _safetyGuard.RecordAudit("type_text", sessionId, reference ?? trimmedApp, "blocked-target-warped-cursor");
                return (false, "blocked-target-warped-cursor");
            }
            if (DidTargetStealForegroundFocus(typeBeforeFgPid, SampleForegroundPid(), typePid, typeSw.Elapsed.TotalMilliseconds))
            {
                RecordFocusStealTarget(typeWarpKey);
                _safetyGuard.RecordAudit("type_text", sessionId, reference ?? trimmedApp, "blocked-target-stole-focus");
                return (false, "blocked-target-stole-focus");
            }
            if (tier1Method != null)
            {
                _safetyGuard.RecordAudit("type_text", sessionId, reference ?? trimmedApp, tier1Method, normalizedText.Length);
                return (true, null);
            }
        }

        // Tier 2: non-intrusive HWND PostMessageW(WM_CHAR) (zero SendInput, zero focus hijacking)
        if (_coordinator.Takeover.State().HumanActive)
        {
            return (false, "yielded-to-human");
        }
        if (targetHwnd == IntPtr.Zero && trimmedApp.Length > 0)
        {
            var resolvedApp = ResolveTargetApp(trimmedApp, windowId);
            if (resolvedApp != null) targetHwnd = resolvedApp.Value.Hwnd;
        }
        if (targetHwnd == IntPtr.Zero)
        {
            return (false, "non-intrusive-unsupported:type-target-hwnd");
        }
        if (uiaEl != null && IsSameRootForegroundWindow(targetHwnd))
        {
            var hasFocus = false;
            try { hasFocus = uiaEl.Current.HasKeyboardFocus; } catch { }
            if (!hasFocus)
            {
                return (false, "non-intrusive-unsupported:frontmost-focus-protected");
            }
        }

        foreach (var ch in normalizedText)
        {
            var st = _coordinator.Takeover.State();
            if (st.Paused) return (false, "paused-by-human");
            if (st.HumanActive) return (false, "yielded-to-human");
            PostMessageW(targetHwnd, WM_CHAR, new IntPtr(ch), IntPtr.Zero);
        }

        _safetyGuard.RecordAudit("type_text", sessionId, reference ?? trimmedApp, "post-message", normalizedText.Length);
        return (true, null);
    }

    public (bool Pressed, string? Reason) PressKey(
        string key,
        IReadOnlyList<string> modifiers,
        string sessionId,
        string? appName = null,
        string? windowId = null
    )
    {
        var initialState = _coordinator.Takeover.State();
        if (initialState.Paused) return (false, "paused-by-human");
        if (initialState.HumanActive) return (false, "yielded-to-human");
        var trimmedApp = appName?.Trim() ?? string.Empty;
        if (trimmedApp.Length == 0)
        {
            return (false, "non-intrusive-unsupported:missing-target-app");
        }
        var queryCheck = _safetyGuard.CheckAppQueryAllowed(trimmedApp, "press_key");
        if (!queryCheck.Allowed) return (false, queryCheck.Reason);

        var resolvedApp = ResolveTargetApp(trimmedApp, windowId);
        if (resolvedApp == null)
        {
            return (false, ResolveTargetApp(trimmedApp) != null ? "window-not-found" : "app-not-running");
        }
        var pidCheck = _safetyGuard.CheckPidAllowed(resolvedApp.Value.Pid, "press_key");
        if (!pidCheck.Allowed) return (false, pidCheck.Reason);

        var focusedPwd = _focusedPasswordProbe();
        var sec = _safetyGuard.CheckSecureInputAllowed(focusedPwd, "press_key", sessionId);
        if (!sec.Allowed) return (false, sec.Reason ?? "blocked-secure-field");

        if (!KeyboardKeyMap.KeyCodes.TryGetValue(key, out var vk))
        {
            return (false, $"unknown-key:{key}");
        }

        var targetHwnd = resolvedApp.Value.Hwnd;
        if (targetHwnd == IntPtr.Zero)
        {
            return (false, "non-intrusive-unsupported:key-target-hwnd");
        }

        var modVks = new List<ushort>();
        var hasAlt = false;
        foreach (var m in modifiers)
        {
            switch (m.Trim().ToLowerInvariant())
            {
                case "ctrl":
                case "control":
                    modVks.Add(0x11);
                    break;
                case "shift":
                    modVks.Add(0x10);
                    break;
                case "alt":
                case "option":
                    modVks.Add(0x12);
                    hasAlt = true;
                    break;
                case "win":
                case "meta":
                case "cmd":
                case "command":
                    modVks.Add(0x5B);
                    break;
            }
        }

        foreach (var mv in modVks)
        {
            var mScan = MapVirtualKeyW(mv, MAPVK_VK_TO_VSC);
            var (mDown, _) = BuildKeyMessageLParams(mv, mScan, isSysKey: mv == 0x12);
            PostMessageW(targetHwnd, mv == 0x12 ? WM_SYSKEYDOWN : WM_KEYDOWN, new IntPtr(mv), mDown);
        }

        var scan = MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
        var (downL, upL) = BuildKeyMessageLParams(vk, scan, isSysKey: hasAlt);
        PostMessageW(targetHwnd, hasAlt ? WM_SYSKEYDOWN : WM_KEYDOWN, new IntPtr(vk), downL);
        Thread.Sleep(12);
        PostMessageW(targetHwnd, hasAlt ? WM_SYSKEYUP : WM_KEYUP, new IntPtr(vk), upL);

        for (var i = modVks.Count - 1; i >= 0; i--)
        {
            var mv = modVks[i];
            var mScan = MapVirtualKeyW(mv, MAPVK_VK_TO_VSC);
            var (_, mUp) = BuildKeyMessageLParams(mv, mScan, isSysKey: mv == 0x12);
            PostMessageW(targetHwnd, mv == 0x12 ? WM_SYSKEYUP : WM_KEYUP, new IntPtr(mv), mUp);
        }

        _safetyGuard.RecordAudit("press_key", sessionId, trimmedApp, "post-message", key: key, modifiers: modifiers);
        return (true, null);
    }
}
