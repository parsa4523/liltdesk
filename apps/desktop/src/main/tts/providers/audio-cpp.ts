import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type {
  AudioCppAlignerModelId,
  AudioCppTtsModelId,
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
const SERVER_STARTUP_TIMEOUT_MS = 30_000;
const HEALTH_POLL_INTERVAL_MS = 250;

const AUDIO_CPP_TTS_ORDER: readonly AudioCppTtsModelId[] = [
  "kokoro-82m",
  "kokoro-82m-bf16",
  "piper-lessac-medium",
  "kitten-tts-mini",
];

const AUDIO_CPP_ALIGNER_ORDER: readonly Exclude<
  AudioCppAlignerModelId,
  "none"
>[] = ["qwen3-forced-aligner", "mms-300m-aligner"];

interface AudioCppTtsFamilySpec {
  defaultVoice: string;
  family: "kokoro_tts" | "piper_tts" | "kitten_tts";
  requiresEspeak: boolean;
  serverModelId: string;
}

const getTtsFamilySpec = (
  modelId: AudioCppTtsModelId
): AudioCppTtsFamilySpec => {
  switch (modelId) {
    case "piper-lessac-medium": {
      return {
        defaultVoice: "lessac-medium",
        family: "piper_tts",
        requiresEspeak: true,
        serverModelId: "piper_tts",
      };
    }
    case "kitten-tts-mini": {
      return {
        defaultVoice: "Leo",
        family: "kitten_tts",
        requiresEspeak: false,
        serverModelId: "kitten_tts",
      };
    }
    case "kokoro-82m":
    case "kokoro-82m-bf16": {
      return {
        defaultVoice: "af_heart",
        family: "kokoro_tts",
        requiresEspeak: true,
        serverModelId: "kokoro_tts",
      };
    }
    default: {
      return {
        defaultVoice: "af_heart",
        family: "kokoro_tts",
        requiresEspeak: true,
        serverModelId: "kokoro_tts",
      };
    }
  }
};

const getAlignerFamilySpec = (
  modelId: Exclude<AudioCppAlignerModelId, "none">
): {
  family: "mms_forced_aligner" | "qwen3_forced_aligner";
  serverModelId: string;
} => {
  if (modelId === "qwen3-forced-aligner") {
    return {
      family: "qwen3_forced_aligner",
      serverModelId: "qwen3_forced_aligner",
    };
  }
  return {
    family: "mms_forced_aligner",
    serverModelId: "mms_forced_aligner",
  };
};

export const PIPER_VOICES: readonly VoiceProfile[] = [
  {
    gender: "female",
    id: "lessac-medium",
    isLocal: true,
    language: "en-US",
    name: "Piper Lessac (US English)",
    providerId: "audio-cpp",
  },
];

export const KITTEN_VOICES: readonly VoiceProfile[] = [
  {
    gender: "male",
    id: "Leo",
    isLocal: true,
    language: "en-US",
    name: "Kitten Leo (English)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "Bella",
    isLocal: true,
    language: "en-US",
    name: "Kitten Bella (English)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "Kiki",
    isLocal: true,
    language: "en-US",
    name: "Kitten Kiki (English)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "Jasper",
    isLocal: true,
    language: "en-US",
    name: "Kitten Jasper (English)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "Luna",
    isLocal: true,
    language: "en-US",
    name: "Kitten Luna (English)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "Bruno",
    isLocal: true,
    language: "en-US",
    name: "Kitten Bruno (English)",
    providerId: "audio-cpp",
  },
  {
    gender: "female",
    id: "Rosie",
    isLocal: true,
    language: "en-US",
    name: "Kitten Rosie (English)",
    providerId: "audio-cpp",
  },
  {
    gender: "male",
    id: "Hugo",
    isLocal: true,
    language: "en-US",
    name: "Kitten Hugo (English)",
    providerId: "audio-cpp",
  },
];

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

export const getAudioCppVoicesForModel = (
  modelId: AudioCppTtsModelId
): readonly VoiceProfile[] => {
  switch (modelId) {
    case "piper-lessac-medium": {
      return PIPER_VOICES;
    }
    case "kitten-tts-mini": {
      return KITTEN_VOICES;
    }
    default: {
      return KOKORO_VOICES;
    }
  }
};

export interface AudioCppProviderOptions {
  fetchImpl?: typeof fetch;
  getAlignerModelId?: () => AudioCppAlignerModelId | undefined;
  getBinaryPath: () => string | undefined;
  getPort: () => number;
  getTtsModelId?: () => AudioCppTtsModelId | undefined;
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

const kokoroLanguageForVoice = (voiceId: string): string => {
  const prefix = voiceId.slice(0, 2).toLowerCase();
  switch (prefix) {
    case "bf":
    case "bm": {
      return "en-gb";
    }
    case "ef":
    case "em": {
      return "es";
    }
    case "ff": {
      return "fr";
    }
    case "hf":
    case "hm": {
      return "hi";
    }
    case "if":
    case "im": {
      return "it";
    }
    case "pf":
    case "pm": {
      return "pt-br";
    }
    case "zf":
    case "zm": {
      return "zh";
    }
    default: {
      return "en-us";
    }
  }
};

const resolveAudioCppBackend = (): string => {
  if (process.platform === "darwin" && process.arch === "arm64") {
    return "metal";
  }
  return "cpu";
};

const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
};

const findFirstExistingPath = async (
  candidates: readonly string[]
): Promise<string | undefined> => {
  const checks = await Promise.all(
    candidates.map(async (candidate) => ({
      candidate,
      exists: await pathExists(candidate),
    }))
  );
  return checks.find((item) => item.exists)?.candidate;
};

const discoverEspeakPaths = async (): Promise<{
  dataPath?: string;
  libraryPath?: string;
}> => {
  const envDataPath = process.env.ESPEAK_DATA_PATH?.trim();

  if (process.platform === "darwin") {
    const [libraryPath, dataPath] = await Promise.all([
      findFirstExistingPath([
        "/opt/homebrew/lib/libespeak-ng.dylib",
        "/opt/homebrew/lib/libespeak-ng.1.dylib",
        "/usr/local/lib/libespeak-ng.dylib",
        "/usr/local/lib/libespeak-ng.1.dylib",
      ]),
      findFirstExistingPath([
        ...(envDataPath ? [envDataPath] : []),
        "/opt/homebrew/share/espeak-ng-data",
        "/usr/local/share/espeak-ng-data",
      ]),
    ]);
    return { dataPath, libraryPath };
  }
  if (process.platform === "linux") {
    const [libraryPath, dataPath] = await Promise.all([
      findFirstExistingPath([
        "/usr/lib/x86_64-linux-gnu/libespeak-ng.so.1",
        "/usr/lib/aarch64-linux-gnu/libespeak-ng.so.1",
        "/usr/lib64/libespeak-ng.so.1",
        "/usr/lib/libespeak-ng.so.1",
      ]),
      findFirstExistingPath([
        ...(envDataPath ? [envDataPath] : []),
        "/usr/lib/x86_64-linux-gnu/espeak-ng-data",
        "/usr/lib/aarch64-linux-gnu/espeak-ng-data",
        "/usr/share/espeak-ng-data",
      ]),
    ]);
    return { dataPath, libraryPath };
  }
  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 =
      process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA;
    const baseDirs = [
      path.join(programFiles, "eSpeak NG"),
      path.join(programFilesX86, "eSpeak NG"),
      ...(localAppData ? [path.join(localAppData, "eSpeak NG")] : []),
    ];
    const [libraryPath, dataPath] = await Promise.all([
      findFirstExistingPath(
        baseDirs.map((dir) => path.join(dir, "libespeak-ng.dll"))
      ),
      findFirstExistingPath([
        ...(envDataPath ? [envDataPath] : []),
        ...baseDirs.map((dir) => path.join(dir, "espeak-ng-data")),
      ]),
    ]);
    return { dataPath, libraryPath };
  }
  return {};
};

const formatSynthesisError = (status: number, errorText: string): string => {
  if (errorText.toLowerCase().includes("espeak")) {
    let installHint = "Install libespeak-ng and espeak-ng-data on your system";
    if (process.platform === "darwin") {
      installHint = "Install it with: brew install espeak-ng";
    } else if (process.platform === "win32") {
      installHint =
        "Install eSpeak NG (e.g. winget install eSpeak-NG.eSpeak-NG) and restart Liltdesk";
    } else if (process.platform === "linux") {
      installHint =
        "Install it with your package manager (e.g. sudo apt install libespeak-ng1 espeak-ng-data)";
    }
    return `Kokoro via audio.cpp requires eSpeak-ng for phonemization. ${installHint}.`;
  }
  return `audio.cpp synthesis failed (${status}): ${errorText}`;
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

const ALIGNER_PUNCT_RE = /[.,!?;:…—–()[\]{}"«»“”]+/gu;
const ALIGNER_MULTI_SPACE_RE = /\s+/gu;

/**
 * Strips prosodic punctuation from text sent to CTC/forced aligners (such as
 * MMS 300M) while leaving `params.speakableText` intact for offset mapping.
 */
const stripPunctuationForAligner = (text: string): string =>
  text
    .replaceAll(ALIGNER_PUNCT_RE, " ")
    .replaceAll(ALIGNER_MULTI_SPACE_RE, " ")
    .trim();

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
  private readonly getTtsModelId?: () => AudioCppTtsModelId | undefined;
  private readonly getAlignerModelId?: () => AudioCppAlignerModelId | undefined;
  private readonly fetchImpl: typeof fetch;
  private serverProcess: ChildProcess | null = null;
  private startingPromise: Promise<void> | null = null;
  private lastStderrTail = "";
  private activeConfigSignature = "";
  private activeTtsModelId: AudioCppTtsModelId = "kokoro-82m";

  constructor(options: AudioCppProviderOptions) {
    this.modelManager = options.modelManager;
    this.getPort = options.getPort;
    this.getBinaryPath = options.getBinaryPath;
    this.getTtsModelId = options.getTtsModelId;
    this.getAlignerModelId = options.getAlignerModelId;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private getPreferredTtsModelId(): AudioCppTtsModelId {
    return this.getTtsModelId?.() ?? "kokoro-82m";
  }

  private getPreferredAlignerModelId(): AudioCppAlignerModelId {
    return this.getAlignerModelId?.() ?? "mms-300m-aligner";
  }

  private async resolveInstalledTtsModel(): Promise<{
    modelId: AudioCppTtsModelId;
    modelPath: string;
  } | null> {
    const preferred = this.getPreferredTtsModelId();
    const candidates: AudioCppTtsModelId[] = [
      preferred,
      ...AUDIO_CPP_TTS_ORDER.filter((id) => id !== preferred),
    ];
    const resolved = await Promise.all(
      candidates.map(async (modelId) => ({
        modelId,
        modelPath: await this.modelManager.getModelPath(modelId),
      }))
    );
    const matched = resolved.find((item) => item.modelPath !== null);
    return matched?.modelPath
      ? { modelId: matched.modelId, modelPath: matched.modelPath }
      : null;
  }

  private async resolveInstalledAlignerModel(): Promise<{
    modelId: Exclude<AudioCppAlignerModelId, "none">;
    modelPath: string;
  } | null> {
    const preferred = this.getPreferredAlignerModelId();
    if (preferred === "none") {
      return null;
    }
    const candidates: Exclude<AudioCppAlignerModelId, "none">[] = [
      preferred,
      ...AUDIO_CPP_ALIGNER_ORDER.filter((id) => id !== preferred),
    ];
    const resolved = await Promise.all(
      candidates.map(async (modelId) => ({
        modelId,
        modelPath: await this.modelManager.getModelPath(modelId),
      }))
    );
    const matched = resolved.find((item) => item.modelPath !== null);
    return matched?.modelPath
      ? { modelId: matched.modelId, modelPath: matched.modelPath }
      : null;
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
    const ttsModel = await this.resolveInstalledTtsModel();
    if (!ttsModel) {
      return false;
    }
    const binaryPath = await this.modelManager.resolveAudioCppBinaryPath(
      this.getBinaryPath()
    );
    return Boolean(binaryPath && (await pathExists(binaryPath)));
  }

  private async runTrackedStartup(signal?: AbortSignal): Promise<void> {
    try {
      await this.startSidecarServer(signal);
    } finally {
      this.startingPromise = null;
    }
  }

  private async ensureServerRunning(signal?: AbortSignal): Promise<void> {
    if (await this.isHealthy(signal)) {
      return;
    }

    if (!this.startingPromise) {
      this.startingPromise = this.runTrackedStartup(signal);
    }

    await this.startingPromise;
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

  private async writeServerConfig(params: {
    aligner: {
      modelId: Exclude<AudioCppAlignerModelId, "none">;
      modelPath: string;
    } | null;
    port: number;
    tts: {
      modelId: AudioCppTtsModelId;
      modelPath: string;
    };
  }): Promise<string> {
    const ttsDir = path.join(this.modelManager.getModelsRoot(), "tts");
    await mkdir(ttsDir, { recursive: true });
    const configPath = path.join(ttsDir, "audiocpp-server.config.json");

    const ttsSpec = getTtsFamilySpec(params.tts.modelId);
    const voices = getAudioCppVoicesForModel(params.tts.modelId);
    const voicePresets: Record<string, { voice_id: string }> = {};
    for (const voice of voices) {
      voicePresets[voice.id] = { voice_id: voice.id };
    }

    const sessionOptions: Record<string, string> = {};
    if (ttsSpec.requiresEspeak) {
      const espeak = await discoverEspeakPaths();
      if (espeak.libraryPath) {
        sessionOptions.espeak_library_path = espeak.libraryPath;
      }
      if (espeak.dataPath) {
        sessionOptions.espeak_data_path = espeak.dataPath;
      }
    }

    const models: Record<string, unknown>[] = [
      {
        default_request_options: {
          speed: 1,
        },
        ...(ttsSpec.family === "piper_tts"
          ? {}
          : {
              default_voice_preset: {
                voice_id: ttsSpec.defaultVoice,
              },
              voice_presets: voicePresets,
            }),
        family: ttsSpec.family,
        id: ttsSpec.serverModelId,
        mode: "offline",
        path: params.tts.modelPath,
        ...(Object.keys(sessionOptions).length > 0
          ? { session_options: sessionOptions }
          : {}),
        task: "tts",
      },
    ];

    if (params.aligner) {
      const alignerSpec = getAlignerFamilySpec(params.aligner.modelId);
      models.push({
        family: alignerSpec.family,
        id: alignerSpec.serverModelId,
        mode: "offline",
        path: params.aligner.modelPath,
        task: "align",
      });
    }

    const threads = Math.max(2, Math.min(8, os.cpus().length));
    const config = {
      backend: resolveAudioCppBackend(),
      device: 0,
      host: "127.0.0.1",
      lazy_load: true,
      max_loaded_models: params.aligner ? 2 : 1,
      models,
      port: params.port,
      threads,
      ui: false,
      ui_management: false,
    };

    await writeFile(configPath, JSON.stringify(config, null, 2), "utf-8");
    return configPath;
  }

  private async startSidecarServer(signal?: AbortSignal): Promise<void> {
    const resolvedTts = await this.resolveInstalledTtsModel();
    if (!resolvedTts) {
      throw new Error(
        "No local audio.cpp TTS model is installed (or needs re-download). Open Settings → Model Registry and download a Speech (TTS) model such as Kokoro 82M."
      );
    }

    let binaryPath = await this.modelManager.resolveAudioCppBinaryPath(
      this.getBinaryPath()
    );
    if (!binaryPath) {
      binaryPath = await this.modelManager.ensureAudioCppRuntime(
        undefined,
        signal,
        resolvedTts.modelId
      );
    }

    if (!(await pathExists(binaryPath))) {
      throw new Error(
        `audio.cpp server binary not found at "${binaryPath}". Re-download a local TTS model in Settings → Model Registry or set a valid audiocpp_server path.`
      );
    }

    const port = this.getPort() || DEFAULT_AUDIO_CPP_PORT;
    const resolvedAligner = await this.resolveInstalledAlignerModel();
    const signature = `${binaryPath}|${port}|${resolvedTts.modelId}:${resolvedTts.modelPath}|${resolvedAligner ? `${resolvedAligner.modelId}:${resolvedAligner.modelPath}` : ""}`;

    if (this.serverProcess && this.activeConfigSignature !== signature) {
      await this.shutdown();
    }

    const configPath = await this.writeServerConfig({
      aligner: resolvedAligner,
      port,
      tts: resolvedTts,
    });

    this.lastStderrTail = "";
    this.activeConfigSignature = signature;
    this.activeTtsModelId = resolvedTts.modelId;

    const child = spawn(binaryPath, ["--config", configPath], {
      cwd: path.dirname(binaryPath),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const appendLog = (chunk: Buffer): void => {
      const text = chunk.toString("utf-8").trim();
      if (text) {
        this.lastStderrTail = `${this.lastStderrTail}\n${text}`.slice(-800);
      }
    };
    child.stderr?.on("data", appendLog);
    child.stdout?.on("data", appendLog);

    this.serverProcess = child;
    child.once("exit", () => {
      if (this.serverProcess === child) {
        this.serverProcess = null;
      }
    });

    const healthy = await this.pollUntilHealthy(
      Date.now() + SERVER_STARTUP_TIMEOUT_MS
    );
    if (!healthy) {
      await this.shutdown();
      const detail = this.lastStderrTail.trim();
      throw new Error(
        detail
          ? `audio.cpp server failed to start: ${detail}`
          : "audio.cpp server failed to start within 30s. Verify a local TTS model is installed in Settings → Model Registry."
      );
    }
  }

  listVoices(): Promise<VoiceProfile[]> {
    const activeModel = this.getPreferredTtsModelId();
    const voices = getAudioCppVoicesForModel(activeModel);
    return Promise.resolve(
      voices.map((voice) => ({
        ...voice,
        providerId: this.id,
      }))
    );
  }

  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    await this.ensureServerRunning(input.signal);

    const baseUrl = this.getBaseUrl();
    const activeTtsId = this.activeTtsModelId || this.getPreferredTtsModelId();
    const ttsSpec = getTtsFamilySpec(activeTtsId);
    const modelVoices = getAudioCppVoicesForModel(activeTtsId);
    const voiceId = modelVoices.some((v) => v.id === input.voiceId)
      ? input.voiceId
      : ttsSpec.defaultVoice;

    const requestBody: Record<string, unknown> = {
      input: input.text,
      model: ttsSpec.serverModelId,
      response_format: "wav",
      speed: input.speed,
      voice: voiceId,
    };

    if (ttsSpec.family === "kokoro_tts") {
      requestBody.options = {
        language: kokoroLanguageForVoice(voiceId),
      };
    }

    const speechResponse = await this.fetchImpl(`${baseUrl}/v1/audio/speech`, {
      body: JSON.stringify(requestBody),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
      signal: input.signal,
    });

    if (!speechResponse.ok) {
      const errorText = await speechResponse.text().catch(() => "");
      throw new Error(
        formatSynthesisError(
          speechResponse.status,
          errorText || speechResponse.statusText
        )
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

    // Forced alignment via active audio.cpp aligner (gracefully degrades to sentence-level on failure per SPEC §9)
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
    const resolvedAligner = await this.resolveInstalledAlignerModel();
    if (!resolvedAligner) {
      return null;
    }

    const alignerSpec = getAlignerFamilySpec(resolvedAligner.modelId);

    try {
      const alignerText =
        stripPunctuationForAligner(params.speakableText) ||
        params.speakableText;

      const formData = new FormData();
      const wavBlob = new Blob([params.audioData as Uint8Array<ArrayBuffer>], {
        type: params.mimeType,
      });
      formData.append("file", wavBlob, "sentence.wav");
      formData.append("model", alignerSpec.serverModelId);
      formData.append("text", alignerText);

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
    this.activeConfigSignature = "";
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
