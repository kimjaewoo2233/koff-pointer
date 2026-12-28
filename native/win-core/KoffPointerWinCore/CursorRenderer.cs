using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

namespace KoffPointerWinCore;

public sealed record ClickRipple(PointD Center, double StartedAtSec, string ColorHex);

public sealed record TargetHighlight(
    string SessionId,
    RectangleF Rect,
    string ColorHex,
    double StartedAtSec,
    double DurationSec
);

public static class CursorRenderer
{
    private const uint MONITOR_DEFAULTTONEAREST = 2;
    private const int MDT_EFFECTIVE_DPI = 0;
    private const int MaxSvgCacheEntries = 32;

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X; public int Y; }

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromPoint(NativePoint pt, uint dwFlags);

    [DllImport("shcore.dll")]
    private static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

    private sealed class SvgCacheItem
    {
        public string Key { get; init; } = "";
        public GraphicsPath Path { get; init; } = new();
    }

    private static readonly object SvgCacheLock = new();
    private static readonly Dictionary<string, LinkedListNode<SvgCacheItem>> SvgCacheMap = new(StringComparer.Ordinal);
    private static readonly LinkedList<SvgCacheItem> SvgCacheLru = new();
    private static readonly Regex SvgTokenRegex = new(@"[MLCQZmlcqz]|-?\d*\.?\d+", RegexOptions.Compiled);

    public static float GetDpiScaleAt(double x, double y)
    {
        try
        {
            var mon = MonitorFromPoint(new NativePoint { X = (int)Math.Round(x), Y = (int)Math.Round(y) }, MONITOR_DEFAULTTONEAREST);
            if (mon != IntPtr.Zero && GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, out var dpiX, out _) == 0 && dpiX >= 48)
            {
                return Math.Max(1.0f, Math.Min(4.0f, dpiX / 96.0f));
            }
        }
        catch
        {
            // headless / older OS fallback
        }
        return 1.0f;
    }

    public static Color ParseHex(string? raw, Color fallback)
    {
        if (string.IsNullOrWhiteSpace(raw)) return fallback;
        var s = raw.Trim().TrimStart('#');
        try
        {
            if (s.Length == 6)
            {
                var r = int.Parse(s[..2], NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                var g = int.Parse(s.Substring(2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                var b = int.Parse(s.Substring(4, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                return Color.FromArgb(255, r, g, b);
            }
            if (s.Length == 8)
            {
                var r = int.Parse(s[..2], NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                var g = int.Parse(s.Substring(2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                var b = int.Parse(s.Substring(4, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                var a = int.Parse(s.Substring(6, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                return Color.FromArgb(a, r, g, b);
            }
        }
        catch
        {
            // fall through
        }
        return fallback;
    }

    private static Color WithAlpha(Color baseColor, double factor)
    {
        var a = (int)Math.Max(0, Math.Min(255, Math.Round(baseColor.A * Math.Max(0.0, Math.Min(1.0, factor)))));
        return Color.FromArgb(a, baseColor.R, baseColor.G, baseColor.B);
    }

    public static void DrawHighlight(Graphics g, TargetHighlight hl, double nowSec, Point origin)
    {
        var t = (nowSec - hl.StartedAtSec) / Math.Max(0.05, hl.DurationSec);
        if (t < 0 || t >= 1.0) return;

        var alpha = Math.Sin(Math.PI * (1.0 - t));
        var color = ParseHex(hl.ColorHex, Color.FromArgb(124, 58, 237));
        var dpiScale = GetDpiScaleAt(hl.Rect.X + hl.Rect.Width * 0.5, hl.Rect.Y + hl.Rect.Height * 0.5);
        var rx = hl.Rect.X - origin.X;
        var ry = hl.Rect.Y - origin.Y;

        using var fillBrush = new SolidBrush(WithAlpha(color, alpha * 0.14));
        using var pen = new Pen(WithAlpha(color, alpha * 0.9), 2.0f * dpiScale);
        g.FillRectangle(fillBrush, rx, ry, hl.Rect.Width, hl.Rect.Height);
        g.DrawRectangle(pen, rx, ry, hl.Rect.Width, hl.Rect.Height);
    }

    public static void DrawRipples(Graphics g, IReadOnlyList<ClickRipple> ripples, double nowSec, Point origin)
    {
        foreach (var ripple in ripples)
        {
            var elapsed = nowSec - ripple.StartedAtSec;
            if (elapsed < 0 || elapsed > 0.48) continue;
            var dpiScale = GetDpiScaleAt(ripple.Center.X, ripple.Center.Y);
            var t = elapsed / 0.48;
            var ease = 1.0 - Math.Pow(1.0 - t, 3.0);
            var radius = (float)((6.0 + ease * 26.0) * dpiScale);
            var alpha = (1.0 - t) * 0.78;
            var color = ParseHex(ripple.ColorHex, Color.FromArgb(196, 181, 253));
            var cx = (float)(ripple.Center.X - origin.X);
            var cy = (float)(ripple.Center.Y - origin.Y);

            using var pen = new Pen(WithAlpha(color, alpha), (float)((2.4 - t * 1.4) * dpiScale));
            g.DrawEllipse(pen, cx - radius, cy - radius, radius * 2, radius * 2);
        }
    }

    public static void DrawTrail(Graphics g, IReadOnlyList<PointD> trail, CursorSkin skin, double opacity, Point origin)
    {
        if (trail.Count < 2 || skin.TrailLength <= 0 || opacity <= 0.01) return;
        var primary = ParseHex(skin.PrimaryColor, Color.FromArgb(124, 58, 237));
        var secondary = ParseHex(skin.SecondaryColor, Color.FromArgb(168, 85, 247));
        var dpiScale = GetDpiScaleAt(trail[^1].X, trail[^1].Y);

        for (var i = 1; i < trail.Count; i++)
        {
            var frac = (double)i / trail.Count;
            var color = i % 2 == 0 ? primary : secondary;
            using var pen = new Pen(WithAlpha(color, opacity * frac * 0.42), (float)((1.0 + frac * 3.2) * dpiScale))
            {
                StartCap = LineCap.Round,
                EndCap = LineCap.Round,
            };
            g.DrawLine(
                pen,
                (float)(trail[i - 1].X - origin.X),
                (float)(trail[i - 1].Y - origin.Y),
                (float)(trail[i].X - origin.X),
                (float)(trail[i].Y - origin.Y)
            );
        }
    }

    public static void DrawCursor(
        Graphics g,
        PointD position,
        CursorSkin skin,
        double opacity,
        double scale,
        string activeLabel,
        Point origin
    )
    {
        if (opacity <= 0.01) return;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;

        var dpiScale = GetDpiScaleAt(position.X, position.Y);
        var primary = ParseHex(skin.PrimaryColor, Color.FromArgb(124, 58, 237));
        var secondary = ParseHex(skin.SecondaryColor, Color.FromArgb(168, 85, 247));
        var stroke = ParseHex(skin.StrokeColor, Color.White);
        var x = (float)(position.X - origin.X);
        var y = (float)(position.Y - origin.Y);
        var sz = (float)(skin.Size * scale * dpiScale);

        var state = g.Save();
        g.TranslateTransform(x, y);

        if (skin.GlowIntensity > 0.02)
        {
            var gr = sz * 0.85f;
            using var glowBrush = new SolidBrush(WithAlpha(primary, opacity * skin.GlowIntensity * 0.25));
            g.FillEllipse(glowBrush, -gr * 0.35f, -gr * 0.35f, gr * 1.1f, gr * 1.1f);
        }

        switch (skin.Shape)
        {
            case CursorShape.Ring:
                DrawRing(g, sz, dpiScale, primary, secondary, stroke, opacity);
                break;
            case CursorShape.Dot:
                DrawDot(g, sz, dpiScale, primary, secondary, stroke, opacity);
                break;
            case CursorShape.Glass:
                DrawGlassArrow(g, sz, dpiScale, primary, secondary, stroke, opacity);
                break;
            case CursorShape.CustomSvg:
                if (!TryDrawSimpleSvg(g, skin.SvgPath, sz, dpiScale, primary, secondary, stroke, opacity))
                {
                    DrawArrow(g, sz, dpiScale, primary, secondary, stroke, opacity);
                }
                break;
            default:
                DrawArrow(g, sz, dpiScale, primary, secondary, stroke, opacity);
                break;
        }

        if (skin.ShowLabel && !string.IsNullOrWhiteSpace(activeLabel))
        {
            DrawLabelPill(g, sz, dpiScale, activeLabel, primary, opacity);
        }

        g.Restore(state);
    }

    private static void DrawArrow(Graphics g, float sz, float dpiScale, Color primary, Color secondary, Color stroke, double opacity)
    {
        var pts = new[]
        {
            new PointF(0, 0),
            new PointF(0, sz * 0.94f),
            new PointF(sz * 0.28f, sz * 0.72f),
            new PointF(sz * 0.48f, sz * 1.06f),
            new PointF(sz * 0.62f, sz * 0.98f),
            new PointF(sz * 0.42f, sz * 0.65f),
            new PointF(sz * 0.74f, sz * 0.62f),
        };
        using var path = new GraphicsPath();
        path.AddPolygon(pts);
        using var brush = new LinearGradientBrush(
            new PointF(0, 0),
            new PointF(sz, sz),
            WithAlpha(primary, opacity),
            WithAlpha(secondary, opacity)
        );
        using var pen = new Pen(WithAlpha(stroke, opacity), 1.6f * dpiScale) { LineJoin = LineJoin.Round };
        g.FillPath(brush, path);
        g.DrawPath(pen, path);
    }

    private static void DrawGlassArrow(Graphics g, float sz, float dpiScale, Color primary, Color secondary, Color stroke, double opacity)
    {
        DrawArrow(g, sz, dpiScale, WithAlpha(primary, 0.78), WithAlpha(secondary, 0.72), stroke, opacity);
        using var sheen = new Pen(WithAlpha(Color.White, opacity * 0.65), 1.1f * dpiScale);
        g.DrawLine(sheen, 2.0f * dpiScale, 3.0f * dpiScale, sz * 0.56f, sz * 0.52f);
    }

    private static void DrawRing(Graphics g, float sz, float dpiScale, Color primary, Color secondary, Color stroke, double opacity)
    {
        var r = sz * 0.46f;
        var inset = 2.5f * dpiScale;
        var dotR = 2.5f * dpiScale;
        using var outerPen = new Pen(WithAlpha(primary, opacity), 3.0f * dpiScale);
        using var innerPen = new Pen(WithAlpha(stroke, opacity * 0.9), 1.2f * dpiScale);
        using var centerBrush = new SolidBrush(WithAlpha(secondary, opacity));
        g.DrawEllipse(outerPen, -r, -r, r * 2, r * 2);
        g.DrawEllipse(innerPen, -r + inset, -r + inset, (r - inset) * 2, (r - inset) * 2);
        g.FillEllipse(centerBrush, -dotR, -dotR, dotR * 2, dotR * 2);
    }

    private static void DrawDot(Graphics g, float sz, float dpiScale, Color primary, Color secondary, Color stroke, double opacity)
    {
        var r = sz * 0.34f;
        using var brush = new LinearGradientBrush(
            new PointF(-r, -r),
            new PointF(r, r),
            WithAlpha(primary, opacity),
            WithAlpha(secondary, opacity)
        );
        using var pen = new Pen(WithAlpha(stroke, opacity), 2.0f * dpiScale);
        g.FillEllipse(brush, -r, -r, r * 2, r * 2);
        g.DrawEllipse(pen, -r, -r, r * 2, r * 2);
    }

    private static GraphicsPath? GetOrParseSvgUnitPath(string svgPath)
    {
        lock (SvgCacheLock)
        {
            if (SvgCacheMap.TryGetValue(svgPath, out var existing))
            {
                SvgCacheLru.Remove(existing);
                SvgCacheLru.AddLast(existing);
                return (GraphicsPath)existing.Value.Path.Clone();
            }
        }

        var parsed = ParseSvgUnitPath(svgPath);
        if (parsed == null) return null;

        lock (SvgCacheLock)
        {
            if (SvgCacheMap.TryGetValue(svgPath, out var existing))
            {
                parsed.Dispose();
                SvgCacheLru.Remove(existing);
                SvgCacheLru.AddLast(existing);
                return (GraphicsPath)existing.Value.Path.Clone();
            }
            var node = SvgCacheLru.AddLast(new SvgCacheItem { Key = svgPath, Path = parsed });
            SvgCacheMap[svgPath] = node;
            while (SvgCacheLru.Count > MaxSvgCacheEntries && SvgCacheLru.First != null)
            {
                var oldest = SvgCacheLru.First;
                SvgCacheLru.RemoveFirst();
                SvgCacheMap.Remove(oldest.Value.Key);
                oldest.Value.Path.Dispose();
            }
            return (GraphicsPath)parsed.Clone();
        }
    }

    public static GraphicsPath? ParseSvgPathForTesting(string svgPath) => GetOrParseSvgUnitPath(svgPath);

    public static int SvgCacheCountForTesting()
    {
        lock (SvgCacheLock) return SvgCacheMap.Count;
    }

    private static GraphicsPath? ParseSvgUnitPath(string svgPath)
    {
        var matches = SvgTokenRegex.Matches(svgPath);
        if (matches.Count == 0) return null;

        var path = new GraphicsPath();
        try
        {
            var idx = 0;
            var cmd = 'M';
            var cur = PointF.Empty;
            var figureStart = PointF.Empty;

            float NextNum() => float.Parse(matches[idx++].Value, CultureInfo.InvariantCulture);

            while (idx < matches.Count)
            {
                var tok = matches[idx].Value;
                if (tok.Length == 1 && char.IsLetter(tok[0]))
                {
                    cmd = tok[0];
                    idx++;
                    if (cmd == 'Z' || cmd == 'z')
                    {
                        path.CloseFigure();
                        cur = figureStart;
                        continue;
                    }
                }

                if ((cmd == 'M' || cmd == 'm') && idx + 1 < matches.Count)
                {
                    var nx = NextNum();
                    var ny = NextNum();
                    cur = cmd == 'm' ? new PointF(cur.X + nx, cur.Y + ny) : new PointF(nx, ny);
                    figureStart = cur;
                    path.StartFigure();
                    cmd = cmd == 'm' ? 'l' : 'L';
                }
                else if ((cmd == 'L' || cmd == 'l') && idx + 1 < matches.Count)
                {
                    var nx = NextNum();
                    var ny = NextNum();
                    var nxt = cmd == 'l' ? new PointF(cur.X + nx, cur.Y + ny) : new PointF(nx, ny);
                    path.AddLine(cur, nxt);
                    cur = nxt;
                }
                else if ((cmd == 'C' || cmd == 'c') && idx + 5 < matches.Count)
                {
                    var x1 = NextNum();
                    var y1 = NextNum();
                    var x2 = NextNum();
                    var y2 = NextNum();
                    var x3 = NextNum();
                    var y3 = NextNum();
                    var isRel = cmd == 'c';
                    var p1 = isRel ? new PointF(cur.X + x1, cur.Y + y1) : new PointF(x1, y1);
                    var p2 = isRel ? new PointF(cur.X + x2, cur.Y + y2) : new PointF(x2, y2);
                    var p3 = isRel ? new PointF(cur.X + x3, cur.Y + y3) : new PointF(x3, y3);
                    path.AddBezier(cur, p1, p2, p3);
                    cur = p3;
                }
                else if ((cmd == 'Q' || cmd == 'q') && idx + 3 < matches.Count)
                {
                    var qx = NextNum();
                    var qy = NextNum();
                    var x3 = NextNum();
                    var y3 = NextNum();
                    var isRel = cmd == 'q';
                    var qp = isRel ? new PointF(cur.X + qx, cur.Y + qy) : new PointF(qx, qy);
                    var p3 = isRel ? new PointF(cur.X + x3, cur.Y + y3) : new PointF(x3, y3);
                    var c1 = new PointF(cur.X + (2f / 3f) * (qp.X - cur.X), cur.Y + (2f / 3f) * (qp.Y - cur.Y));
                    var c2 = new PointF(p3.X + (2f / 3f) * (qp.X - p3.X), p3.Y + (2f / 3f) * (qp.Y - p3.Y));
                    path.AddBezier(cur, c1, c2, p3);
                    cur = p3;
                }
                else
                {
                    idx++;
                }
            }
            return path.PointCount > 0 ? path : null;
        }
        catch
        {
            path.Dispose();
            return null;
        }
    }

    private static bool TryDrawSimpleSvg(
        Graphics g,
        string? svgPath,
        float sz,
        float dpiScale,
        Color primary,
        Color secondary,
        Color stroke,
        double opacity
    )
    {
        if (string.IsNullOrWhiteSpace(svgPath)) return false;
        using var path = GetOrParseSvgUnitPath(svgPath);
        if (path == null) return false;

        var scale = sz / 28.0f;
        using var matrix = new Matrix();
        matrix.Scale(scale, scale);
        path.Transform(matrix);

        using var brush = new LinearGradientBrush(
            new PointF(0, 0),
            new PointF(sz, sz),
            WithAlpha(primary, opacity),
            WithAlpha(secondary, opacity)
        );
        using var pen = new Pen(WithAlpha(stroke, opacity), 1.4f * dpiScale);
        g.FillPath(brush, path);
        g.DrawPath(pen, path);
        return true;
    }

    private static void DrawLabelPill(Graphics g, float sz, float dpiScale, string label, Color accent, double opacity)
    {
        using var font = new Font("Segoe UI", 9.0f * dpiScale, FontStyle.Bold, GraphicsUnit.Point);
        var measured = g.MeasureString(label, font);
        var lx = sz * 0.68f;
        var ly = sz * 0.85f;
        var padX = 6.0f * dpiScale;
        var padY = 2.0f * dpiScale;
        var pw = measured.Width + padX * 2.0f;
        var ph = measured.Height + padY * 2.0f;

        using var bg = new SolidBrush(Color.FromArgb((int)(opacity * 224), 15, 23, 42));
        using var border = new Pen(WithAlpha(accent, opacity * 0.85), 1.0f * dpiScale);
        using var textBrush = new SolidBrush(Color.FromArgb((int)(opacity * 255), 248, 250, 252));
        g.FillRectangle(bg, lx, ly, pw, ph);
        g.DrawRectangle(border, lx, ly, pw, ph);
        g.DrawString(label, font, textBrush, lx + padX, ly + padY);
    }
}
