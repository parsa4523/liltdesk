import type { EmbeddingProfileConfig, ModelProfileConfig } from "./ai";
import type { CanvasDisplayMode } from "./canvas";
import type {
  AudioCppAlignerModelId,
  AudioCppTtsModelId,
  PronunciationEntry,
  SkipRules,
  TtsProviderId,
} from "./tts";

export type ProviderApiKeyId =
  | "openai"
  | "anthropic"
  | "google"
  | "openrouter"
  | "elevenlabs"
  | "cartesia"
  | "custom-llm"
  | "custom-tts";

export type SecretKeyStatus = Record<ProviderApiKeyId, boolean>;

export interface AppSettings {
  theme: "dark" | "light" | "system";
  chatModel: ModelProfileConfig;
  visionModel: ModelProfileConfig;
  embeddingModel: EmbeddingProfileConfig;
  tts: {
    providerId: TtsProviderId;
    voiceId: string;
    speed: number;
    openAiCompatibleBaseUrl: string;
    openAiCompatibleModel: string;
    audioCppPort: number;
    audioCppBinaryPath?: string;
    audioCppTtsModelId?: AudioCppTtsModelId;
    audioCppAlignerModelId?: AudioCppAlignerModelId;
    diskCacheLimitMb: number;
    defaultSkipRules: SkipRules;
    pronunciationDictionary: PronunciationEntry[];
    askAndResumeEnabled: boolean;
    speakExplanationsAloud: boolean;
  };
  canvas: {
    preferredRevealMode: CanvasDisplayMode;
    autoRevealOnAiWrite: boolean;
  };
  rag: {
    autoIndexOnFirstAiUse: boolean;
    disableByDefaultOverPages: number;
    enableRerank: boolean;
  };
  ocr: {
    enabled: boolean;
    languages: string[];
  };
  storage: {
    modelsDir?: string;
  };
}

export const DEFAULT_SKIP_RULES: SkipRules = {
  skipCaptions: false,
  skipCodeAndMath: false,
  skipFootnotes: true,
  skipHeadersFooters: true,
  skipPageNumbers: true,
  skipReferences: false,
  skipTables: false,
  speakMathPlaceholder: true,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  canvas: {
    autoRevealOnAiWrite: true,
    preferredRevealMode: "floating",
  },
  chatModel: {
    modelId: "claude-sonnet-4-20250514",
    provider: "anthropic",
    supportsVision: true,
    temperature: 0.3,
  },
  embeddingModel: {
    dimensions: 384,
    modelId: "Xenova/bge-small-en-v1.5",
    provider: "local-onnx",
  },
  ocr: {
    enabled: true,
    languages: ["en-US"],
  },
  rag: {
    autoIndexOnFirstAiUse: true,
    disableByDefaultOverPages: 300,
    enableRerank: true,
  },
  storage: {},
  theme: "dark",
  tts: {
    askAndResumeEnabled: true,
    audioCppAlignerModelId: "mms-300m-aligner",
    audioCppPort: 8172,
    audioCppTtsModelId: "kokoro-82m",
    defaultSkipRules: DEFAULT_SKIP_RULES,
    diskCacheLimitMb: 1024,
    openAiCompatibleBaseUrl: "http://127.0.0.1:8880/v1",
    openAiCompatibleModel: "kokoro",
    pronunciationDictionary: [
      {
        caseSensitive: false,
        id: "default-1",
        replacement: "archive",
        term: "arXiv",
      },
      {
        caseSensitive: false,
        id: "default-2",
        replacement: "lay-tech",
        term: "LaTeX",
      },
      {
        caseSensitive: true,
        id: "default-3",
        replacement: "R L H F",
        term: "RLHF",
      },
    ],
    providerId: "macos-native",
    speakExplanationsAloud: false,
    speed: 1,
    voiceId: "com.apple.voice.compact.en-US.Samantha",
  },
  visionModel: {
    modelId: "claude-sonnet-4-20250514",
    provider: "anthropic",
    supportsVision: true,
    temperature: 0.2,
  },
};

export type ExportFormat = "markdown" | "obsidian" | "png" | "svg";

export interface ExportRequest {
  documentHash: string;
  format: ExportFormat;
  includeAnnotations: boolean;
  includeChatHistory: boolean;
  includeCanvas: boolean;
  canvasSvgOrPngBase64?: string;
}

export interface ExportResult {
  canceled: boolean;
  outputPath?: string;
  bytesWritten?: number;
}
