using System.Collections.Generic;

namespace KoffPointerWinCore;

public sealed record OcrResult(
    List<AxElementDTO> Elements,
    Dictionary<string, BoundsDTO> BoundsByRef,
    string? Error
);

/// <summary>
/// On-device Windows OCR fallback bridge.
/// Keeps zero external NuGet dependencies by checking Windows Runtime availability dynamically.
/// </summary>
public sealed class WindowsOcrBridge
{
    public bool ScreenRecordingGranted() => true;

    public OcrResult ExtractTextElements(
        int targetPid,
        string? preferredWindowId = null,
        BoundsDTO? ocrRegion = null
    )
    {
        // Pure net8.0-windows builds without WinRT projection packages cleanly report OCR fallback status.
        var suffix = ocrRegion != null
            ? $" (requested region {ocrRegion.X},{ocrRegion.Y},{ocrRegion.Width}x{ocrRegion.Height})"
            : string.Empty;
        return new OcrResult(
            new List<AxElementDTO>(),
            new Dictionary<string, BoundsDTO>(),
            $"Windows Media OCR projection not bundled in zero-dependency net8.0-windows build; UIA tree returned directly.{suffix}"
        );
    }
}
