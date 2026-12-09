import {
  Download,
  FolderOpen,
  Loader2,
  Minus,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Shapes,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import type { RagIndexStatus } from "../../../shared/types/ai";
import type { IngestionProgressEvent } from "../../../shared/types/document";
import { cn } from "../../lib/cn";
import { useCanvasStore } from "../../store/canvas-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import { Badge, Button } from "../ui/primitives";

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

const DocumentStatusPill = ({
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
      <Badge className="shrink-0" variant="amber">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span className="max-w-36 truncate">
          {ingestionProgress.message}
          {pageSuffix}
        </span>
      </Badge>
    );
  }

  if (ragStatus?.state === "indexing") {
    const progressText =
      ragStatus.totalChunks > 0
        ? `Indexing ${ragStatus.indexedChunks}/${ragStatus.totalChunks}`
        : "Indexing RAG…";
    return (
      <Badge className="shrink-0" variant="sky">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span>{progressText}</span>
      </Badge>
    );
  }

  if (ragStatus?.state === "ready" && ragStatus.indexedChunks > 0) {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300"
        title={`RAG index ready (${ragStatus.indexedChunks} chunks)`}
      >
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        RAG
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
  const tocOpen = useWorkspaceStore((s) => s.tocOpen);
  const aiPanelOpen = useWorkspaceStore((s) => s.aiPanelOpen);
  const settings = useWorkspaceStore((s) => s.settings);
  const toggleToc = useWorkspaceStore((s) => s.toggleToc);
  const toggleAiPanel = useWorkspaceStore((s) => s.toggleAiPanel);
  const setZoom = useWorkspaceStore((s) => s.setZoom);
  const setCommandPaletteOpen = useWorkspaceStore(
    (s) => s.setCommandPaletteOpen
  );
  const setExportDialogOpen = useWorkspaceStore((s) => s.setExportDialogOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const navigateToLocation = useWorkspaceStore((s) => s.navigateToLocation);

  const canvasState = useCanvasStore((s) => s.canvasState);
  const canvasOpen = useCanvasStore((s) => s.isOpen);
  const updatedByAi = useCanvasStore((s) => s.updatedByAi);
  const toggleCanvas = useCanvasStore((s) => s.toggleCanvas);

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

  const handleCanvasClick = () => {
    toggleCanvas(settings.canvas.preferredRevealMode);
  };

  const zoomPercent = Math.round(zoom * 100);
  const isMac =
    typeof navigator !== "undefined" &&
    navigator.userAgent.toLowerCase().includes("mac");

  return (
    <header
      className={cn(
        "flex h-11 shrink-0 items-center justify-between gap-2 border-b border-zinc-800/90 bg-zinc-950/95 pr-2.5 text-zinc-100 select-none [app-region:drag]",
        isMac ? "pl-20" : "pl-2.5"
      )}
    >
      {/* Left: Open PDF, TOC, Document Title & Status */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 [app-region:no-drag]">
        <Button
          aria-label="Open PDF"
          disabled={isOpeningDocument}
          onClick={onOpenPdf}
          size="sm"
          title="Open PDF (⌘O)"
          variant="outline"
        >
          {isOpeningDocument ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
          ) : (
            <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
          )}
          <span className="hidden sm:inline">Open PDF</span>
        </Button>

        <Button
          aria-label="Toggle table of contents"
          aria-pressed={tocOpen}
          className={cn(
            tocOpen &&
              "border-amber-400/40 bg-amber-400/12 text-amber-300 hover:bg-amber-400/20"
          )}
          disabled={!document}
          onClick={toggleToc}
          size="sm"
          title="Table of Contents"
          variant="ghost"
        >
          <PanelLeft className="h-3.5 w-3.5" />
          <span className="hidden md:inline">TOC</span>
        </Button>

        {document ? (
          <div className="ml-1 flex min-w-0 items-center gap-2 border-l border-zinc-800/90 pl-2.5">
            <span
              className="truncate text-xs font-medium text-zinc-200"
              title={document.metadata.title}
            >
              {document.metadata.title}
            </span>
            <DocumentStatusPill
              ingestionProgress={ingestionProgress}
              ragStatus={ragStatus}
            />
          </div>
        ) : (
          <span className="ml-1 hidden truncate border-l border-zinc-800/90 pl-2.5 text-xs text-zinc-500 lg:inline">
            AI-Native PDF Study Workspace
          </span>
        )}
      </div>

      {/* Center: Page Jump & Zoom Controls */}
      <div className="flex shrink-0 items-center gap-1.5 [app-region:no-drag]">
        <form
          className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900/80 px-2 py-0.5"
          onSubmit={handlePageSubmit}
        >
          <span className="text-[11px] text-zinc-400">Page</span>
          <input
            aria-label="Jump to page"
            className="w-9 rounded bg-transparent px-1 text-center font-mono text-xs font-medium text-zinc-100 focus:bg-zinc-800 focus:ring-1 focus:ring-amber-400/60 focus:outline-none disabled:opacity-40"
            disabled={!document}
            inputMode="numeric"
            onBlur={commitPageJump}
            onChange={(event) => setPageDraft(event.target.value)}
            onFocus={(event) => {
              setIsEditingPage(true);
              event.currentTarget.select();
            }}
            type="text"
            value={document ? pageDraft : "—"}
          />
          <span className="font-mono text-[11px] text-zinc-500">
            / {document ? totalPages : "—"}
          </span>
        </form>

        <div className="flex items-center rounded-md border border-zinc-800 bg-zinc-900/80 p-0.5">
          <Button
            aria-label="Zoom out"
            className="h-6 w-6"
            disabled={!document || zoom <= MIN_ZOOM}
            onClick={() => setZoom(Math.round((zoom - ZOOM_STEP) * 100) / 100)}
            size="icon"
            title="Zoom out"
            variant="ghost"
          >
            <Minus className="h-3 w-3" />
          </Button>
          <button
            aria-label="Reset zoom"
            className="min-w-11 cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-40"
            disabled={!document}
            onClick={() => setZoom(DEFAULT_ZOOM)}
            title="Reset zoom to 115%"
            type="button"
          >
            {zoomPercent}%
          </button>
          <Button
            aria-label="Zoom in"
            className="h-6 w-6"
            disabled={!document || zoom >= MAX_ZOOM}
            onClick={() => setZoom(Math.round((zoom + ZOOM_STEP) * 100) / 100)}
            size="icon"
            title="Zoom in"
            variant="ghost"
          >
            <Plus className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Right: Search, Canvas, Export, AI, Settings */}
      <div className="flex shrink-0 items-center justify-end gap-1.5 [app-region:no-drag]">
        <Button
          aria-label="Search document and commands"
          className="text-zinc-300"
          onClick={() => setCommandPaletteOpen(true)}
          size="sm"
          title="Command Palette & Search (⌘K)"
          variant="outline"
        >
          <Search className="h-3.5 w-3.5 text-zinc-400" />
          <span className="hidden lg:inline">Search</span>
          <kbd className="py-0.2 rounded border border-zinc-700/90 bg-zinc-900 px-1 font-mono text-[10px] text-zinc-400">
            ⌘K
          </kbd>
        </Button>

        <Button
          aria-label="Toggle concept canvas"
          aria-pressed={canvasOpen}
          className={cn(
            canvasOpen &&
              !updatedByAi &&
              "border-amber-400/45 bg-amber-400/15 text-amber-300 hover:bg-amber-400/20",
            updatedByAi &&
              "animate-pulse border-amber-400/75 bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/50 hover:bg-amber-400/25"
          )}
          disabled={!document}
          onClick={handleCanvasClick}
          size="sm"
          title="Concept Canvas (⌘⇧C)"
          variant="outline"
        >
          <Shapes className="h-3.5 w-3.5" />
          <span>
            Canvas
            {canvasElementCount > 0 ? ` • ${canvasElementCount}` : ""}
          </span>
        </Button>

        <Button
          aria-label="Export notes and canvas"
          disabled={!document}
          onClick={() => setExportDialogOpen(true)}
          size="sm"
          title="Export Markdown, Obsidian, PNG or SVG"
          variant="ghost"
        >
          <Download className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">Export</span>
        </Button>

        <Button
          aria-label="Toggle AI reading companion"
          aria-pressed={aiPanelOpen}
          className={cn(
            aiPanelOpen &&
              "border-amber-400/40 bg-amber-400/12 text-amber-300 hover:bg-amber-400/20"
          )}
          onClick={toggleAiPanel}
          size="sm"
          title="AI Reading Companion"
          variant="ghost"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">AI</span>
        </Button>

        <Button
          aria-label="Open settings"
          onClick={() => setSettingsOpen(true)}
          size="icon"
          title="Settings (⌘,)"
          variant="ghost"
        >
          <Settings className="h-3.5 w-3.5" />
        </Button>
      </div>
    </header>
  );
};
