using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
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
    string? Error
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
/// Windows UI Automation (UIA) bridge with zero-cursor semantic actions,
/// bounded BFS + viewport-prioritized snapshots, and Win32 SendInput fallbacks.
/// </summary>
public sealed class UiaBridge
{
    private const uint INPUT_MOUSE = 0;
    private const uint INPUT_KEYBOARD = 1;
    private const uint MOUSEEVENTF_MOVE = 0x0001;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_WHEEL = 0x0800;
    private const uint MOUSEEVENTF_HWHEEL = 0x1000;
    private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
    private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;
    private const int SM_XVIRTUALSCREEN = 76;
    private const int SM_YVIRTUALSCREEN = 77;
    private const int SM_CXVIRTUALSCREEN = 78;
    private const int SM_CYVIRTUALSCREEN = 79;
    private const double WheelDeltaPerStep = 120.0;
    private const double PixelsPerWheelNotch = 40.0;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint Type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT Mi;
        [FieldOffset(0)] public KEYBDINPUT Ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int Dx;
        public int Dy;
        public uint MouseData;
        public uint DwFlags;
        public uint Time;
        public IntPtr DwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort WVk;
        public ushort WScan;
        public uint DwFlags;
        public uint Time;
        public IntPtr DwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    private static readonly HashSet<string> InteractiveRoles = new(StringComparer.OrdinalIgnoreCase)
    {
        "button", "textfield", "searchfield", "securetextfield", "textarea",
        "checkbox", "radiobutton", "popupbutton", "combobox", "link",
        "menuitem", "slider", "incrementor", "tab", "disclosuretriangle", "segmentedcontrol",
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
    private readonly SemaphoreSlim _waitForSemaphore = new(8, 8);

    public UiaBridge(
        SessionCoordinator? coordinator = null,
        SafetyGuard? safetyGuard = null,
        RefStore? refStore = null,
        WindowsOcrBridge? ocrBridge = null,
        Func<bool>? focusedPasswordProbe = null
    )
    {
        _coordinator = coordinator ?? SessionCoordinator.Shared;
        _safetyGuard = safetyGuard ?? new SafetyGuard();
        _refStore = refStore ?? new RefStore();
        _ocrBridge = ocrBridge ?? new WindowsOcrBridge();
        _focusedPasswordProbe = focusedPasswordProbe ?? DefaultFocusedPasswordProbe;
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

    public (bool Launched, string? Reason) LaunchApp(string name, bool activate = true)
    {
        var safety = _safetyGuard.CheckAppQueryAllowed(name, "launch_app");
        if (!safety.Allowed) return (false, safety.Reason);

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = name,
                UseShellExecute = true,
                WindowStyle = activate ? ProcessWindowStyle.Normal : ProcessWindowStyle.Minimized,
            };
            Process.Start(psi);
            return (true, null);
        }
        catch (Exception ex)
        {
            return (false, ex.Message);
        }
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
                return vp.Current.Value ?? string.Empty;
            }
        }
        catch
        {
            // ignore
        }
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
        int maxDepth = 8,
        int maxVisited = 2000,
        bool interactiveOnly = true,
        bool ocrFallback = false,
        string? preferredWindowId = null,
        bool updateLatestApp = true
    )
    {
        var trimmedPref = preferredWindowId?.Trim();
        IntPtr targetHwnd = IntPtr.Zero;
        int resolvedPid = 0;

        if (!string.IsNullOrEmpty(trimmedPref))
        {
            if (!TryParseWindowHandle(trimmedPref, out var parsedHwnd) || !IsWindow(parsedHwnd))
            {
                return new SnapshotOutcome(
                    appName, null, null, null, new List<AxElementDTO>(),
                    false, 0, null, $"window-not-found: {trimmedPref}"
                );
            }
            GetWindowThreadProcessId(parsedHwnd, out var ownerPid);
            if (ownerPid == 0)
            {
                return new SnapshotOutcome(
                    appName, null, null, null, new List<AxElementDTO>(),
                    false, 0, null, $"window-not-found: {trimmedPref}"
                );
            }
            if (!string.IsNullOrWhiteSpace(appName))
            {
                var matchingPids = new HashSet<int>(ResolveMatchingPids(appName));
                if (!matchingPids.Contains((int)ownerPid))
                {
                    return new SnapshotOutcome(
                        appName, null, null, null, new List<AxElementDTO>(),
                        false, 0, null, $"window-not-found: {trimmedPref}"
                    );
                }
            }
            var pidSafety = _safetyGuard.CheckPidAllowed((int)ownerPid, "snapshot");
            if (!pidSafety.Allowed)
            {
                return new SnapshotOutcome(
                    appName, (int)ownerPid, null, null, new List<AxElementDTO>(),
                    false, 0, null, pidSafety.Reason ?? "blocked-by-safety-guard"
                );
            }
            targetHwnd = parsedHwnd;
            resolvedPid = (int)ownerPid;
        }
        else
        {
            using var proc = ResolveTargetProcess(appName);
            if (proc == null)
            {
                return new SnapshotOutcome(
                    appName, null, null, null, new List<AxElementDTO>(),
                    false, 0, null, $"Running app not found: {appName}"
                );
            }

            var safety = _safetyGuard.CheckAppAllowed(AppIdentity.FromProcess(proc), "snapshot");
            if (!safety.Allowed)
            {
                return new SnapshotOutcome(
                    appName, proc.Id, null, null, new List<AxElementDTO>(),
                    false, 0, null, safety.Reason ?? "blocked-by-safety-guard"
                );
            }
            targetHwnd = proc.MainWindowHandle;
            resolvedPid = proc.Id;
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
                false, 0, null, $"Failed to read UIA root: {ex.Message}"
            );
        }

        var windowId = targetHwnd.ToInt64().ToString();
        var viewportBounds = BoundsOf(root);
        var visitCap = Math.Max(50, Math.Min(8000, maxVisited));
        var depthCap = Math.Max(1, Math.Min(24, maxDepth));
        const int elementCap = 260;
        var deadline = Stopwatch.StartNew();

        var walker = TreeWalker.ControlViewWalker;
        var queue = new Queue<(AutomationElement El, int Depth)>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        seen.Add(BuildElementVisitKey(root));
        queue.Enqueue((root, 0));
        var visited = 0;

        var inViewport = new List<(AxElementDTO Dto, AutomationElement El)>();
        var outViewport = new List<(AxElementDTO Dto, AutomationElement El)>();

        while (queue.Count > 0 && visited < visitCap && deadline.ElapsedMilliseconds < 2500)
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

            var include = !interactiveOnly || InteractiveRoles.Contains(role) || isPassword;
            if (include && (name.Length > 0 || InteractiveRoles.Contains(role) || isPassword))
            {
                var safeName = name.Length > 80 ? name[..80] : name;
                var safeVal = val.Length > 80 ? val[..80] : val;
                var dto = new AxElementDTO("", role, safeName, safeVal, enabled, bounds);
                if (RectsIntersect(bounds, viewportBounds))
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

        var ordered = inViewport.Concat(outViewport).Take(elementCap).ToList();
        var results = new List<AxElementDTO>(ordered.Count);
        var entries = new Dictionary<string, CachedTarget>(ordered.Count);
        for (var i = 0; i < ordered.Count; i++)
        {
            var r = $"@e{i + 1}";
            var (dto, el) = ordered[i];
            entries[r] = new CachedTarget.Uia(el);
            results.Add(dto with { Ref = r });
        }

        _refStore.ReplaceScope(sessionId, appName, entries, updateLatestApp, windowId);

        var ocrUsed = false;
        var ocrCount = 0;
        string? ocrError = null;
        if (ocrFallback && results.Count < 5)
        {
            var ocr = _ocrBridge.ExtractTextElements(resolvedPid, windowId);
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
            ocrUsed, ocrCount, ocrError, null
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
        string action
    )
    {
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var appCheck = _safetyGuard.CheckAppQueryAllowed(appName, action);
            if (!appCheck.Allowed) return appCheck;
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

    private static bool TrySemanticInvoke(AutomationElement el)
    {
        var current = el;
        var walker = TreeWalker.ControlViewWalker;
        for (var i = 0; i < 4 && current != null; i++)
        {
            try
            {
                if (current.TryGetCurrentPattern(InvokePattern.Pattern, out var inv) && inv is InvokePattern ip)
                {
                    ip.Invoke();
                    return true;
                }
                if (current.TryGetCurrentPattern(TogglePattern.Pattern, out var tog) && tog is TogglePattern tp)
                {
                    tp.Toggle();
                    return true;
                }
                if (current.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var sel) && sel is SelectionItemPattern sp)
                {
                    sp.Select();
                    return true;
                }
                if (current.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var exp) && exp is ExpandCollapsePattern ep)
                {
                    if (ep.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ep.Expand();
                    else ep.Collapse();
                    return true;
                }
                current = walker.GetParent(current);
            }
            catch
            {
                break;
            }
        }
        return false;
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
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var s = _safetyGuard.CheckAppQueryAllowed(appName, "click");
            if (!s.Allowed) return new ClickExecutionOutcome(false, s.Reason ?? "blocked-by-safety-guard");
        }

        if (reference != null && _refStore.GetTarget(reference, sessionId, appName, windowId) is CachedTarget.Uia uiaTarget)
        {
            var s = _safetyGuard.CheckElementAllowed(uiaTarget.Element, "click");
            if (!s.Allowed) return new ClickExecutionOutcome(false, s.Reason ?? "blocked-by-safety-guard");

            if (mode != "physical")
            {
                var isPwd = false;
                string role = "";
                try
                {
                    isPwd = uiaTarget.Element.Current.IsPassword;
                    role = MapRole(uiaTarget.Element, isPwd);
                }
                catch { }

                if (TextInputRoles.Contains(role) || isPwd)
                {
                    var sec = _safetyGuard.CheckSecureInputAllowed(isPwd, "focus", sessionId);
                    if (!sec.Allowed) return new ClickExecutionOutcome(false, sec.Reason ?? "blocked-secure-field");
                    try
                    {
                        uiaTarget.Element.SetFocus();
                        _safetyGuard.RecordAudit("click", sessionId, reference, "uia-focus");
                        return new ClickExecutionOutcome(true, "uia-focus");
                    }
                    catch { }
                }

                if (TrySemanticInvoke(uiaTarget.Element))
                {
                    _safetyGuard.RecordAudit("click", sessionId, reference, "uia-ref");
                    return new ClickExecutionOutcome(true, "uia-ref");
                }
            }
        }

        var ptRes = CheckPointAllowed(x, y, "click");
        if (!ptRes.Allowed) return new ClickExecutionOutcome(false, ptRes.Reason ?? "blocked-by-safety-guard");
        if (mode != "physical" && _coordinator.Takeover.State().HumanActive)
        {
            return new ClickExecutionOutcome(false, "yielded-to-human");
        }

        return SendMouseClick((int)Math.Round(x), (int)Math.Round(y), rightButton: false, doubleClick: false, mode == "physical", sessionId, reference);
    }

    public ClickExecutionOutcome PerformDoubleClick(string sessionId, string? appName, double x, double y, string? reference, string? mode, string? windowId = null)
    {
        if (_coordinator.Takeover.State().Paused) return new ClickExecutionOutcome(false, "paused-by-human");
        var pre = PreflightTargetAllowed(sessionId, appName, reference, windowId, x, y, "double_click");
        if (!pre.Allowed) return new ClickExecutionOutcome(false, pre.Reason ?? "blocked-by-safety-guard");
        if (mode != "physical" && _coordinator.Takeover.State().HumanActive) return new ClickExecutionOutcome(false, "yielded-to-human");
        return SendMouseClick((int)Math.Round(x), (int)Math.Round(y), rightButton: false, doubleClick: true, mode == "physical", sessionId, reference);
    }

    public ClickExecutionOutcome PerformRightClick(string sessionId, string? appName, double x, double y, string? reference, string? mode, string? windowId = null)
    {
        if (_coordinator.Takeover.State().Paused) return new ClickExecutionOutcome(false, "paused-by-human");
        var pre = PreflightTargetAllowed(sessionId, appName, reference, windowId, x, y, "right_click");
        if (!pre.Allowed) return new ClickExecutionOutcome(false, pre.Reason ?? "blocked-by-safety-guard");
        if (mode != "physical" && _coordinator.Takeover.State().HumanActive) return new ClickExecutionOutcome(false, "yielded-to-human");
        return SendMouseClick((int)Math.Round(x), (int)Math.Round(y), rightButton: true, doubleClick: false, mode == "physical", sessionId, reference);
    }

    private ClickExecutionOutcome SendMouseClick(
        int x,
        int y,
        bool rightButton,
        bool doubleClick,
        bool physical,
        string sessionId,
        string? reference
    )
    {
        if (!_coordinator.FocusGuard.TryEnter(sessionId))
        {
            return new ClickExecutionOutcome(false, "focus-locked-by-other-session");
        }
        GetCursorPos(out var saved);
        _coordinator.Takeover.BeginSyntheticInput();
        try
        {
            SetCursorPos(x, y);
            var downFlag = rightButton ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
            var upFlag = rightButton ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
            var clicks = doubleClick ? 2 : 1;
            for (var i = 0; i < clicks; i++)
            {
                var inputs = new[]
                {
                    new INPUT { Type = INPUT_MOUSE, U = new InputUnion { Mi = new MOUSEINPUT { DwFlags = downFlag } } },
                    new INPUT { Type = INPUT_MOUSE, U = new InputUnion { Mi = new MOUSEINPUT { DwFlags = upFlag } } },
                };
                SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
                if (i == 0 && doubleClick) Thread.Sleep(35);
            }
            if (!physical)
            {
                Thread.Sleep(4);
                SetCursorPos(saved.X, saved.Y);
            }
        }
        finally
        {
            _coordinator.Takeover.EndSyntheticInput();
            _coordinator.FocusGuard.Exit(sessionId);
        }

        var method = physical ? "physical" : "sendinput-restored";
        _safetyGuard.RecordAudit(
            doubleClick ? "double_click" : rightButton ? "right_click" : "click",
            sessionId,
            reference ?? $"({x},{y})",
            method
        );
        return new ClickExecutionOutcome(true, method);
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
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var s = _safetyGuard.CheckAppQueryAllowed(appName, "scroll");
            if (!s.Allowed) return (false, s.Reason ?? "blocked-by-safety-guard");
        }
        if (mode != "physical" && _coordinator.Takeover.State().HumanActive) return (false, "yielded-to-human");

        GetCursorPos(out var saved);
        var movedCursor = x.HasValue && y.HasValue;
        var tx = movedCursor ? (int)Math.Round(x!.Value) : saved.X;
        var ty = movedCursor ? (int)Math.Round(y!.Value) : saved.Y;
        var pre = PreflightTargetAllowed(sessionId, appName, reference, windowId, tx, ty, "scroll");
        if (!pre.Allowed) return (false, pre.Reason ?? "blocked-by-safety-guard");

        if (!_coordinator.FocusGuard.TryEnter(sessionId))
        {
            return (false, "focus-locked-by-other-session");
        }

        var stepDeltas = ComputeWheelStepDeltas(dx, dy, steps);
        var totalSteps = stepDeltas.Count;

        _coordinator.Takeover.BeginSyntheticInput();
        try
        {
            if (movedCursor)
            {
                SetCursorPos(tx, ty);
                Thread.Sleep(6);
            }

            for (var i = 0; i < totalSteps; i++)
            {
                if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
                var (stepX, stepY) = stepDeltas[i];

                if (stepY != 0)
                {
                    var inp = new[]
                    {
                        new INPUT { Type = INPUT_MOUSE, U = new InputUnion { Mi = new MOUSEINPUT { DwFlags = MOUSEEVENTF_WHEEL, MouseData = unchecked((uint)stepY) } } },
                    };
                    SendInput(1, inp, Marshal.SizeOf<INPUT>());
                }
                if (stepX != 0)
                {
                    var inp = new[]
                    {
                        new INPUT { Type = INPUT_MOUSE, U = new InputUnion { Mi = new MOUSEINPUT { DwFlags = MOUSEEVENTF_HWHEEL, MouseData = unchecked((uint)stepX) } } },
                    };
                    SendInput(1, inp, Marshal.SizeOf<INPUT>());
                }
                if (i + 1 < totalSteps) Thread.Sleep(12);
            }

            if (movedCursor && mode != "physical")
            {
                Thread.Sleep(4);
                SetCursorPos(saved.X, saved.Y);
            }
        }
        finally
        {
            _coordinator.Takeover.EndSyntheticInput();
            _coordinator.FocusGuard.Exit(sessionId);
        }

        _safetyGuard.RecordAudit("scroll", sessionId, reference ?? $"({tx},{ty})", "ok");
        return (true, $"scrolled ({(int)Math.Round(dx)},{(int)Math.Round(dy)}) in {totalSteps} steps");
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
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var s = _safetyGuard.CheckAppQueryAllowed(appName, "drag");
            if (!s.Allowed) return (false, s.Reason ?? "blocked-by-safety-guard");
        }
        var g1 = CheckPointAllowed(fromPt.X, fromPt.Y, "drag-start");
        if (!g1.Allowed) return (false, g1.Reason ?? "blocked-by-safety-guard");
        var g2 = CheckPointAllowed(toPt.X, toPt.Y, "drag-end");
        if (!g2.Allowed) return (false, g2.Reason ?? "blocked-by-safety-guard");
        if (mode != "physical" && _coordinator.Takeover.State().HumanActive) return (false, "yielded-to-human");

        if (!_coordinator.FocusGuard.TryEnter(sessionId))
        {
            return (false, "focus-locked-by-other-session");
        }

        GetCursorPos(out var saved);
        var vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        var vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        var vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        var vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        var totalSteps = Math.Max(6, Math.Min(40, steps));
        var downSent = false;

        void SendAbsoluteMove(double px, double py)
        {
            var (ax, ay) = ToVirtualAbsoluteCoords(px, py, vx, vy, vw, vh);
            var move = new[]
            {
                new INPUT
                {
                    Type = INPUT_MOUSE,
                    U = new InputUnion
                    {
                        Mi = new MOUSEINPUT
                        {
                            Dx = ax,
                            Dy = ay,
                            DwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                        }
                    }
                }
            };
            SendInput(1, move, Marshal.SizeOf<INPUT>());
        }

        _coordinator.Takeover.BeginSyntheticInput();
        try
        {
            SendAbsoluteMove(fromPt.X, fromPt.Y);
            var down = new[] { new INPUT { Type = INPUT_MOUSE, U = new InputUnion { Mi = new MOUSEINPUT { DwFlags = MOUSEEVENTF_LEFTDOWN } } } };
            SendInput(1, down, Marshal.SizeOf<INPUT>());
            downSent = true;
            Thread.Sleep(18);

            for (var i = 1; i <= totalSteps; i++)
            {
                if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
                var t = MotionPhysics.MinimumJerk((double)i / totalSteps);
                var cx = fromPt.X + (toPt.X - fromPt.X) * t;
                var cy = fromPt.Y + (toPt.Y - fromPt.Y) * t;
                var mid = CheckPointAllowed(cx, cy, "drag-mid");
                if (!mid.Allowed) return (false, mid.Reason ?? "blocked-by-safety-guard");
                SendAbsoluteMove(cx, cy);
                Thread.Sleep(8);
            }
        }
        finally
        {
            if (downSent)
            {
                var up = new[] { new INPUT { Type = INPUT_MOUSE, U = new InputUnion { Mi = new MOUSEINPUT { DwFlags = MOUSEEVENTF_LEFTUP } } } };
                SendInput(1, up, Marshal.SizeOf<INPUT>());
            }
            if (mode != "physical")
            {
                Thread.Sleep(4);
                SetCursorPos(saved.X, saved.Y);
            }
            _coordinator.Takeover.EndSyntheticInput();
            _coordinator.FocusGuard.Exit(sessionId);
        }

        _safetyGuard.RecordAudit("drag", sessionId, $"({(int)fromPt.X},{(int)fromPt.Y})->({(int)toPt.X},{(int)toPt.Y})", "ok");
        return (true, $"dragged ({(int)fromPt.X},{(int)fromPt.Y})->({(int)toPt.X},{(int)toPt.Y})");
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
        if (!string.IsNullOrWhiteSpace(appName))
        {
            var s = _safetyGuard.CheckAppQueryAllowed(appName, "type_text");
            if (!s.Allowed) return (false, s.Reason);
        }

        if (reference != null && _refStore.GetTarget(reference, sessionId, appName, windowId) is CachedTarget.Uia uiaTarget)
        {
            var appCheck = _safetyGuard.CheckElementAllowed(uiaTarget.Element, "type_text");
            if (!appCheck.Allowed) return (false, appCheck.Reason);

            var isPwd = false;
            try { isPwd = uiaTarget.Element.Current.IsPassword; } catch { }
            var sec = _safetyGuard.CheckSecureInputAllowed(isPwd, "type_text", sessionId);
            if (!sec.Allowed) return (false, sec.Reason);

            try
            {
                if (uiaTarget.Element.TryGetCurrentPattern(ValuePattern.Pattern, out var pat) && pat is ValuePattern vp && !vp.Current.IsReadOnly)
                {
                    vp.SetValue(text);
                    _safetyGuard.RecordAudit("type_text", sessionId, reference, "uia-value", text.Length);
                    return (true, null);
                }
            }
            catch { }
        }
        else
        {
            var fg = GetForegroundWindow();
            if (fg != IntPtr.Zero)
            {
                GetWindowThreadProcessId(fg, out var fgPid);
                if (fgPid > 0)
                {
                    var fgCheck = _safetyGuard.CheckPidAllowed((int)fgPid, "type_text");
                    if (!fgCheck.Allowed) return (false, fgCheck.Reason);
                }
            }
            var focusedPwd = _focusedPasswordProbe();
            var sec = _safetyGuard.CheckSecureInputAllowed(focusedPwd, "type_text", sessionId);
            if (!sec.Allowed) return (false, sec.Reason ?? "blocked-secure-field");
        }

        if (!_coordinator.FocusGuard.TryEnter(sessionId))
        {
            return (false, "focus-locked-by-other-session");
        }
        try
        {
            foreach (var ch in text)
            {
                if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
                var inputs = new[]
                {
                    new INPUT { Type = INPUT_KEYBOARD, U = new InputUnion { Ki = new KEYBDINPUT { WVk = 0, WScan = ch, DwFlags = KEYEVENTF_UNICODE } } },
                    new INPUT { Type = INPUT_KEYBOARD, U = new InputUnion { Ki = new KEYBDINPUT { WVk = 0, WScan = ch, DwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } } },
                };
                SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
            }
        }
        finally
        {
            _coordinator.FocusGuard.Exit(sessionId);
        }

        _safetyGuard.RecordAudit("type_text", sessionId, reference ?? "focused", "ok", text.Length);
        return (true, null);
    }

    public (bool Pressed, string? Reason) PressKey(string key, IReadOnlyList<string> modifiers, string sessionId)
    {
        if (_coordinator.Takeover.State().Paused) return (false, "paused-by-human");
        var fg = GetForegroundWindow();
        if (fg != IntPtr.Zero)
        {
            GetWindowThreadProcessId(fg, out var fgPid);
            if (fgPid > 0)
            {
                var fgCheck = _safetyGuard.CheckPidAllowed((int)fgPid, "press_key");
                if (!fgCheck.Allowed) return (false, fgCheck.Reason);
            }
        }
        var focusedPwd = _focusedPasswordProbe();
        var sec = _safetyGuard.CheckSecureInputAllowed(focusedPwd, "press_key", sessionId);
        if (!sec.Allowed) return (false, sec.Reason ?? "blocked-secure-field");

        if (!KeyboardKeyMap.KeyCodes.TryGetValue(key, out var vk))
        {
            return (false, $"unknown-key:{key}");
        }

        if (!_coordinator.FocusGuard.TryEnter(sessionId))
        {
            return (false, "focus-locked-by-other-session");
        }
        try
        {
            var modVks = new List<ushort>();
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
                        break;
                    case "win":
                    case "meta":
                    case "cmd":
                    case "command":
                        modVks.Add(0x5B);
                        break;
                }
            }

            var inputs = new List<INPUT>();
            foreach (var mv in modVks)
            {
                inputs.Add(new INPUT { Type = INPUT_KEYBOARD, U = new InputUnion { Ki = new KEYBDINPUT { WVk = mv } } });
            }
            inputs.Add(new INPUT { Type = INPUT_KEYBOARD, U = new InputUnion { Ki = new KEYBDINPUT { WVk = vk } } });
            inputs.Add(new INPUT { Type = INPUT_KEYBOARD, U = new InputUnion { Ki = new KEYBDINPUT { WVk = vk, DwFlags = KEYEVENTF_KEYUP } } });
            for (var i = modVks.Count - 1; i >= 0; i--)
            {
                inputs.Add(new INPUT { Type = INPUT_KEYBOARD, U = new InputUnion { Ki = new KEYBDINPUT { WVk = modVks[i], DwFlags = KEYEVENTF_KEYUP } } });
            }

            SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf<INPUT>());
        }
        finally
        {
            _coordinator.FocusGuard.Exit(sessionId);
        }
        _safetyGuard.RecordAudit("press_key", sessionId, "", "ok", key: key, modifiers: modifiers);
        return (true, null);
    }
}
