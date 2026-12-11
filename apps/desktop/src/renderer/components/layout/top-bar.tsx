import {
  FolderOpen,
  Headphones,
  Loader2,
  Minus,
  Plus,
  Search,
  Shapes,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import type { RagIndexStatus } from "../../../shared/types/ai";
import type { IngestionProgressEvent } from "../../../shared/types/document";
import { cn } from "../../lib/cn";
import { useCanvasStore } from "../../store/canvas-store";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.15;
const DEFAULT_ZOOM = 1.15;

export interface TopBarProps {
  onOpenPdf: () => void;
}

interface StatusPillProps {
  ingestionProgress: IngestionProgressEvent | null;
  ragStatus: RagIndexStatus | null;
}

const DocumentStatusIndicator = ({
  ingestionProgress,
  ragStatus,
}: StatusPillProps) => {
  if (
    ingestionProgress &&
    ingestionProgress.stage !== "complete" &&
    ingestionProgress.stage !== "error"
  ) {
    const pageSuffix =
      ingestionProgress.currentPage && ingestionProgress.totalPages
        ? ` ${ingestionProgress.currentPage}/${ingestionProgress.totalPages}`
        : "";
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-orange-500/12 px-2.5 py-0.5 text-[11px] font-medium text-orange-700">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span className="max-w-36 truncate">
          {ingestionProgress.message}
          {pageSuffix}
        </span>
      </span>
    );
  }

  if (ragStatus?.state === "indexing") {
    const progressText =
      ragStatus.totalChunks > 0
        ? `Indexing ${ragStatus.indexedChunks}/${ragStatus.totalChunks}`
        : "Indexing…";
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-sky-500/12 px-2.5 py-0.5 text-[11px] font-medium text-sky-700">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span>{progressText}</span>
      </span>
    );
  }

  if (ragStatus?.state === "ready" && ragStatus.indexedChunks > 0) {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
        title={`RAG index ready (${ragStatus.indexedChunks} chunks)`}
      >
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        Indexed
      </span>
    );
  }

  return null;
};

export const TopBar = ({ onOpenPdf }: TopBarProps) => {
  const document = useWorkspaceStore((s) => s.document);
  const isOpeningDocument = useWorkspaceStore((s) => s.isOpeningDocument);
  const ingestionProgress = useWorkspaceStore((s) => s.ingestionProgress);
  const ragStatus = useWorkspaceStore((s) => s.ragStatus);
  const currentPage = useWorkspaceStore((s) => s.currentPage);
  const zoom = useWorkspaceStore((s) => s.zoom);
  const settings = useWorkspaceStore((s) => s.settings);
  const setZoom = useWorkspaceStore((s) => s.setZoom);
  const setCommandPaletteOpen = useWorkspaceStore(
    (s) => s.setCommandPaletteOpen
  );
  const navigateToLocation = useWorkspaceStore((s) => s.navigateToLocation);

  const canvasState = useCanvasStore((s) => s.canvasState);
  const canvasOpen = useCanvasStore((s) => s.isOpen);
  const updatedByAi = useCanvasStore((s) => s.updatedByAi);
  const toggleCanvas = useCanvasStore((s) => s.toggleCanvas);

  const listenMode = useTtsStore((s) => s.playback.listenMode);
  const setListenMode = useTtsStore((s) => s.setListenMode);

  const [pageDraft, setPageDraft] = useState(String(currentPage));
  const [isEditingPage, setIsEditingPage] = useState(false);

  useEffect(() => {
    if (!isEditingPage) {
      setPageDraft(String(currentPage));
    }
  }, [currentPage, isEditingPage]);

  const totalPages = document?.metadata.pageCount ?? 0;

  const canvasElementCount = useMemo(() => {
    if (!canvasState) {
      return 0;
    }
    let count = 0;
    for (const board of canvasState.boards) {
      for (const el of board.elements) {
        if (!el.isDeleted) {
          count += 1;
        }
      }
    }
    return count;
  }, [canvasState]);

  const commitPageJump = () => {
    setIsEditingPage(false);
    if (!document || totalPages === 0) {
      setPageDraft("1");
      return;
    }
    const parsed = Math.trunc(Number(pageDraft.trim()));
    if (Number.isNaN(parsed)) {
      setPageDraft(String(currentPage));
      return;
    }
    const clamped = Math.max(1, Math.min(totalPages, parsed));
    setPageDraft(String(clamped));
    if (clamped !== currentPage) {
      navigateToLocation(clamped, undefined, false);
    }
  };

  const handlePageSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    commitPageJump();
  };

  const zoomPercent = Math.round(zoom * 100);
  let canvasButtonTone =
    "bg-zinc-900/[0.07] text-zinc-800 hover:bg-zinc-900 hover:text-white";
  if (updatedByAi) {
    canvasButtonTone = "bg-warm text-white shadow-sm";
  } else if (canvasOpen) {
    canvasButtonTone = "bg-zinc-900 text-white shadow-xs";
  }

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-black/[0.07] bg-white/95 px-4 text-zinc-900 select-none [app-region:drag]">
      {/* Left: Document Title & Live Index Status */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 [app-region:no-drag]">
        {document ? (
          <>
            <span
              className="truncate text-[13px] font-semibold tracking-tight text-zinc-900"
              title={document.metadata.title}
            >
              {document.metadata.title}
            </span>
            <DocumentStatusIndicator
              ingestionProgress={ingestionProgress}
              ragStatus={ragStatus}
            />
          </>
        ) : (
          <button
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-zinc-900/[0.05] px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-900/[0.09] hover:text-zinc-950 disabled:opacity-50"
            disabled={isOpeningDocument}
            onClick={onOpenPdf}
            type="button"
          >
            {isOpeningDocument ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FolderOpen className="size-3.5 text-zinc-500" />
            )}
            <span>Open PDF</span>
          </button>
        )}
      </div>

      {/* Center: Tactile Paper-Chrome Page & Zoom Controls */}
      {document ? (
        <div className="flex shrink-0 items-center gap-2 [app-region:no-drag]">
          <form
            className="flex h-7.5 items-center gap-1 rounded-full bg-zinc-900/[0.045] px-2.5 text-xs"
            onSubmit={handlePageSubmit}
          >
            <input
              aria-label="Jump to page"
              className="w-8 rounded bg-transparent text-center font-mono text-xs font-medium text-zinc-900 focus:bg-white focus:ring-1 focus:ring-zinc-300 focus:outline-none"
              inputMode="numeric"
              onBlur={commitPageJump}
              onChange={(event) => setPageDraft(event.target.value)}
              onFocus={(event) => {
                setIsEditingPage(true);
                event.currentTarget.select();
              }}
              type="text"
              value={pageDraft}
            />
            <span className="font-mono text-[11px] text-zinc-400">
              / {totalPages}
            </span>
          </form>

          <div className="flex h-7.5 items-center rounded-full bg-zinc-900/[0.045] p-0.5">
            <button
              aria-label="Zoom out"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-zinc-600 transition-colors hover:bg-white hover:text-zinc-950 disabled:pointer-events-none disabled:opacity-35"
              disabled={zoom <= MIN_ZOOM}
              onClick={() =>
                setZoom(Math.round((zoom - ZOOM_STEP) * 100) / 100)
              }
              title="Zoom out"
              type="button"
            >
              <Minus className="size-3" />
            </button>
            <button
              aria-label="Reset zoom"
              className="min-w-11 cursor-pointer rounded-full px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-700 transition-colors hover:bg-white hover:text-zinc-950"
              onClick={() => setZoom(DEFAULT_ZOOM)}
              title="Reset zoom to 115%"
              type="button"
            >
              {zoomPercent}%
            </button>
            <button
              aria-label="Zoom in"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-zinc-600 transition-colors hover:bg-white hover:text-zinc-950 disabled:pointer-events-none disabled:opacity-35"
              disabled={zoom >= MAX_ZOOM}
              onClick={() =>
                setZoom(Math.round((zoom + ZOOM_STEP) * 100) / 100)
              }
              title="Zoom in"
              type="button"
            >
              <Plus className="size-3" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Right: Listen Toggle, Search, and Signature Dark Canvas Pill */}
      <div className="flex shrink-0 items-center justify-end gap-1.5 [app-region:no-drag]">
        {document ? (
          <button
            aria-label="Toggle Listen Mode"
            aria-pressed={listenMode}
            className={cn(
              "inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors",
              listenMode
                ? "bg-orange-500/14 text-orange-700"
                : "text-zinc-600 hover:bg-zinc-900/[0.06] hover:text-zinc-950"
            )}
            onClick={() => setListenMode(!listenMode)}
            title="Listen Mode: click any sentence to start synced reading"
            type="button"
          >
            <Headphones className="size-3.5" />
            <span className="hidden lg:inline">Listen</span>
          </button>
        ) : null}

        <button
          aria-label="Search document and commands"
          className="inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-900/[0.06] hover:text-zinc-950"
          onClick={() => setCommandPaletteOpen(true)}
          title="Command Palette & Search (⌘K)"
          type="button"
        >
          <Search className="size-3.5" />
          <kbd className="hidden rounded bg-zinc-900/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 xl:inline">
            ⌘K
          </kbd>
        </button>

        <button
          aria-label="Toggle concept canvas"
          aria-pressed={canvasOpen}
          className={cn(
            "inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-[background-color,transform,box-shadow] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40",
            canvasButtonTone
          )}
          disabled={!document}
          onClick={() => toggleCanvas(settings.canvas.preferredRevealMode)}
          title="Concept Canvas (⌘⇧C)"
          type="button"
        >
          <Shapes className="size-3.5" />
          <span>
            Canvas
            {canvasElementCount > 0 ? ` · ${canvasElementCount}` : ""}
          </span>
        </button>
      </div>
    </header>
  );
};
