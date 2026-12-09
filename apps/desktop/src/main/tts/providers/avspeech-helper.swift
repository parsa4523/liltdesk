import AVFoundation
import Foundation

struct VoiceRecord: Codable {
    let id: String
    let name: String
    let language: String
    let gender: String
}

struct WordEvent: Codable {
    let event: String
    let startChar: Int
    let endChar: Int
    let word: String
}

struct FinishEvent: Codable {
    let event: String
}

func emitJSON<T: Encodable>(_ value: T) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(value),
       let text = String(data: data, encoding: .utf8) {
        print(text)
        fflush(stdout)
    }
}

func mapGender(_ voice: AVSpeechSynthesisVoice) -> String {
    if #available(macOS 10.15, *) {
        switch voice.gender {
        case .female:
            return "female"
        case .male:
            return "male"
        default:
            return "neutral"
        }
    }
    return "neutral"
}

func listVoices() {
    let voices = AVSpeechSynthesisVoice.speechVoices().map { voice in
        VoiceRecord(
            id: voice.identifier,
            name: voice.name,
            language: voice.language,
            gender: mapGender(voice)
        )
    }
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(voices),
       let text = String(data: data, encoding: .utf8) {
        print(text)
        fflush(stdout)
    }
}

final class LiveSpeechDelegate: NSObject, AVSpeechSynthesizerDelegate {
    func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer,
        willSpeakRangeOfSpeechString characterRange: NSRange,
        utterance: AVSpeechUtterance
    ) {
        let nsText = utterance.speechString as NSString
        let safeLoc = max(0, min(characterRange.location, nsText.length))
        let safeLen = max(0, min(characterRange.length, nsText.length - safeLoc))
        let safeRange = NSRange(location: safeLoc, length: safeLen)
        let word = nsText.substring(with: safeRange)

        emitJSON(
            WordEvent(
                event: "word",
                startChar: safeLoc,
                endChar: safeLoc + safeLen,
                word: word
            )
        )
    }

    func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer,
        didFinish utterance: AVSpeechUtterance
    ) {
        emitJSON(FinishEvent(event: "finish"))
        exit(0)
    }

    func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer,
        didCancel utterance: AVSpeechUtterance
    ) {
        emitJSON(FinishEvent(event: "finish"))
        exit(0)
    }
}

func parseArguments() -> [String: String] {
    var result: [String: String] = [:]
    let args = CommandLine.arguments
    var index = 1
    while index < args.count {
        let arg = args[index]
        if arg == "--list-voices" || arg == "--speak" {
            result[arg] = "true"
            index += 1
        } else if arg.hasPrefix("--"), index + 1 < args.count {
            result[arg] = args[index + 1]
            index += 2
        } else {
            index += 1
        }
    }
    return result
}

func mapSpeedToAVRate(_ multiplier: Float) -> Float {
    let clamped = max(0.5, min(3.0, multiplier))
    let defaultRate = AVSpeechUtteranceDefaultSpeechRate
    if clamped <= 1.0 {
        let t = (clamped - 0.5) / 0.5
        return AVSpeechUtteranceMinimumSpeechRate + t * (defaultRate - AVSpeechUtteranceMinimumSpeechRate)
    } else {
        let t = (clamped - 1.0) / 2.0
        return defaultRate + t * (AVSpeechUtteranceMaximumSpeechRate - defaultRate)
    }
}

let parsed = parseArguments()

if parsed["--list-voices"] == "true" {
    listVoices()
    exit(0)
}

if parsed["--speak"] == "true" {
    let text = parsed["--text"] ?? ""
    if text.isEmpty {
        emitJSON(FinishEvent(event: "finish"))
        exit(0)
    }

    let synthesizer = AVSpeechSynthesizer()
    let delegate = LiveSpeechDelegate()
    synthesizer.delegate = delegate

    let utterance = AVSpeechUtterance(string: text)
    if let voiceId = parsed["--voice"], !voiceId.isEmpty {
        if let voice = AVSpeechSynthesisVoice(identifier: voiceId) {
            utterance.voice = voice
        } else if let voice = AVSpeechSynthesisVoice(language: voiceId) {
            utterance.voice = voice
        }
    }

    if let rateStr = parsed["--rate"], let rateMultiplier = Float(rateStr) {
        utterance.rate = mapSpeedToAVRate(rateMultiplier)
    }

    signal(SIGTERM) { _ in
        exit(0)
    }
    signal(SIGINT) { _ in
        exit(0)
    }

    synthesizer.speak(utterance)
    RunLoop.main.run()
    exit(0)
}

fputs("Usage: avspeech-helper --list-voices | --speak --voice <id> --rate <float> --text <text>\n", stderr)
exit(1)
