import "@excalidraw/excalidraw/index.css";
import { Excalidraw, getSceneVersion } from "@excalidraw/excalidraw";
import type {
  AppState,
  ExcalidrawImperativeAPI,
  ExcalidrawProps,
} from "@excalidraw/excalidraw/types";
import {
  Check,
  ExternalLink,
  Layers,
  MapPin,
  PanelRight,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  CanvasBoard,
  CanvasElementData,
  PdfAnchor,
} from "../../../shared/types/canvas";
import { cn } from "../../lib/cn";
import type { CanvasImperativeHandle } from "../../store/canvas-store";
import { useCanvasStore } from "../../store/canvas-store";
import { useChatStore } from "../../store/chat-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import {
  buildElementsFromMermaid,
  buildElementsFromUpsertSpecs,
  castToExcalidrawElements,
  exportBoardToBase64,
  extractCanvasSceneSummary,
  extractSelectedElementLabels,
} from "./canvas-adapter";

export interface ConceptCanvasProps {
  windowMode: "main" | "detached";
  onNavigatePdf?: (pageNumber: number, sentenceId?: string) => void;
  dragHandleClassName?: string;
  className?: string;
}

interface AnchoredBadgeItem {
  elementId: string;
  label: string;
  anchor: PdfAnchor;
}

const SAVE_DEBOUNCE_MS = 220;

const resolveExcalidrawTheme = (
  theme: "dark" | "light" | "system"
): NonNullable<ExcalidrawProps["theme"]> => {
  if (theme === "light") {
    return "light";
  }
  if (theme === "dark") {
    return "dark";
  }
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: light)").matches
  ) {
    return "light";
  }
  return "dark";
};

const getContainerId = (el: CanvasElementData): string | undefined =>
  typeof el.containerId === "string" ? el.containerId : undefined;

const collectAnchoredBadges = (
  board: CanvasBoard | null
): AnchoredBadgeItem[] => {
  if (!board) {
    return [];
  }
  const active = board.elements.filter((el) => !el.isDeleted);
  const boundTextByContainer = new Map<string, string>();
  for (const el of active) {
    const containerId = getContainerId(el);
    if (el.type === "text" && containerId && typeof el.text === "string") {
      boundTextByContainer.set(containerId, el.text.trim());
    }
  }

  const badges: AnchoredBadgeItem[] = [];
  for (const el of active) {
    const anchor = el.customData?.pdfAnchor;
    if (!anchor) {
      continue;
    }
    const label =
      boundTextByContainer.get(el.id) ||
      (typeof el.text === "string" ? el.text.trim() : "") ||
      anchor.sectionTitle ||
      anchor.excerpt ||
      `Page ${anchor.pageNumber}`;
    badges.push({
      anchor,
      elementId: el.id,
      label,
    });
  }
  return badges;
};

const extractSelectedIdsFromAppState = (appState: AppState): string[] => {
  const map = appState.selectedElementIds;
  if (!map) {
    return [];
  }
  const ids: string[] = [];
  for (const [id, isSelected] of Object.entries(map)) {
    if (isSelected) {
      ids.push(id);
    }
  }
  return ids;
};

const areStringArraysEqual = (
  a: readonly string[],
  b: readonly string[]
): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  for (const [idx, val] of a.entries()) {
    if (b[idx] !== val) {
      return false;
    }
  }
  return true;
};

const EXCALIDRAW_UI_OPTIONS = {
  canvasActions: {
    export: false as const,
    loadScene: false,
    saveAsImage: true,
    saveToActiveFile: false,
    toggleTheme: false,
  },
};

interface BoardSelectorControlsProps {
  boards: CanvasBoard[];
  activeBoard: CanvasBoard | null;
  hasCanvasState: boolean;
  windowMode: "main" | "detached";
}

const BoardSelectorControls = ({
  boards,
  activeBoard,
  hasCanvasState,
  windowMode,
}: BoardSelectorControlsProps) => {
  const [mode, setMode] = useState<"idle" | "renaming" | "creating">("idle");
  const [draftName, setDraftName] = useState("");

  if (mode === "renaming") {
    return (
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (activeBoard && draftName.trim()) {
            useCanvasStore
              .getState()
              .renameBoard(activeBoard.id, draftName.trim(), windowMode);
          }
          setMode("idle");
        }}
      >
        <input
          aria-label="Rename board"
          className="w-36 rounded border border-sky-500/60 bg-zinc-950 px-1.5 py-0.5 text-xs text-zinc-100 outline-none"
          onChange={(event) => setDraftName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setMode("idle");
            }
          }}
          type="text"
          value={draftName}
        />
        <button
          aria-label="Save board name"
          className="rounded p-1 text-emerald-400 hover:bg-zinc-800"
          type="submit"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
        <button
          aria-label="Cancel rename"
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800"
          onClick={() => setMode("idle")}
          type="button"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </form>
    );
  }

  if (mode === "creating") {
    return (
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = draftName.trim();
          const fallbackName = `Board ${boards.length + 1}`;
          useCanvasStore
            .getState()
            .createBoard(trimmed || fallbackName, windowMode);
          setDraftName("");
          setMode("idle");
        }}
      >
        <input
          aria-label="New board name"
          className="w-36 rounded border border-sky-500/60 bg-zinc-950 px-1.5 py-0.5 text-xs text-zinc-100 outline-none"
          onChange={(event) => setDraftName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setMode("idle");
            }
          }}
          placeholder="Chapter 3 Map..."
          type="text"
          value={draftName}
        />
        <button
          aria-label="Confirm create board"
          className="rounded p-1 text-emerald-400 hover:bg-zinc-800"
          type="submit"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
        <button
          aria-label="Cancel create board"
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800"
          onClick={() => setMode("idle")}
          type="button"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </form>
    );
  }

  return (
    <>
      <select
        aria-label="Select canvas board"
        className="max-w-[160px] truncate rounded border border-zinc-700/80 bg-zinc-950 px-2 py-0.5 text-xs font-medium text-zinc-100 outline-none hover:border-zinc-600 focus:border-sky-500"
        disabled={!hasCanvasState}
        onChange={(event) =>
          useCanvasStore
            .getState()
            .setActiveBoard(event.target.value, windowMode)
        }
        value={activeBoard?.id ?? ""}
      >
        {boards.map((board) => (
          <option key={board.id} value={board.id}>
            {board.name}
          </option>
        ))}
      </select>

      <button
        aria-label="Create new canvas board"
        className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        disabled={!hasCanvasState}
        onClick={() => {
          setDraftName("");
          setMode("creating");
        }}
        title="New Board"
        type="button"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      <button
        aria-label="Rename active board"
        className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        disabled={!activeBoard}
        onClick={() => {
          if (!activeBoard) {
            return;
          }
          setDraftName(activeBoard.name);
          setMode("renaming");
        }}
        title="Rename Board"
        type="button"
      >
        <Pencil className="h-3 w-3" />
      </button>
      <button
        aria-label="Delete active board"
        className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-rose-400 disabled:opacity-35"
        disabled={!activeBoard || boards.length <= 1}
        onClick={() => {
          if (activeBoard) {
            useCanvasStore.getState().deleteBoard(activeBoard.id, windowMode);
          }
        }}
        title="Delete Board"
        type="button"
      >
        <Trash2 className="h-3 w-3" />
      </button>
    </>
  );
};

interface AnchorBadgesStripProps {
  badges: AnchoredBadgeItem[];
  selectedSet: Set<string>;
  onAnchorClick: (anchor: PdfAnchor) => void;
  onFocusElement: (elementId: string) => void;
}

const AnchorBadgesStrip = ({
  badges,
  selectedSet,
  onAnchorClick,
  onFocusElement,
}: AnchorBadgesStripProps) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  if (badges.length === 0) {
    return null;
  }

  return (
    <nav
      aria-label="PDF passage anchors on this board"
      className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-zinc-800/90 bg-zinc-900/90 px-2.5 py-1.5"
    >
      <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
        <MapPin className="h-3 w-3 text-amber-400" />
        PDF Anchors
      </span>
      {badges.map((item) => {
        const isHighlighted =
          selectedSet.has(item.elementId) || hoveredId === item.elementId;
        const sectionPart = item.anchor.sectionTitle
          ? ` · ${item.anchor.sectionTitle}`
          : "";
        return (
          <div
            className={cn(
              "inline-flex shrink-0 items-center overflow-hidden rounded-full border text-[11px] transition-colors",
              isHighlighted
                ? "border-amber-400/70 bg-amber-500/20 text-amber-100"
                : "border-zinc-700/80 bg-zinc-800/70 text-zinc-300 hover:border-amber-500/50 hover:text-amber-200"
            )}
            key={item.elementId}
            onMouseEnter={() => setHoveredId(item.elementId)}
            onMouseLeave={() => setHoveredId(null)}
          >
            <button
              className="inline-flex items-center gap-1 px-2 py-0.5 font-medium"
              onClick={() => onAnchorClick(item.anchor)}
              title={`${item.label}${sectionPart} — Jump to page ${item.anchor.pageNumber}`}
              type="button"
            >
              <span className="max-w-[140px] truncate">{item.label}</span>
              <span className="font-mono text-[10px] text-amber-300">
                p. {item.anchor.pageNumber} ↗
              </span>
            </button>
            <button
              aria-label={`Locate "${item.label}" on canvas`}
              className="border-l border-zinc-700/70 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-700/70 hover:text-zinc-100"
              onClick={() => onFocusElement(item.elementId)}
              title="Center on canvas"
              type="button"
            >
              ◎
            </button>
          </div>
        );
      })}
    </nav>
  );
};

interface ModeControlsProps {
  displayMode: "floating" | "docked" | "detached";
  selectedCount: number;
  onAskAi: () => void;
  onPopOut: () => void;
}

const MainModeControls = ({
  displayMode,
  selectedCount,
  onAskAi,
  onPopOut,
}: ModeControlsProps) => (
  <div className="flex shrink-0 items-center gap-1.5">
    <button
      className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/25"
      onClick={onAskAi}
      title={
        selectedCount > 0
          ? "Attach selected shapes + visual snapshot to AI chat"
          : "Attach current board + visual snapshot to AI chat"
      }
      type="button"
    >
      <Sparkles className="h-3 w-3" />
      <span>
        {selectedCount > 0
          ? `Ask AI about selection (${selectedCount})`
          : "Ask AI about board"}
      </span>
    </button>

    <div
      aria-label="Canvas display modes"
      className="flex items-center rounded-md border border-zinc-800 bg-zinc-950/80 p-0.5"
      role="group"
    >
      <button
        aria-pressed={displayMode === "floating"}
        className={cn(
          "rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors",
          displayMode === "floating"
            ? "bg-zinc-800 text-zinc-100"
            : "text-zinc-400 hover:text-zinc-200"
        )}
        onClick={() => useCanvasStore.getState().setDisplayMode("floating")}
        title="Floating overlay"
        type="button"
      >
        Floating
      </button>
      <button
        aria-pressed={displayMode === "docked"}
        className={cn(
          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors",
          displayMode === "docked"
            ? "bg-zinc-800 text-zinc-100"
            : "text-zinc-400 hover:text-zinc-200"
        )}
        onClick={() => useCanvasStore.getState().setDisplayMode("docked")}
        title="Dock split pane"
        type="button"
      >
        <PanelRight className="h-3 w-3" />
        Docked
      </button>
      <button
        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-200"
        onClick={onPopOut}
        title="Pop out into separate window"
        type="button"
      >
        <ExternalLink className="h-3 w-3" />
        Pop Out
      </button>
    </div>

    <button
      aria-label="Hide concept canvas"
      className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-800/80 px-2 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:bg-zinc-700"
      onClick={() => useCanvasStore.getState().hideCanvas()}
      title="Hide canvas without losing drawings (Esc)"
      type="button"
    >
      <span>Hide</span>
      <X className="h-3 w-3" />
    </button>
  </div>
);

export const ConceptCanvas = ({
  windowMode,
  onNavigatePdf,
  dragHandleClassName,
  className,
}: ConceptCanvasProps) => {
  const canvasState = useCanvasStore((s) => s.canvasState);
  const displayMode = useCanvasStore((s) => s.displayMode);
  const updatedByAi = useCanvasStore((s) => s.updatedByAi);
  const selectedElementIds = useCanvasStore((s) => s.selectedElementIds);
  const themeSetting = useWorkspaceStore((s) => s.settings.theme);

  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const lastAppliedVersionRef = useRef<number>(-1);
  const lastBoardIdRef = useRef<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isApplyingExternalRef = useRef<boolean>(false);

  const activeBoard = useMemo<CanvasBoard | null>(() => {
    if (!canvasState) {
      return null;
    }
    return (
      canvasState.boards.find(
        (board) => board.id === canvasState.activeBoardId
      ) ??
      canvasState.boards[0] ??
      null
    );
  }, [canvasState]);

  const excalidrawTheme = useMemo(
    () => resolveExcalidrawTheme(themeSetting),
    [themeSetting]
  );

  const anchoredBadges = useMemo(
    () => collectAnchoredBadges(activeBoard),
    [activeBoard]
  );

  const selectedSet = useMemo(
    () => new Set(selectedElementIds),
    [selectedElementIds]
  );

  const getCurrentElements = useCallback((): CanvasElementData[] => {
    const apiElements = apiRef.current?.getSceneElements();
    if (apiElements) {
      return [...apiElements] as unknown as CanvasElementData[];
    }
    const storeState = useCanvasStore.getState().canvasState;
    const board = storeState?.boards.find(
      (b) => b.id === storeState.activeBoardId
    );
    return board?.elements ?? [];
  }, []);

  const applyAiElementsToScene = useCallback(
    (
      elements: CanvasElementData[],
      addedIds: string[],
      reveal: boolean | undefined
    ): { addedIds: string[]; totalElements: number } => {
      const excalidrawNext = castToExcalidrawElements(elements);
      lastAppliedVersionRef.current = getSceneVersion(excalidrawNext);

      const api = apiRef.current;
      if (api) {
        isApplyingExternalRef.current = true;
        api.updateScene({ elements: excalidrawNext });
        const addedSet = new Set(addedIds);
        const addedElements = excalidrawNext.filter((el) =>
          addedSet.has(el.id)
        );
        if (addedElements.length > 0) {
          api.scrollToContent(addedElements, {
            animate: true,
            fitToContent: true,
          });
        }
        queueMicrotask(() => {
          isApplyingExternalRef.current = false;
        });
      }

      useCanvasStore.getState().updateActiveBoardElements(elements, windowMode);

      const { autoRevealOnAiWrite, preferredRevealMode } =
        useWorkspaceStore.getState().settings.canvas;
      if (reveal !== false && autoRevealOnAiWrite) {
        useCanvasStore.getState().openCanvas(preferredRevealMode);
      }
      useCanvasStore.setState({ updatedByAi: true });

      return {
        addedIds,
        totalElements: elements.filter((el) => !el.isDeleted).length,
      };
    },
    [windowMode]
  );

  useEffect(() => {
    const api = apiRef.current;
    if (!api || !activeBoard) {
      return;
    }
    const nextElements = castToExcalidrawElements(activeBoard.elements);
    const nextVersion = getSceneVersion(nextElements);
    const boardChanged = lastBoardIdRef.current !== activeBoard.id;

    if (!boardChanged && nextVersion === lastAppliedVersionRef.current) {
      return;
    }

    isApplyingExternalRef.current = true;
    lastBoardIdRef.current = activeBoard.id;
    lastAppliedVersionRef.current = nextVersion;
    api.updateScene({ elements: nextElements });
    if (boardChanged && nextElements.length > 0) {
      api.scrollToContent(nextElements, { animate: false, fitToContent: true });
    }
    queueMicrotask(() => {
      isApplyingExternalRef.current = false;
    });
  }, [activeBoard]);

  useEffect(() => {
    const controller: CanvasImperativeHandle = {
      createFromMermaid: async (input) => {
        const existing = getCurrentElements();
        const { elements, addedIds } = await buildElementsFromMermaid(
          existing,
          input
        );
        return applyAiElementsToScene(elements, addedIds, input.reveal);
      },

      exportImage: async (format) => {
        const existing = getCurrentElements();
        return await exportBoardToBase64(existing, format);
      },

      getSceneSummary: async (includeSnapshot) => {
        const store = useCanvasStore.getState();
        const board =
          store.canvasState?.boards.find(
            (b) => b.id === store.canvasState?.activeBoardId
          ) ?? store.canvasState?.boards[0];

        const liveElements = getCurrentElements();
        const effectiveBoard: CanvasBoard = board
          ? { ...board, elements: liveElements }
          : {
              createdAt: Date.now(),
              elements: liveElements,
              id: "board_main",
              name: "Main Concept Map",
              updatedAt: Date.now(),
            };

        const selectedIds = store.selectedElementIds;
        let snapshotPngBase64: string | undefined;
        if (includeSnapshot && liveElements.length > 0) {
          const exported = await exportBoardToBase64(
            liveElements,
            "png",
            selectedIds.length > 0 ? selectedIds : undefined
          );
          snapshotPngBase64 = exported ?? undefined;
        }

        return extractCanvasSceneSummary(
          effectiveBoard,
          selectedIds,
          snapshotPngBase64
        );
      },

      upsertElements: (input) => {
        const existing = getCurrentElements();
        const { elements, addedIds } = buildElementsFromUpsertSpecs(
          existing,
          input
        );
        return Promise.resolve(
          applyAiElementsToScene(elements, addedIds, input.reveal)
        );
      },
    };

    useCanvasStore.getState().registerController(controller);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      if (useCanvasStore.getState().controller === controller) {
        useCanvasStore.getState().registerController(null);
      }
    };
  }, [applyAiElementsToScene, getCurrentElements]);

  const handleExcalidrawChange = useCallback(
    (elements: readonly unknown[], appState: AppState) => {
      const nextSelected = extractSelectedIdsFromAppState(appState);
      const prevSelected = useCanvasStore.getState().selectedElementIds;
      if (!areStringArraysEqual(nextSelected, prevSelected)) {
        useCanvasStore.getState().setSelectedElementIds(nextSelected);
      }

      if (isApplyingExternalRef.current) {
        return;
      }

      const typedElements = elements as unknown as CanvasElementData[];
      const version = getSceneVersion(castToExcalidrawElements(typedElements));
      if (version === lastAppliedVersionRef.current) {
        return;
      }
      lastAppliedVersionRef.current = version;

      if (useCanvasStore.getState().updatedByAi) {
        useCanvasStore.getState().clearUpdatedByAi();
      }

      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        useCanvasStore
          .getState()
          .updateActiveBoardElements([...typedElements], windowMode);
      }, SAVE_DEBOUNCE_MS);
    },
    [windowMode]
  );

  const handleAskAiAboutCanvas = (): void => {
    const boardName = activeBoard?.name ?? "Main Concept Map";
    const liveElements = getCurrentElements();
    const selectedLabels = extractSelectedElementLabels(
      liveElements,
      selectedElementIds
    );

    let draft: string;
    if (selectedElementIds.length > 0 && selectedLabels.length > 0) {
      const preview = selectedLabels.slice(0, 4).join(", ");
      draft = `Explain the selected concept(s) (${preview}) on "${boardName}" and connect them to the paper.`;
    } else if (selectedElementIds.length > 0) {
      draft = `Inspect my selected sketch/elements on "${boardName}" and explain how they relate to the PDF.`;
    } else {
      draft = `Review my concept canvas "${boardName}", check my understanding against the paper, and suggest any missing links.`;
    }

    useChatStore.getState().setIncludeCanvasContext(true);
    useChatStore.getState().setPendingPromptDraft(draft);
    useWorkspaceStore.getState().setAiPanelOpen(true);
  };

  const handlePopOut = (): void => {
    const docHash =
      canvasState?.documentHash ??
      useWorkspaceStore.getState().document?.metadata.documentHash;
    if (!docHash) {
      return;
    }
    useCanvasStore.getState().setDisplayMode("detached");
    useCanvasStore.getState().hideCanvas();
    void window.desktop.openDetachedCanvas(docHash);
  };

  const handleAnchorClick = (anchor: PdfAnchor): void => {
    const firstSentenceId = anchor.sentenceIds?.[0];
    if (onNavigatePdf) {
      onNavigatePdf(anchor.pageNumber, firstSentenceId);
      return;
    }
    useWorkspaceStore
      .getState()
      .navigateToLocation(anchor.pageNumber, firstSentenceId, true);
  };

  const handleFocusElementOnCanvas = (elementId: string): void => {
    const api = apiRef.current;
    if (!api) {
      return;
    }
    const target = api.getSceneElements().find((el) => el.id === elementId);
    if (target) {
      api.scrollToContent([target], { animate: true, fitToContent: false });
    }
  };

  const initialBoardSnapshotRef = useRef<{
    elements: ReturnType<typeof castToExcalidrawElements>;
  } | null>(null);
  if (!initialBoardSnapshotRef.current && activeBoard) {
    initialBoardSnapshotRef.current = {
      elements: castToExcalidrawElements(activeBoard.elements),
    };
  }

  return (
    <section
      aria-label="Concept Canvas"
      className={cn(
        "flex h-full w-full flex-col overflow-hidden bg-zinc-950 text-zinc-100",
        className
      )}
    >
      <header
        className={cn(
          "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/90 bg-zinc-900/95 px-2.5 py-1.5 backdrop-blur-md",
          dragHandleClassName && "cursor-grab active:cursor-grabbing",
          dragHandleClassName
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Layers className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <BoardSelectorControls
            activeBoard={activeBoard}
            boards={canvasState?.boards ?? []}
            hasCanvasState={Boolean(canvasState)}
            windowMode={windowMode}
          />
          {updatedByAi ? (
            <button
              className="ml-1 inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-200 transition-colors hover:bg-violet-500/25"
              onClick={() => useCanvasStore.getState().clearUpdatedByAi()}
              title="Dismiss indicator"
              type="button"
            >
              <Sparkles className="h-2.5 w-2.5" />
              Updated by AI
            </button>
          ) : null}
        </div>

        {windowMode === "main" ? (
          <MainModeControls
            displayMode={displayMode}
            onAskAi={handleAskAiAboutCanvas}
            onPopOut={handlePopOut}
            selectedCount={selectedElementIds.length}
          />
        ) : null}
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <Excalidraw
          aiEnabled={false}
          excalidrawAPI={(api) => {
            apiRef.current = api;
            if (activeBoard) {
              const elements = castToExcalidrawElements(activeBoard.elements);
              lastBoardIdRef.current = activeBoard.id;
              lastAppliedVersionRef.current = getSceneVersion(elements);
            }
          }}
          initialData={initialBoardSnapshotRef.current ?? undefined}
          name={activeBoard?.name ?? "Concept Canvas"}
          onChange={handleExcalidrawChange}
          theme={excalidrawTheme}
          UIOptions={EXCALIDRAW_UI_OPTIONS}
        />
      </div>

      <AnchorBadgesStrip
        badges={anchoredBadges}
        onAnchorClick={handleAnchorClick}
        onFocusElement={handleFocusElementOnCanvas}
        selectedSet={selectedSet}
      />
    </section>
  );
};
