import type { SpokenWordMapping } from "../../shared/types/document";
import type {
  AppSettings,
  ProviderApiKeyId,
} from "../../shared/types/settings";
import type {
  LiveRangeEvent,
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsProviderId,
  VoiceProfile,
} from "../../shared/types/tts";
import { buildTtsCacheKey, TtsAudioCache } from "./cache";
import type { TtsCacheStats } from "./cache";
import { ModelManager } from "./model-manager";
import { AudioCppProvider } from "./providers/audio-cpp";
import { remapWordTimingsToSource } from "./providers/audio-utils";
import { CartesiaProvider } from "./providers/cartesia";
import { EdgeTtsProvider } from "./providers/edge-tts";
import { ElevenLabsProvider } from "./providers/elevenlabs";
import { MacOsNativeTtsProvider } from "./providers/macos-native";
import type { LiveSpeakInput } from "./providers/macos-native";
import { OpenAiCompatibleTtsProvider } from "./providers/openai-compatible";
import { OpenAiSpeechProvider } from "./providers/openai-speech";

export interface TtsServiceOptions {
  fetchImpl?: typeof fetch;
  getApiKey: (
    provider: ProviderApiKeyId
  ) => Promise<string | null> | string | null;
  getModelsRoot?: () => string;
  getSettings: () => AppSettings;
  resourcesPath?: string;
  swiftSourcePath?: string;
  userDataPath: string;
}

export interface TtsSynthesizeRequest {
  documentHash?: string;
  providerId: TtsProviderId;
  rawText?: string;
  sentenceId?: string;
  signal?: AbortSignal;
  speed: number;
  text: string;
  voiceId: string;
  wordMap?: SpokenWordMapping[];
}

const isAudioCppModel = (modelId: LocalModelId): boolean =>
  modelId === "kokoro-82m" ||
  modelId === "kokoro-82m-bf16" ||
  modelId === "piper-lessac-medium" ||
  modelId === "kitten-tts-mini" ||
  modelId === "mms-300m-aligner" ||
  modelId === "qwen3-forced-aligner";

export class TtsService {
  private readonly getSettings: () => AppSettings;
  private readonly cache: TtsAudioCache;
  private readonly modelManager: ModelManager;
  private readonly audioCppProvider: AudioCppProvider;
  private readonly macOsNativeProvider: MacOsNativeTtsProvider;
  private readonly providers: ReadonlyMap<TtsProviderId, SyncedTTSProvider>;

  constructor(options: TtsServiceOptions) {
    this.getSettings = options.getSettings;

    const initialSettings = options.getSettings();
    this.cache = new TtsAudioCache({
      limitMb: initialSettings.tts.diskCacheLimitMb,
      userDataPath: options.userDataPath,
    });

    this.modelManager = new ModelManager({
      fetchImpl: options.fetchImpl,
      getAudioCppBinaryOverride: () =>
        this.getSettings().tts.audioCppBinaryPath,
      getModelsRoot: options.getModelsRoot,
      resourcesPath: options.resourcesPath,
      userDataPath: options.userDataPath,
    });

    this.audioCppProvider = new AudioCppProvider({
      fetchImpl: options.fetchImpl,
      getAlignerModelId: () => this.getSettings().tts.audioCppAlignerModelId,
      getBinaryPath: () => this.getSettings().tts.audioCppBinaryPath,
      getPort: () => this.getSettings().tts.audioCppPort,
      getTtsModelId: () => this.getSettings().tts.audioCppTtsModelId,
      modelManager: this.modelManager,
    });

    this.macOsNativeProvider = new MacOsNativeTtsProvider({
      swiftSourcePath: options.swiftSourcePath,
      userDataPath: options.userDataPath,
    });

    const elevenLabsProvider = new ElevenLabsProvider({
      getApiKey: () => options.getApiKey("elevenlabs"),
    });

    const cartesiaProvider = new CartesiaProvider({
      getApiKey: () => options.getApiKey("cartesia"),
    });

    const edgeTtsProvider = new EdgeTtsProvider();

    const openAiSpeechProvider = new OpenAiSpeechProvider({
      getApiKey: () => options.getApiKey("openai"),
    });

    const openAiCompatibleProvider = new OpenAiCompatibleTtsProvider({
      fetchImpl: options.fetchImpl,
      getApiKey: () => options.getApiKey("custom-tts"),
      getBaseUrl: () => this.getSettings().tts.openAiCompatibleBaseUrl,
      getModel: () => this.getSettings().tts.openAiCompatibleModel,
    });

    this.providers = new Map<TtsProviderId, SyncedTTSProvider>([
      ["audio-cpp", this.audioCppProvider],
      ["elevenlabs", elevenLabsProvider],
      ["cartesia", cartesiaProvider],
      ["edge-tts", edgeTtsProvider],
      ["openai", openAiSpeechProvider],
      ["openai-compatible", openAiCompatibleProvider],
      ["macos-native", this.macOsNativeProvider],
    ]);
  }

  getProvider(providerId: TtsProviderId): SyncedTTSProvider {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Unsupported TTS provider: ${providerId}`);
    }
    return provider;
  }

  getModelManager(): ModelManager {
    return this.modelManager;
  }

  getCache(): TtsAudioCache {
    return this.cache;
  }

  async listVoices(providerId?: TtsProviderId): Promise<VoiceProfile[]> {
    if (providerId) {
      return this.getProvider(providerId).listVoices();
    }

    const batches = await Promise.all(
      [...this.providers.values()].map(async (provider) => {
        try {
          return await provider.listVoices();
        } catch {
          return [] as VoiceProfile[];
        }
      })
    );

    return batches.flat();
  }

  async synthesize(request: TtsSynthesizeRequest): Promise<SynthesizedAudio> {
    const settings = this.getSettings();
    this.cache.setLimitMb(settings.tts.diskCacheLimitMb);

    const provider = this.getProvider(request.providerId);
    const cacheKey = request.sentenceId
      ? buildTtsCacheKey({
          documentHash: request.documentHash,
          providerId: request.providerId,
          sentenceId: request.sentenceId,
          speed: request.speed,
          text: request.text,
          voiceId: request.voiceId,
        })
      : null;

    if (cacheKey) {
      const cached = await this.cache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const signal = request.signal ?? new AbortController().signal;
    const synthesized = await provider.synthesize({
      documentHash: request.documentHash,
      rawText: request.rawText,
      sentenceId: request.sentenceId,
      signal,
      speed: request.speed,
      text: request.text,
      voiceId: request.voiceId,
    });

    // Remap aligned timings from `speakableText` coordinates back to `rawText` offsets
    let result = synthesized;
    if (
      synthesized.timestampSupport === "aligned" &&
      synthesized.wordTimings &&
      synthesized.wordTimings.length > 0 &&
      request.wordMap &&
      request.wordMap.length > 0
    ) {
      result = {
        ...synthesized,
        wordTimings: remapWordTimingsToSource(
          synthesized.wordTimings,
          request.wordMap,
          request.rawText
        ),
      };
    }

    if (cacheKey && result.audioData.byteLength > 0) {
      await this.cache.set(cacheKey, result);
    }

    return result;
  }

  async speakLive(
    input: LiveSpeakInput,
    onRange: (event: LiveRangeEvent) => void
  ): Promise<void> {
    await this.macOsNativeProvider.speakLive(input, onRange);
  }

  stopLive(): void {
    this.macOsNativeProvider.stopLive();
  }

  async clearCache(documentHash?: string): Promise<void> {
    await this.cache.clear(documentHash);
  }

  getCacheStats(): TtsCacheStats {
    return this.cache.getStats();
  }

  listModels(): Promise<LocalModelInfo[]> {
    return this.modelManager.listModels();
  }

  cancelModelDownload(modelId: LocalModelId): boolean {
    return this.modelManager.cancelDownload(modelId);
  }

  async downloadModel(
    modelId: LocalModelId,
    onProgress?: (progress: ModelDownloadProgress) => void,
    signal?: AbortSignal
  ): Promise<LocalModelInfo> {
    const info = await this.modelManager.downloadModel(
      modelId,
      onProgress,
      signal
    );
    if (isAudioCppModel(modelId)) {
      await this.audioCppProvider.shutdown();
    }
    return info;
  }

  async deleteModel(modelId: LocalModelId): Promise<void> {
    if (isAudioCppModel(modelId)) {
      await this.audioCppProvider.shutdown();
    }
    await this.modelManager.deleteModel(modelId);
  }

  async restartAudioCpp(): Promise<void> {
    await this.audioCppProvider.shutdown();
  }

  async shutdown(): Promise<void> {
    this.macOsNativeProvider.stopLive();
    await Promise.all([
      this.audioCppProvider.shutdown(),
      this.cache.flushPendingDeletes(),
    ]);
  }
}
