import { create } from "zustand";

import type {
  CanvasBoard,
  CanvasDisplayMode,
  CanvasDocumentState,
  CanvasElementData,
  CanvasElementUpsertInput,
  CanvasMermaidInput,
  CanvasSceneSummary,
  CanvasSyncEvent,
} from "../../shared/types/canvas";

export interface CanvasImperativeHandle {
  getSceneSummary: (includeSnapshot: boolean) => Promise<CanvasSceneSummary>;
  upsertElements: (
    input: CanvasElementUpsertInput
  ) => Promise<{ addedIds: string[]; totalElements: number }>;
  createFromMermaid: (
    input: CanvasMermaidInput
  ) => Promise<{ addedIds: string[]; totalElements: number }>;
  exportImage: (format: "png" | "svg") => Promise<string | null>;
}

export interface CanvasStoreState {
  canvasState: CanvasDocumentState | null;
  isOpen: boolean;
  displayMode: CanvasDisplayMode;
  updatedByAi: boolean;
  selectedElementIds: string[];
  controller: CanvasImperativeHandle | null;

  setCanvasState: (state: CanvasDocumentState | null) => void;
  applySyncEvent: (
    event: CanvasSyncEvent,
    preferredMode?: CanvasDisplayMode
  ) => void;
  openCanvas: (mode?: CanvasDisplayMode) => void;
  hideCanvas: () => void;
  toggleCanvas: (preferredMode?: CanvasDisplayMode) => void;
  setDisplayMode: (mode: CanvasDisplayMode) => void;
  clearUpdatedByAi: () => void;
  setSelectedElementIds: (ids: string[]) => void;
  registerController: (controller: CanvasImperativeHandle | null) => void;

  setActiveBoard: (boardId: string, sourceWindow: "main" | "detached") => void;
  createBoard: (
    name: string,
    sourceWindow: "main" | "detached"
  ) => CanvasBoard | null;
  renameBoard: (
    boardId: string,
    name: string,
    sourceWindow: "main" | "detached"
  ) => void;
  deleteBoard: (boardId: string, sourceWindow: "main" | "detached") => void;
  updateActiveBoardElements: (
    elements: CanvasElementData[],
    sourceWindow: "main" | "detached",
    appState?: Record<string, unknown>
  ) => void;
}

const persistCanvas = (
  nextState: CanvasDocumentState,
  sourceWindow: "main" | "detached"
): void => {
  if (typeof window !== "undefined" && window.desktop) {
    void window.desktop.saveCanvas(nextState, sourceWindow);
  }
};

export const useCanvasStore = create<CanvasStoreState>((set, get) => ({
  applySyncEvent: (event, preferredMode) =>
    set((prev) => ({
      canvasState: event.state,
      displayMode:
        event.revealRequested && !prev.isOpen && preferredMode
          ? preferredMode
          : prev.displayMode,
      isOpen: event.revealRequested ? true : prev.isOpen,
      updatedByAi: event.updatedByAi ? true : prev.updatedByAi,
    })),
  canvasState: null,
  clearUpdatedByAi: () => set({ updatedByAi: false }),
  controller: null,
  createBoard: (name, sourceWindow) => {
    const current = get().canvasState;
    if (!current) {
      return null;
    }
    const now = Date.now();
    const newBoard: CanvasBoard = {
      createdAt: now,
      elements: [],
      id: `board_${crypto.randomUUID().slice(0, 8)}`,
      name: name.trim() || "Untitled Board",
      updatedAt: now,
    };
    const nextState: CanvasDocumentState = {
      ...current,
      activeBoardId: newBoard.id,
      boards: [...current.boards, newBoard],
      updatedAt: now,
    };
    set({ canvasState: nextState, selectedElementIds: [] });
    persistCanvas(nextState, sourceWindow);
    return newBoard;
  },
  deleteBoard: (boardId, sourceWindow) => {
    const current = get().canvasState;
    if (!current || current.boards.length <= 1) {
      return;
    }
    const remaining = current.boards.filter((board) => board.id !== boardId);
    const nextActive =
      current.activeBoardId === boardId
        ? (remaining[0]?.id ?? current.activeBoardId)
        : current.activeBoardId;
    const nextState: CanvasDocumentState = {
      ...current,
      activeBoardId: nextActive,
      boards: remaining,
      updatedAt: Date.now(),
    };
    set({ canvasState: nextState, selectedElementIds: [] });
    persistCanvas(nextState, sourceWindow);
  },
  displayMode: "floating",
  hideCanvas: () => set({ isOpen: false, updatedByAi: false }),
  isOpen: false,
  openCanvas: (mode) =>
    set((state) => ({
      displayMode: mode ?? state.displayMode,
      isOpen: true,
    })),
  registerController: (controller) => set({ controller }),
  renameBoard: (boardId, name, sourceWindow) => {
    const current = get().canvasState;
    if (!current || !name.trim()) {
      return;
    }
    const now = Date.now();
    const nextState: CanvasDocumentState = {
      ...current,
      boards: current.boards.map((board) =>
        board.id === boardId
          ? { ...board, name: name.trim(), updatedAt: now }
          : board
      ),
      updatedAt: now,
    };
    set({ canvasState: nextState });
    persistCanvas(nextState, sourceWindow);
  },
  selectedElementIds: [],
  setActiveBoard: (boardId, sourceWindow) => {
    const current = get().canvasState;
    if (!current) {
      return;
    }
    const nextState: CanvasDocumentState = {
      ...current,
      activeBoardId: boardId,
      updatedAt: Date.now(),
    };
    set({ canvasState: nextState, selectedElementIds: [] });
    persistCanvas(nextState, sourceWindow);
  },
  setCanvasState: (canvasState) =>
    set({
      canvasState,
      isOpen: false,
      selectedElementIds: [],
      updatedByAi: false,
    }),
  setDisplayMode: (displayMode) => set({ displayMode }),
  setSelectedElementIds: (selectedElementIds) => set({ selectedElementIds }),
  toggleCanvas: (preferredMode) =>
    set((state) => {
      if (state.isOpen) {
        return { isOpen: false, updatedByAi: false };
      }
      return {
        displayMode: preferredMode ?? state.displayMode,
        isOpen: true,
      };
    }),
  updateActiveBoardElements: (elements, sourceWindow, appState) => {
    const current = get().canvasState;
    if (!current) {
      return;
    }
    const now = Date.now();
    const nextState: CanvasDocumentState = {
      ...current,
      boards: current.boards.map((board) =>
        board.id === current.activeBoardId
          ? {
              ...board,
              appState: appState ?? board.appState,
              elements,
              updatedAt: now,
            }
          : board
      ),
      updatedAt: now,
    };
    set({ canvasState: nextState });
    persistCanvas(nextState, sourceWindow);
  },
  updatedByAi: false,
}));
