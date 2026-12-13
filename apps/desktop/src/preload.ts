import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";

import { IPC_CHANNELS } from "./shared/ipc";
import type {
  AgentUiCommand,
  DesktopApi,
  WindowChromeState,
} from "./shared/ipc";
import type { AiStreamEvent, RagIndexStatus } from "./shared/types/ai";
import type { CanvasSyncEvent } from "./shared/types/canvas";
import type {
  IngestionProgressEvent,
  ParsedDocument,
} from "./shared/types/document";
import type { LiveRangeEvent, ModelDownloadProgress } from "./shared/types/tts";

const subscribe = <T>(
  channel: string,
  handler: (payload: T) => void
): (() => void) => {
  const listener = (_event: IpcRendererEvent, payload: T) => {
    handler(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
};

const api: DesktopApi = {
  cancelChatStream: (requestId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_CANCEL_STREAM, { requestId }),
  cancelLocalModelDownload: (modelId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_CANCEL_DOWNLOAD, { modelId }),
  cancelTtsSynthesis: (requestId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TTS_CANCEL_SYNTHESIS, { requestId }),
  clearTtsCache: (documentHash) =>
    ipcRenderer.invoke(IPC_CHANNELS.TTS_CLEAR_CACHE, { documentHash }),
  closeDetachedCanvas: () =>
    ipcRenderer.invoke(IPC_CHANNELS.CANVAS_CLOSE_DETACHED),
  createAnnotation: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_ANNOTATIONS_CREATE, input),
  createChatThread: (documentHash, title) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_THREADS_CREATE, {
      documentHash,
      title,
    }),
  deleteAnnotation: (documentHash, annotationId) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_ANNOTATIONS_DELETE, {
      annotationId,
      documentHash,
    }),
  deleteChatThread: (documentHash, threadId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_THREADS_DELETE, {
      documentHash,
      threadId,
    }),
  deleteLocalModel: (modelId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_DELETE, { modelId }),
  deleteSecretKey: (provider) =>
    ipcRenderer.invoke(IPC_CHANNELS.SECRETS_DELETE, { provider }),
  discoverLocalModels: () =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_DISCOVER_LOCAL_MODELS),
  downloadLocalModel: (modelId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_DOWNLOAD, { modelId }),
  exportDocument: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXPORT_DOCUMENT, request),
  fetchProviderModels: (forceRefresh) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_FETCH_PROVIDER_MODELS, {
      forceRefresh,
    }),
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.APP_INFO),
  getDocumentSkipRules: (documentHash) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_GET_SKIP_RULES, { documentHash }),
  getModelStorageInfo: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_GET_STORAGE_INFO),
  getRagStatus: (documentHash) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_RAG_STATUS, { documentHash }),
  getSecretStatuses: () => ipcRenderer.invoke(IPC_CHANNELS.SECRETS_STATUS),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  getWindowState: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_STATE),
  indexDocumentForRag: (documentHash, forceReindex) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_RAG_INDEX, {
      documentHash,
      forceReindex,
    }),
  listAnnotations: (documentHash) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_ANNOTATIONS_LIST, { documentHash }),
  listChatMessages: (documentHash, threadId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_MESSAGES_LIST, {
      documentHash,
      threadId,
    }),
  listChatThreads: (documentHash) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_THREADS_LIST, { documentHash }),
  listLocalModels: () => ipcRenderer.invoke(IPC_CHANNELS.MODELS_LIST),
  listRecentChatThreads: (limit) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_THREADS_LIST_RECENT, { limit }),
  listRecentDocuments: () => ipcRenderer.invoke(IPC_CHANNELS.DOC_LIST_RECENT),
  listVoices: (providerId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TTS_LIST_VOICES, { providerId }),
  loadCanvas: (documentHash) =>
    ipcRenderer.invoke(IPC_CHANNELS.CANVAS_LOAD, { documentHash }),
  onAgentCommand: (handler) =>
    subscribe<AgentUiCommand>(IPC_CHANNELS.EVT_AGENT_COMMAND, handler),
  onAiStream: (handler) =>
    subscribe<AiStreamEvent>(IPC_CHANNELS.EVT_AI_STREAM, handler),
  onCanvasSync: (handler) =>
    subscribe<CanvasSyncEvent>(IPC_CHANNELS.EVT_CANVAS_SYNC, handler),
  onDocumentUpdated: (handler) =>
    subscribe<ParsedDocument>(IPC_CHANNELS.EVT_DOCUMENT_UPDATED, handler),
  onIngestionProgress: (handler) =>
    subscribe<IngestionProgressEvent>(
      IPC_CHANNELS.EVT_INGESTION_PROGRESS,
      handler
    ),
  onModelDownload: (handler) =>
    subscribe<ModelDownloadProgress>(IPC_CHANNELS.EVT_MODEL_DOWNLOAD, handler),
  onRagStatus: (handler) =>
    subscribe<RagIndexStatus>(IPC_CHANNELS.EVT_RAG_STATUS, handler),
  onTtsLiveRange: (handler) =>
    subscribe<LiveRangeEvent>(IPC_CHANNELS.EVT_TTS_LIVE_RANGE, handler),
  onWindowState: (handler) =>
    subscribe<WindowChromeState>(IPC_CHANNELS.EVT_WINDOW_STATE, handler),
  openDetachedCanvas: (documentHash) =>
    ipcRenderer.invoke(IPC_CHANNELS.CANVAS_OPEN_DETACHED, { documentHash }),
  openDocument: (filePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_OPEN, { filePath }),
  openModelStorageDir: (directory) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_OPEN_STORAGE_DIR, { directory }),
  pickModelStorageDir: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_PICK_STORAGE_DIR),
  pickPdfFile: () => ipcRenderer.invoke(IPC_CHANNELS.DOC_PICK_FILE),
  readDocumentBytes: (filePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_READ_BYTES, { filePath }),
  renameChatThread: (documentHash, threadId, title) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_THREADS_RENAME, {
      documentHash,
      threadId,
      title,
    }),
  replyAgentCommand: (correlationId, payload) =>
    ipcRenderer.invoke(IPC_CHANNELS.AGENT_BRIDGE_REPLY, {
      correlationId,
      payload,
    }),
  runOcrForPage: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_RUN_OCR_PAGE, input),
  saveCanvas: (state, sourceWindow) =>
    ipcRenderer.invoke(IPC_CHANNELS.CANVAS_SAVE, { sourceWindow, state }),
  searchDocument: (input) => ipcRenderer.invoke(IPC_CHANNELS.AI_SEARCH, input),
  sendChatMessage: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_SEND_MESSAGE, input),
  setDocumentSkipRules: (documentHash, rules) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_SET_SKIP_RULES, {
      documentHash,
      rules,
    }),
  setModelStorageDir: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODELS_SET_STORAGE_DIR, input),
  setRagDisabled: (documentHash, disabled) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_RAG_SET_DISABLED, {
      disabled,
      documentHash,
    }),
  setSecretKey: (provider, value) =>
    ipcRenderer.invoke(IPC_CHANNELS.SECRETS_SET, { provider, value }),
  speakLiveTts: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.TTS_SPEAK_LIVE, input),
  stopLiveTts: () => ipcRenderer.invoke(IPC_CHANNELS.TTS_STOP_LIVE),
  synthesizeSpeech: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.TTS_SYNTHESIZE, input),
  updateReadingProgress: (input) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOC_UPDATE_PROGRESS, input),
  updateSettings: (partial) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, partial),
};

contextBridge.exposeInMainWorld("desktop", api);
