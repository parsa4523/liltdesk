import type {
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsCapabilities,
  TtsSynthesizeInput,
  VoiceProfile,
} from "../../../shared/types/tts";
import { estimateAudioDurationMs, parseWavInfo } from "./audio-utils";

const TRAILING_SLASH_RE = /\/+$/u;

const DEFAULT_VOICES: readonly VoiceProfile[] = [
  {
    id: "af_heart",
    isLocal: true,
    language: "en-US",
    name: "af_heart (Default)",
    providerId: "openai-compatible",
  },
  {
    id: "alloy",
    isLocal: true,
    language: "en-US",
    name: "alloy",
    providerId: "openai-compatible",
  },
];

export interface OpenAiCompatibleTtsProviderOptions {
  fetchImpl?: typeof fetch;
  getApiKey?: () => Promise<string | null> | string | null;
  getBaseUrl: () => string;
  getModel: () => string;
}

interface RemoteVoicesResponse {
  data?: { id?: string; name?: string }[];
  voices?: (string | { id?: string; language?: string; name?: string })[];
}

export class OpenAiCompatibleTtsProvider implements SyncedTTSProvider {
  readonly id = "openai-compatible" as const;
  readonly name = "Local / Custom OpenAI-Compatible Server";
  readonly capabilities: TtsCapabilities = {
    isLocal: true,
    supportsStreaming: false,
    timestampSupport: "none",
  };

  private readonly getBaseUrl: () => string;
  private readonly getModel: () => string;
  private readonly getApiKey?: () => Promise<string | null> | string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleTtsProviderOptions) {
    this.getBaseUrl = options.getBaseUrl;
    this.getModel = options.getModel;
    this.getApiKey = options.getApiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private normalizeBaseUrl(): string {
    return this.getBaseUrl().trim().replace(TRAILING_SLASH_RE, "");
  }

  private async buildHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const apiKey = await this.getApiKey?.();
    if (apiKey?.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    return headers;
  }

  async isAvailable(): Promise<boolean> {
    const baseUrl = this.normalizeBaseUrl();
    if (!baseUrl) {
      return false;
    }
    try {
      const headers = await this.buildHeaders();
      const response = await this.fetchImpl(`${baseUrl}/models`, {
        headers,
        method: "GET",
        signal: AbortSignal.timeout(2000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async listVoices(): Promise<VoiceProfile[]> {
    const baseUrl = this.normalizeBaseUrl();
    if (!baseUrl) {
      return [...DEFAULT_VOICES];
    }

    try {
      const headers = await this.buildHeaders();
      const response = await this.fetchImpl(`${baseUrl}/audio/voices`, {
        headers,
        method: "GET",
        signal: AbortSignal.timeout(3000),
      });

      if (!response.ok) {
        return [...DEFAULT_VOICES];
      }

      const payload = (await response.json()) as RemoteVoicesResponse;
      const voices: VoiceProfile[] = [];

      if (Array.isArray(payload.voices)) {
        for (const item of payload.voices) {
          if (typeof item === "string") {
            voices.push({
              id: item,
              isLocal: true,
              language: "en-US",
              name: item,
              providerId: "openai-compatible",
            });
          } else if (item.id) {
            voices.push({
              id: item.id,
              isLocal: true,
              language: item.language ?? "en-US",
              name: item.name ?? item.id,
              providerId: "openai-compatible",
            });
          }
        }
      }

      return voices.length > 0 ? voices : [...DEFAULT_VOICES];
    } catch {
      return [...DEFAULT_VOICES];
    }
  }

  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    const baseUrl = this.normalizeBaseUrl();
    if (!baseUrl) {
      throw new Error(
        "OpenAI-compatible TTS base URL is not configured in Settings."
      );
    }

    const headers = await this.buildHeaders();
    const model = this.getModel().trim() || "kokoro";
    const clampedSpeed = Math.max(0.25, Math.min(4, input.speed));

    const response = await this.fetchImpl(`${baseUrl}/audio/speech`, {
      body: JSON.stringify({
        input: input.text,
        model,
        response_format: "wav",
        speed: clampedSpeed,
        voice: input.voiceId || "af_heart",
      }),
      headers,
      method: "POST",
      signal: input.signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `OpenAI-compatible TTS failed (${response.status}): ${errorText || response.statusText}`
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    const audioData = new Uint8Array(arrayBuffer);
    const mimeType = response.headers.get("content-type") || "audio/wav";
    const wavInfo = mimeType.includes("wav") ? parseWavInfo(audioData) : null;
    const durationMs =
      wavInfo && wavInfo.durationMs > 0
        ? wavInfo.durationMs
        : estimateAudioDurationMs(audioData, mimeType);

    return {
      audioData,
      durationMs,
      mimeType,
      sampleRate: wavInfo?.sampleRate,
      timestampSupport: "none",
    };
  }
}
