import { Cartesia } from "@cartesia/cartesia-js";

import type {
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsCapabilities,
  TtsSynthesizeInput,
  VoiceProfile,
} from "../../../shared/types/tts";
import {
  alignWordsToSourceOffsets,
  concatUint8Arrays,
  encodePcmToWav,
} from "./audio-utils";

const CARTESIA_SAMPLE_RATE = 24_000;
const DEFAULT_CARTESIA_MODEL = "sonic-3";
const DEFAULT_CARTESIA_VOICE_ID = "a0e99841-438c-4a64-b679-ae501e7d6091";

const FALLBACK_VOICES: readonly VoiceProfile[] = [
  {
    gender: "male",
    id: DEFAULT_CARTESIA_VOICE_ID,
    isLocal: false,
    language: "en",
    name: "Barbershop Man (Sonic)",
    providerId: "cartesia",
  },
  {
    gender: "female",
    id: "79a125e8-cd45-4c13-8a67-188112f4dd22",
    isLocal: false,
    language: "en",
    name: "British Lady (Sonic)",
    providerId: "cartesia",
  },
];

export interface CartesiaProviderOptions {
  getApiKey: () => Promise<string | null> | string | null;
}

const mapCartesiaGender = (
  gender?: string | null
): "female" | "male" | "neutral" | undefined => {
  const lower = gender?.toLowerCase();
  if (lower === "feminine" || lower === "female") {
    return "female";
  }
  if (lower === "masculine" || lower === "male") {
    return "male";
  }
  if (lower) {
    return "neutral";
  }
  return undefined;
};

export class CartesiaProvider implements SyncedTTSProvider {
  readonly id = "cartesia" as const;
  readonly name = "Cartesia Sonic";
  readonly capabilities: TtsCapabilities = {
    isLocal: false,
    supportsStreaming: true,
    timestampSupport: "word",
  };

  private readonly getApiKey: () => Promise<string | null> | string | null;

  constructor(options: CartesiaProviderOptions) {
    this.getApiKey = options.getApiKey;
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
      const client = new Cartesia({ apiKey });
      const voices: VoiceProfile[] = [];
      let count = 0;

      for await (const voice of client.voices.list()) {
        voices.push({
          gender: mapCartesiaGender(voice.gender),
          id: voice.id,
          isLocal: false,
          language: voice.language,
          name: voice.name,
          providerId: "cartesia",
        });
        count += 1;
        if (count >= 100) {
          break;
        }
      }

      return voices.length > 0 ? voices : [...FALLBACK_VOICES];
    } catch {
      return [...FALLBACK_VOICES];
    }
  }

  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    const apiKey = await this.getApiKey();
    if (!apiKey?.trim()) {
      throw new Error("Cartesia API key is not configured in Settings.");
    }

    const client = new Cartesia({ apiKey });
    const transcript = input.rawText ?? input.text;
    const clampedSpeed = Math.max(0.6, Math.min(1.5, input.speed));

    const stream = await client.tts.generateSSE(
      {
        add_timestamps: true,
        generation_config: {
          speed: clampedSpeed,
        },
        model_id: DEFAULT_CARTESIA_MODEL,
        output_format: {
          container: "raw",
          encoding: "pcm_s16le",
          sample_rate: CARTESIA_SAMPLE_RATE,
        },
        transcript,
        // Request original text timestamps (not normalized) per SPEC §5.1
        use_normalized_timestamps: false,
        voice: {
          id: input.voiceId || DEFAULT_CARTESIA_VOICE_ID,
          mode: "id",
        },
      },
      {
        signal: input.signal,
      }
    );

    const pcmChunks: Uint8Array[] = [];
    const rawWords: { endMs: number; startMs: number; word: string }[] = [];

    for await (const event of stream) {
      if (input.signal.aborted) {
        throw new Error("Cartesia synthesis aborted");
      }

      if (event.type === "chunk" && event.data) {
        const buf = Buffer.from(event.data, "base64");
        pcmChunks.push(
          new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        );
      } else if (event.type === "timestamps" && event.word_timestamps) {
        const { words, start, end } = event.word_timestamps;
        const len = Math.min(words.length, start.length, end.length);
        for (let i = 0; i < len; i += 1) {
          const word = words[i];
          const startSec = start[i];
          const endSec = end[i];
          if (
            word !== undefined &&
            startSec !== undefined &&
            endSec !== undefined
          ) {
            rawWords.push({
              endMs: Math.max(0, Math.round(endSec * 1000)),
              startMs: Math.max(0, Math.round(startSec * 1000)),
              word,
            });
          }
        }
      } else if (event.type === "error") {
        throw new Error(`Cartesia TTS stream error: ${event.message}`);
      }
    }

    const pcmBytes = concatUint8Arrays(pcmChunks);
    const wavBytes = encodePcmToWav(pcmBytes, {
      audioFormat: 1,
      bitsPerSample: 16,
      channels: 1,
      sampleRate: CARTESIA_SAMPLE_RATE,
    });

    const bytesPerSecond = CARTESIA_SAMPLE_RATE * 2;
    const durationMs =
      bytesPerSecond > 0
        ? Math.round((pcmBytes.byteLength / bytesPerSecond) * 1000)
        : 0;
    const wordTimings = alignWordsToSourceOffsets(transcript, rawWords);

    return {
      audioData: wavBytes,
      durationMs,
      mimeType: "audio/wav",
      sampleRate: CARTESIA_SAMPLE_RATE,
      timestampSupport: wordTimings.length > 0 ? "word" : "none",
      wordTimings: wordTimings.length > 0 ? wordTimings : undefined,
    };
  }
}
