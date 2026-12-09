import { EdgeTTS } from "@andresaya/edge-tts";

import type {
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsCapabilities,
  TtsSynthesizeInput,
  VoiceProfile,
} from "../../../shared/types/tts";
import {
  alignWordsToSourceOffsets,
  estimateAudioDurationMs,
} from "./audio-utils";

const DEFAULT_EDGE_VOICE = "en-US-AriaNeural";
const TICKS_PER_MS = 10_000;

const FALLBACK_VOICES: readonly VoiceProfile[] = [
  {
    gender: "female",
    id: "en-US-AriaNeural",
    isLocal: false,
    language: "en-US",
    name: "Aria (US English)",
    providerId: "edge-tts",
  },
  {
    gender: "male",
    id: "en-US-GuyNeural",
    isLocal: false,
    language: "en-US",
    name: "Guy (US English)",
    providerId: "edge-tts",
  },
  {
    gender: "female",
    id: "en-GB-SoniaNeural",
    isLocal: false,
    language: "en-GB",
    name: "Sonia (UK English)",
    providerId: "edge-tts",
  },
];

const formatEdgeRate = (speed: number): string => {
  const deltaPercent = Math.round((speed - 1) * 100);
  const clamped = Math.max(-50, Math.min(100, deltaPercent));
  return clamped >= 0 ? `+${clamped}%` : `${clamped}%`;
};

const mapGender = (raw?: string): "female" | "male" | "neutral" | undefined => {
  const lower = raw?.toLowerCase();
  if (lower === "female") {
    return "female";
  }
  if (lower === "male") {
    return "male";
  }
  return undefined;
};

export class EdgeTtsProvider implements SyncedTTSProvider {
  readonly id = "edge-tts" as const;
  readonly name = "Edge TTS (Neural)";
  readonly capabilities: TtsCapabilities = {
    isLocal: false,
    supportsStreaming: false,
    timestampSupport: "word",
  };

  private readonly defaultVoice = DEFAULT_EDGE_VOICE;

  isAvailable(): Promise<boolean> {
    return Promise.resolve(Boolean(this.id));
  }

  async listVoices(): Promise<VoiceProfile[]> {
    try {
      const client = new EdgeTTS();
      const rawVoices = await client.getVoices();
      const voices: VoiceProfile[] = [];

      for (const voice of rawVoices) {
        voices.push({
          gender: mapGender(voice.Gender),
          id: voice.ShortName,
          isLocal: false,
          language: voice.Locale,
          name: voice.FriendlyName || voice.LocalName || voice.ShortName,
          providerId: this.id,
        });
      }

      return voices.length > 0 ? voices : [...FALLBACK_VOICES];
    } catch {
      return [...FALLBACK_VOICES];
    }
  }

  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    const client = new EdgeTTS();
    const voiceId = input.voiceId || this.defaultVoice;
    const textForSynthesis = input.rawText ?? input.text;

    const result = await client.generate(textForSynthesis, voiceId, {
      outputFormat: "audio-24khz-96kbitrate-mono-mp3",
      rate: formatEdgeRate(input.speed),
      signal: input.signal,
    });

    const audioData = new Uint8Array(
      result.audio.buffer,
      result.audio.byteOffset,
      result.audio.byteLength
    );

    const rawTimedWords = result.wordBoundaries.map((boundary) => {
      const startMs = Math.max(0, Math.round(boundary.offset / TICKS_PER_MS));
      const endMs = Math.max(
        startMs,
        Math.round((boundary.offset + boundary.duration) / TICKS_PER_MS)
      );
      return {
        endMs,
        startMs,
        word: boundary.text,
      };
    });

    const wordTimings = alignWordsToSourceOffsets(
      textForSynthesis,
      rawTimedWords
    );
    const mimeType = "audio/mpeg";
    const durationMs =
      result.duration > 0
        ? Math.round(result.duration * 1000)
        : estimateAudioDurationMs(audioData, mimeType, wordTimings);

    return {
      audioData,
      durationMs,
      mimeType,
      sampleRate: 24_000,
      timestampSupport: wordTimings.length > 0 ? "word" : "none",
      wordTimings: wordTimings.length > 0 ? wordTimings : undefined,
    };
  }
}
