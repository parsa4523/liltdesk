import { z } from "zod";

import type {
  AiStreamEvent,
  ChatMessageRecord,
  ChatThreadRecord,
  DiscoveredLocalModel,
  RagIndexStatus,
  ReadingContextSnapshot,
  RemoteProviderModel,
  SearchMode,
  SearchResultChunk,
} from "./types/ai";
import type {
  CanvasDocumentState,
  CanvasElementUpsertInput,
  CanvasMermaidInput,
  CanvasSceneSummary,
  CanvasSyncEvent,
} from "./types/canvas";
import type {
  AnnotationColor,
  IngestionProgressEvent,
  NormalizedRect,
  ParsedDocument,
  PdfAnnotation,
  RecentDocument,
  SpokenWordMapping,
} from "./types/document";
import type {
  AppSettings,
  ExportRequest,
  ExportResult,
  ProviderApiKeyId,
  SecretKeyStatus,
} from "./types/settings";
import type {
  LiveRangeEvent,
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
  ModelStorageInfo,
  SkipRules,
  SynthesizedAudio,
  TtsProviderId,
  VoiceProfile,
} from "./types/tts";

export const IPC_CHANNELS = {
  AGENT_BRIDGE_REPLY: "agent:bridge-reply",
  AI_CANCEL_STREAM: "ai:cancel-stream",
  AI_DISCOVER_LOCAL_MODELS: "ai:discover-local-models",
  AI_FETCH_PROVIDER_MODELS: "ai:fetch-provider-models",
  AI_MESSAGES_LIST: "ai:messages-list",
  AI_RAG_INDEX: "ai:rag-index",
  AI_RAG_SET_DISABLED: "ai:rag-set-disabled",
  AI_RAG_STATUS: "ai:rag-status",
  AI_SEARCH: "ai:search",
  AI_SEND_MESSAGE: "ai:send-message",
  AI_THREADS_CREATE: "ai:threads-create",
  AI_THREADS_DELETE: "ai:threads-delete",
  AI_THREADS_LIST: "ai:threads-list",
  AI_THREADS_LIST_RECENT: "ai:threads-list-recent",
  AI_THREADS_RENAME: "ai:threads-rename",
  APP_INFO: "app:info",
  CANVAS_CLOSE_DETACHED: "canvas:close-detached",
  CANVAS_LOAD: "canvas:load",
  CANVAS_OPEN_DETACHED: "canvas:open-detached",
  CANVAS_SAVE: "canvas:save",
  DOC_ANNOTATIONS_CREATE: "doc:annotations-create",
  DOC_ANNOTATIONS_DELETE: "doc:annotations-delete",
  DOC_ANNOTATIONS_LIST: "doc:annotations-list",
  DOC_GET_SKIP_RULES: "doc:get-skip-rules",
  DOC_LIST_RECENT: "doc:list-recent",
  DOC_OPEN: "doc:open",
  DOC_PICK_FILE: "doc:pick-file",
  DOC_READ_BYTES: "doc:read-bytes",
  DOC_RUN_OCR_PAGE: "doc:run-ocr-page",
  DOC_SET_SKIP_RULES: "doc:set-skip-rules",
  DOC_UPDATE_PROGRESS: "doc:update-progress",
  EVT_AGENT_COMMAND: "evt:agent-command",
  EVT_AI_STREAM: "evt:ai-stream",
  EVT_CANVAS_SYNC: "evt:canvas-sync",
  EVT_DOCUMENT_UPDATED: "evt:document-updated",
  EVT_INGESTION_PROGRESS: "evt:ingestion-progress",
  EVT_MODEL_DOWNLOAD: "evt:model-download",
  EVT_RAG_STATUS: "evt:rag-status",
  EVT_TTS_LIVE_RANGE: "evt:tts-live-range",
  EVT_WINDOW_STATE: "evt:window-state",
  EXPORT_DOCUMENT: "export:document",
  MODELS_CANCEL_DOWNLOAD: "models:cancel-download",
  MODELS_DELETE: "models:delete",
  MODELS_DOWNLOAD: "models:download",
  MODELS_GET_STORAGE_INFO: "models:get-storage-info",
  MODELS_LIST: "models:list",
  MODELS_OPEN_STORAGE_DIR: "models:open-storage-dir",
  MODELS_PICK_STORAGE_DIR: "models:pick-storage-dir",
  MODELS_SET_STORAGE_DIR: "models:set-storage-dir",
  SECRETS_DELETE: "secrets:delete",
  SECRETS_SET: "secrets:set",
  SECRETS_STATUS: "secrets:status",
  SETTINGS_GET: "settings:get",
  SETTINGS_UPDATE: "settings:update",
  TTS_CANCEL_SYNTHESIS: "tts:cancel-synthesis",
  TTS_CLEAR_CACHE: "tts:clear-cache",
  TTS_LIST_VOICES: "tts:list-voices",
  TTS_SPEAK_LIVE: "tts:speak-live",
  TTS_STOP_LIVE: "tts:stop-live",
  TTS_SYNTHESIZE: "tts:synthesize",
  WINDOW_STATE: "window:state",
} as const;

export type AgentUiCommand =
  | {
      correlationId: string;
      type: "get_reading_context";
    }
  | {
      correlationId: string;
      type: "inspect_page_visual";
      pageNumber: number;
      regionBbox?: NormalizedRect;
    }
  | {
      correlationId: string;
      type: "navigate_to_location";
      pageNumber: number;
      sentenceId?: string;
      flashHighlight?: boolean;
    }
  | {
      correlationId: string;
      type: "annotation_created";
      annotation: PdfAnnotation;
    }
  | {
      correlationId: string;
      type: "control_tts";
      action: "play" | "pause" | "resume" | "jump" | "speak_explanation";
      sentenceId?: string;
      text?: string;
    }
  | {
      correlationId: string;
      type: "canvas_get_scene";
      includeSnapshot: boolean;
    }
  | {
      correlationId: string;
      type: "canvas_upsert_elements";
      input: CanvasElementUpsertInput;
    }
  | {
      correlationId: string;
      type: "canvas_create_from_mermaid";
      input: CanvasMermaidInput;
    };

// Zod validators for IPC payloads
export const NormalizedRectSchema = z.object({
  h: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const OpenDocumentPayloadSchema = z.object({
  filePath: z.string().min(1),
});

export const UpdateProgressPayloadSchema = z.object({
  documentHash: z.string().min(1),
  lastPage: z.number().int().min(1),
  lastSentenceId: z.string().optional(),
});

export const CreateAnnotationPayloadSchema = z.object({
  author: z.enum(["user", "agent"]),
  color: z.enum(["amber", "sky", "emerald", "rose", "violet"]),
  documentHash: z.string().min(1),
  note: z.string().optional(),
  pageNumber: z.number().int().min(1),
  quote: z.string().optional(),
  rects: z.array(NormalizedRectSchema),
  sentenceIds: z.array(z.string()),
});

export const SpokenWordMappingSchema = z.object({
  sourceEndChar: z.number().int().min(0),
  sourceStartChar: z.number().int().min(0),
  sourceWordIndex: z.number().int().min(0).optional(),
  spokenEndChar: z.number().int().min(0),
  spokenIndex: z.number().int().min(0),
  spokenStartChar: z.number().int().min(0),
  spokenWord: z.string(),
});

export const TtsCancelSynthesisPayloadSchema = z.object({
  requestId: z.string().min(1),
});

export const TtsSynthesizePayloadSchema = z.object({
  documentHash: z.string().optional(),
  providerId: z.enum([
    "audio-cpp",
    "elevenlabs",
    "cartesia",
    "openai",
    "openai-compatible",
    "macos-native",
    "edge-tts",
  ]),
  rawText: z.string().optional(),
  requestId: z.string().min(1).optional(),
  sentenceId: z.string().optional(),
  speed: z.number().min(0.5).max(3),
  text: z.string().min(1),
  voiceId: z.string().min(1),
  wordMap: z.array(SpokenWordMappingSchema).optional(),
});

export const SendMessagePayloadSchema = z.object({
  canvasSnapshotPngBase64: z.string().optional(),
  canvasSummary: z.custom<CanvasSceneSummary>().optional(),
  documentHash: z.string().min(1),
  includeCanvasContext: z.boolean().optional(),
  prompt: z.string().min(1),
  readingContext: z.custom<ReadingContextSnapshot>(),
  requestId: z.string().min(1).optional(),
  threadId: z.string().min(1),
});

export interface WindowChromeState {
  isFullScreen: boolean;
  isMaximized: boolean;
  platform: string;
}

export interface AppInfo {
  arch: string;
  electron: string;
  name: string;
  platform: string;
  version: string;
}

export interface DesktopApi {
  getAppInfo: () => Promise<AppInfo>;
  getWindowState: () => Promise<WindowChromeState>;

  // Documents
  pickPdfFile: () => Promise<string | null>;
  openDocument: (filePath: string) => Promise<ParsedDocument>;
  readDocumentBytes: (filePath: string) => Promise<Uint8Array>;
  listRecentDocuments: () => Promise<RecentDocument[]>;
  updateReadingProgress: (input: {
    documentHash: string;
    lastPage: number;
    lastSentenceId?: string;
  }) => Promise<void>;
  runOcrForPage: (input: {
    documentHash: string;
    pageNumber: number;
    imagePngBytes: Uint8Array;
  }) => Promise<ParsedDocument>;
  listAnnotations: (documentHash: string) => Promise<PdfAnnotation[]>;
  createAnnotation: (input: {
    documentHash: string;
    pageNumber: number;
    sentenceIds: string[];
    rects: NormalizedRect[];
    color: AnnotationColor;
    note?: string;
    quote?: string;
    author: "user" | "agent";
  }) => Promise<PdfAnnotation>;
  deleteAnnotation: (
    documentHash: string,
    annotationId: string
  ) => Promise<void>;
  getDocumentSkipRules: (documentHash: string) => Promise<SkipRules>;
  setDocumentSkipRules: (
    documentHash: string,
    rules: SkipRules
  ) => Promise<SkipRules>;

  // Settings & Secrets
  getSettings: () => Promise<AppSettings>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  getSecretStatuses: () => Promise<SecretKeyStatus>;
  setSecretKey: (provider: ProviderApiKeyId, value: string) => Promise<void>;
  deleteSecretKey: (provider: ProviderApiKeyId) => Promise<void>;

  // TTS & Model Manager
  listVoices: (providerId?: TtsProviderId) => Promise<VoiceProfile[]>;
  synthesizeSpeech: (input: {
    providerId: TtsProviderId;
    text: string;
    rawText?: string;
    voiceId: string;
    speed: number;
    documentHash?: string;
    sentenceId?: string;
    requestId?: string;
    wordMap?: SpokenWordMapping[];
  }) => Promise<SynthesizedAudio>;
  cancelTtsSynthesis: (requestId: string) => Promise<void>;
  speakLiveTts: (input: {
    utteranceId: string;
    sentenceId?: string;
    text: string;
    voiceId: string;
    speed: number;
  }) => Promise<void>;
  stopLiveTts: () => Promise<void>;
  clearTtsCache: (documentHash?: string) => Promise<void>;
  listLocalModels: () => Promise<LocalModelInfo[]>;
  downloadLocalModel: (modelId: LocalModelId) => Promise<LocalModelInfo>;
  cancelLocalModelDownload: (modelId: LocalModelId) => Promise<boolean>;
  deleteLocalModel: (modelId: LocalModelId) => Promise<void>;
  getModelStorageInfo: () => Promise<ModelStorageInfo>;
  pickModelStorageDir: () => Promise<string | null>;
  setModelStorageDir: (input: {
    directory: string | null;
    moveExisting?: boolean;
  }) => Promise<{
    models: LocalModelInfo[];
    settings: AppSettings;
    storage: ModelStorageInfo;
  }>;
  openModelStorageDir: (directory?: string) => Promise<void>;

  // AI & RAG
  discoverLocalModels: () => Promise<DiscoveredLocalModel[]>;
  fetchProviderModels: (
    forceRefresh?: boolean
  ) => Promise<RemoteProviderModel[]>;
  getRagStatus: (documentHash: string) => Promise<RagIndexStatus>;
  indexDocumentForRag: (
    documentHash: string,
    forceReindex?: boolean
  ) => Promise<RagIndexStatus>;
  setRagDisabled: (documentHash: string, disabled: boolean) => Promise<void>;
  searchDocument: (input: {
    documentHash: string;
    query: string;
    mode: SearchMode;
    sectionId?: string;
    limit?: number;
  }) => Promise<SearchResultChunk[]>;
  listChatThreads: (documentHash: string) => Promise<ChatThreadRecord[]>;
  listRecentChatThreads: (limit?: number) => Promise<ChatThreadRecord[]>;
  createChatThread: (
    documentHash: string,
    title?: string
  ) => Promise<ChatThreadRecord>;
  renameChatThread: (
    documentHash: string,
    threadId: string,
    title: string
  ) => Promise<ChatThreadRecord | null>;
  deleteChatThread: (documentHash: string, threadId: string) => Promise<void>;
  listChatMessages: (
    documentHash: string,
    threadId: string
  ) => Promise<ChatMessageRecord[]>;
  sendChatMessage: (input: {
    requestId?: string;
    documentHash: string;
    threadId: string;
    prompt: string;
    readingContext: ReadingContextSnapshot;
    includeCanvasContext?: boolean;
    canvasSnapshotPngBase64?: string;
    canvasSummary?: CanvasSceneSummary;
  }) => Promise<{ requestId: string }>;
  cancelChatStream: (requestId: string) => Promise<void>;

  // Canvas & Detached Window
  loadCanvas: (documentHash: string) => Promise<CanvasDocumentState>;
  saveCanvas: (
    state: CanvasDocumentState,
    sourceWindow: "main" | "detached"
  ) => Promise<void>;
  openDetachedCanvas: (documentHash: string) => Promise<void>;
  closeDetachedCanvas: () => Promise<void>;

  // Agent UI command bridge reply
  replyAgentCommand: (
    correlationId: string,
    payload: { ok: boolean; data?: unknown; error?: string }
  ) => Promise<void>;

  // Export
  exportDocument: (request: ExportRequest) => Promise<ExportResult>;

  // Push event subscriptions (each returns an unsubscribe fn)
  onDocumentUpdated: (handler: (doc: ParsedDocument) => void) => () => void;
  onIngestionProgress: (
    handler: (event: IngestionProgressEvent) => void
  ) => () => void;
  onRagStatus: (handler: (status: RagIndexStatus) => void) => () => void;
  onAiStream: (handler: (event: AiStreamEvent) => void) => () => void;
  onModelDownload: (
    handler: (event: ModelDownloadProgress) => void
  ) => () => void;
  onTtsLiveRange: (handler: (event: LiveRangeEvent) => void) => () => void;
  onCanvasSync: (handler: (event: CanvasSyncEvent) => void) => () => void;
  onAgentCommand: (handler: (command: AgentUiCommand) => void) => () => void;
  onWindowState: (handler: (state: WindowChromeState) => void) => () => void;
}
