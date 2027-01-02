using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace KoffPointerWinCore;

[JsonConverter(typeof(JsonStringEnumConverter<MotionPreset>))]
public enum MotionPreset
{
    [JsonPropertyName("human")] Human,
    [JsonPropertyName("precise")] Precise,
    [JsonPropertyName("swift")] Swift,
    [JsonPropertyName("instant")] Instant,
}

public sealed class CursorShapeJsonConverter : JsonConverter<CursorShape>
{
    public override CursorShape Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        var raw = reader.GetString()?.Trim().ToLowerInvariant();
        return raw switch
        {
            "arrow" => CursorShape.Arrow,
            "glass" => CursorShape.Glass,
            "ring" => CursorShape.Ring,
            "dot" => CursorShape.Dot,
            "custom-svg" => CursorShape.CustomSvg,
            _ => throw new JsonException($"Unknown CursorShape: '{raw}'"),
        };
    }

    public override void Write(Utf8JsonWriter writer, CursorShape value, JsonSerializerOptions options)
    {
        var str = value switch
        {
            CursorShape.Arrow => "arrow",
            CursorShape.Glass => "glass",
            CursorShape.Ring => "ring",
            CursorShape.Dot => "dot",
            CursorShape.CustomSvg => "custom-svg",
            _ => "arrow",
        };
        writer.WriteStringValue(str);
    }
}

[JsonConverter(typeof(CursorShapeJsonConverter))]
public enum CursorShape
{
    Arrow,
    Glass,
    Ring,
    Dot,
    CustomSvg,
}

public sealed class MotionPresetJsonConverter : JsonConverter<MotionPreset>
{
    public override MotionPreset Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        var raw = reader.GetString()?.Trim().ToLowerInvariant();
        return raw switch
        {
            "human" => MotionPreset.Human,
            "precise" => MotionPreset.Precise,
            "swift" => MotionPreset.Swift,
            "instant" => MotionPreset.Instant,
            _ => throw new JsonException($"Unknown MotionPreset: '{raw}'"),
        };
    }

    public override void Write(Utf8JsonWriter writer, MotionPreset value, JsonSerializerOptions options)
    {
        var str = value switch
        {
            MotionPreset.Human => "human",
            MotionPreset.Precise => "precise",
            MotionPreset.Swift => "swift",
            MotionPreset.Instant => "instant",
            _ => "human",
        };
        writer.WriteStringValue(str);
    }
}

public sealed class CursorSkin
{
    public CursorShape Shape { get; set; } = CursorShape.Arrow;
    public string PrimaryColor { get; set; } = "#7C3AED";
    public string SecondaryColor { get; set; } = "#A855F7";
    public string StrokeColor { get; set; } = "#FFFFFF";
    public string RippleColor { get; set; } = "#C4B5FD";
    public double Size { get; set; } = 26;
    public int TrailLength { get; set; } = 14;
    public double GlowIntensity { get; set; } = 0.42;
    public string Label { get; set; } = "koff-pointer";
    public bool ShowLabel { get; set; } = true;
    public string? SvgPath { get; set; }
    [JsonConverter(typeof(MotionPresetJsonConverter))]
    public MotionPreset Preset { get; set; } = MotionPreset.Human;

    public static CursorSkin Default() => new()
    {
        Shape = CursorShape.Arrow,
        PrimaryColor = "#7C3AED",
        SecondaryColor = "#A855F7",
        StrokeColor = "#FFFFFF",
        RippleColor = "#C4B5FD",
        Size = 26,
        TrailLength = 14,
        GlowIntensity = 0.42,
        Label = "koff-pointer",
        ShowLabel = true,
        Preset = MotionPreset.Human,
    };

    public static CursorSkin Secondary() => new()
    {
        Shape = CursorShape.Glass,
        PrimaryColor = "#10B981",
        SecondaryColor = "#06B6D4",
        StrokeColor = "#FFFFFF",
        RippleColor = "#6EE7B7",
        Size = 26,
        TrailLength = 14,
        GlowIntensity = 0.45,
        Label = "coder",
        ShowLabel = true,
        Preset = MotionPreset.Human,
    };

    public CursorSkin Clamped()
    {
        var label = Label ?? "koff-pointer";
        if (label.Length > 40) label = label[..40];
        return new CursorSkin
        {
            Shape = Shape,
            PrimaryColor = string.IsNullOrWhiteSpace(PrimaryColor) ? "#7C3AED" : PrimaryColor,
            SecondaryColor = string.IsNullOrWhiteSpace(SecondaryColor) ? "#A855F7" : SecondaryColor,
            StrokeColor = string.IsNullOrWhiteSpace(StrokeColor) ? "#FFFFFF" : StrokeColor,
            RippleColor = string.IsNullOrWhiteSpace(RippleColor) ? "#C4B5FD" : RippleColor,
            Size = Math.Max(16, Math.Min(48, double.IsFinite(Size) ? Size : 26)),
            TrailLength = Math.Max(0, Math.Min(24, TrailLength)),
            GlowIntensity = Math.Max(0, Math.Min(1, double.IsFinite(GlowIntensity) ? GlowIntensity : 0.42)),
            Label = label,
            ShowLabel = ShowLabel,
            SvgPath = SvgPath,
            Preset = Preset,
        };
    }
}

public sealed record BoundsDTO(double X, double Y, double Width, double Height);

public sealed record CursorSnapshotDTO(
    string SessionId,
    double X,
    double Y,
    bool Visible,
    bool Moving,
    bool Pinned,
    CursorSkin Skin
);

public sealed record AppWindowDTO(string WindowId, string Title, BoundsDTO Bounds);

public sealed class AfterSnapshotRequestDTO
{
    public string? Mode { get; set; }
    public string? Query { get; set; }
    public int? TopK { get; set; }
    public bool? InteractiveOnly { get; set; }
    public int? MaxDepth { get; set; }
    public int? MaxVisited { get; set; }
    public bool? OcrFallback { get; set; }
    public bool? ViewportOnly { get; set; }
}

public sealed record RunningAppDTO(string Name, string BundleId, int Pid, bool IsActive);

public sealed record AxElementDTO(
    string Ref,
    string Role,
    string Name,
    string Value,
    bool Enabled,
    BoundsDTO? Bounds
);

public sealed record WindowLockDTO(
    string AppKey,
    string SessionId,
    double AcquiredAt,
    double ExpiresAt,
    double TtlSec
);

public sealed class BatchActionDTO
{
    public string Action { get; set; } = "";
    public double? X { get; set; }
    public double? Y { get; set; }
    public string? Ref { get; set; }
    public string? Text { get; set; }
    public string? Key { get; set; }
    public List<string>? Modifiers { get; set; }
    public string? Label { get; set; }
    [JsonConverter(typeof(MotionPresetJsonConverter))]
    public MotionPreset? Preset { get; set; }
    public string? Mode { get; set; }
    public double? Ms { get; set; }
    public double? Dx { get; set; }
    public double? Dy { get; set; }
    public double? FromX { get; set; }
    public double? FromY { get; set; }
    public string? FromRef { get; set; }
    public double? ToX { get; set; }
    public double? ToY { get; set; }
    public string? ToRef { get; set; }
    public int? Steps { get; set; }
    public string? AppName { get; set; }
    public string? Query { get; set; }
    public string? Role { get; set; }
    public string? State { get; set; }
    public double? TimeoutMs { get; set; }
    public double? PollMs { get; set; }
    public int? MaxDepth { get; set; }
}

public sealed class RpcRequest
{
    public string? Id { get; set; }
    public string Cmd { get; set; } = "";
    public string? SessionId { get; set; }
    public double? X { get; set; }
    public double? Y { get; set; }
    public double? TargetWidth { get; set; }
    public string? Label { get; set; }
    public bool? Pinned { get; set; }
    public CursorSkin? Skin { get; set; }
    [JsonConverter(typeof(MotionPresetJsonConverter))]
    public MotionPreset? Preset { get; set; }
    public string? Ref { get; set; }
    public string? AppName { get; set; }
    public bool? Activate { get; set; }
    public string? Mode { get; set; }
    public int? MaxDepth { get; set; }
    public int? MaxVisited { get; set; }
    public bool? InteractiveOnly { get; set; }
    public bool? OcrFallback { get; set; }
    public string? OcrMode { get; set; }
    public BoundsDTO? OcrRegion { get; set; }
    public string? RootRef { get; set; }
    public string? AxWake { get; set; }
    public string? Text { get; set; }
    public string? Key { get; set; }
    public List<string>? Modifiers { get; set; }
    public bool? Multi { get; set; }
    public double? TtlSec { get; set; }
    public string? WindowId { get; set; }
    public double? WaitMs { get; set; }
    public double? Dx { get; set; }
    public double? Dy { get; set; }
    public double? FromX { get; set; }
    public double? FromY { get; set; }
    public string? FromRef { get; set; }
    public double? ToX { get; set; }
    public double? ToY { get; set; }
    public string? ToRef { get; set; }
    public int? Steps { get; set; }
    public string? Query { get; set; }
    public string? Role { get; set; }
    public string? State { get; set; }
    public double? TimeoutMs { get; set; }
    public double? PollMs { get; set; }
    public List<BatchActionDTO>? Actions { get; set; }
    public bool? StopOnError { get; set; }
    public bool? Paused { get; set; }
    public AfterSnapshotRequestDTO? AfterSnapshot { get; set; }
    public bool? PromptAccessibility { get; set; }
    public bool? PromptScreenRecording { get; set; }
}

public sealed class RpcResponse
{
    public string? Id { get; set; }
    public bool Ok { get; set; }
    public string? Error { get; set; }
    public Dictionary<string, object?>? Data { get; set; }

    public static RpcResponse Success(string? id, Dictionary<string, object?> payload) => new()
    {
        Id = id,
        Ok = true,
        Error = null,
        Data = payload,
    };

    public static RpcResponse Failure(string? id, string message) => new()
    {
        Id = id,
        Ok = false,
        Error = message,
        Data = null,
    };
}

public static class WireJson
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}
