import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import type {
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsCapabilities,
  TtsSynthesizeInput,
  VoiceProfile,
  WordTiming,
} from "../../../shared/types/tts";
import type { ModelManager } from "../model-manager";
import {
  alignWordsToSourceOffsets,
  estimateAudioDurationMs,
  parseWavInfo,
} from "./audio-utils";

const DEFAULT_AUDIO_CPP_PORT = 8172;
const SERVER_STARTUP_TIMEOUT_MS = 15_000;
const HEALTH_POLL_INTERVAL_MS = 250;

/**
 * Kokoro 82M built-in voices across supported languages (English, Spanish, French,
 * Hindi, Italian, Portuguese, Chinese — omitting Japanese per SPEC §5.2).
 */
export const KOKORO_VOICES: readonly VoiceProfile[] = [
  {
    gender: "female",
    id: "af_heart",
    isLocal: true,
    language: "en-US",
    name: "Kokoro Heart (US English)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "af_bella",
    isLocal: true,
    language: "en-US",
    name: "Kokoro Bella (US English)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "am_adam",
    isLocal: true,
    language: "en-US",
    name: "Kokoro Adam (US English)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "am_michael",
    isLocal: true,
    language: "en-US",
    name: "Kokoro Michael (US English)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "bf_emma",
    isLocal: true,
    language: "en-GB",
    name: "Kokoro Emma (UK English)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "bm_george",
    isLocal: true,
    language: "en-GB",
    name: "Kokoro George (UK English)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "ef_dora",
    isLocal: true,
    language: "es-ES",
    name: "Kokoro Dora (Spanish)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "em_alex",
    isLocal: true,
    language: "es-ES",
    name: "Kokoro Alex (Spanish)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "ff_siwis",
    isLocal: true,
    language: "fr-FR",
    name: "Kokoro Siwis (French)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "hf_alpha",
    isLocal: true,
    language: "hi-IN",
    name: "Kokoro Alpha (Hindi)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "hm_omega",
    isLocal: true,
    language: "hi-IN",
    name: "Kokoro Omega (Hindi)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "if_sara",
    isLocal: true,
    language: "it-IT",
    name: "Kokoro Sara (Italian)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "im_nicola",
    isLocal: true,
    language: "it-IT",
    name: "Kokoro Nicola (Italian)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "pf_dora",
    isLocal: true,
    language: "pt-BR",
    name: "Kokoro Dora (Portuguese)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "pm_alex",
    isLocal: true,
    language: "pt-BR",
    name: "Kokoro Alex (Portuguese)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "zf_xiaobei",
    isLocal: true,
    language: "zh-CN",
    name: "Kokoro Xiaobei (Chinese)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "zm_yunjian",
    isLocal: true,
    language: "zh-CN",
    name: "Kokoro Yunjian (Chinese)",
    providerId: "audio-cpp",
  },
];

export interface AudioCppProviderOptions {
  fetchImpl?: typeof fetch;
  getBinaryPath: () => string | undefined;
  getPort: () => number;
  modelManager: ModelManager;
}

interface RawAlignmentWord {
  end?: number;
  end_ms?: number;
  end_sample?: number;
  start?: number;
  start_ms?: number;
  start_sample?: number;
  text?: string;
  word?: string;
}

interface RawAlignmentResponse {
  alignments?: RawAlignmentWord[];
  sample_rate?: number;
  segments?: { words?: RawAlignmentWord[] }[];
  words?: RawAlignmentWord[];
}

const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
};

const collectRawAlignmentWords = (
  payload: RawAlignmentResponse
): RawAlignmentWord[] => {
  if (Array.isArray(payload.words)) {
    return payload.words;
  }
  if (Array.isArray(payload.alignments)) {
    return payload.alignments;
  }
  if (!Array.isArray(payload.segments)) {
    return [];
  }
  const combined: RawAlignmentWord[] = [];
  for (const segment of payload.segments) {
    if (Array.isArray(segment.words)) {
      combined.push(...segment.words);
    }
  }
  return combined;
};

const resolveWordTimingRange = (
  item: RawAlignmentWord,
  sampleRate: number
): { endMs: number; startMs: number } | null => {
  if (typeof item.start_ms === "number" && typeof item.end_ms === "number") {
    return { endMs: item.end_ms, startMs: item.start_ms };
  }
  if (
    typeof item.start_sample === "number" &&
    typeof item.end_sample === "number" &&
    sampleRate > 0
  ) {
    return {
      endMs: (item.end_sample / sampleRate) * 1000,
      startMs: (item.start_sample / sampleRate) * 1000,
    };
  }
  if (typeof item.start === "number" && typeof item.end === "number") {
    const looksLikeSamples =
      sampleRate > 0 &&
      Number.isInteger(item.end) &&
      item.end > sampleRate / 10;
    return {
      endMs: looksLikeSamples
        ? (item.end / sampleRate) * 1000
        : item.end * 1000,
      startMs: looksLikeSamples
        ? (item.start / sampleRate) * 1000
        : item.start * 1000,
    };
  }
  return null;
};

const extractAlignmentWords = (
  payload: RawAlignmentResponse,
  fallbackSampleRate: number,
  sourceText: string
): WordTiming[] => {
  const sampleRate = payload.sample_rate ?? fallbackSampleRate;
  const rawList = collectRawAlignmentWords(payload);
  const timedWords: { endMs: number; startMs: number; word: string }[] = [];

  for (const item of rawList) {
    const token = (item.word ?? item.text ?? "").trim();
    if (!token) {
      continue;
    }
    const range = resolveWordTimingRange(item, sampleRate);
    if (range && range.endMs >= range.startMs) {
      timedWords.push({
        endMs: Math.max(0, Math.round(range.endMs)),
        startMs: Math.max(0, Math.round(range.startMs)),
        word: token,
      });
    }
  }

  return alignWordsToSourceOffsets(sourceText, timedWords);
};

export class AudioCppProvider implements SyncedTTSProvider {
  readonly id = "audio-cpp" as const;
  readonly name = "Local Neural (audio.cpp / Kokoro 82M)";
  readonly capabilities: TtsCapabilities = {
    isLocal: true,
    supportsStreaming: false,
    timestampSupport: "aligned",
  };

  private readonly modelManager: ModelManager;
  private readonly getPort: () => number;
  private readonly getBinaryPath: () => string | undefined;
  private readonly fetchImpl: typeof fetch;
  private serverProcess: ChildProcess | null = null;
  private startingPromise: Promise<boolean> | null = null;

  constructor(options: AudioCppProviderOptions) {
    this.modelManager = options.modelManager;
    this.getPort = options.getPort;
    this.getBinaryPath = options.getBinaryPath;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private getBaseUrl(): string {
    const port = this.getPort() || DEFAULT_AUDIO_CPP_PORT;
    return `http://127.0.0.1:${port}`;
  }

  async isHealthy(signal?: AbortSignal): Promise<boolean> {
    const baseUrl = this.getBaseUrl();
    const checks = ["/health", "/v1/models"].map(async (endpoint) => {
      try {
        const res = await this.fetchImpl(`${baseUrl}${endpoint}`, {
          method: "GET",
          signal: signal ?? AbortSignal.timeout(1500),
        });
        return res.ok;
      } catch {
        return false;
      }
    });
    const results = await Promise.all(checks);
    return results.some(Boolean);
  }

  async isAvailable(): Promise<boolean> {
    if (await this.isHealthy()) {
      return true;
    }
    const kokoroPath = await this.modelManager.getModelPath("kokoro-82m");
    const binaryPath = this.getBinaryPath();
    if (!(kokoroPath && binaryPath)) {
      return false;
    }
    return pathExists(binaryPath);
  }

  private async runTrackedStartup(): Promise<boolean> {
    try {
      return await this.startSidecarServer();
    } finally {
      this.startingPromise = null;
    }
  }

  private async ensureServerRunning(signal?: AbortSignal): Promise<void> {
    if (await this.isHealthy(signal)) {
      return;
    }

    if (!this.startingPromise) {
      this.startingPromise = this.runTrackedStartup();
    }

    const started = await this.startingPromise;
    if (!started) {
      throw new Error(
        "audio.cpp server is not running. Install Kokoro 82M and configure the audiocpp_server binary in Settings."
      );
    }
  }

  private async pollUntilHealthy(deadline: number): Promise<boolean> {
    if (
      Date.now() >= deadline ||
      !this.serverProcess ||
      this.serverProcess.exitCode !== null
    ) {
      return false;
    }
    if (await this.isHealthy()) {
      return true;
    }
    await delay(HEALTH_POLL_INTERVAL_MS);
    return this.pollUntilHealthy(deadline);
  }

  private async startSidecarServer(): Promise<boolean> {
    const binaryPath = this.getBinaryPath();
    const kokoroPath = await this.modelManager.getModelPath("kokoro-82m");

    if (!(binaryPath && kokoroPath) || !(await pathExists(binaryPath))) {
      return false;
    }

    const port = this.getPort() || DEFAULT_AUDIO_CPP_PORT;
    const args = [
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--model",
      kokoroPath,
    ];

    const alignerPath =
      await this.modelManager.getModelPath("mms-300m-aligner");
    if (alignerPath) {
      args.push("--aligner-model", alignerPath);
    }

    const child = spawn(binaryPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    this.serverProcess = child;
    child.once("exit", () => {
      if (this.serverProcess === child) {
        this.serverProcess = null;
      }
    });

    return this.pollUntilHealthy(Date.now() + SERVER_STARTUP_TIMEOUT_MS);
  }

  listVoices(): Promise<VoiceProfile[]> {
    return Promise.resolve(
      KOKORO_VOICES.map((voice) => ({
        ...voice,
        providerId: this.id,
      }))
    );
  }

  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    await this.ensureServerRunning(input.signal);

    const baseUrl = this.getBaseUrl();
    const speechResponse = await this.fetchImpl(`${baseUrl}/v1/audio/speech`, {
      body: JSON.stringify({
        input: input.text,
        model: "kokoro_tts",
        response_format: "wav",
        speed: input.speed,
        voice: input.voiceId || "af_heart",
      }),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
      signal: input.signal,
    });

    if (!speechResponse.ok) {
      const errorText = await speechResponse.text().catch(() => "");
      throw new Error(
        `audio.cpp synthesis failed (${speechResponse.status}): ${errorText || speechResponse.statusText}`
      );
    }

    const arrayBuffer = await speechResponse.arrayBuffer();
    const audioData = new Uint8Array(arrayBuffer);
    const mimeType = speechResponse.headers.get("content-type") || "audio/wav";
    const wavInfo = parseWavInfo(audioData);
    const sampleRate = wavInfo?.sampleRate ?? 24_000;
    const durationMs =
      wavInfo && wavInfo.durationMs > 0
        ? wavInfo.durationMs
        : estimateAudioDurationMs(audioData, mimeType);

    // Forced alignment via Meta MMS-300M (gracefully degrades to sentence-level on failure per SPEC §9)
    const alignedTimings = await this.tryForcedAlignment({
      audioData,
      baseUrl,
      mimeType,
      sampleRate,
      signal: input.signal,
      speakableText: input.text,
    });

    if (alignedTimings && alignedTimings.length > 0) {
      return {
        audioData,
        durationMs,
        mimeType,
        sampleRate,
        timestampSupport: "aligned",
        wordTimings: alignedTimings,
      };
    }

    return {
      audioData,
      durationMs,
      mimeType,
      sampleRate,
      timestampSupport: "none",
    };
  }

  private async tryForcedAlignment(params: {
    audioData: Uint8Array;
    baseUrl: string;
    mimeType: string;
    sampleRate: number;
    signal: AbortSignal;
    speakableText: string;
  }): Promise<WordTiming[] | null> {
    const alignerPath =
      await this.modelManager.getModelPath("mms-300m-aligner");
    if (!alignerPath) {
      return null;
    }

    try {
      const formData = new FormData();
      const wavBlob = new Blob([params.audioData as Uint8Array<ArrayBuffer>], {
        type: params.mimeType,
      });
      formData.append("file", wavBlob, "sentence.wav");
      formData.append("model", "mms_forced_aligner");
      formData.append("text", params.speakableText);

      const alignResponse = await this.fetchImpl(
        `${params.baseUrl}/v1/audio/alignments`,
        {
          body: formData,
          method: "POST",
          signal: params.signal,
        }
      );

      if (!alignResponse.ok) {
        return null;
      }

      const payload = (await alignResponse.json()) as RawAlignmentResponse;
      const wordTimings = extractAlignmentWords(
        payload,
        params.sampleRate,
        params.speakableText
      );
      return wordTimings.length > 0 ? wordTimings : null;
    } catch (error) {
      if (params.signal.aborted) {
        throw error;
      }
      // Graceful degradation (SPEC §9): keep audio and fall back to sentence-level highlighting
      return null;
    }
  }

  async shutdown(): Promise<void> {
    const child = this.serverProcess;
    this.serverProcess = null;
    if (!child || child.killed) {
      return;
    }

    child.kill("SIGTERM");
    const forceKillAfterTimeout = async (): Promise<void> => {
      await delay(2000);
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    };

    await Promise.race([
      once(child, "exit").then(() => {
        // Process exited cleanly
      }),
      forceKillAfterTimeout(),
    ]);
  }
}
