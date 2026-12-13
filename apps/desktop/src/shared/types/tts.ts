export type TimestampSupport =
  | "word"
  | "aligned"
  | "predicted"
  | "live-range"
  | "none";

export type TtsProviderId =
  | "audio-cpp"
  | "elevenlabs"
  | "cartesia"
  | "openai"
  | "openai-compatible"
  | "macos-native"
  | "edge-tts";

export interface VoiceProfile {
  id: string;
  providerId: TtsProviderId;
  name: string;
  language: string;
  gender?: "female" | "male" | "neutral";
  previewText?: string;
  isLocal: boolean;
}

export interface WordTiming {
  word: string;
  /** Character offset in the PDF sentence's rawText. */
  startChar: number;
  endChar: number;
  startMs: number;
  endMs: number;
}

export interface TtsCapabilities {
  timestampSupport: TimestampSupport;
  isLocal: boolean;
  supportsStreaming: boolean;
  /** True if predicted timestamps have passed local accuracy validation. */
  predictedValidated?: boolean;
}

export interface TtsSynthesizeInput {
  text: string;
  rawText?: string;
  voiceId: string;
  speed: number;
  signal: AbortSignal;
  documentHash?: string;
  sentenceId?: string;
}

export interface SynthesizedAudio {
  audioData: Uint8Array;
  mimeType: string;
  sampleRate?: number;
  durationMs: number;
  timestampSupport: TimestampSupport;
  wordTimings?: WordTiming[];
  fromCache?: boolean;
}

export interface SyncedTTSProvider {
  readonly id: TtsProviderId;
  readonly name: string;
  readonly capabilities: TtsCapabilities;
  listVoices: () => Promise<VoiceProfile[]>;
  synthesize: (input: TtsSynthesizeInput) => Promise<SynthesizedAudio>;
  isAvailable: () => Promise<boolean>;
}

export interface SkipRules {
  skipHeadersFooters: boolean;
  skipPageNumbers: boolean;
  skipFootnotes: boolean;
  skipCaptions: boolean;
  skipTables: boolean;
  skipReferences: boolean;
  skipCodeAndMath: boolean;
  speakMathPlaceholder: boolean;
}

export interface PronunciationEntry {
  id: string;
  term: string;
  replacement: string;
  caseSensitive: boolean;
}

export interface TtsPlaybackState {
  isPlaying: boolean;
  isLoading: boolean;
  isPaused: boolean;
  activeSentenceId: string | null;
  activePageNumber: number | null;
  activeWordRange: { startChar: number; endChar: number } | null;
  providerId: TtsProviderId;
  voiceId: string;
  speed: number;
  autoFollow: boolean;
  listenMode: boolean;
  speakingExplanation: boolean;
  error: string | null;
}

export type AudioCppTtsModelId =
  | "kokoro-82m"
  | "kokoro-82m-bf16"
  | "piper-lessac-medium"
  | "kitten-tts-mini";

export type AudioCppAlignerModelId =
  | "mms-300m-aligner"
  | "qwen3-forced-aligner"
  | "none";

export type LocalModelId =
  | AudioCppTtsModelId
  | Exclude<AudioCppAlignerModelId, "none">
  | "bge-small-en-v1.5"
  | "nomic-embed-text-v1.5"
  | "docling-layout-heron";

export type LocalModelCategory = "tts" | "aligner" | "embedding" | "layout";

export interface LocalModelInfo {
  id: LocalModelId;
  name: string;
  category: LocalModelCategory;
  sizeMb: number;
  sizeBytesOnDisk?: number;
  license: string;
  description: string;
  installed: boolean;
  invalidReason?: string;
  localPath?: string;
  sha256?: string;
  downloadUrl: string;
  requiresConversion?: boolean;
  quantization?: string;
  runtime?: "audio.cpp" | "onnx";
  languages?: string;
  recommended?: boolean;
}

export interface ModelStorageSubdirInfo {
  key: "tts" | "embeddings" | "layout" | "ocr";
  label: string;
  path: string;
  sizeBytes: number;
  fileCount: number;
}

export interface ModelStorageInfo {
  modelsDir: string;
  defaultModelsDir: string;
  isCustom: boolean;
  totalSizeBytes: number;
  audioCppRuntimeInstalled: boolean;
  audioCppBinaryPath?: string;
  subdirectories: ModelStorageSubdirInfo[];
}

export interface ModelDownloadProgress {
  modelId: LocalModelId;
  status:
    | "downloading"
    | "verifying"
    | "converting"
    | "complete"
    | "error"
    | "cancelled";
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  message?: string;
}

export interface LiveRangeEvent {
  utteranceId: string;
  sentenceId?: string;
  startChar: number;
  endChar: number;
  word: string;
  finished?: boolean;
}
