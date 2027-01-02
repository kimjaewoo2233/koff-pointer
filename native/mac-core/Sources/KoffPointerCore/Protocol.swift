import Foundation
import CoreGraphics

public enum MotionPreset: String, Codable {
    case human
    case precise
    case swift
    case instant
}

public enum CursorShape: String, Codable {
    case arrow
    case glass
    case ring
    case dot
    case customSvg = "custom-svg"
}

public struct CursorSkin: Codable {
    var shape: CursorShape
    var primaryColor: String
    var secondaryColor: String
    var strokeColor: String
    var rippleColor: String
    var size: Double
    var trailLength: Int
    var glowIntensity: Double
    var label: String
    var showLabel: Bool
    var svgPath: String?
    var preset: MotionPreset

    static let `default` = CursorSkin(
        shape: .arrow,
        primaryColor: "#7C3AED",
        secondaryColor: "#A855F7",
        strokeColor: "#FFFFFF",
        rippleColor: "#C4B5FD",
        size: 26,
        trailLength: 14,
        glowIntensity: 0.42,
        label: "koff-pointer",
        showLabel: true,
        svgPath: nil,
        preset: .human
    )

    static let secondary = CursorSkin(
        shape: .glass,
        primaryColor: "#10B981",
        secondaryColor: "#06B6D4",
        strokeColor: "#FFFFFF",
        rippleColor: "#6EE7B7",
        size: 26,
        trailLength: 14,
        glowIntensity: 0.45,
        label: "coder",
        showLabel: true,
        svgPath: nil,
        preset: .human
    )

    func clamped() -> CursorSkin {
        var copy = self
        copy.size = max(16, min(48, size))
        copy.trailLength = max(0, min(24, trailLength))
        copy.glowIntensity = max(0, min(1, glowIntensity))
        if copy.label.count > 40 {
            copy.label = String(copy.label.prefix(40))
        }
        return copy
    }
}

public struct AnyCodable: Codable {
    let value: Any

    init(_ value: Any) {
        self.value = value
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            value = NSNull()
        } else if let b = try? container.decode(Bool.self) {
            value = b
        } else if let i = try? container.decode(Int.self) {
            value = i
        } else if let d = try? container.decode(Double.self) {
            value = d
        } else if let s = try? container.decode(String.self) {
            value = s
        } else if let a = try? container.decode([AnyCodable].self) {
            value = a.map { $0.value }
        } else if let dict = try? container.decode([String: AnyCodable].self) {
            value = dict.mapValues { $0.value }
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON type")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch value {
        case is NSNull:
            try container.encodeNil()
        case let num as NSNumber:
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                try container.encode(num.boolValue)
            } else if CFNumberIsFloatType(num) {
                try container.encode(num.doubleValue)
            } else {
                try container.encode(num.int64Value)
            }
        case let b as Bool:
            try container.encode(b)
        case let i as Int:
            try container.encode(i)
        case let d as Double:
            try container.encode(d)
        case let f as Float:
            try container.encode(Double(f))
        case let s as String:
            try container.encode(s)
        case let a as [Any]:
            try container.encode(a.map { AnyCodable($0) })
        case let dict as [String: Any]:
            try container.encode(dict.mapValues { AnyCodable($0) })
        default:
            try container.encode(String(describing: value))
        }
    }
}

struct PointDTO: Codable {
    let x: Double
    let y: Double
}

public struct BoundsDTO: Codable {
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public struct CursorSnapshotDTO: Codable {
    public let sessionId: String
    public let x: Double
    public let y: Double
    public let visible: Bool
    public let moving: Bool
    public let pinned: Bool
    public let skin: CursorSkin
}

public struct AppWindowDTO: Codable {
    public let windowId: String
    public let title: String
    public let bounds: BoundsDTO

    public init(windowId: String, title: String, bounds: BoundsDTO) {
        self.windowId = windowId
        self.title = title
        self.bounds = bounds
    }
}

public struct AfterSnapshotRequestDTO: Decodable {
    public let mode: String?
    public let query: String?
    public let topK: Int?
    public let interactiveOnly: Bool?
    public let maxDepth: Int?
    public let maxVisited: Int?
    public let ocrFallback: Bool?
    public let viewportOnly: Bool?
}

public struct RunningAppDTO: Codable {
    public let name: String
    public let bundleId: String
    public let pid: Int32
    public let isActive: Bool
}

public struct AxElementDTO: Codable {
    public let ref: String
    public let role: String
    public let name: String
    public let value: String
    public let enabled: Bool
    public let bounds: BoundsDTO?

    public init(ref: String, role: String, name: String, value: String, enabled: Bool, bounds: BoundsDTO?) {
        self.ref = ref
        self.role = role
        self.name = name
        self.value = value
        self.enabled = enabled
        self.bounds = bounds
    }
}

public struct BatchActionDTO: Decodable {
    public let action: String
    public let x: Double?
    public let y: Double?
    public let ref: String?
    public let text: String?
    public let key: String?
    public let modifiers: [String]?
    public let label: String?
    public let preset: MotionPreset?
    public let mode: String?
    public let ms: Double?
    public let dx: Double?
    public let dy: Double?
    public let fromX: Double?
    public let fromY: Double?
    public let fromRef: String?
    public let toX: Double?
    public let toY: Double?
    public let toRef: String?
    public let steps: Int?
    public let appName: String?
    public let query: String?
    public let role: String?
    public let state: String?
    public let timeoutMs: Double?
    public let pollMs: Double?
    public let maxDepth: Int?
}

public struct RpcRequest: Decodable {
    public let id: String?
    public let cmd: String
    public let sessionId: String?
    public let x: Double?
    public let y: Double?
    public let targetWidth: Double?
    public let label: String?
    public let pinned: Bool?
    public let skin: CursorSkin?
    public let preset: MotionPreset?
    public let ref: String?
    public let appName: String?
    public let activate: Bool?
    public let mode: String?
    public let maxDepth: Int?
    public let maxVisited: Int?
    public let interactiveOnly: Bool?
    public let ocrFallback: Bool?
    public let ocrMode: String?
    public let ocrRegion: BoundsDTO?
    public let rootRef: String?
    public let axWake: String?
    public let text: String?
    public let key: String?
    public let modifiers: [String]?
    public let multi: Bool?
    public let ttlSec: Double?
    public let windowId: String?
    public let waitMs: Double?
    public let dx: Double?
    public let dy: Double?
    public let fromX: Double?
    public let fromY: Double?
    public let fromRef: String?
    public let toX: Double?
    public let toY: Double?
    public let toRef: String?
    public let steps: Int?
    public let query: String?
    public let role: String?
    public let state: String?
    public let timeoutMs: Double?
    public let pollMs: Double?
    public let actions: [BatchActionDTO]?
    public let stopOnError: Bool?
    public let paused: Bool?
    public let afterSnapshot: AfterSnapshotRequestDTO?
    public let promptAccessibility: Bool?
    public let promptScreenRecording: Bool?
}

public struct RpcResponse: Encodable {
    public let id: String?
    public let ok: Bool
    public let error: String?
    public let data: [String: AnyCodable]?

    public static func success(id: String?, _ payload: [String: Any]) -> RpcResponse {
        RpcResponse(id: id, ok: true, error: nil, data: payload.mapValues { AnyCodable($0) })
    }

    public static func failure(id: String?, _ message: String) -> RpcResponse {
        RpcResponse(id: id, ok: false, error: message, data: nil)
    }
}

func jsonDict<T: Encodable>(_ value: T) -> Any {
    guard let data = try? JSONEncoder().encode(value),
          let obj = try? JSONSerialization.jsonObject(with: data) else {
        return NSNull()
    }
    return obj
}
