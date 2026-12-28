using System;
using System.Collections.Generic;

namespace KoffPointerWinCore;

public readonly record struct PointD(double X, double Y);

public readonly record struct TrajectorySample(PointD Point, double ElapsedSec);

public readonly record struct PresetParams(
    double BaseMs,
    double ScaleMs,
    double MinMs,
    double MaxMs,
    double CurveRatio,
    double OvershootPx,
    double TremorAmp
);

public static class MotionPhysics
{
    public static PresetParams ParamsFor(MotionPreset preset) => preset switch
    {
        MotionPreset.Human => new PresetParams(115, 105, 170, 680, 0.16, 3.5, 0.38),
        MotionPreset.Precise => new PresetParams(135, 120, 220, 760, 0.08, 0.0, 0.12),
        MotionPreset.Swift => new PresetParams(65, 58, 95, 320, 0.11, 1.0, 0.08),
        MotionPreset.Instant => new PresetParams(0, 0, 0, 0, 0, 0, 0),
        _ => new PresetParams(115, 105, 170, 680, 0.16, 3.5, 0.38),
    };

    public static double MinimumJerk(double t)
    {
        var c = Math.Max(0.0, Math.Min(1.0, t));
        return c * c * c * (10.0 + c * (-15.0 + 6.0 * c));
    }

    public static double ComputeDurationMs(double distancePx, double targetWidthPx, MotionPreset preset)
    {
        if (preset == MotionPreset.Instant || distancePx < 1.0) return 0.0;
        var p = ParamsFor(preset);
        var effectiveWidth = Math.Max(12.0, targetWidthPx);
        var id = Math.Log2(1.0 + distancePx / effectiveWidth);
        return Math.Max(p.MinMs, Math.Min(p.MaxMs, p.BaseMs + p.ScaleMs * id));
    }

    private static PointD CubicBezier(PointD p0, PointD p1, PointD p2, PointD p3, double t)
    {
        var u = 1.0 - t;
        var tt = t * t;
        var uu = u * u;
        var uuu = uu * u;
        var ttt = tt * t;
        return new PointD(
            uuu * p0.X + 3.0 * uu * t * p1.X + 3.0 * u * tt * p2.X + ttt * p3.X,
            uuu * p0.Y + 3.0 * uu * t * p1.Y + 3.0 * u * tt * p2.Y + ttt * p3.Y
        );
    }

    public static List<TrajectorySample> GeneratePath(
        PointD start,
        PointD end,
        MotionPreset preset,
        double targetWidthPx = 44.0,
        double fps = 120.0,
        double? curveSignOverride = null,
        double? phaseOverride = null
    )
    {
        var dx = end.X - start.X;
        var dy = end.Y - start.Y;
        var dist = Math.Sqrt(dx * dx + dy * dy);
        var durationMs = ComputeDurationMs(dist, targetWidthPx, preset);

        if (durationMs <= 1.0 || dist < 1.0)
        {
            return new List<TrajectorySample>
            {
                new(start, 0.0),
                new(end, 0.0),
            };
        }

        var p = ParamsFor(preset);
        var ux = dx / dist;
        var uy = dy / dist;
        var nx = -uy;
        var ny = ux;

        var sign = curveSignOverride ?? (Random.Shared.NextDouble() > 0.5 ? 1.0 : -1.0);
        var phase = phaseOverride ?? (Random.Shared.NextDouble() * Math.PI * 2.0);
        var bend = Math.Min(110.0, p.CurveRatio * dist) * sign;

        var c1 = new PointD(start.X + dx * 0.27 + nx * bend * 0.85, start.Y + dy * 0.27 + ny * bend * 0.85);
        var c2 = new PointD(start.X + dx * 0.72 + nx * bend * 0.42, start.Y + dy * 0.72 + ny * bend * 0.42);

        var overshootScale = (dist > 70.0 && p.OvershootPx > 0.0) ? Math.Min(p.OvershootPx, dist * 0.025) : 0.0;
        var steps = Math.Max(8, (int)Math.Ceiling((durationMs / 1000.0) * fps));
        var durationSec = durationMs / 1000.0;
        var samples = new List<TrajectorySample>(steps + 1);

        for (var i = 0; i <= steps; i++)
        {
            var tau = (double)i / steps;
            if (i == steps)
            {
                samples.Add(new TrajectorySample(end, durationSec));
                continue;
            }

            var s = MinimumJerk(tau);
            var pt = CubicBezier(start, c1, c2, end, s);

            if (overshootScale > 0.0 && tau > 0.50)
            {
                var tail = (tau - 0.50) / 0.50;
                var sv = Math.Sin(tail * Math.PI);
                var bump = (sv * sv) * (1.0 - tail * 0.35) * overshootScale;
                pt = new PointD(pt.X + ux * bump, pt.Y + uy * bump);
            }

            if (p.TremorAmp > 0.0 && i > 0)
            {
                var sv = Math.Sin(Math.PI * tau);
                var envelope = (sv * sv) * (1.0 - tau * 0.55);
                var tremor = p.TremorAmp * envelope * Math.Sin(tau * Math.PI * 2.0 + phase);
                pt = new PointD(pt.X + nx * tremor, pt.Y + ny * tremor);
            }

            samples.Add(new TrajectorySample(pt, tau * durationSec));
        }

        return samples;
    }

    public static (PointD Point, bool Finished) SamplePath(
        IReadOnlyList<TrajectorySample> path,
        double elapsedSec,
        ref int hintIndex
    )
    {
        if (path.Count == 0)
        {
            hintIndex = 0;
            return (new PointD(0, 0), true);
        }
        if (path.Count == 1)
        {
            hintIndex = 0;
            return (path[0].Point, true);
        }
        if (elapsedSec >= path[^1].ElapsedSec)
        {
            hintIndex = path.Count - 1;
            return (path[^1].Point, true);
        }
        if (elapsedSec <= path[0].ElapsedSec)
        {
            hintIndex = 0;
            return (path[0].Point, false);
        }

        var idx = Math.Max(1, Math.Min(path.Count - 1, hintIndex));
        if (path[idx - 1].ElapsedSec > elapsedSec)
        {
            idx = 1;
        }
        while (idx < path.Count - 1 && path[idx].ElapsedSec < elapsedSec)
        {
            idx++;
        }
        hintIndex = idx;

        var prev = path[idx - 1];
        var curr = path[idx];
        var dt = Math.Max(1e-6, curr.ElapsedSec - prev.ElapsedSec);
        var alpha = Math.Max(0.0, Math.Min(1.0, (elapsedSec - prev.ElapsedSec) / dt));
        var pt = new PointD(
            prev.Point.X + (curr.Point.X - prev.Point.X) * alpha,
            prev.Point.Y + (curr.Point.Y - prev.Point.Y) * alpha
        );
        return (pt, false);
    }
}
