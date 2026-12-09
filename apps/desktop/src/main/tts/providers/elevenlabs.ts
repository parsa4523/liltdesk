import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";

import type {
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsCapabilities,
  TtsSynthesizeInput,
  VoiceProfile,
  WordTiming,
} from "../../../shared/types/tts";
import { estimateAudioDurationMs } from "./audio-utils";

const WHITESPACE_RE = /\s/u;
const DEFAULT_ELEVENLABS_MODEL = "eleven_multilingual_v2";
const DEFAULT_ELEVENLABS_VOICE_ID = "21m00Tcm4TlvDq8ikWAM";

const FALLBACK_VOICES: readonly VoiceProfile[] = [
  {
    gender: "female",
    id: "21m00Tcm4TlvDq8ikWAM",
    isLocal: false,
    language: "en-US",
    name: "Rachel",
    providerId: "elevenlabs",
  },
  {
    gender: "male",
    id: "pNInz6obpgDQGcFmaJgB",
    isLocal: false,
    language: "en-US",
    name: "Adam",
    providerId: "elevenlabs",
  },
  {
    gender: "female",
    id: "EXAVITQu4vr4xnSDxMaL",
    isLocal: false,
    language: "en-US",
    name: "Bella",
    providerId: "elevenlabs",
  },
];

export interface ElevenLabsCharacterAlignment {
  characterEndTimesSeconds: number[];
  characterStartTimesSeconds: number[];
  characters: string[];
}

/**
 * Aggregates ElevenLabs character-level `alignment` arrays (aligned to original text)
 * into `WordTiming[]` with exact `startChar` / `endChar` offsets in milliseconds.
 */
export const aggregateElevenLabsCharacterTimings = (
  alignment: ElevenLabsCharacterAlignment | undefined | null
): WordTiming[] => {
  if (!alignment) {
    return [];
  }

  const { characters, characterStartTimesSeconds, characterEndTimesSeconds } =
    alignment;
  const count = Math.min(
    characters.length,
    characterStartTimesSeconds.length,
    characterEndTimesSeconds.length
  );

  if (count === 0) {
    return [];
  }

  const words: WordTiming[] = [];
  let currentWord = "";
  let wordStartChar = -1;
  let wordStartSec = 0;
  let wordEndSec = 0;

  const flushWord = (endChar: number): void => {
    if (!currentWord || wordStartChar < 0) {
      return;
    }
    words.push({
      endChar,
      endMs: Math.max(0, Math.round(wordEndSec * 1000)),
      startChar: wordStartChar,
      startMs: Math.max(0, Math.round(wordStartSec * 1000)),
      word: currentWord,
    });
    currentWord = "";
    wordStartChar = -1;
  };

  for (let i = 0; i < count; i += 1) {
    const ch = characters[i];
    const startSec = characterStartTimesSeconds[i];
    const endSec = characterEndTimesSeconds[i];

    if (ch === undefined || startSec === undefined || endSec === undefined) {
      continue;
    }

    if (WHITESPACE_RE.test(ch)) {
      flushWord(i);
      continue;
    }

    if (wordStartChar === -1) {
      wordStartChar = i;
      wordStartSec = startSec;
    }
    currentWord += ch;
    wordEndSec = endSec;
  }

  flushWord(count);
  return words;
};

export interface ElevenLabsProviderOptions {
  getApiKey: () => Promise<string | null> | string | null;
}

const mapGender = (raw?: string): "female" | "male" | "neutral" | undefined => {
  const normalized = raw?.toLowerCase();
  if (normalized === "female") {
    return "female";
  }
  if (normalized === "male") {
    return "male";
  }
  if (normalized) {
    return "neutral";
  }
  return undefined;
};

export class ElevenLabsProvider implements SyncedTTSProvider {
  readonly id = "elevenlabs" as const;
  readonly name = "ElevenLabs";
  readonly capabilities: TtsCapabilities = {
    isLocal: false,
    supportsStreaming: false,
    timestampSupport: "word",
  };

  private readonly getApiKey: () => Promise<string | null> | string | null;

  constructor(options: ElevenLabsProviderOptions) {
    this.getApiKey = options.getApiKey;
  }

  private async resolveClient(): Promise<ElevenLabsClient> {
    const apiKey = await this.getApiKey();
    if (!apiKey) {
      throw new Error("ElevenLabs API key is not configured in Settings.");
    }
    return new ElevenLabsClient({ apiKey });
  }

  async isAvailable(): Promise<boolean> {
    const apiKey = await this.getApiKey();
    return Boolean(apiKey?.trim());
  }

  async listVoices(): Promise<VoiceProfile[]> {
    const apiKey = await this.getApiKey();
    if (!apiKey?.trim()) {
      return [...FALLBACK_VOICES];
    }

    try {
      const client = new ElevenLabsClient({ apiKey });
      const response = await client.voices.getAll();
      const voices: VoiceProfile[] = [];

      for (const voice of response.voices) {
        voices.push({
          gender: mapGender(voice.labels?.gender),
          id: voice.voiceId,
          isLocal: false,
          language: voice.labels?.accent ?? "en-US",
          name: voice.name ?? voice.voiceId,
          providerId: "elevenlabs",
        });
      }

      return voices.length > 0 ? voices : [...FALLBACK_VOICES];
    } catch {
      return [...FALLBACK_VOICES];
    }
  }

  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    const client = await this.resolveClient();
    const voiceId = input.voiceId || DEFAULT_ELEVENLABS_VOICE_ID;
    const textForSynthesis = input.rawText ?? input.text;
    const clampedSpeed = Math.max(0.7, Math.min(1.2, input.speed));

    const response = await client.textToSpeech.convertWithTimestamps(
      voiceId,
      {
        modelId: DEFAULT_ELEVENLABS_MODEL,
        outputFormat: "mp3_44100_128",
        text: textForSynthesis,
        voiceSettings: {
          speed: clampedSpeed,
        },
      },
      {
        abortSignal: input.signal,
      }
    );

    const buffer = Buffer.from(response.audioBase64, "base64");
    const audioData = new Uint8Array(
      buffer.buffer,
      buffer.byteOffset,
      buffer.byteLength
    );

    // Always prefer `alignment` (original text) over `normalizedAlignment` per SPEC §5.1
    const wordTimings = aggregateElevenLabsCharacterTimings(response.alignment);
    const mimeType = "audio/mpeg";
    const durationMs = estimateAudioDurationMs(
      audioData,
      mimeType,
      wordTimings
    );

    return {
      audioData,
      durationMs,
      mimeType,
      sampleRate: 44_100,
      timestampSupport: wordTimings.length > 0 ? "word" : "none",
      wordTimings: wordTimings.length > 0 ? wordTimings : undefined,
    };
  }
}
