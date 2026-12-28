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
        MotionPreset.Human => new PresetParams(120, 140, 160, 760, 0.16, 3.5, 1.15),
        MotionPreset.Precise => new PresetParams(160, 170, 220, 920, 0.08, 0.0, 0.35),
        MotionPreset.Swift => new PresetParams(70, 80, 90, 380, 0.10, 1.0, 0.25),
        MotionPreset.Instant => new PresetParams(0, 0, 0, 0, 0, 0, 0),
        _ => new PresetParams(120, 140, 160, 760, 0.16, 3.5, 1.15),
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

        var c1 = new PointD(start.X + dx * 0.28 + nx * bend, start.Y + dy * 0.28 + ny * bend);
        var c2 = new PointD(start.X + dx * 0.72 + nx * bend * 0.48, start.Y + dy * 0.72 + ny * bend * 0.48);

        var overshootTarget = new PointD(end.X + ux * p.OvershootPx, end.Y + uy * p.OvershootPx);
        var steps = Math.Max(8, (int)Math.Ceiling((durationMs / 1000.0) * fps));
        var durationSec = durationMs / 1000.0;
        var samples = new List<TrajectorySample>(steps + 1);

        for (var i = 0; i <= steps; i++)
        {
            var tau = (double)i / steps;
            var s = MinimumJerk(tau);
            var pt = CubicBezier(start, c1, c2, overshootTarget, s);

            if (p.OvershootPx > 0.0 && tau > 0.78)
            {
                var settle = MinimumJerk((tau - 0.78) / 0.22);
                pt = new PointD(
                    pt.X + (end.X - overshootTarget.X) * settle,
                    pt.Y + (end.Y - overshootTarget.Y) * settle
                );
            }

            if (p.TremorAmp > 0.0 && i > 0 && i < steps)
            {
                var envelope = Math.Sin(Math.PI * tau) * (1.0 - tau * 0.45);
                var tremor = p.TremorAmp * envelope * Math.Sin(phase + tau * 17.0);
                pt = new PointD(pt.X + nx * tremor, pt.Y + ny * tremor);
            }

            samples.Add(new TrajectorySample(pt, tau * durationSec));
        }

        samples[^1] = new TrajectorySample(end, durationSec);
        return samples;
    }
}
