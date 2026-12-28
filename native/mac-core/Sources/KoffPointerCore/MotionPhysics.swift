import Foundation
import CoreGraphics

struct TrajectorySample {
    let point: CGPoint
    let tSec: Double
}

struct MotionProfile {
    let baseMs: Double
    let fittsSlopeMs: Double
    let minMs: Double
    let maxMs: Double
    let curveRatio: Double
    let overshootPx: Double
    let tremorAmp: Double
}

enum MotionPhysics {
    static func profile(for preset: MotionPreset) -> MotionProfile {
        switch preset {
        case .human:
            return MotionProfile(
                baseMs: 115,
                fittsSlopeMs: 105,
                minMs: 170,
                maxMs: 680,
                curveRatio: 0.16,
                overshootPx: 3.5,
                tremorAmp: 0.38
            )
        case .precise:
            return MotionProfile(
                baseMs: 135,
                fittsSlopeMs: 120,
                minMs: 220,
                maxMs: 760,
                curveRatio: 0.08,
                overshootPx: 0.0,
                tremorAmp: 0.12
            )
        case .swift:
            return MotionProfile(
                baseMs: 65,
                fittsSlopeMs: 58,
                minMs: 95,
                maxMs: 320,
                curveRatio: 0.11,
                overshootPx: 1.0,
                tremorAmp: 0.08
            )
        case .instant:
            return MotionProfile(
                baseMs: 0,
                fittsSlopeMs: 0,
                minMs: 0,
                maxMs: 0,
                curveRatio: 0,
                overshootPx: 0,
                tremorAmp: 0
            )
        }
    }

    /// Smooth 5th-order Minimum-Jerk progression: s(0)=0, s(1)=1, s'(0)=s'(1)=s''(0)=s''(1)=0
    static func minimumJerk(_ t: Double) -> Double {
        let u = max(0.0, min(1.0, t))
        let u2 = u * u
        let u3 = u2 * u
        return u3 * (10.0 - 15.0 * u + 6.0 * u2)
    }

    static func cubicBezier(_ p0: CGPoint, _ p1: CGPoint, _ p2: CGPoint, _ p3: CGPoint, t: Double) -> CGPoint {
        let u = 1.0 - t
        let tt = t * t
        let uu = u * u
        let uuu = uu * u
        let ttt = tt * t
        let x = uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x
        let y = uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y
        return CGPoint(x: x, y: y)
    }

    static func generatePath(
        from start: CGPoint,
        to end: CGPoint,
        preset: MotionPreset,
        targetWidth: Double = 44.0,
        fps: Double = 120.0,
        initialVelocity: CGPoint = .zero,
        curveSignOverride: Double? = nil,
        phaseOverride: Double? = nil
    ) -> [TrajectorySample] {
        if preset == .instant {
            return [TrajectorySample(point: end, tSec: 0.0)]
        }

        let dx = Double(end.x - start.x)
        let dy = Double(end.y - start.y)
        let dist = hypot(dx, dy)
        if dist < 1.5 {
            return [TrajectorySample(point: end, tSec: 0.0)]
        }

        let p = profile(for: preset)
        let effectiveW = max(12.0, targetWidth)
        let rawMs = p.baseMs + p.fittsSlopeMs * log2(1.0 + dist / effectiveW)
        let durationSec = max(p.minMs, min(p.maxMs, rawMs)) / 1000.0
        let steps = max(8, Int(ceil(durationSec * fps)))

        let ux = dx / dist
        let uy = dy / dist
        // Perpendicular vector for natural lateral wrist arc
        let nx = -uy
        let ny = ux
        let sign: Double = curveSignOverride ?? (Bool.random() ? 1.0 : -1.0)
        let arcOffset = min(110.0, dist * p.curveRatio) * sign

        // Asymmetric cubic control points simulate human wrist sweep
        var c1 = CGPoint(
            x: start.x + CGFloat(dx * 0.27 + nx * arcOffset * 0.85),
            y: start.y + CGFloat(dy * 0.27 + ny * arcOffset * 0.85)
        )
        let speed = hypot(Double(initialVelocity.x), Double(initialVelocity.y))
        if speed > 15.0 {
            let momentum = min(110.0, speed * durationSec * 0.24)
            let vux = Double(initialVelocity.x) / speed
            let vuy = Double(initialVelocity.y) / speed
            let momentumPt = CGPoint(
                x: start.x + CGFloat(vux * momentum),
                y: start.y + CGFloat(vuy * momentum)
            )
            c1 = CGPoint(
                x: c1.x * 0.45 + momentumPt.x * 0.55,
                y: c1.y * 0.45 + momentumPt.y * 0.55
            )
        }
        let c2 = CGPoint(
            x: start.x + CGFloat(dx * 0.72 + nx * arcOffset * 0.42),
            y: start.y + CGFloat(dy * 0.72 + ny * arcOffset * 0.42)
        )

        let overshootScale = (dist > 70.0 && p.overshootPx > 0.0) ? min(p.overshootPx, dist * 0.025) : 0.0
        let phase = phaseOverride ?? Double.random(in: 0...(Double.pi * 2.0))

        var samples: [TrajectorySample] = []
        samples.reserveCapacity(steps + 1)

        for i in 0...steps {
            let linear = Double(i) / Double(steps)
            if i == steps {
                samples.append(TrajectorySample(point: end, tSec: durationSec))
                continue
            }

            let eased = minimumJerk(linear)
            var pt = cubicBezier(start, c1, c2, end, t: eased)

            // C2-smooth overshoot & settle near the end of human sweep
            if overshootScale > 0.0 && linear > 0.50 {
                let tail = (linear - 0.50) / 0.50
                let s = sin(tail * Double.pi)
                let bump = (s * s) * (1.0 - tail * 0.35) * overshootScale
                pt.x += CGFloat(ux * bump)
                pt.y += CGFloat(uy * bump)
            }

            // Gentle single-cycle wrist breath fading cleanly to 0 at both endpoints
            if p.tremorAmp > 0.0 {
                let s = sin(linear * Double.pi)
                let envelope = (s * s) * (1.0 - linear * 0.55)
                let wave = sin(linear * Double.pi * 2.0 + phase) * p.tremorAmp * envelope
                pt.x += CGFloat(nx * wave)
                pt.y += CGFloat(ny * wave)
            }

            samples.append(TrajectorySample(point: pt, tSec: linear * durationSec))
        }

        return samples
    }

    /// O(1) amortized sub-frame linear interpolation along a monotonically timed trajectory.
    static func samplePath(
        _ path: [TrajectorySample],
        at elapsedSec: Double,
        hintIndex: inout Int
    ) -> (point: CGPoint, velocity: CGPoint, finished: Bool) {
        guard !path.isEmpty else {
            hintIndex = 0
            return (.zero, .zero, true)
        }
        if path.count == 1 {
            hintIndex = 0
            return (path[0].point, .zero, true)
        }
        if elapsedSec >= path[path.count - 1].tSec {
            hintIndex = path.count - 1
            return (path[path.count - 1].point, .zero, true)
        }
        if elapsedSec <= path[0].tSec {
            hintIndex = 0
            return (path[0].point, .zero, false)
        }

        var idx = max(1, min(path.count - 1, hintIndex))
        if path[idx - 1].tSec > elapsedSec {
            idx = 1
        }
        while idx < path.count - 1 && path[idx].tSec < elapsedSec {
            idx += 1
        }
        hintIndex = idx

        let prev = path[idx - 1]
        let curr = path[idx]
        let dt = max(1e-6, curr.tSec - prev.tSec)
        let alpha = max(0.0, min(1.0, (elapsedSec - prev.tSec) / dt))
        let pt = CGPoint(
            x: prev.point.x + (curr.point.x - prev.point.x) * CGFloat(alpha),
            y: prev.point.y + (curr.point.y - prev.point.y) * CGFloat(alpha)
        )
        let vel = CGPoint(
            x: (curr.point.x - prev.point.x) / CGFloat(dt),
            y: (curr.point.y - prev.point.y) / CGFloat(dt)
        )
        return (pt, vel, false)
    }
}
