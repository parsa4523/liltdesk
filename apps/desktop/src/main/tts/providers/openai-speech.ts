import { createOpenAI } from "@ai-sdk/openai";
import { experimental_generateSpeech as generateSpeech } from "ai";

import type {
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsCapabilities,
  TtsSynthesizeInput,
  VoiceProfile,
} from "../../../shared/types/tts";
import { estimateAudioDurationMs } from "./audio-utils";

const DEFAULT_OPENAI_SPEECH_MODEL = "gpt-4o-mini-tts";
const DEFAULT_OPENAI_VOICE = "alloy";

export const OPENAI_SPEECH_VOICES: readonly VoiceProfile[] = [
  {
    gender: "neutral",
    id: "alloy",
    isLocal: false,
    language: "en-US",
    name: "Alloy",
    providerId: "openai",
  },
  {
    gender: "male",
    id: "ash",
    isLocal: false,
    language: "en-US",
    name: "Ash",
    providerId: "openai",
  },
  {
    gender: "male",
    id: "ballad",
    isLocal: false,
    language: "en-US",
    name: "Ballad",
    providerId: "openai",
  },
  {
    gender: "female",
    id: "coral",
    isLocal: false,
    language: "en-US",
    name: "Coral",
    providerId: "openai",
  },
  {
    gender: "male",
    id: "echo",
    isLocal: false,
    language: "en-US",
    name: "Echo",
    providerId: "openai",
  },
  {
    gender: "neutral",
    id: "fable",
    isLocal: false,
    language: "en-GB",
    name: "Fable",
    providerId: "openai",
  },
  {
    gender: "female",
    id: "nova",
    isLocal: false,
    language: "en-US",
    name: "Nova",
    providerId: "openai",
  },
  {
    gender: "male",
    id: "onyx",
    isLocal: false,
    language: "en-US",
    name: "Onyx",
    providerId: "openai",
  },
  {
    gender: "female",
    id: "sage",
    isLocal: false,
    language: "en-US",
    name: "Sage",
    providerId: "openai",
  },
  {
    gender: "female",
    id: "shimmer",
    isLocal: false,
    language: "en-US",
    name: "Shimmer",
    providerId: "openai",
  },
  {
    gender: "male",
    id: "verse",
    isLocal: false,
    language: "en-US",
    name: "Verse",
    providerId: "openai",
  },
];

export interface OpenAiSpeechProviderOptions {
  getApiKey: () => Promise<string | null> | string | null;
  modelId?: string;
}

export class OpenAiSpeechProvider implements SyncedTTSProvider {
  readonly id = "openai" as const;
  readonly name = "OpenAI Speech";
  readonly capabilities: TtsCapabilities = {
    isLocal: false,
    supportsStreaming: false,
    timestampSupport: "none",
  };

  private readonly getApiKey: () => Promise<string | null> | string | null;
  private readonly modelId: string;

  constructor(options: OpenAiSpeechProviderOptions) {
    this.getApiKey = options.getApiKey;
    this.modelId = options.modelId ?? DEFAULT_OPENAI_SPEECH_MODEL;
  }

  async isAvailable(): Promise<boolean> {
    const apiKey = await this.getApiKey();
    return Boolean(apiKey?.trim());
  }

  listVoices(): Promise<VoiceProfile[]> {
    return Promise.resolve(
      OPENAI_SPEECH_VOICES.map((voice) => ({
        ...voice,
        providerId: this.id,
      }))
    );
  }

  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    const apiKey = await this.getApiKey();
    if (!apiKey?.trim()) {
      throw new Error("OpenAI API key is not configured in Settings.");
    }

    const openai = createOpenAI({ apiKey });
    const clampedSpeed = Math.max(0.25, Math.min(4, input.speed));

    const result = await generateSpeech({
      abortSignal: input.signal,
      model: openai.speech(this.modelId),
      outputFormat: "mp3",
      speed: clampedSpeed,
      text: input.text,
      voice: input.voiceId || DEFAULT_OPENAI_VOICE,
    });

    const audioData = result.audio.uint8Array;
    const mimeType = result.audio.mediaType || "audio/mpeg";
    const durationMs = estimateAudioDurationMs(audioData, mimeType);

    return {
      audioData,
      durationMs,
      mimeType,
      timestampSupport: "none",
    };
  }
}
