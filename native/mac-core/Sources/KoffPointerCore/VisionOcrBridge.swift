import CoreGraphics
import Foundation
import ScreenCaptureKit
import Vision

public struct OcrExtractionResult {
    public let elements: [AxElementDTO]
    public let boundsByRef: [String: BoundsDTO]
    public let error: String?

    public init(elements: [AxElementDTO], boundsByRef: [String: BoundsDTO], error: String?) {
        self.elements = elements
        self.boundsByRef = boundsByRef
        self.error = error
    }
}

private final class SendableBox<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: T?

    func set(_ value: T) {
        lock.lock()
        storage = value
        lock.unlock()
    }

    func get() -> T? {
        lock.lock()
        defer { lock.unlock() }
        return storage
    }
}

/// Pure, testable coordinate mapping from Vision bottom-left normalized box to global CG top-left bounds.
public enum VisionCoordinateMapper {
    public static func toGlobalCGBounds(normalizedBox box: CGRect, windowFrame frame: CGRect) -> BoundsDTO {
        let x = Double(frame.minX + box.minX * frame.width)
        let y = Double(frame.minY + (1.0 - box.maxY) * frame.height)
        let w = Double(box.width * frame.width)
        let h = Double(box.height * frame.height)
        return BoundsDTO(x: x, y: y, width: w, height: h)
    }

    /// Intersects a global-coordinate `region` with `windowFrame` and maps it into top-left
    /// image pixel coordinates suitable for `CGImage.cropping(to:)`.
    /// Returns the exact logical `croppedFrame` corresponding to the pixel-aligned crop so reverse
    /// coordinate mapping maintains <= 0.5px error across 1x/2x/3x Retina and multi-monitor origins.
    public static func computeCrop(
        region: BoundsDTO,
        windowFrame frame: CGRect,
        scale: CGFloat,
        imageWidth: Int,
        imageHeight: Int
    ) -> (croppedFrame: CGRect, pixelRect: CGRect)? {
        guard region.width > 0, region.height > 0,
              frame.width > 0, frame.height > 0,
              scale > 0, imageWidth > 0, imageHeight > 0 else {
            return nil
        }
        let regionRect = CGRect(x: region.x, y: region.y, width: region.width, height: region.height)
        let inter = frame.intersection(regionRect)
        guard !inter.isNull, !inter.isEmpty, inter.width >= 1.0, inter.height >= 1.0 else {
            return nil
        }

        let effScaleX = CGFloat(imageWidth) / frame.width
        let effScaleY = CGFloat(imageHeight) / frame.height
        let sx = effScaleX > 0 ? effScaleX : scale
        let sy = effScaleY > 0 ? effScaleY : scale

        let pxX = max(0, min(CGFloat(imageWidth), floor((inter.minX - frame.minX) * sx)))
        let pxY = max(0, min(CGFloat(imageHeight), floor((inter.minY - frame.minY) * sy)))
        let pxMaxX = max(pxX, min(CGFloat(imageWidth), ceil((inter.maxX - frame.minX) * sx)))
        let pxMaxY = max(pxY, min(CGFloat(imageHeight), ceil((inter.maxY - frame.minY) * sy)))
        let pxW = pxMaxX - pxX
        let pxH = pxMaxY - pxY

        guard pxW >= 2.0, pxH >= 2.0 else {
            return nil
        }

        let croppedFrame = CGRect(
            x: frame.minX + pxX / sx,
            y: frame.minY + pxY / sy,
            width: pxW / sx,
            height: pxH / sy
        )
        let pixelRect = CGRect(x: pxX, y: pxY, width: pxW, height: pxH)
        return (croppedFrame: croppedFrame, pixelRect: pixelRect)
    }
}

/// On-device ScreenCaptureKit (macOS 14+ captureImage) + Apple Vision OCR fallback (in-memory only).
public final class VisionOcrBridge {
    private let concurrencyGate = DispatchSemaphore(value: 2)
    private let timeoutSec: TimeInterval
    private let promptLock = NSLock()
    private var didPromptScreenCapture = false

    public init(timeoutSec: TimeInterval = 3.0) {
        self.timeoutSec = timeoutSec
    }

    public func screenRecordingGranted() -> Bool {
        CGPreflightScreenCaptureAccess()
    }

    private func shouldTriggerOnDemandScreenCapturePrompt() -> Bool {
        let env = ProcessInfo.processInfo.environment
        if env["KOFF_POINTER_NO_TCC_PROMPT"] == "1" || env["KOFF_POINTER_HEADLESS"] == "1" {
            return false
        }
        promptLock.lock()
        defer { promptLock.unlock() }
        if didPromptScreenCapture {
            return false
        }
        didPromptScreenCapture = true
        return true
    }

    public func extractTextElements(
        targetPid: pid_t,
        preferredWindowId: CGWindowID? = nil,
        ocrRegion: BoundsDTO? = nil,
        maxItems: Int = 80
    ) -> OcrExtractionResult {
        // Hard gate: never call SCShareableContent unless TCC permission is already granted
        guard screenRecordingGranted() else {
            if shouldTriggerOnDemandScreenCapturePrompt() {
                _ = CGRequestScreenCaptureAccess()
            }
            return OcrExtractionResult(
                elements: [],
                boundsByRef: [:],
                error: "screen-recording-permission-required (run: koff-pointer permissions --ocr)"
            )
        }
        guard concurrencyGate.wait(timeout: .now() + timeoutSec) == .success else {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "ocr-busy")
        }
        defer { concurrencyGate.signal() }

        let sem = DispatchSemaphore(value: 0)
        let box = SendableBox<OcrExtractionResult>()
        let capLimit = maxItems

        let task = Task.detached(priority: .userInitiated) {
            let outcome = Self.runCaptureAndRecognize(
                targetPid: targetPid,
                preferredWindowId: preferredWindowId,
                ocrRegion: ocrRegion,
                maxItems: capLimit
            )
            box.set(outcome)
            sem.signal()
        }

        if sem.wait(timeout: .now() + timeoutSec) == .timedOut {
            task.cancel()
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "ocr-timeout")
        }

        return box.get() ?? OcrExtractionResult(elements: [], boundsByRef: [:], error: "ocr-empty")
    }

    private static func runCaptureAndRecognize(
        targetPid: pid_t,
        preferredWindowId: CGWindowID?,
        ocrRegion: BoundsDTO?,
        maxItems: Int
    ) -> OcrExtractionResult {
        if Task.isCancelled {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "ocr-cancelled")
        }

        let contentSem = DispatchSemaphore(value: 0)
        let contentBox = SendableBox<Result<SCShareableContent, Error>>()
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
            if let error = error {
                contentBox.set(.failure(error))
            } else if let content = content {
                contentBox.set(.success(content))
            }
            contentSem.signal()
        }
        _ = contentSem.wait(timeout: .now() + 2.0)

        guard let contentRes = contentBox.get(), case .success(let content) = contentRes else {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "sc-shareable-content-failed")
        }
        if Task.isCancelled {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "ocr-cancelled")
        }

        let candidates = content.windows.filter { win in
            win.owningApplication?.processID == targetPid && win.isOnScreen && win.windowLayer == 0
        }

        let chosenWindow: SCWindow?
        if let pref = preferredWindowId, let exact = candidates.first(where: { $0.windowID == pref }) {
            chosenWindow = exact
        } else {
            chosenWindow = candidates.max { a, b in
                (a.frame.width * a.frame.height) < (b.frame.width * b.frame.height)
            }
        }

        guard let window = chosenWindow else {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "no-onscreen-window")
        }

        let frame = window.frame
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let scale = CGFloat(filter.pointPixelScale) > 0 ? CGFloat(filter.pointPixelScale) : 1.0
        let config = SCStreamConfiguration()
        config.width = max(1, Int(ceil(frame.width * scale)))
        config.height = max(1, Int(ceil(frame.height * scale)))
        config.showsCursor = false

        let imgSem = DispatchSemaphore(value: 0)
        let imgBox = SendableBox<Result<CGImage, Error>>()
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
            if let error = error {
                imgBox.set(.failure(error))
            } else if let image = image {
                imgBox.set(.success(image))
            }
            imgSem.signal()
        }
        _ = imgSem.wait(timeout: .now() + 2.0)

        guard let imgRes = imgBox.get(), case .success(let cgImage) = imgRes else {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "sc-capture-image-failed")
        }
        if Task.isCancelled {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "ocr-cancelled")
        }

        var recognitionImage: CGImage = cgImage
        var mappingFrame: CGRect = frame
        if let region = ocrRegion {
            guard let crop = VisionCoordinateMapper.computeCrop(
                region: region,
                windowFrame: frame,
                scale: scale,
                imageWidth: cgImage.width,
                imageHeight: cgImage.height
            ), let cropped = cgImage.cropping(to: crop.pixelRect) else {
                return OcrExtractionResult(elements: [], boundsByRef: [:], error: "ocr-region-out-of-bounds")
            }
            recognitionImage = cropped
            mappingFrame = crop.croppedFrame
        }

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["ko-KR", "en-US"]
        request.usesLanguageCorrection = false

        let handler = VNImageRequestHandler(cgImage: recognitionImage, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return OcrExtractionResult(elements: [], boundsByRef: [:], error: "vision-failed:\(error.localizedDescription)")
        }

        let observations = request.results ?? []
        var elements: [AxElementDTO] = []
        var boundsByRef: [String: BoundsDTO] = [:]
        var nextIdx = 1

        for obs in observations {
            if elements.count >= maxItems { break }
            guard let best = obs.topCandidates(1).first else { continue }
            let text = best.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, best.confidence >= 0.35 else { continue }

            let bounds = VisionCoordinateMapper.toGlobalCGBounds(normalizedBox: obs.boundingBox, windowFrame: mappingFrame)
            let ref = "@v\(nextIdx)"
            nextIdx += 1
            boundsByRef[ref] = bounds
            elements.append(
                AxElementDTO(
                    ref: ref,
                    role: "ocr_text",
                    name: String(text.prefix(80)),
                    value: "",
                    enabled: true,
                    bounds: bounds
                )
            )
        }

        return OcrExtractionResult(elements: elements, boundsByRef: boundsByRef, error: nil)
    }
}
