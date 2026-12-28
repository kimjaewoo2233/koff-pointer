using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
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
        var rx = hl.Rect.X - origin.X;
        var ry = hl.Rect.Y - origin.Y;

        using var fillBrush = new SolidBrush(WithAlpha(color, alpha * 0.14));
        using var pen = new Pen(WithAlpha(color, alpha * 0.9), 2.0f);
        g.FillRectangle(fillBrush, rx, ry, hl.Rect.Width, hl.Rect.Height);
        g.DrawRectangle(pen, rx, ry, hl.Rect.Width, hl.Rect.Height);
    }

    public static void DrawRipples(Graphics g, IReadOnlyList<ClickRipple> ripples, double nowSec, Point origin)
    {
        foreach (var ripple in ripples)
        {
            var elapsed = nowSec - ripple.StartedAtSec;
            if (elapsed < 0 || elapsed > 0.48) continue;
            var t = elapsed / 0.48;
            var ease = 1.0 - Math.Pow(1.0 - t, 3.0);
            var radius = (float)(6.0 + ease * 26.0);
            var alpha = (1.0 - t) * 0.78;
            var color = ParseHex(ripple.ColorHex, Color.FromArgb(196, 181, 253));
            var cx = (float)(ripple.Center.X - origin.X);
            var cy = (float)(ripple.Center.Y - origin.Y);

            using var pen = new Pen(WithAlpha(color, alpha), (float)(2.4 - t * 1.4));
            g.DrawEllipse(pen, cx - radius, cy - radius, radius * 2, radius * 2);
        }
    }

    public static void DrawTrail(Graphics g, IReadOnlyList<PointD> trail, CursorSkin skin, double opacity, Point origin)
    {
        if (trail.Count < 2 || skin.TrailLength <= 0 || opacity <= 0.01) return;
        var primary = ParseHex(skin.PrimaryColor, Color.FromArgb(124, 58, 237));
        var secondary = ParseHex(skin.SecondaryColor, Color.FromArgb(168, 85, 247));

        for (var i = 1; i < trail.Count; i++)
        {
            var frac = (double)i / trail.Count;
            var color = i % 2 == 0 ? primary : secondary;
            using var pen = new Pen(WithAlpha(color, opacity * frac * 0.42), (float)(1.0 + frac * 3.2))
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

        var primary = ParseHex(skin.PrimaryColor, Color.FromArgb(124, 58, 237));
        var secondary = ParseHex(skin.SecondaryColor, Color.FromArgb(168, 85, 247));
        var stroke = ParseHex(skin.StrokeColor, Color.White);
        var x = (float)(position.X - origin.X);
        var y = (float)(position.Y - origin.Y);
        var sz = (float)(skin.Size * scale);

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
                DrawRing(g, sz, primary, secondary, stroke, opacity);
                break;
            case CursorShape.Dot:
                DrawDot(g, sz, primary, secondary, stroke, opacity);
                break;
            case CursorShape.Glass:
                DrawGlassArrow(g, sz, primary, secondary, stroke, opacity);
                break;
            case CursorShape.CustomSvg:
                if (!TryDrawSimpleSvg(g, skin.SvgPath, sz, primary, secondary, stroke, opacity))
                {
                    DrawArrow(g, sz, primary, secondary, stroke, opacity);
                }
                break;
            default:
                DrawArrow(g, sz, primary, secondary, stroke, opacity);
                break;
        }

        if (skin.ShowLabel && !string.IsNullOrWhiteSpace(activeLabel))
        {
            DrawLabelPill(g, sz, activeLabel, primary, opacity);
        }

        g.Restore(state);
    }

    private static void DrawArrow(Graphics g, float sz, Color primary, Color secondary, Color stroke, double opacity)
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
        using var pen = new Pen(WithAlpha(stroke, opacity), 1.6f) { LineJoin = LineJoin.Round };
        g.FillPath(brush, path);
        g.DrawPath(pen, path);
    }

    private static void DrawGlassArrow(Graphics g, float sz, Color primary, Color secondary, Color stroke, double opacity)
    {
        DrawArrow(g, sz, WithAlpha(primary, 0.78), WithAlpha(secondary, 0.72), stroke, opacity);
        using var sheen = new Pen(WithAlpha(Color.White, opacity * 0.65), 1.1f);
        g.DrawLine(sheen, 2.0f, 3.0f, sz * 0.56f, sz * 0.52f);
    }

    private static void DrawRing(Graphics g, float sz, Color primary, Color secondary, Color stroke, double opacity)
    {
        var r = sz * 0.46f;
        using var outerPen = new Pen(WithAlpha(primary, opacity), 3.0f);
        using var innerPen = new Pen(WithAlpha(stroke, opacity * 0.9), 1.2f);
        using var centerBrush = new SolidBrush(WithAlpha(secondary, opacity));
        g.DrawEllipse(outerPen, -r, -r, r * 2, r * 2);
        g.DrawEllipse(innerPen, -r + 2.5f, -r + 2.5f, (r - 2.5f) * 2, (r - 2.5f) * 2);
        g.FillEllipse(centerBrush, -2.5f, -2.5f, 5.0f, 5.0f);
    }

    private static void DrawDot(Graphics g, float sz, Color primary, Color secondary, Color stroke, double opacity)
    {
        var r = sz * 0.34f;
        using var brush = new LinearGradientBrush(
            new PointF(-r, -r),
            new PointF(r, r),
            WithAlpha(primary, opacity),
            WithAlpha(secondary, opacity)
        );
        using var pen = new Pen(WithAlpha(stroke, opacity), 2.0f);
        g.FillEllipse(brush, -r, -r, r * 2, r * 2);
        g.DrawEllipse(pen, -r, -r, r * 2, r * 2);
    }

    private static readonly Regex SvgTokenRegex = new(@"[MLCQZmlcqz]|-?\d*\.?\d+", RegexOptions.Compiled);

    private static bool TryDrawSimpleSvg(
        Graphics g,
        string? svgPath,
        float sz,
        Color primary,
        Color secondary,
        Color stroke,
        double opacity
    )
    {
        if (string.IsNullOrWhiteSpace(svgPath)) return false;
        var matches = SvgTokenRegex.Matches(svgPath);
        if (matches.Count == 0) return false;

        try
        {
            var scale = sz / 28.0f;
            using var path = new GraphicsPath();
            var idx = 0;
            var cmd = 'M';
            var cur = PointF.Empty;

            float NextNum()
            {
                return float.Parse(matches[idx++].Value, CultureInfo.InvariantCulture) * scale;
            }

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
                        continue;
                    }
                }

                if (cmd == 'M' && idx + 1 < matches.Count)
                {
                    cur = new PointF(NextNum(), NextNum());
                    path.StartFigure();
                    cmd = 'L';
                }
                else if (cmd == 'L' && idx + 1 < matches.Count)
                {
                    var nxt = new PointF(NextNum(), NextNum());
                    path.AddLine(cur, nxt);
                    cur = nxt;
                }
                else if (cmd == 'C' && idx + 5 < matches.Count)
                {
                    var p1 = new PointF(NextNum(), NextNum());
                    var p2 = new PointF(NextNum(), NextNum());
                    var p3 = new PointF(NextNum(), NextNum());
                    path.AddBezier(cur, p1, p2, p3);
                    cur = p3;
                }
                else if (cmd == 'Q' && idx + 3 < matches.Count)
                {
                    var qp = new PointF(NextNum(), NextNum());
                    var p3 = new PointF(NextNum(), NextNum());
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

            using var brush = new LinearGradientBrush(
                new PointF(0, 0),
                new PointF(sz, sz),
                WithAlpha(primary, opacity),
                WithAlpha(secondary, opacity)
            );
            using var pen = new Pen(WithAlpha(stroke, opacity), 1.4f);
            g.FillPath(brush, path);
            g.DrawPath(pen, path);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void DrawLabelPill(Graphics g, float sz, string label, Color accent, double opacity)
    {
        using var font = new Font("Segoe UI", 9.0f, FontStyle.Bold, GraphicsUnit.Point);
        var measured = g.MeasureString(label, font);
        var lx = sz * 0.68f;
        var ly = sz * 0.85f;
        var pw = measured.Width + 12.0f;
        var ph = measured.Height + 4.0f;

        using var bg = new SolidBrush(Color.FromArgb((int)(opacity * 224), 15, 23, 42));
        using var border = new Pen(WithAlpha(accent, opacity * 0.85), 1.0f);
        using var textBrush = new SolidBrush(Color.FromArgb((int)(opacity * 255), 248, 250, 252));
        g.FillRectangle(bg, lx, ly, pw, ph);
        g.DrawRectangle(border, lx, ly, pw, ph);
        g.DrawString(label, font, textBrush, lx + 6.0f, ly + 2.0f);
    }
}
