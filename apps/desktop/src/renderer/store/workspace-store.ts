import { create } from "zustand";

import type {
  DiscoveredLocalModel,
  RagIndexStatus,
  ReadingContextSnapshot,
  RemoteProviderModel,
} from "../../shared/types/ai";
import type {
  IngestionProgressEvent,
  NormalizedRect,
  ParsedDocument,
  PdfAnnotation,
  RecentDocument,
} from "../../shared/types/document";
import { DEFAULT_APP_SETTINGS } from "../../shared/types/settings";
import type { AppSettings, SecretKeyStatus } from "../../shared/types/settings";

export interface UserTextSelection {
  selectedText: string;
  pageNumber: number;
  rects: NormalizedRect[];
  sentenceIds: string[];
}

export interface PdfViewportController {
  scrollToPage: (pageNumber: number, smooth?: boolean) => void;
  scrollToSentence: (sentenceId: string, smooth?: boolean) => void;
  capturePageVisual: (
    pageNumber: number,
    regionBbox?: NormalizedRect
  ) => Promise<string>;
}

const DEFAULT_SECRET_STATUS: SecretKeyStatus = {
  anthropic: false,
  cartesia: false,
  "custom-llm": false,
  "custom-tts": false,
  elevenlabs: false,
  google: false,
  openai: false,
  openrouter: false,
};

export interface WorkspaceStoreState {
  // Active document
  document: ParsedDocument | null;
  pdfBytes: Uint8Array | null;
  recentDocuments: RecentDocument[];
  annotations: PdfAnnotation[];
  isOpeningDocument: boolean;
  ingestionProgress: IngestionProgressEvent | null;
  ragStatus: RagIndexStatus | null;

  // Viewport state
  currentPage: number;
  visiblePages: number[];
  zoom: number;
  selection: UserTextSelection | null;
  flashedSentenceId: string | null;
  searchQuery: string;

  // Panel / Modal visibility
  tocOpen: boolean;
  aiPanelOpen: boolean;
  audioBarOpen: boolean;
  settingsOpen: boolean;
  commandPaletteOpen: boolean;
  exportDialogOpen: boolean;

  // Settings & Secrets
  settings: AppSettings;
  secretStatuses: SecretKeyStatus;
  discoveredLocalModels: DiscoveredLocalModel[];
  remoteProviderModels: RemoteProviderModel[];

  // Imperative viewport controller registered by PdfViewport
  viewportController: PdfViewportController | null;

  // Actions
  setDocument: (doc: ParsedDocument | null, bytes: Uint8Array | null) => void;
  updateParsedDocument: (doc: ParsedDocument) => void;
  setRecentDocuments: (docs: RecentDocument[]) => void;
  setAnnotations: (annotations: PdfAnnotation[]) => void;
  addAnnotation: (annotation: PdfAnnotation) => void;
  removeAnnotation: (annotationId: string) => void;
  setIsOpeningDocument: (opening: boolean) => void;
  setIngestionProgress: (progress: IngestionProgressEvent | null) => void;
  setRagStatus: (status: RagIndexStatus | null) => void;
  setCurrentPage: (page: number) => void;
  setVisiblePages: (pages: number[]) => void;
  setZoom: (zoom: number) => void;
  setSelection: (selection: UserTextSelection | null) => void;
  flashSentence: (sentenceId: string) => void;
  setSearchQuery: (query: string) => void;
  setTocOpen: (open: boolean) => void;
  toggleToc: () => void;
  setAiPanelOpen: (open: boolean) => void;
  toggleAiPanel: () => void;
  setAudioBarOpen: (open: boolean) => void;
  toggleAudioBar: () => void;
  setSettingsOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setExportDialogOpen: (open: boolean) => void;
  setSettings: (settings: AppSettings) => void;
  setSecretStatuses: (statuses: SecretKeyStatus) => void;
  setDiscoveredLocalModels: (models: DiscoveredLocalModel[]) => void;
  setRemoteProviderModels: (models: RemoteProviderModel[]) => void;
  registerViewportController: (
    controller: PdfViewportController | null
  ) => void;
  navigateToLocation: (
    pageNumber: number,
    sentenceId?: string,
    flashHighlight?: boolean
  ) => void;
  buildReadingContextSnapshot: (extras?: {
    tts?: ReadingContextSnapshot["tts"];
    canvas?: ReadingContextSnapshot["canvas"];
  }) => ReadingContextSnapshot | null;
}

let flashTimeoutHandle: ReturnType<typeof setTimeout> | null = null;

export const useWorkspaceStore = create<WorkspaceStoreState>((set, get) => ({
  addAnnotation: (annotation) =>
    set((state) => ({
      annotations: [
        ...state.annotations.filter((item) => item.id !== annotation.id),
        annotation,
      ],
    })),
  aiPanelOpen: true,
  annotations: [],
  audioBarOpen: true,
  buildReadingContextSnapshot: (extras) => {
    const state = get();
    const doc = state.document;
    if (!doc) {
      return null;
    }

    return {
      canvas: extras?.canvas,
      documentAuthor: doc.metadata.author,
      documentHash: doc.metadata.documentHash,
      documentTitle: doc.metadata.title,
      selection: state.selection
        ? {
            pageNumber: state.selection.pageNumber,
            rects: state.selection.rects,
            selectedText: state.selection.selectedText,
          }
        : undefined,
      totalPages: doc.metadata.pageCount,
      tts: extras?.tts ?? { isPlaying: false },
      visiblePages:
        state.visiblePages.length > 0
          ? state.visiblePages
          : [state.currentPage],
    };
  },
  commandPaletteOpen: false,
  currentPage: 1,
  discoveredLocalModels: [],
  document: null,
  exportDialogOpen: false,
  flashSentence: (sentenceId) => {
    if (flashTimeoutHandle) {
      clearTimeout(flashTimeoutHandle);
    }
    set({ flashedSentenceId: sentenceId });
    flashTimeoutHandle = setTimeout(() => {
      set({ flashedSentenceId: null });
    }, 1800);
  },
  flashedSentenceId: null,
  ingestionProgress: null,
  isOpeningDocument: false,
  navigateToLocation: (pageNumber, sentenceId, flashHighlight = true) => {
    const { viewportController, flashSentence } = get();
    set({ currentPage: pageNumber });
    if (sentenceId && viewportController) {
      viewportController.scrollToSentence(sentenceId, true);
      if (flashHighlight) {
        flashSentence(sentenceId);
      }
      return;
    }
    viewportController?.scrollToPage(pageNumber, true);
  },
  pdfBytes: null,
  ragStatus: null,
  recentDocuments: [],
  registerViewportController: (viewportController) =>
    set({ viewportController }),
  remoteProviderModels: [],
  removeAnnotation: (annotationId) =>
    set((state) => ({
      annotations: state.annotations.filter((item) => item.id !== annotationId),
    })),
  searchQuery: "",
  secretStatuses: DEFAULT_SECRET_STATUS,
  selection: null,
  setAiPanelOpen: (aiPanelOpen) => set({ aiPanelOpen }),
  setAnnotations: (annotations) => set({ annotations }),
  setAudioBarOpen: (audioBarOpen) => set({ audioBarOpen }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setCurrentPage: (currentPage) => set({ currentPage }),
  setDiscoveredLocalModels: (discoveredLocalModels) =>
    set({ discoveredLocalModels }),
  setDocument: (doc, bytes) =>
    set({
      annotations: [],
      currentPage: 1,
      document: doc,
      flashedSentenceId: null,
      pdfBytes: bytes,
      selection: null,
      visiblePages: doc ? [1] : [],
    }),
  setExportDialogOpen: (exportDialogOpen) => set({ exportDialogOpen }),
  setIngestionProgress: (ingestionProgress) => set({ ingestionProgress }),
  setIsOpeningDocument: (isOpeningDocument) => set({ isOpeningDocument }),
  setRagStatus: (ragStatus) => set({ ragStatus }),
  setRecentDocuments: (recentDocuments) => set({ recentDocuments }),
  setRemoteProviderModels: (remoteProviderModels) =>
    set({ remoteProviderModels }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSecretStatuses: (secretStatuses) => set({ secretStatuses }),
  setSelection: (selection) => set({ selection }),
  setSettings: (settings) => set({ settings }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setTocOpen: (tocOpen) => set({ tocOpen }),
  setVisiblePages: (visiblePages) => set({ visiblePages }),
  setZoom: (zoom) => set({ zoom: Math.max(0.5, Math.min(3, zoom)) }),
  settings: DEFAULT_APP_SETTINGS,
  settingsOpen: false,
  tocOpen: true,
  toggleAiPanel: () => set((state) => ({ aiPanelOpen: !state.aiPanelOpen })),
  toggleAudioBar: () => set((state) => ({ audioBarOpen: !state.audioBarOpen })),
  toggleToc: () => set((state) => ({ tocOpen: !state.tocOpen })),
  updateParsedDocument: (doc) => set({ document: doc }),
  viewportController: null,
  visiblePages: [1],
  zoom: 1.15,
}));
