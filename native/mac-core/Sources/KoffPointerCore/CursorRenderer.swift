import AppKit
import CoreGraphics
import Foundation

func colorFromHex(_ hex: String, alpha: CGFloat = 1.0) -> NSColor {
    var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.hasPrefix("#") { s.removeFirst() }
    var value: UInt64 = 0
    guard Scanner(string: s).scanHexInt64(&value) else {
        return NSColor(calibratedRed: 0.49, green: 0.23, blue: 0.93, alpha: alpha)
    }
    if s.count == 6 {
        let r = CGFloat((value >> 16) & 0xFF) / 255.0
        let g = CGFloat((value >> 8) & 0xFF) / 255.0
        let b = CGFloat(value & 0xFF) / 255.0
        return NSColor(calibratedRed: r, green: g, blue: b, alpha: alpha)
    }
    if s.count == 8 {
        let r = CGFloat((value >> 24) & 0xFF) / 255.0
        let g = CGFloat((value >> 16) & 0xFF) / 255.0
        let b = CGFloat((value >> 8) & 0xFF) / 255.0
        let a = (CGFloat(value & 0xFF) / 255.0) * alpha
        return NSColor(calibratedRed: r, green: g, blue: b, alpha: a)
    }
    return NSColor(calibratedRed: 0.49, green: 0.23, blue: 0.93, alpha: alpha)
}

/// Minimal SVG path parser supporting M/L/C/Q/Z in a 28x28 normalized box.
func parseSvgPath(_ raw: String) -> CGPath? {
    let pattern = #"[MLCQZmlcqz]|[-+]?\d*\.?\d+"#
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
    let ns = raw as NSString
    let matches = regex.matches(in: raw, range: NSRange(location: 0, length: ns.length))
    let tokens = matches.map { ns.substring(with: $0.range) }
    if tokens.isEmpty { return nil }

    let path = CGMutablePath()
    var i = 0
    var cmd: String = ""
    var cur = CGPoint.zero

    func nextNum() -> CGFloat? {
        guard i < tokens.count, let v = Double(tokens[i]) else { return nil }
        i += 1
        return CGFloat(v)
    }

    while i < tokens.count {
        let tok = tokens[i]
        if tok.count == 1, "MLCQZmlcqz".contains(tok) {
            cmd = tok
            i += 1
        }
        switch cmd {
        case "M", "m":
            guard let x = nextNum(), let y = nextNum() else { break }
            let pt = cmd == "m" ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
            path.move(to: pt)
            cur = pt
            cmd = cmd == "m" ? "l" : "L"
        case "L", "l":
            guard let x = nextNum(), let y = nextNum() else { break }
            let pt = cmd == "l" ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
            path.addLine(to: pt)
            cur = pt
        case "C", "c":
            guard let x1 = nextNum(), let y1 = nextNum(),
                  let x2 = nextNum(), let y2 = nextNum(),
                  let x = nextNum(), let y = nextNum() else { break }
            let rel = cmd == "c"
            let c1 = rel ? CGPoint(x: cur.x + x1, y: cur.y + y1) : CGPoint(x: x1, y: y1)
            let c2 = rel ? CGPoint(x: cur.x + x2, y: cur.y + y2) : CGPoint(x: x2, y: y2)
            let pt = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
            path.addCurve(to: pt, control1: c1, control2: c2)
            cur = pt
        case "Q", "q":
            guard let cx = nextNum(), let cy = nextNum(),
                  let x = nextNum(), let y = nextNum() else { break }
            let rel = cmd == "q"
            let c = rel ? CGPoint(x: cur.x + cx, y: cur.y + cy) : CGPoint(x: cx, y: cy)
            let pt = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
            path.addQuadCurve(to: pt, control: c)
            cur = pt
        case "Z", "z":
            path.closeSubpath()
        default:
            i += 1
        }
    }

    return path.isEmpty ? nil : path
}

/// Bounded thread-safe cache avoiding regex SVG parsing inside the 120Hz render loop.
final class SvgPathCache {
    static let shared = SvgPathCache()

    private let lock = NSLock()
    private let maxEntries = 32
    private var cache: [String: CGPath] = [:]
    private var insertionOrder: [String] = []

    private init() {}

    func path(for rawSvg: String) -> CGPath? {
        lock.lock()
        if let hit = cache[rawSvg] {
            lock.unlock()
            return hit
        }
        lock.unlock()

        guard let parsed = parseSvgPath(rawSvg) else { return nil }

        lock.lock()
        if cache[rawSvg] == nil {
            if insertionOrder.count >= maxEntries, let oldest = insertionOrder.first {
                insertionOrder.removeFirst()
                cache.removeValue(forKey: oldest)
            }
            cache[rawSvg] = parsed
            insertionOrder.append(rawSvg)
        }
        lock.unlock()
        return parsed
    }
}

struct ClickRipple {
    let origin: CGPoint
    let startedAt: Double
    let duration: Double = 0.42
}

struct CursorPalette {
    let primary: NSColor
    let secondary: NSColor
    let stroke: NSColor
    let ripple: NSColor
}

struct CursorRenderModel {
    let position: CGPoint
    let opacity: CGFloat
    let scale: CGFloat
    let skin: CursorSkin
    let trail: [CGPoint]
    let ripples: [ClickRipple]
    let activeLabel: String
}

/// Shared arrow geometry reused by arrow and glass renderers.
private func makeArrowPath() -> CGMutablePath {
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 1, y: 1))
    path.addLine(to: CGPoint(x: 1, y: 22))
    path.addLine(to: CGPoint(x: 6.6, y: 17))
    path.addLine(to: CGPoint(x: 10.8, y: 25))
    path.addLine(to: CGPoint(x: 14.2, y: 23.2))
    path.addLine(to: CGPoint(x: 10.0, y: 15.2))
    path.addLine(to: CGPoint(x: 17.4, y: 14.8))
    path.closeSubpath()
    return path
}

/// Strategy protocol for extensible cursor shape rendering.
protocol CursorShapeRenderer {
    func render(in ctx: CGContext, palette: CursorPalette, skin: CursorSkin)
}

struct ArrowShapeRenderer: CursorShapeRenderer {
    func render(in ctx: CGContext, palette: CursorPalette, skin: CursorSkin) {
        let path = makeArrowPath()
        ctx.saveGState()
        ctx.addPath(path)
        ctx.clip()
        if let grad = CGGradient(
            colorsSpace: CGColorSpaceCreateDeviceRGB(),
            colors: [palette.primary.cgColor, palette.secondary.cgColor] as CFArray,
            locations: [0.0, 1.0]
        ) {
            ctx.drawLinearGradient(grad, start: .zero, end: CGPoint(x: 17, y: 25), options: [])
        }
        ctx.restoreGState()

        ctx.addPath(path)
        ctx.setStrokeColor(palette.stroke.cgColor)
        ctx.setLineWidth(1.8)
        ctx.setLineJoin(.round)
        ctx.strokePath()
    }
}

struct GlassArrowShapeRenderer: CursorShapeRenderer {
    func render(in ctx: CGContext, palette: CursorPalette, skin: CursorSkin) {
        let path = makeArrowPath()
        ctx.saveGState()
        ctx.addPath(path)
        ctx.clip()
        if let grad = CGGradient(
            colorsSpace: CGColorSpaceCreateDeviceRGB(),
            colors: [
                NSColor.white.withAlphaComponent(0.72).cgColor,
                palette.primary.withAlphaComponent(0.45).cgColor,
                palette.secondary.withAlphaComponent(0.68).cgColor
            ] as CFArray,
            locations: [0.0, 0.45, 1.0]
        ) {
            ctx.drawLinearGradient(grad, start: .zero, end: CGPoint(x: 18, y: 24), options: [])
        }
        ctx.setFillColor(NSColor.white.withAlphaComponent(0.45).cgColor)
        ctx.fill(CGRect(x: 1, y: 1, width: 6, height: 14))
        ctx.restoreGState()

        ctx.addPath(path)
        ctx.setStrokeColor(palette.stroke.withAlphaComponent(0.95).cgColor)
        ctx.setLineWidth(2.0)
        ctx.setLineJoin(.round)
        ctx.strokePath()
    }
}

struct RingShapeRenderer: CursorShapeRenderer {
    func render(in ctx: CGContext, palette: CursorPalette, skin: CursorSkin) {
        let outer = CGRect(x: -11, y: -11, width: 22, height: 22)
        ctx.setFillColor(palette.primary.withAlphaComponent(0.18).cgColor)
        ctx.fillEllipse(in: outer)
        ctx.setStrokeColor(palette.stroke.withAlphaComponent(0.92).cgColor)
        ctx.setLineWidth(3.4)
        ctx.strokeEllipse(in: outer)
        ctx.setStrokeColor(palette.primary.cgColor)
        ctx.setLineWidth(2.0)
        ctx.strokeEllipse(in: outer)

        let inner = CGRect(x: -3.2, y: -3.2, width: 6.4, height: 6.4)
        ctx.setFillColor(palette.secondary.cgColor)
        ctx.fillEllipse(in: inner)
    }
}

struct DotShapeRenderer: CursorShapeRenderer {
    func render(in ctx: CGContext, palette: CursorPalette, skin: CursorSkin) {
        let r: CGFloat = 7.5
        let rect = CGRect(x: -r, y: -r, width: r * 2, height: r * 2)
        ctx.saveGState()
        ctx.addEllipse(in: rect)
        ctx.clip()
        if let grad = CGGradient(
            colorsSpace: CGColorSpaceCreateDeviceRGB(),
            colors: [palette.secondary.cgColor, palette.primary.cgColor] as CFArray,
            locations: [0.0, 1.0]
        ) {
            ctx.drawRadialGradient(
                grad,
                startCenter: CGPoint(x: -2, y: -2),
                startRadius: 0,
                endCenter: .zero,
                endRadius: r,
                options: []
            )
        }
        ctx.restoreGState()
        ctx.setStrokeColor(palette.stroke.cgColor)
        ctx.setLineWidth(2.0)
        ctx.strokeEllipse(in: rect)
    }
}

struct CustomSvgShapeRenderer: CursorShapeRenderer {
    static let defaultSparkSvg =
        "M 14 1 C 15.2 8.2 19.8 12.8 27 14 C 19.8 15.2 15.2 19.8 14 27 C 12.8 19.8 8.2 15.2 1 14 C 8.2 12.8 12.8 8.2 14 1 Z"

    private let fallback = ArrowShapeRenderer()

    func render(in ctx: CGContext, palette: CursorPalette, skin: CursorSkin) {
        let svg = (skin.svgPath?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
            $0.isEmpty ? nil : $0
        } ?? Self.defaultSparkSvg
        guard let cgPath = SvgPathCache.shared.path(for: svg) else {
            fallback.render(in: ctx, palette: palette, skin: skin)
            return
        }
        ctx.saveGState()
        ctx.translateBy(x: -14, y: -14)
        ctx.saveGState()
        ctx.addPath(cgPath)
        ctx.clip()
        if let grad = CGGradient(
            colorsSpace: CGColorSpaceCreateDeviceRGB(),
            colors: [palette.primary.cgColor, palette.secondary.cgColor] as CFArray,
            locations: [0.0, 1.0]
        ) {
            ctx.drawLinearGradient(grad, start: .zero, end: CGPoint(x: 28, y: 28), options: [])
        }
        ctx.restoreGState()

        ctx.addPath(cgPath)
        ctx.setStrokeColor(palette.stroke.cgColor)
        ctx.setLineWidth(1.6)
        ctx.setLineJoin(.round)
        ctx.strokePath()
        ctx.restoreGState()
    }
}

enum ShapeRendererRegistry {
    private static let renderers: [CursorShape: CursorShapeRenderer] = [
        .arrow: ArrowShapeRenderer(),
        .glass: GlassArrowShapeRenderer(),
        .ring: RingShapeRenderer(),
        .dot: DotShapeRenderer(),
        .customSvg: CustomSvgShapeRenderer()
    ]

    private static let fallback: CursorShapeRenderer = ArrowShapeRenderer()

    static func renderer(for shape: CursorShape) -> CursorShapeRenderer {
        renderers[shape] ?? fallback
    }
}

struct CursorSprite {
    let image: CGImage
    let sizePt: CGSize
    let hotspotPt: CGPoint
    let backingScale: CGFloat
}

struct CursorSpriteCacheKey: Hashable {
    let shape: CursorShape
    let primaryColor: String
    let secondaryColor: String
    let strokeColor: String
    let sizeBits: Int
    let glowBits: Int
    let showLabel: Bool
    let label: String
    let svgPath: String
    let scaleBucket: Int

    init(skin: CursorSkin, activeLabel: String, backingScale: CGFloat) {
        self.shape = skin.shape
        self.primaryColor = skin.primaryColor
        self.secondaryColor = skin.secondaryColor
        self.strokeColor = skin.strokeColor
        self.sizeBits = Int((skin.size * 10.0).rounded())
        self.glowBits = Int((skin.glowIntensity * 100.0).rounded())
        self.showLabel = skin.showLabel
        self.label = skin.showLabel ? activeLabel : ""
        self.svgPath = skin.svgPath ?? ""
        self.scaleBucket = Int((max(1.0, min(4.0, backingScale)) * 100.0).rounded())
    }
}

/// Bounded LRU cache of pre-rasterized Retina cursor sprites (avoids per-frame CoreGraphics + CoreText work).
final class CursorSpriteCache {
    static let shared = CursorSpriteCache()

    private let lock = NSLock()
    private let maxEntries = 64
    private var entries: [CursorSpriteCacheKey: CursorSprite] = [:]
    private var order: [CursorSpriteCacheKey] = []

    private init() {}

    func get(_ key: CursorSpriteCacheKey) -> CursorSprite? {
        lock.lock()
        defer { lock.unlock() }
        guard let hit = entries[key] else { return nil }
        if let idx = order.firstIndex(of: key) {
            order.remove(at: idx)
            order.append(key)
        }
        return hit
    }

    func set(_ key: CursorSpriteCacheKey, sprite: CursorSprite) {
        lock.lock()
        defer { lock.unlock() }
        if entries[key] != nil {
            if let idx = order.firstIndex(of: key) {
                order.remove(at: idx)
            }
        } else if order.count >= maxEntries, let oldest = order.first {
            order.removeFirst()
            entries.removeValue(forKey: oldest)
        }
        entries[key] = sprite
        order.append(key)
    }

    func count() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return entries.count
    }
}

enum CursorRenderer {
    static func spriteCacheCountForTesting() -> Int {
        CursorSpriteCache.shared.count()
    }

    private static func measureLabelPillSize(text: String) -> CGSize {
        let font = NSFont.systemFont(ofSize: 11.5, weight: .semibold)
        let attrs: [NSAttributedString.Key: Any] = [.font: font]
        let textSize = (text as NSString).size(withAttributes: attrs)
        let padX: CGFloat = 9.0
        let padY: CGFloat = 4.0
        let dotSize: CGFloat = 6.0
        let gap: CGFloat = 6.0
        let pillW = padX * 2 + dotSize + gap + ceil(textSize.width)
        let pillH = max(22.0, ceil(textSize.height) + padY * 2)
        return CGSize(width: pillW, height: pillH)
    }

    /// Rasterizes a cursor (glow + shadow + vector shape + optional label pill) into a cached Retina CGImage.
    /// The returned image uses top-left flipped drawing coordinates matching a layer with `isGeometryFlipped = true`.
    static func renderCursorSprite(
        skin: CursorSkin,
        activeLabel: String,
        backingScale: CGFloat
    ) -> CursorSprite? {
        let scale = max(1.0, min(4.0, backingScale))
        let key = CursorSpriteCacheKey(skin: skin, activeLabel: activeLabel, backingScale: scale)
        if let cached = CursorSpriteCache.shared.get(key) {
            return cached
        }

        let scaleFactor = CGFloat(skin.size / 26.0)
        let pad = ceil(max(36.0, 32.0 * scaleFactor))
        var rightExtent = max(pad, ceil(28.0 * scaleFactor + 18.0))
        var bottomExtent = max(pad, ceil(30.0 * scaleFactor + 18.0))

        let showPill = skin.showLabel && !activeLabel.isEmpty
        let pillOffset = CGPoint(x: 18.0 * scaleFactor, y: 18.0 * scaleFactor)
        if showPill {
            let pillSize = measureLabelPillSize(text: activeLabel)
            rightExtent = max(rightExtent, ceil(pillOffset.x + pillSize.width + 18.0))
            bottomExtent = max(bottomExtent, ceil(pillOffset.y + pillSize.height + 18.0))
        }

        let sizePt = CGSize(width: pad + rightExtent, height: pad + bottomExtent)
        let pxW = max(1, Int(ceil(sizePt.width * scale)))
        let pxH = max(1, Int(ceil(sizePt.height * scale)))
        let bytesPerRow = pxW * 4
        let colorSpace = CGColorSpaceCreateDeviceRGB()

        guard let ctx = CGContext(
            data: nil,
            width: pxW,
            height: pxH,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        ctx.clear(CGRect(x: 0, y: 0, width: pxW, height: pxH))
        ctx.translateBy(x: 0, y: CGFloat(pxH))
        ctx.scaleBy(x: scale, y: -scale)

        let palette = CursorPalette(
            primary: colorFromHex(skin.primaryColor),
            secondary: colorFromHex(skin.secondaryColor),
            stroke: colorFromHex(skin.strokeColor),
            ripple: colorFromHex(skin.rippleColor)
        )
        let hotspot = CGPoint(x: pad, y: pad)
        let spriteModel = CursorRenderModel(
            position: hotspot,
            opacity: 1.0,
            scale: 1.0,
            skin: skin,
            trail: [],
            ripples: [],
            activeLabel: activeLabel
        )

        drawGlow(in: ctx, model: spriteModel, palette: palette, scaleFactor: scaleFactor)

        ctx.saveGState()
        ctx.translateBy(x: hotspot.x, y: hotspot.y)
        ctx.scaleBy(x: scaleFactor, y: scaleFactor)
        ctx.setShadow(
            offset: CGSize(width: 0, height: 3),
            blur: 8,
            color: NSColor.black.withAlphaComponent(0.42).cgColor
        )
        ShapeRendererRegistry.renderer(for: skin.shape).render(
            in: ctx,
            palette: palette,
            skin: skin
        )
        ctx.restoreGState()

        if showPill {
            drawLabelPill(
                ctx: ctx,
                anchor: hotspot,
                offset: pillOffset,
                text: activeLabel,
                dotColor: palette.primary,
                opacity: 1.0
            )
        }

        guard let image = ctx.makeImage() else { return nil }
        let sprite = CursorSprite(
            image: image,
            sizePt: sizePt,
            hotspotPt: hotspot,
            backingScale: scale
        )
        CursorSpriteCache.shared.set(key, sprite: sprite)
        return sprite
    }

    static func draw(in ctx: CGContext, model: CursorRenderModel, now: Double) {
        if model.opacity <= 0.01 { return }

        let palette = CursorPalette(
            primary: colorFromHex(model.skin.primaryColor),
            secondary: colorFromHex(model.skin.secondaryColor),
            stroke: colorFromHex(model.skin.strokeColor),
            ripple: colorFromHex(model.skin.rippleColor)
        )
        let scaleFactor = CGFloat(model.skin.size / 26.0) * model.scale

        drawRipples(in: ctx, model: model, rippleColor: palette.ripple, now: now)
        drawTrail(in: ctx, model: model, color: palette.primary, scaleFactor: scaleFactor)
        drawGlow(in: ctx, model: model, palette: palette, scaleFactor: scaleFactor)

        ctx.saveGState()
        ctx.setAlpha(model.opacity)
        ctx.translateBy(x: model.position.x, y: model.position.y)
        ctx.scaleBy(x: scaleFactor, y: scaleFactor)
        ctx.setShadow(
            offset: CGSize(width: 0, height: 3),
            blur: 8,
            color: NSColor.black.withAlphaComponent(0.42).cgColor
        )
        ShapeRendererRegistry.renderer(for: model.skin.shape).render(
            in: ctx,
            palette: palette,
            skin: model.skin
        )
        ctx.restoreGState()

        if model.skin.showLabel && !model.activeLabel.isEmpty {
            drawLabelPill(
                ctx: ctx,
                anchor: model.position,
                offset: CGPoint(x: 18 * scaleFactor, y: 18 * scaleFactor),
                text: model.activeLabel,
                dotColor: palette.primary,
                opacity: model.opacity
            )
        }
    }

    private static func drawRipples(
        in ctx: CGContext,
        model: CursorRenderModel,
        rippleColor: NSColor,
        now: Double
    ) {
        for ripple in model.ripples {
            let progress = CGFloat(max(0.0, min(1.0, (now - ripple.startedAt) / ripple.duration)))
            if progress >= 1.0 { continue }
            let eased = 1.0 - pow(1.0 - progress, 3.0)
            let radius = (8.0 + eased * 28.0) * CGFloat(model.skin.size / 26.0)
            let alpha = (1.0 - progress) * 0.85 * model.opacity

            ctx.saveGState()
            let rect = CGRect(
                x: ripple.origin.x - radius,
                y: ripple.origin.y - radius,
                width: radius * 2,
                height: radius * 2
            )
            ctx.setFillColor(rippleColor.withAlphaComponent(alpha * 0.2).cgColor)
            ctx.fillEllipse(in: rect)
            ctx.setStrokeColor(rippleColor.withAlphaComponent(alpha).cgColor)
            ctx.setLineWidth(2.0)
            ctx.strokeEllipse(in: rect)
            ctx.restoreGState()
        }
    }

    private static func drawTrail(
        in ctx: CGContext,
        model: CursorRenderModel,
        color: NSColor,
        scaleFactor: CGFloat
    ) {
        guard model.skin.trailLength > 0 && model.trail.count >= 2 else { return }
        let count = model.trail.count
        for i in 1..<count {
            let frac = CGFloat(i) / CGFloat(count)
            let p0 = model.trail[i - 1]
            let p1 = model.trail[i]
            let dist = hypot(p1.x - p0.x, p1.y - p0.y)
            if dist < 0.8 || dist > 180 { continue }

            ctx.saveGState()
            ctx.setLineCap(.round)
            ctx.setLineWidth(max(1.2, frac * 6.0 * scaleFactor))
            ctx.setStrokeColor(color.withAlphaComponent(frac * 0.34 * model.opacity).cgColor)
            ctx.move(to: p0)
            ctx.addLine(to: p1)
            ctx.strokePath()
            ctx.restoreGState()
        }
    }

    private static func drawGlow(
        in ctx: CGContext,
        model: CursorRenderModel,
        palette: CursorPalette,
        scaleFactor: CGFloat
    ) {
        guard model.skin.glowIntensity > 0.02 else { return }
        let glowR = 26.0 * scaleFactor
        let glowAlpha = CGFloat(model.skin.glowIntensity) * 0.38 * model.opacity
        let colors = [
            palette.primary.withAlphaComponent(glowAlpha).cgColor,
            palette.secondary.withAlphaComponent(0.0).cgColor
        ] as CFArray
        guard let gradient = CGGradient(
            colorsSpace: CGColorSpaceCreateDeviceRGB(),
            colors: colors,
            locations: [0.0, 1.0]
        ) else { return }

        ctx.saveGState()
        let center = (model.skin.shape == .ring || model.skin.shape == .dot || model.skin.shape == .customSvg)
            ? model.position
            : CGPoint(x: model.position.x + 8 * scaleFactor, y: model.position.y + 10 * scaleFactor)
        ctx.drawRadialGradient(
            gradient,
            startCenter: center,
            startRadius: 0,
            endCenter: center,
            endRadius: glowR,
            options: [.drawsAfterEndLocation]
        )
        ctx.restoreGState()
    }

    private static func drawLabelPill(
        ctx: CGContext,
        anchor: CGPoint,
        offset: CGPoint,
        text: String,
        dotColor: NSColor,
        opacity: CGFloat
    ) {
        let font = NSFont.systemFont(ofSize: 11.5, weight: .semibold)
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor(calibratedRed: 0.96, green: 0.95, blue: 1.0, alpha: opacity)
        ]
        let nsStr = text as NSString
        let textSize = nsStr.size(withAttributes: attrs)
        let padX: CGFloat = 9.0
        let padY: CGFloat = 4.0
        let dotSize: CGFloat = 6.0
        let gap: CGFloat = 6.0
        let pillW = padX * 2 + dotSize + gap + ceil(textSize.width)
        let pillH = max(22.0, ceil(textSize.height) + padY * 2)

        let pillRect = CGRect(
            x: anchor.x + offset.x,
            y: anchor.y + offset.y,
            width: pillW,
            height: pillH
        )
        let pillPath = CGPath(roundedRect: pillRect, cornerWidth: pillH / 2, cornerHeight: pillH / 2, transform: nil)

        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: 3),
            blur: 10,
            color: NSColor.black.withAlphaComponent(0.35 * opacity).cgColor
        )
        ctx.addPath(pillPath)
        ctx.setFillColor(NSColor(calibratedRed: 0.08, green: 0.08, blue: 0.12, alpha: 0.88 * opacity).cgColor)
        ctx.fillPath()
        ctx.restoreGState()

        ctx.saveGState()
        ctx.addPath(pillPath)
        ctx.setStrokeColor(NSColor.white.withAlphaComponent(0.24 * opacity).cgColor)
        ctx.setLineWidth(1.0)
        ctx.strokePath()

        let dotRect = CGRect(
            x: pillRect.minX + padX,
            y: pillRect.midY - dotSize / 2,
            width: dotSize,
            height: dotSize
        )
        ctx.setFillColor(dotColor.withAlphaComponent(opacity).cgColor)
        ctx.fillEllipse(in: dotRect)

        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
        nsStr.draw(
            at: CGPoint(x: dotRect.maxX + gap, y: pillRect.midY - textSize.height / 2),
            withAttributes: attrs
        )
        NSGraphicsContext.restoreGraphicsState()
        ctx.restoreGState()
    }

    static func drawHighlight(in ctx: CGContext, rect: CGRect, colorHex: String, opacity: CGFloat) {
        guard rect.width > 1, rect.height > 1, opacity > 0.01 else { return }
        let color = colorFromHex(colorHex, alpha: 1.0)
        ctx.saveGState()
        ctx.setFillColor(color.withAlphaComponent(0.08 * opacity).cgColor)
        ctx.fill(rect)
        ctx.setStrokeColor(color.withAlphaComponent(0.92 * opacity).cgColor)
        ctx.setLineWidth(1.8)
        ctx.stroke(rect)
        ctx.restoreGState()
    }
}
