import CoreGraphics
import Foundation
import ImageIO
import Vision

struct NormalizedRect: Encodable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct OcrWordBox: Encodable {
    let text: String
    let bbox: NormalizedRect
    let confidence: Double
}

struct OcrLine: Encodable {
    let text: String
    let bbox: NormalizedRect
    let confidence: Double
    let words: [OcrWordBox]
}

struct OcrResultPayload: Encodable {
    let providerId: String
    let lines: [OcrLine]
    let computeDevices: [String]
    let durationMs: Double
}

struct CliArguments {
    var imagePath: String = ""
    var languages: [String] = []
    var recognitionLevel: VNRequestTextRecognitionLevel = .accurate
    var usesLanguageCorrection: Bool = true
}

func parseArguments() -> CliArguments {
    var parsed = CliArguments()
    let args = CommandLine.arguments
    var index = 1
    while index < args.count {
        let arg = args[index]
        switch arg {
        case "--image":
            if index + 1 < args.count {
                parsed.imagePath = args[index + 1]
                index += 1
            }
        case "--languages":
            if index + 1 < args.count {
                parsed.languages = args[index + 1]
                    .split(separator: ",")
                    .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }
                index += 1
            }
        case "--level":
            if index + 1 < args.count {
                let levelArg = args[index + 1].lowercased()
                parsed.recognitionLevel = levelArg == "fast" ? .fast : .accurate
                index += 1
            }
        case "--no-language-correction":
            parsed.usesLanguageCorrection = false
        default:
            break
        }
        index += 1
    }
    return parsed
}

func clamp01(_ value: Double) -> Double {
    return max(0.0, min(1.0, value))
}

func visionBoxToTopLeft(_ box: CGRect) -> NormalizedRect {
    let x = clamp01(Double(box.origin.x))
    let y = clamp01(Double(1.0 - box.origin.y - box.size.height))
    let w = clamp01(min(1.0 - x, Double(box.size.width)))
    let h = clamp01(min(1.0 - y, Double(box.size.height)))
    return NormalizedRect(x: x, y: y, w: w, h: h)
}

func extractWordRanges(in text: String) -> [Range<String.Index>] {
    var ranges: [Range<String.Index>] = []
    var currentStart: String.Index? = nil
    var idx = text.startIndex

    while idx < text.endIndex {
        let ch = text[idx]
        if ch.isWhitespace {
            if let start = currentStart {
                ranges.append(start..<idx)
                currentStart = nil
            }
        } else if currentStart == nil {
            currentStart = idx
        }
        idx = text.index(after: idx)
    }

    if let start = currentStart {
        ranges.append(start..<text.endIndex)
    }
    return ranges
}

func resolveComputeDevices(for request: VNRecognizeTextRequest) -> [String] {
    var devicesList: [String] = []
    if #available(macOS 14.0, *) {
        if let stageDevices = try? request.supportedComputeStageDevices {
            var seen = Set<String>()
            for (stage, devices) in stageDevices {
                for device in devices {
                    let description = "\(stage.rawValue):\(String(describing: device))"
                    if !seen.contains(description) {
                        seen.insert(description)
                        devicesList.append(description)
                    }
                }
            }
            devicesList.sort()
        }
    }
    return devicesList
}

func failWithMessage(_ message: String) -> Never {
    if let data = "\(message)\n".data(using: .utf8) {
        FileHandle.standardError.write(data)
    }
    exit(1)
}

func run() {
    let startTime = DispatchTime.now()
    let cli = parseArguments()

    if cli.imagePath.isEmpty {
        failWithMessage("Missing required argument: --image <path>")
    }

    let imageUrl = URL(fileURLWithPath: cli.imagePath)
    guard let imageSource = CGImageSourceCreateWithURL(imageUrl as CFURL, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(imageSource, 0, nil)
    else {
        failWithMessage("Failed to load image at path: \(cli.imagePath)")
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = cli.recognitionLevel
    request.usesLanguageCorrection = cli.usesLanguageCorrection
    if !cli.languages.isEmpty {
        request.recognitionLanguages = cli.languages
    }

    let computeDevices = resolveComputeDevices(for: request)
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])

    do {
        try handler.perform([request])
    } catch {
        failWithMessage("Vision text recognition failed: \(error.localizedDescription)")
    }

    let observations = request.results ?? []
    var lines: [OcrLine] = []
    lines.reserveCapacity(observations.count)

    for observation in observations {
        guard let candidate = observation.topCandidates(1).first else {
            continue
        }
        let lineText = candidate.string
        let lineBbox = visionBoxToTopLeft(observation.boundingBox)
        let lineConfidence = Double(candidate.confidence)

        let wordRanges = extractWordRanges(in: lineText)
        let totalChars = max(1, lineText.count)
        var words: [OcrWordBox] = []
        words.reserveCapacity(wordRanges.count)

        for range in wordRanges {
            let wordText = String(lineText[range])
            let wordRect: NormalizedRect
            if let rectObs = try? candidate.boundingBox(for: range) {
                wordRect = visionBoxToTopLeft(rectObs.boundingBox)
            } else {
                let startOffset = lineText.distance(from: lineText.startIndex, to: range.lowerBound)
                let wordLen = lineText.distance(from: range.lowerBound, to: range.upperBound)
                let startFrac = Double(startOffset) / Double(totalChars)
                let widthFrac = Double(wordLen) / Double(totalChars)
                wordRect = NormalizedRect(
                    x: clamp01(lineBbox.x + lineBbox.w * startFrac),
                    y: lineBbox.y,
                    w: clamp01(lineBbox.w * widthFrac),
                    h: lineBbox.h
                )
            }

            words.append(
                OcrWordBox(
                    text: wordText,
                    bbox: wordRect,
                    confidence: lineConfidence
                )
            )
        }

        lines.append(
            OcrLine(
                text: lineText,
                bbox: lineBbox,
                confidence: lineConfidence,
                words: words
            )
        )
    }

    let elapsedNs = DispatchTime.now().uptimeNanoseconds - startTime.uptimeNanoseconds
    let durationMs = Double(elapsedNs) / 1_000_000.0

    let payload = OcrResultPayload(
        providerId: "apple-vision",
        lines: lines,
        computeDevices: computeDevices,
        durationMs: durationMs
    )

    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    do {
        let jsonData = try encoder.encode(payload)
        FileHandle.standardOutput.write(jsonData)
    } catch {
        failWithMessage("Failed to serialize OCR JSON output: \(error.localizedDescription)")
    }
}

run()
