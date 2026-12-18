import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
} from "electron";
import log from "electron-log";
import started from "electron-squirrel-startup";

import {
  computeFileSha256,
  ingestPdfFast,
  reanalyzeWithOcrPage,
  refineDocumentWithDocling,
  resetDoclingPipeline,
} from "./core/ingestion/pdf-ingestor";
import {
  renormalizeSentencesForSpeech,
  SPEECH_NORMALIZATION_VERSION,
} from "./core/ingestion/text-normalizer";
import { AgentUiBridge } from "./main/ai/agent-bridge";
import type { AgentUiBridgeReply } from "./main/ai/agent-bridge";
import { AgentService } from "./main/ai/agent-service";
import { EmbeddingService } from "./main/ai/embeddings";
import {
  createLanguageModel,
  discoverLocalModels,
  fetchRemoteProviderModels,
} from "./main/ai/model-factory";
import { RagIndexManager } from "./main/ai/rag-index";
import { exportDocumentBundle } from "./main/export/exporter";
import { OcrService } from "./main/ocr/ocr-registry";
import { CanvasStorage } from "./main/storage/canvases";
import { DatabaseManager } from "./main/storage/database";
import { ElectronKeychainService } from "./main/storage/keychain";
import { createAppPaths } from "./main/storage/paths";
import { SettingsStore } from "./main/storage/settings";
import { TtsSynthesisCoordinator } from "./main/tts/synthesis-coordinator";
import { TtsService } from "./main/tts/tts-service";
import {
  CreateAnnotationPayloadSchema,
  IPC_CHANNELS,
  OpenDocumentPayloadSchema,
  SendMessagePayloadSchema,
  TtsCancelSynthesisPayloadSchema,
  TtsSynthesizePayloadSchema,
  UpdateProgressPayloadSchema,
} from "./shared/ipc";
import type {
  EmbeddingProviderType,
  LlmProviderType,
  RemoteProviderModel,
  SearchMode,
} from "./shared/types/ai";
import type {
  CanvasDocumentState,
  CanvasSyncEvent,
} from "./shared/types/canvas";
import type {
  AppSettings,
  ExportRequest,
  ProviderApiKeyId,
} from "./shared/types/settings";
import type {
  LocalModelId,
  SkipRules,
  TtsProviderId,
} from "./shared/types/tts";

let mainWindow: BrowserWindow | null = null;
let detachedCanvasWindow: BrowserWindow | null = null;

const sendToWindow = (
  win: BrowserWindow | null,
  channel: string,
  payload: unknown
): void => {
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
};

const broadcastToAllWindows = (channel: string, payload: unknown): void => {
  sendToWindow(mainWindow, channel, payload);
  sendToWindow(detachedCanvasWindow, channel, payload);
};

const llmProviderToKeyId = (
  provider: LlmProviderType
): ProviderApiKeyId | null => {
  switch (provider) {
    case "anthropic": {
      return "anthropic";
    }
    case "openai": {
      return "openai";
    }
    case "google": {
      return "google";
    }
    case "openrouter": {
      return "openrouter";
    }
    case "openai-compatible": {
      return "custom-llm";
    }
    case "ollama":
    case "lmstudio": {
      return null;
    }
    default: {
      return null;
    }
  }
};

const embeddingProviderToKeyId = (
  provider: EmbeddingProviderType
): ProviderApiKeyId | null => {
  switch (provider) {
    case "openai": {
      return "openai";
    }
    case "google": {
      return "google";
    }
    case "local-onnx":
    case "ollama": {
      return null;
    }
    default: {
      return null;
    }
  }
};

const loadRendererUrl = async (
  win: BrowserWindow,
  queryParams?: Record<string, string>
): Promise<void> => {
  const search = queryParams
    ? `?${new URLSearchParams(queryParams).toString()}`
    : "";

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    await win.loadURL(`${MAIN_WINDOW_VITE_DEV_SERVER_URL}${search}`);
    return;
  }

  await win.loadFile(
    path.join(
      import.meta.dirname,
      `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`
    ),
    queryParams ? { query: queryParams } : undefined
  );
};

const configureContentSecurityPolicy = (): void => {
  const isDev = Boolean(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  const csp = isDev
    ? [
        "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*",
        "img-src 'self' data: blob: https:",
        "font-src 'self' data: https:",
        "media-src 'self' data: blob:",
        "worker-src 'self' blob:",
      ].join("; ")
    : [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "media-src 'self' data: blob:",
        "worker-src 'self' blob:",
        "connect-src 'self' data: blob:",
      ].join("; ");

  session.defaultSession.webRequest.onHeadersReceived((details, respond) => {
    respond({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [csp],
      },
    });
  });
};

const TITLEBAR_HEIGHT = 38;

const readWindowChromeState = (win: BrowserWindow | null) => ({
  isFullScreen: Boolean(win && !win.isDestroyed() && win.isFullScreen()),
  isMaximized: Boolean(win && !win.isDestroyed() && win.isMaximized()),
  platform: process.platform,
});

const attachWindowChromeListeners = (win: BrowserWindow): void => {
  const emitState = (): void => {
    sendToWindow(
      win,
      IPC_CHANNELS.EVT_WINDOW_STATE,
      readWindowChromeState(win)
    );
  };
  win.on("enter-full-screen", emitState);
  win.on("leave-full-screen", emitState);
  win.on("maximize", emitState);
  win.on("unmaximize", emitState);
};

const buildCrossPlatformChromeOptions = (
  isMac: boolean
): Partial<Electron.BrowserWindowConstructorOptions> =>
  isMac
    ? {
        titleBarStyle: "hiddenInset",
        trafficLightPosition: { x: 14, y: 13 },
        vibrancy: "under-window" as const,
        visualEffectState: "active" as const,
      }
    : {
        titleBarOverlay: {
          color: "#141416",
          height: TITLEBAR_HEIGHT,
          symbolColor: "#d4d4d8",
        },
        titleBarStyle: "hidden",
      };

const resolveAppIconPath = (): string | undefined => {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, "icon.png")]
    : [
        path.join(app.getAppPath(), "resources", "icon.png"),
        path.resolve(import.meta.dirname, "../../resources/icon.png"),
      ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
};

const createMainWindow = async (): Promise<BrowserWindow> => {
  const isMac = process.platform === "darwin";
  const iconPath = resolveAppIconPath();
  const win = new BrowserWindow({
    backgroundColor: isMac ? "#00000000" : "#141416",
    height: 920,
    ...(iconPath ? { icon: iconPath } : {}),
    minHeight: 620,
    minWidth: 960,
    title: "Liltdesk — AI-Native Study Workspace",
    ...buildCrossPlatformChromeOptions(isMac),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(import.meta.dirname, "preload.cjs"),
    },
    width: 1460,
  });

  attachWindowChromeListeners(win);

  win.on("closed", () => {
    mainWindow = null;
  });

  await loadRendererUrl(win);
  return win;
};

const openOrFocusDetachedCanvas = async (
  documentHash: string
): Promise<BrowserWindow> => {
  if (detachedCanvasWindow && !detachedCanvasWindow.isDestroyed()) {
    await loadRendererUrl(detachedCanvasWindow, {
      doc: documentHash,
      window: "canvas",
    });
    detachedCanvasWindow.focus();
    return detachedCanvasWindow;
  }

  const isMac = process.platform === "darwin";
  const iconPath = resolveAppIconPath();
  const win = new BrowserWindow({
    backgroundColor: isMac ? "#00000000" : "#141416",
    height: 760,
    ...(iconPath ? { icon: iconPath } : {}),
    minHeight: 480,
    minWidth: 640,
    title: "Concept Canvas — Liltdesk",
    ...buildCrossPlatformChromeOptions(isMac),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(import.meta.dirname, "preload.cjs"),
    },
    width: 1080,
  });

  attachWindowChromeListeners(win);

  win.on("closed", () => {
    detachedCanvasWindow = null;
  });

  detachedCanvasWindow = win;
  await loadRendererUrl(win, { doc: documentHash, window: "canvas" });
  return win;
};

const shutdownTtsSafely = async (ttsService: TtsService): Promise<void> => {
  try {
    await ttsService.shutdown();
  } catch (error) {
    log.warn("[main] Error during TTS shutdown:", error);
  }
};

const main = async (): Promise<void> => {
  await app.whenReady();

  if (process.platform === "darwin" && !app.isPackaged) {
    const iconPath = resolveAppIconPath();
    if (iconPath) {
      const dockIcon = nativeImage.createFromPath(iconPath);
      if (!dockIcon.isEmpty()) {
        app.dock?.setIcon(dockIcon);
      }
    }
  }

  configureContentSecurityPolicy();

  const userDataDir = app.getPath("userData");
  const paths = createAppPaths(userDataDir, process.resourcesPath);

  const settingsStore = new SettingsStore(paths);
  const initialSettings = settingsStore.load();
  if (initialSettings.storage?.modelsDir) {
    try {
      paths.setModelsDir(initialSettings.storage.modelsDir);
    } catch (error) {
      log.warn(
        "[main] Configured custom models directory is inaccessible; falling back to default:",
        error
      );
      paths.setModelsDir(null);
    }
  }

  const keychain = new ElectronKeychainService(paths);
  const db = new DatabaseManager(paths, { isPackaged: app.isPackaged });
  const canvasStorage = new CanvasStorage(paths);
  const ocrService = new OcrService(paths);

  const ttsService = new TtsService({
    getApiKey: (provider) => keychain.getKey(provider),
    getModelsRoot: () => paths.modelsDir,
    getSettings: () => settingsStore.get(),
    resourcesPath: process.resourcesPath,
    userDataPath: userDataDir,
  });

  const embeddingService = new EmbeddingService({
    getCacheDir: () => paths.embeddingModelsDir,
  });

  const ragIndex = new RagIndexManager({
    embeddings: embeddingService,
    getDocumentDir: (documentHash) => paths.getDocumentDir(documentHash),
  });

  const uiBridge = new AgentUiBridge((command) => {
    sendToWindow(mainWindow, IPC_CHANNELS.EVT_AGENT_COMMAND, command);
  });

  const getKeyForLlm = (provider: LlmProviderType): string | undefined => {
    const keyId = llmProviderToKeyId(provider);
    if (!keyId) {
      return undefined;
    }
    return keychain.getKey(keyId) ?? undefined;
  };

  const getKeyForEmbedding = (
    provider: EmbeddingProviderType
  ): string | undefined => {
    const keyId = embeddingProviderToKeyId(provider);
    if (!keyId) {
      return undefined;
    }
    return keychain.getKey(keyId) ?? undefined;
  };

  const agentService = new AgentService({
    autoTitleThread: (documentHash, threadId, prompt) =>
      Promise.resolve(
        db.autoTitleChatThreadIfDefault(documentHash, threadId, prompt)
      ),
    createToolContext: ({ documentHash, readingContext, abortSignal }) => ({
      abortSignal,
      createAnnotation: (input) => {
        const created = db.createAnnotation(input);
        return Promise.resolve(created);
      },
      documentHash,
      getDocumentOutline: () =>
        Promise.resolve(db.getOutlineAndSections(documentHash)),
      getPages: (startPage, endPage) =>
        Promise.resolve(db.getPagesRange(documentHash, startPage, endPage)),
      getSectionContent: (sectionId) => {
        const { sections } = db.getOutlineAndSections(documentHash);
        const section = sections.find((s) => s.id === sectionId) ?? null;
        const childSections = sections.filter((s) => s.parentId === sectionId);
        const chunks = db.getSectionChunks(documentHash, sectionId);
        return Promise.resolve({ childSections, chunks, section });
      },
      getSentencesByIds: (sentenceIds) => {
        const parsed = db.loadParsedDocument(documentHash);
        if (!parsed) {
          return Promise.resolve([]);
        }
        const idSet = new Set(sentenceIds);
        return Promise.resolve(
          parsed.sentences.filter((sentence) => idSet.has(sentence.id))
        );
      },
      getVisionConfig: () => {
        const settings = settingsStore.get();
        return {
          chatApiKey: getKeyForLlm(settings.chatModel.provider),
          chatModel: settings.chatModel,
          visionApiKey: getKeyForLlm(settings.visionModel.provider),
          visionModel: settings.visionModel,
        };
      },
      readingContext,
      searchDocument: ({ query, mode, sectionId, currentPage, limit }) => {
        const settings = settingsStore.get();
        const recent = db.getRecentDocument(documentHash);
        const chunks = db.getAllChunks(documentHash);
        const effectiveMode: SearchMode = recent?.ragDisabled
          ? "lexical"
          : mode;
        const embApiKey = getKeyForEmbedding(settings.embeddingModel.provider);
        const rerankModel =
          settings.rag.enableRerank && !recent?.ragDisabled
            ? createLanguageModel(
                settings.chatModel,
                getKeyForLlm(settings.chatModel.provider)
              )
            : undefined;

        return ragIndex.search({
          apiKey: embApiKey,
          chunks,
          currentPage,
          documentHash,
          enableRerank: settings.rag.enableRerank && !recent?.ragDisabled,
          limit,
          mode: effectiveMode,
          onStatus: (status) => {
            sendToWindow(mainWindow, IPC_CHANNELS.EVT_RAG_STATUS, status);
          },
          profile: settings.embeddingModel,
          query,
          rerankModel,
          sectionId,
        });
      },
      uiBridge,
    }),
    getChatModelConfig: () => {
      const settings = settingsStore.get();
      return Promise.resolve({
        apiKey: getKeyForLlm(settings.chatModel.provider),
        chatModel: settings.chatModel,
      });
    },
    loadThreadMessages: (documentHash, threadId) =>
      Promise.resolve(db.listChatMessages(documentHash, threadId)),
    saveMessage: (message) => {
      const existing = db
        .listChatMessages(message.documentHash, message.threadId)
        .some((item) => item.id === message.id);
      if (existing) {
        db.updateChatMessage(message.documentHash, message.id, {
          content: message.content,
          parts: message.parts,
          reasoning: message.reasoning,
          toolCalls: message.toolCalls,
        });
      } else {
        db.appendChatMessage(message);
      }
      return Promise.resolve();
    },
  });

  // --- IPC Registration ---

  const ttsCoordinator = new TtsSynthesisCoordinator({
    loadParsedDocument: (documentHash) => db.loadParsedDocument(documentHash),
    synthesize: (request) => ttsService.synthesize(request),
  });

  ipcMain.handle(IPC_CHANNELS.APP_INFO, () => ({
    arch: process.arch,
    electron: process.versions.electron,
    name: app.name,
    platform: process.platform,
    version: app.getVersion(),
  }));

  ipcMain.handle(IPC_CHANNELS.WINDOW_STATE, (event) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    return readWindowChromeState(senderWindow ?? mainWindow);
  });

  ipcMain.handle(IPC_CHANNELS.DOC_PICK_FILE, async () => {
    const parentWindow = mainWindow ?? BrowserWindow.getFocusedWindow();
    const dialogOptions: Electron.OpenDialogOptions = {
      filters: [{ extensions: ["pdf"], name: "PDF Documents" }],
      properties: ["openFile"],
      title: "Open PDF Document",
    };
    const result = parentWindow
      ? await dialog.showOpenDialog(parentWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  const activeLayoutRefinements = new Set<string>();

  ipcMain.handle(IPC_CHANNELS.DOC_OPEN, async (_event, rawPayload: unknown) => {
    const { filePath } = OpenDocumentPayloadSchema.parse(rawPayload);
    const settings = settingsStore.get();
    const documentHash = await computeFileSha256(filePath);

    let parsed = db.loadParsedDocument(documentHash);
    let backgroundRefinementTask: (() => Promise<void>) | null = null;

    if (parsed) {
      const storedNormVersion = db.getDocMeta<number>(
        documentHash,
        "speechNormalizationVersion"
      );
      let { sentences: cachedSentences } = parsed;
      if (
        storedNormVersion === null ||
        storedNormVersion < SPEECH_NORMALIZATION_VERSION
      ) {
        cachedSentences = renormalizeSentencesForSpeech(
          parsed.sentences,
          settings.tts.pronunciationDictionary
        );
        db.updateSentenceSpeechData(
          documentHash,
          cachedSentences,
          SPEECH_NORMALIZATION_VERSION
        );
        ttsCoordinator.invalidateDocument(documentHash);
      }

      parsed = {
        ...parsed,
        metadata: {
          ...parsed.metadata,
          filePath,
          lastOpenedAt: Date.now(),
        },
        sentences: cachedSentences,
      };
    } else {
      const fastResult = await ingestPdfFast({
        dictionary: settings.tts.pronunciationDictionary,
        filePath,
        onProgress: (progress) => {
          sendToWindow(
            mainWindow,
            IPC_CHANNELS.EVT_INGESTION_PROGRESS,
            progress
          );
        },
      });
      parsed = fastResult.document;
      db.saveParsedDocument(parsed);

      if (
        fastResult.needsLayoutRefinement &&
        !activeLayoutRefinements.has(documentHash)
      ) {
        const snapshotDoc = parsed;
        backgroundRefinementTask = async () => {
          activeLayoutRefinements.add(documentHash);
          let emittedProgress = false;
          let didRefine = false;
          try {
            const refined = await refineDocumentWithDocling({
              dictionary: settingsStore.get().tts.pronunciationDictionary,
              existing: snapshotDoc,
              filePath,
              layoutModelsDir: paths.layoutModelsDir,
              onProgress: (progress) => {
                emittedProgress = true;
                sendToWindow(
                  mainWindow,
                  IPC_CHANNELS.EVT_INGESTION_PROGRESS,
                  progress
                );
              },
              pdfOutline: fastResult.pdfOutline,
              rawPages: fastResult.rawPages,
            });
            if (refined) {
              didRefine = true;
              db.saveParsedDocument(refined.document);
              ttsCoordinator.invalidateDocument(documentHash);
              ragIndex.invalidate(documentHash);
              sendToWindow(
                mainWindow,
                IPC_CHANNELS.EVT_DOCUMENT_UPDATED,
                refined.document
              );
            }
          } catch (error) {
            log.warn(
              "[main] Background layout refinement failed (keeping geometric reading order):",
              error
            );
          } finally {
            activeLayoutRefinements.delete(documentHash);
            if (emittedProgress) {
              const { pageCount } = snapshotDoc.metadata;
              sendToWindow(mainWindow, IPC_CHANNELS.EVT_INGESTION_PROGRESS, {
                currentPage: pageCount,
                documentHash,
                message: didRefine ? "Layout refined" : "Document ready",
                stage: "complete",
                totalPages: pageCount,
              });
            }
          }
        };
      }
    }

    const existingRecent = db.getRecentDocument(documentHash);
    const defaultRagDisabled =
      existingRecent?.ragDisabled ??
      parsed.metadata.pageCount > settings.rag.disableByDefaultOverPages;

    db.upsertRecentDocument({
      author: parsed.metadata.author,
      documentHash,
      fileName: parsed.metadata.fileName,
      filePath,
      lastPage: existingRecent?.lastPage ?? 1,
      lastSentenceId: existingRecent?.lastSentenceId,
      pageCount: parsed.metadata.pageCount,
      ragDisabled: defaultRagDisabled,
      title: parsed.metadata.title,
    });

    sendToWindow(mainWindow, IPC_CHANNELS.EVT_INGESTION_PROGRESS, {
      currentPage: parsed.metadata.pageCount,
      documentHash,
      message: "Document ready",
      stage: "complete",
      totalPages: parsed.metadata.pageCount,
    });

    if (backgroundRefinementTask) {
      void backgroundRefinementTask();
    }

    return parsed;
  });

  ipcMain.handle(
    IPC_CHANNELS.DOC_READ_BYTES,
    async (_event, rawPayload: unknown) => {
      const { filePath } = OpenDocumentPayloadSchema.parse(rawPayload);
      const buf = await readFile(filePath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  );

  ipcMain.handle(IPC_CHANNELS.DOC_LIST_RECENT, () => db.listRecentDocuments());

  ipcMain.handle(
    IPC_CHANNELS.DOC_UPDATE_PROGRESS,
    (_event, rawPayload: unknown) => {
      const payload = UpdateProgressPayloadSchema.parse(rawPayload);
      db.updateReadingProgress(
        payload.documentHash,
        payload.lastPage,
        payload.lastSentenceId
      );
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DOC_RUN_OCR_PAGE,
    async (
      _event,
      payload: {
        documentHash: string;
        pageNumber: number;
        imagePngBytes: Uint8Array;
      }
    ) => {
      const existing = db.loadParsedDocument(payload.documentHash);
      if (!existing) {
        throw new Error(`Document ${payload.documentHash} is not loaded.`);
      }
      const settings = settingsStore.get();
      const ocrResult = await ocrService.recognize(
        new Uint8Array(payload.imagePngBytes),
        {
          languages: settings.ocr.languages,
          recognitionLevel: "accurate",
          usesLanguageCorrection: true,
        }
      );
      const updated = reanalyzeWithOcrPage(
        existing,
        payload.pageNumber,
        ocrResult,
        settings.tts.pronunciationDictionary
      );
      db.saveParsedDocument(updated);
      ttsCoordinator.invalidateDocument(payload.documentHash);
      ragIndex.invalidate(payload.documentHash);
      return updated;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DOC_ANNOTATIONS_LIST,
    (_event, payload: { documentHash: string }) =>
      db.listAnnotations(payload.documentHash)
  );

  ipcMain.handle(
    IPC_CHANNELS.DOC_ANNOTATIONS_CREATE,
    (_event, rawPayload: unknown) => {
      const input = CreateAnnotationPayloadSchema.parse(rawPayload);
      return db.createAnnotation(input);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DOC_ANNOTATIONS_DELETE,
    (_event, payload: { documentHash: string; annotationId: string }) => {
      db.deleteAnnotation(payload.documentHash, payload.annotationId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DOC_GET_SKIP_RULES,
    (_event, payload: { documentHash: string }) =>
      db.getDocumentSkipRules(
        payload.documentHash,
        settingsStore.get().tts.defaultSkipRules
      )
  );

  ipcMain.handle(
    IPC_CHANNELS.DOC_SET_SKIP_RULES,
    (_event, payload: { documentHash: string; rules: SkipRules }) =>
      db.setDocumentSkipRules(payload.documentHash, payload.rules)
  );

  // In-memory cache for dynamically fetched cloud provider model catalogs
  const REMOTE_MODELS_CACHE_TTL_MS = 10 * 60 * 1000;
  let cachedRemoteModels: {
    fetchedAt: number;
    models: RemoteProviderModel[];
  } | null = null;

  // Settings & Secrets
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, () => settingsStore.get());
  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_UPDATE,
    async (_event, partial: Partial<AppSettings>) => {
      const prev = settingsStore.get();
      const updated = settingsStore.update(partial);
      if (
        prev.tts.audioCppTtsModelId !== updated.tts.audioCppTtsModelId ||
        prev.tts.audioCppAlignerModelId !==
          updated.tts.audioCppAlignerModelId ||
        prev.tts.audioCppPort !== updated.tts.audioCppPort ||
        prev.tts.audioCppBinaryPath !== updated.tts.audioCppBinaryPath
      ) {
        await ttsService.restartAudioCpp();
      }
      return updated;
    }
  );
  ipcMain.handle(IPC_CHANNELS.SECRETS_STATUS, () => keychain.getStatuses());
  ipcMain.handle(
    IPC_CHANNELS.SECRETS_SET,
    (_event, payload: { provider: ProviderApiKeyId; value: string }) => {
      keychain.setKey(payload.provider, payload.value);
      cachedRemoteModels = null;
    }
  );
  ipcMain.handle(
    IPC_CHANNELS.SECRETS_DELETE,
    (_event, payload: { provider: ProviderApiKeyId }) => {
      keychain.deleteKey(payload.provider);
      cachedRemoteModels = null;
    }
  );

  // TTS & Model Manager
  ipcMain.handle(
    IPC_CHANNELS.TTS_LIST_VOICES,
    (_event, payload?: { providerId?: TtsProviderId }) =>
      ttsService.listVoices(payload?.providerId)
  );

  ipcMain.handle(IPC_CHANNELS.TTS_SYNTHESIZE, (_event, rawPayload: unknown) => {
    const payload = TtsSynthesizePayloadSchema.parse(rawPayload);
    return ttsCoordinator.synthesize(payload);
  });

  ipcMain.handle(
    IPC_CHANNELS.TTS_CANCEL_SYNTHESIS,
    (_event, rawPayload: unknown) => {
      const { requestId } = TtsCancelSynthesisPayloadSchema.parse(rawPayload);
      ttsCoordinator.cancel(requestId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.TTS_SPEAK_LIVE,
    (
      _event,
      payload: {
        utteranceId: string;
        sentenceId?: string;
        text: string;
        voiceId: string;
        speed: number;
      }
    ) =>
      ttsService.speakLive(payload, (rangeEvent) => {
        sendToWindow(mainWindow, IPC_CHANNELS.EVT_TTS_LIVE_RANGE, rangeEvent);
      })
  );

  ipcMain.handle(IPC_CHANNELS.TTS_STOP_LIVE, () => {
    ttsService.stopLive();
  });

  ipcMain.handle(
    IPC_CHANNELS.TTS_CLEAR_CACHE,
    (_event, payload?: { documentHash?: string }) =>
      ttsService.clearCache(payload?.documentHash)
  );

  ipcMain.handle(IPC_CHANNELS.MODELS_LIST, () => ttsService.listModels());

  ipcMain.handle(
    IPC_CHANNELS.MODELS_DOWNLOAD,
    (_event, payload: { modelId: LocalModelId }) =>
      ttsService.downloadModel(payload.modelId, (progress) => {
        sendToWindow(mainWindow, IPC_CHANNELS.EVT_MODEL_DOWNLOAD, progress);
      })
  );

  ipcMain.handle(
    IPC_CHANNELS.MODELS_CANCEL_DOWNLOAD,
    (_event, payload: { modelId: LocalModelId }) =>
      ttsService.cancelModelDownload(payload.modelId)
  );

  ipcMain.handle(
    IPC_CHANNELS.MODELS_DELETE,
    (_event, payload: { modelId: LocalModelId }) =>
      ttsService.deleteModel(payload.modelId)
  );

  ipcMain.handle(IPC_CHANNELS.MODELS_GET_STORAGE_INFO, () =>
    ttsService
      .getModelManager()
      .getStorageInfo(
        paths.defaultModelsDir,
        settingsStore.get().tts.audioCppBinaryPath
      )
  );

  ipcMain.handle(IPC_CHANNELS.MODELS_PICK_STORAGE_DIR, async () => {
    const parentWindow = mainWindow ?? BrowserWindow.getFocusedWindow();
    const dialogOptions: Electron.OpenDialogOptions = {
      defaultPath: paths.modelsDir,
      properties: ["openDirectory", "createDirectory"],
      title: "Select Model Storage Directory",
    };
    const result = parentWindow
      ? await dialog.showOpenDialog(parentWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle(
    IPC_CHANNELS.MODELS_SET_STORAGE_DIR,
    async (
      _event,
      payload: { directory: string | null; moveExisting?: boolean }
    ) => {
      const previousModelsDir = paths.modelsDir;
      const targetModelsDir = payload.directory?.trim()
        ? path.resolve(payload.directory.trim())
        : paths.defaultModelsDir;

      await ttsService.restartAudioCpp();

      if (payload.moveExisting && previousModelsDir !== targetModelsDir) {
        await ttsService
          .getModelManager()
          .migrateModelsDirectory(previousModelsDir, targetModelsDir);
      }

      paths.setModelsDir(
        targetModelsDir === paths.defaultModelsDir ? null : targetModelsDir
      );
      embeddingService.resetCache();
      resetDoclingPipeline();

      const updatedSettings = settingsStore.update({
        storage: {
          modelsDir: paths.isCustomModelsDir() ? paths.modelsDir : "",
        },
      });

      const [models, storage] = await Promise.all([
        ttsService.listModels(),
        ttsService
          .getModelManager()
          .getStorageInfo(
            paths.defaultModelsDir,
            updatedSettings.tts.audioCppBinaryPath
          ),
      ]);

      return {
        models,
        settings: updatedSettings,
        storage,
      };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MODELS_OPEN_STORAGE_DIR,
    async (_event, payload?: { directory?: string }) => {
      const target = payload?.directory?.trim() || paths.modelsDir;
      paths.ensureBaseDirs();
      await shell.openPath(target);
    }
  );

  // AI & RAG
  ipcMain.handle(IPC_CHANNELS.AI_DISCOVER_LOCAL_MODELS, () =>
    discoverLocalModels()
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_FETCH_PROVIDER_MODELS,
    async (_event, payload?: { forceRefresh?: boolean }) => {
      const now = Date.now();
      if (
        !payload?.forceRefresh &&
        cachedRemoteModels &&
        now - cachedRemoteModels.fetchedAt < REMOTE_MODELS_CACHE_TTL_MS
      ) {
        return cachedRemoteModels.models;
      }

      const models = await fetchRemoteProviderModels({
        apiKeys: {
          anthropic: keychain.getKey("anthropic"),
          google: keychain.getKey("google"),
          openai: keychain.getKey("openai"),
          openrouter: keychain.getKey("openrouter"),
        },
      });
      cachedRemoteModels = { fetchedAt: now, models };
      return models;
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_RAG_STATUS,
    (_event, payload: { documentHash: string }) => {
      const recent = db.getRecentDocument(payload.documentHash);
      const chunks = db.getAllChunks(payload.documentHash);
      if (recent?.ragDisabled) {
        return {
          documentHash: payload.documentHash,
          indexedChunks: 0,
          state: "disabled" as const,
          totalChunks: chunks.length,
        };
      }
      return ragIndex.getStatus(payload.documentHash, chunks.length);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_RAG_INDEX,
    (_event, payload: { documentHash: string; forceReindex?: boolean }) => {
      const settings = settingsStore.get();
      const chunks = db.getAllChunks(payload.documentHash);
      const apiKey = getKeyForEmbedding(settings.embeddingModel.provider);
      return ragIndex.ensureIndexed(
        payload.documentHash,
        chunks,
        settings.embeddingModel,
        apiKey,
        (status) => {
          sendToWindow(mainWindow, IPC_CHANNELS.EVT_RAG_STATUS, status);
        },
        payload.forceReindex
      );
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_RAG_SET_DISABLED,
    (_event, payload: { documentHash: string; disabled: boolean }) => {
      db.setRagDisabled(payload.documentHash, payload.disabled);
      const chunks = db.getAllChunks(payload.documentHash);
      sendToWindow(mainWindow, IPC_CHANNELS.EVT_RAG_STATUS, {
        documentHash: payload.documentHash,
        indexedChunks: 0,
        state: payload.disabled ? "disabled" : "idle",
        totalChunks: chunks.length,
      });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_SEARCH,
    (
      _event,
      payload: {
        documentHash: string;
        query: string;
        mode: SearchMode;
        sectionId?: string;
        limit?: number;
      }
    ) => {
      const settings = settingsStore.get();
      const recent = db.getRecentDocument(payload.documentHash);
      const chunks = db.getAllChunks(payload.documentHash);
      const effectiveMode: SearchMode = recent?.ragDisabled
        ? "lexical"
        : payload.mode;
      const apiKey = getKeyForEmbedding(settings.embeddingModel.provider);
      return ragIndex.search({
        apiKey,
        chunks,
        documentHash: payload.documentHash,
        enableRerank: false,
        limit: payload.limit,
        mode: effectiveMode,
        onStatus: (status) => {
          sendToWindow(mainWindow, IPC_CHANNELS.EVT_RAG_STATUS, status);
        },
        profile: settings.embeddingModel,
        query: payload.query,
        sectionId: payload.sectionId,
      });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_THREADS_LIST,
    (_event, payload: { documentHash: string }) =>
      db.listChatThreads(payload.documentHash)
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_THREADS_LIST_RECENT,
    (_event, payload?: { limit?: number }) =>
      db.listRecentChatThreads(payload?.limit)
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_THREADS_CREATE,
    (_event, payload: { documentHash: string; title?: string }) =>
      db.createChatThread(payload.documentHash, payload.title)
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_THREADS_RENAME,
    (
      _event,
      payload: { documentHash: string; threadId: string; title: string }
    ) =>
      db.renameChatThread(payload.documentHash, payload.threadId, payload.title)
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_THREADS_DELETE,
    (_event, payload: { documentHash: string; threadId: string }) => {
      db.deleteChatThread(payload.documentHash, payload.threadId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_MESSAGES_LIST,
    (_event, payload: { documentHash: string; threadId: string }) =>
      db.listChatMessages(payload.documentHash, payload.threadId)
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_SEND_MESSAGE,
    (_event, rawPayload: unknown) => {
      const payload = SendMessagePayloadSchema.parse(rawPayload);
      const handle = agentService.startStream(payload, (streamEvent) => {
        sendToWindow(mainWindow, IPC_CHANNELS.EVT_AI_STREAM, streamEvent);
      });
      const monitorStream = async () => {
        try {
          await handle.done;
        } catch (error) {
          log.error("[main] Agent stream error:", error);
        }
      };
      void monitorStream();
      return { requestId: handle.requestId };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AI_CANCEL_STREAM,
    (_event, payload: { requestId: string }) => {
      agentService.cancelStream(payload.requestId);
    }
  );

  // Canvas & Detached Window
  ipcMain.handle(
    IPC_CHANNELS.CANVAS_LOAD,
    (_event, payload: { documentHash: string }) =>
      canvasStorage.load(payload.documentHash)
  );

  ipcMain.handle(
    IPC_CHANNELS.CANVAS_SAVE,
    (
      _event,
      payload: {
        state: CanvasDocumentState;
        sourceWindow: "main" | "detached";
      }
    ) => {
      const saved = canvasStorage.save(payload.state);
      const syncEvent: CanvasSyncEvent = {
        documentHash: saved.documentHash,
        sourceWindow: payload.sourceWindow,
        state: saved,
      };
      if (payload.sourceWindow === "main") {
        sendToWindow(
          detachedCanvasWindow,
          IPC_CHANNELS.EVT_CANVAS_SYNC,
          syncEvent
        );
      } else {
        sendToWindow(mainWindow, IPC_CHANNELS.EVT_CANVAS_SYNC, syncEvent);
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CANVAS_OPEN_DETACHED,
    async (_event, payload: { documentHash: string }) => {
      await openOrFocusDetachedCanvas(payload.documentHash);
    }
  );

  ipcMain.handle(IPC_CHANNELS.CANVAS_CLOSE_DETACHED, () => {
    if (detachedCanvasWindow && !detachedCanvasWindow.isDestroyed()) {
      detachedCanvasWindow.close();
      detachedCanvasWindow = null;
    }
  });

  // Agent UI command bridge reply
  ipcMain.handle(
    IPC_CHANNELS.AGENT_BRIDGE_REPLY,
    (
      _event,
      payload: { correlationId: string; payload: AgentUiBridgeReply }
    ) => {
      uiBridge.replyAgentCommand(payload.correlationId, payload.payload);
    }
  );

  // Export
  ipcMain.handle(
    IPC_CHANNELS.EXPORT_DOCUMENT,
    async (_event, request: ExportRequest) => {
      const doc = db.loadParsedDocument(request.documentHash);
      if (!doc) {
        throw new Error(`Document ${request.documentHash} not found.`);
      }

      const extMap: Record<ExportRequest["format"], string> = {
        markdown: "md",
        obsidian: "md",
        png: "png",
        svg: "svg",
      };
      const ext = extMap[request.format];
      const safeTitle = doc.metadata.title
        .replaceAll(/[^a-zA-Z0-9._-]+/gu, "-")
        .slice(0, 60);

      const parentWindow = mainWindow ?? BrowserWindow.getFocusedWindow();
      const saveOptions: Electron.SaveDialogOptions = {
        defaultPath: `${safeTitle || "notes"}.${ext}`,
        filters: [{ extensions: [ext], name: request.format.toUpperCase() }],
        title: "Export Study Notes / Concept Canvas",
      };
      const saveResult = parentWindow
        ? await dialog.showSaveDialog(parentWindow, saveOptions)
        : await dialog.showSaveDialog(saveOptions);

      if (saveResult.canceled || !saveResult.filePath) {
        return { canceled: true };
      }

      const annotations = db.listAnnotations(request.documentHash);
      const threads = db.listChatThreads(request.documentHash);
      const chatMessages = threads.flatMap((thread) =>
        db.listChatMessages(request.documentHash, thread.id)
      );
      const canvasState = canvasStorage.load(request.documentHash);

      return exportDocumentBundle({
        annotations,
        canvasState,
        chatMessages,
        document: doc,
        outputPath: saveResult.filePath,
        request,
      });
    }
  );

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = await createMainWindow();
    }
  });

  app.on("before-quit", () => {
    uiBridge.cancelAll();
    void shutdownTtsSafely(ttsService);
    db.closeAll();
  });

  mainWindow = await createMainWindow();
  broadcastToAllWindows(IPC_CHANNELS.EVT_RAG_STATUS, {
    documentHash: "",
    indexedChunks: 0,
    state: "idle",
    totalChunks: 0,
  });
};

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

const startApp = async (): Promise<void> => {
  try {
    await main();
  } catch (error) {
    log.error("[main] Fatal startup error:", error);
  }
};

if (started) {
  app.quit();
} else {
  void startApp();
}
