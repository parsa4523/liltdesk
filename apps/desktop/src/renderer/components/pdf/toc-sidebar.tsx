import { useVirtualizer } from "@tanstack/react-virtual";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  FolderOpen,
  Highlighter,
  ListTree,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import type {
  OutlineItem,
  PdfAnnotation,
  RecentDocument,
  SectionNode,
} from "../../../shared/types/document";
import { cn } from "../../lib/cn";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import { ANNOTATION_COLOR_STYLES } from "./annotation-styles";

export type TocSidebarTab = "outline" | "notes" | "recent";

export interface TocSidebarProps {
  className?: string;
  onOpenFilePath?: (filePath: string) => void | Promise<void>;
  onOpenFilePicker?: () => void | Promise<void>;
}

interface FlatOutlineRow {
  depth: number;
  hasChildren: boolean;
  id: string;
  isCollapsed: boolean;
  pageNumber: number;
  title: string;
}

const OUTLINE_ROW_HEIGHT = 34;

const sectionsToOutline = (sections: readonly SectionNode[]): OutlineItem[] =>
  sections.map((section) => ({
    children: [],
    id: section.id,
    level: Math.max(0, section.level - 1),
    pageNumber: section.pageStart,
    title: section.title,
  }));

const flattenOutlineTree = (
  items: readonly OutlineItem[],
  collapsedIds: ReadonlySet<string>,
  depth = 0
): FlatOutlineRow[] => {
  const rows: FlatOutlineRow[] = [];

  for (const item of items) {
    const hasChildren = item.children.length > 0;
    const isCollapsed = collapsedIds.has(item.id);
    const effectiveDepth = depth > 0 ? depth : Math.max(0, item.level);

    rows.push({
      depth: effectiveDepth,
      hasChildren,
      id: item.id,
      isCollapsed,
      pageNumber: item.pageNumber,
      title: item.title,
    });

    if (hasChildren && !isCollapsed) {
      const childRows = flattenOutlineTree(
        item.children,
        collapsedIds,
        effectiveDepth + 1
      );
      for (const child of childRows) {
        rows.push(child);
      }
    }
  }

  return rows;
};

const formatRelativeTime = (timestamp: number): string => {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) {
    return "Just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

interface OutlineTabPanelProps {
  currentPage: number;
  items: readonly OutlineItem[];
  onJumpToPage: (pageNumber: number) => void;
}

const OutlineTabPanel = ({
  currentPage,
  items,
  onJumpToPage,
}: OutlineTabPanelProps) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(
    () => new Set()
  );

  const flatRows = useMemo(
    () => flattenOutlineTree(items, collapsedIds),
    [collapsedIds, items]
  );

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    estimateSize: () => OUTLINE_ROW_HEIGHT,
    getScrollElement: () => scrollRef.current,
    overscan: 8,
  });

  const toggleNode = (nodeId: string): void => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  };

  if (flatRows.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-zinc-500">
        <ListTree className="size-7 text-zinc-700" />
        <p className="text-xs font-medium text-zinc-400">
          No outline available
        </p>
        <p className="text-[11px] leading-relaxed text-zinc-500">
          This PDF has no embedded bookmarks or detected section headings yet.
        </p>
      </div>
    );
  }

  return (
    <div
      aria-label="Document outline"
      className="flex-1 overflow-y-auto px-1.5 py-2"
      ref={scrollRef}
    >
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = flatRows[virtualRow.index];
          if (!row) {
            return null;
          }
          const isCurrent = row.pageNumber === currentPage;
          const indentPx = Math.min(row.depth, 5) * 14 + 4;

          return (
            <div
              className="absolute inset-x-0 top-0 flex items-center"
              key={row.id}
              style={{
                height: virtualRow.size,
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              <div
                className={cn(
                  "flex w-full items-center gap-1 rounded-md pr-2 transition-colors",
                  isCurrent
                    ? "bg-amber-400/12 text-amber-200"
                    : "text-zinc-300 hover:bg-zinc-800/80 hover:text-zinc-100"
                )}
                style={{ paddingLeft: indentPx }}
              >
                {row.hasChildren ? (
                  <button
                    aria-expanded={!row.isCollapsed}
                    aria-label={
                      row.isCollapsed
                        ? `Expand ${row.title}`
                        : `Collapse ${row.title}`
                    }
                    className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-700/60 hover:text-zinc-200"
                    onClick={() => {
                      toggleNode(row.id);
                    }}
                    type="button"
                  >
                    {row.isCollapsed ? (
                      <ChevronRight className="size-3.5" />
                    ) : (
                      <ChevronDown className="size-3.5" />
                    )}
                  </button>
                ) : (
                  <span className="inline-block size-5 shrink-0" />
                )}

                <button
                  className="flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 text-left"
                  onClick={() => {
                    onJumpToPage(row.pageNumber);
                  }}
                  title={row.title}
                  type="button"
                >
                  <span
                    className={cn(
                      "truncate text-xs",
                      row.depth === 0 ? "font-medium" : "font-normal"
                    )}
                  >
                    {row.title}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]",
                      isCurrent
                        ? "bg-amber-400/20 text-amber-300"
                        : "bg-zinc-800/90 text-zinc-500"
                    )}
                  >
                    {row.pageNumber}
                  </span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface NotesTabPanelProps {
  annotations: readonly PdfAnnotation[];
  onDeleteAnnotation: (annotation: PdfAnnotation) => void;
  onJumpToAnnotation: (annotation: PdfAnnotation) => void;
}

const NotesTabPanel = ({
  annotations,
  onDeleteAnnotation,
  onJumpToAnnotation,
}: NotesTabPanelProps) => {
  const sortedAnnotations = useMemo(
    () =>
      [...annotations].toSorted((a, b) => {
        if (a.pageNumber !== b.pageNumber) {
          return a.pageNumber - b.pageNumber;
        }
        return a.createdAt - b.createdAt;
      }),
    [annotations]
  );

  if (sortedAnnotations.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-zinc-500">
        <Highlighter className="size-7 text-zinc-700" />
        <p className="text-xs font-medium text-zinc-400">
          No highlights or notes yet
        </p>
        <p className="text-[11px] leading-relaxed text-zinc-500">
          Select any text in the PDF to highlight it, or ask the AI companion to
          annotate key passages.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
      {sortedAnnotations.map((annotation) => {
        const style = ANNOTATION_COLOR_STYLES[annotation.color];

        return (
          <div
            className="group rounded-lg border border-zinc-800/90 bg-zinc-900/60 p-2.5 transition-colors hover:border-zinc-700 hover:bg-zinc-900"
            key={annotation.id}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <button
                className="flex items-center gap-1.5 text-left"
                onClick={() => {
                  onJumpToAnnotation(annotation);
                }}
                type="button"
              >
                <span className={cn("size-2.5 rounded-full", style.dot)} />
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                  p. {annotation.pageNumber}
                </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                    annotation.author === "agent"
                      ? "border-violet-500/30 bg-violet-500/15 text-violet-300"
                      : "border-zinc-700 bg-zinc-800/90 text-zinc-300"
                  )}
                >
                  {annotation.author === "agent" ? (
                    <Sparkles className="size-2.5" />
                  ) : (
                    <User className="size-2.5" />
                  )}
                  {annotation.author === "agent" ? "AI" : "User"}
                </span>
              </button>

              <button
                aria-label={`Delete note on page ${annotation.pageNumber}`}
                className="inline-flex size-6 items-center justify-center rounded-md text-zinc-500 opacity-0 transition-all group-hover:opacity-100 hover:bg-rose-500/15 hover:text-rose-400 focus-visible:opacity-100"
                onClick={() => {
                  onDeleteAnnotation(annotation);
                }}
                title="Delete highlight"
                type="button"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>

            <button
              className="block w-full text-left"
              onClick={() => {
                onJumpToAnnotation(annotation);
              }}
              type="button"
            >
              {annotation.quote ? (
                <p
                  className={cn(
                    "line-clamp-3 border-l-2 pl-2 text-[11px] leading-snug text-zinc-400 italic",
                    style.border
                  )}
                >
                  &ldquo;{annotation.quote}&rdquo;
                </p>
              ) : null}

              {annotation.note ? (
                <p
                  className={cn(
                    "text-xs leading-relaxed text-zinc-200",
                    annotation.quote ? "mt-1.5" : ""
                  )}
                >
                  {annotation.note}
                </p>
              ) : null}
            </button>
          </div>
        );
      })}
    </div>
  );
};

interface RecentTabPanelProps {
  activeDocumentHash: string | null;
  onOpenFilePath?: (filePath: string) => void | Promise<void>;
  onOpenFilePicker?: () => void | Promise<void>;
  recentDocuments: readonly RecentDocument[];
}

const RecentTabPanel = ({
  activeDocumentHash,
  onOpenFilePath,
  onOpenFilePicker,
  recentDocuments,
}: RecentTabPanelProps) => {
  if (recentDocuments.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-zinc-500">
        <Clock className="size-7 text-zinc-700" />
        <p className="text-xs font-medium text-zinc-400">No recent PDFs</p>
        {onOpenFilePicker ? (
          <button
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800/80 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-amber-400/50 hover:bg-zinc-800"
            onClick={() => {
              void onOpenFilePicker();
            }}
            type="button"
          >
            <FolderOpen className="size-3.5" />
            Open PDF
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
      {recentDocuments.map((doc) => {
        const isActive = doc.documentHash === activeDocumentHash;
        const progressPercent =
          doc.pageCount > 0
            ? Math.min(100, Math.round((doc.lastPage / doc.pageCount) * 100))
            : 0;

        return (
          <button
            className={cn(
              "block w-full rounded-lg border p-2.5 text-left transition-colors",
              isActive
                ? "border-amber-400/40 bg-amber-400/10"
                : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700 hover:bg-zinc-900"
            )}
            key={doc.documentHash}
            onClick={() => {
              void onOpenFilePath?.(doc.filePath);
            }}
            type="button"
          >
            <div className="flex items-start gap-2">
              <FileText
                className={cn(
                  "mt-0.5 size-3.5 shrink-0",
                  isActive ? "text-amber-300" : "text-zinc-500"
                )}
              />
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    "truncate text-xs font-medium",
                    isActive ? "text-amber-100" : "text-zinc-200"
                  )}
                  title={doc.title}
                >
                  {doc.title}
                </p>
                <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                  <span className="font-mono">
                    p. {doc.lastPage} / {doc.pageCount}
                  </span>
                  <span>{formatRelativeTime(doc.lastOpenedAt)}</span>
                </div>
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      isActive ? "bg-amber-400" : "bg-zinc-600"
                    )}
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
};

export const TocSidebar = ({
  className,
  onOpenFilePath,
  onOpenFilePicker,
}: TocSidebarProps) => {
  const tocOpen = useWorkspaceStore((state) => state.tocOpen);
  const setTocOpen = useWorkspaceStore((state) => state.setTocOpen);
  const document = useWorkspaceStore((state) => state.document);
  const currentPage = useWorkspaceStore((state) => state.currentPage);
  const annotations = useWorkspaceStore((state) => state.annotations);
  const recentDocuments = useWorkspaceStore((state) => state.recentDocuments);
  const navigateToLocation = useWorkspaceStore(
    (state) => state.navigateToLocation
  );
  const removeAnnotation = useWorkspaceStore((state) => state.removeAnnotation);
  const setAutoFollow = useTtsStore((state) => state.setAutoFollow);

  const [activeTab, setActiveTab] = useState<TocSidebarTab>("outline");

  const outlineItems = useMemo(() => {
    if (!document) {
      return [];
    }
    if (document.outline.length > 0) {
      return document.outline;
    }
    return sectionsToOutline(document.sections);
  }, [document]);

  if (!tocOpen) {
    return null;
  }

  const handleJumpToPage = (pageNumber: number): void => {
    setAutoFollow(false);
    navigateToLocation(pageNumber, undefined, false);
  };

  const handleJumpToAnnotation = (annotation: PdfAnnotation): void => {
    setAutoFollow(false);
    navigateToLocation(annotation.pageNumber, annotation.sentenceIds[0], true);
  };

  const handleDeleteAnnotation = async (
    annotation: PdfAnnotation
  ): Promise<void> => {
    try {
      await window.desktop.deleteAnnotation(
        annotation.documentHash,
        annotation.id
      );
      removeAnnotation(annotation.id);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to delete highlight."
      );
    }
  };

  const tabs: readonly {
    count?: number;
    id: TocSidebarTab;
    label: string;
  }[] = [
    { id: "outline", label: "Outline" },
    { count: annotations.length, id: "notes", label: "Notes" },
    { count: recentDocuments.length, id: "recent", label: "Recent" },
  ];

  return (
    <aside
      aria-label="Document navigation sidebar"
      className={cn(
        "flex h-full w-64 shrink-0 flex-col border-r border-zinc-800/90 bg-zinc-950 text-zinc-100 select-none",
        className
      )}
    >
      <div className="flex items-center justify-between border-b border-zinc-800/90 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <BookOpen className="size-3.5 text-amber-400" />
          <span>Library</span>
        </div>
        <button
          aria-label="Close sidebar"
          className="inline-flex size-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          onClick={() => {
            setTocOpen(false);
          }}
          title="Close sidebar"
          type="button"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div
        aria-label="Sidebar sections"
        className="grid grid-cols-3 gap-1 border-b border-zinc-800/90 bg-zinc-900/50 p-1.5"
        role="tablist"
      >
        {tabs.map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              aria-selected={isSelected}
              className={cn(
                "flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                isSelected
                  ? "bg-zinc-800 text-zinc-100 shadow-xs"
                  : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
              )}
              key={tab.id}
              onClick={() => {
                setActiveTab(tab.id);
              }}
              role="tab"
              type="button"
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && tab.count > 0 ? (
                <span
                  className={cn(
                    "rounded-full px-1 font-mono text-[9px]",
                    isSelected
                      ? "bg-amber-400/20 text-amber-300"
                      : "bg-zinc-800 text-zinc-500"
                  )}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {activeTab === "outline" ? (
        <OutlineTabPanel
          currentPage={currentPage}
          items={outlineItems}
          onJumpToPage={handleJumpToPage}
        />
      ) : null}

      {activeTab === "notes" ? (
        <NotesTabPanel
          annotations={annotations}
          onDeleteAnnotation={(annotation) => {
            void handleDeleteAnnotation(annotation);
          }}
          onJumpToAnnotation={handleJumpToAnnotation}
        />
      ) : null}

      {activeTab === "recent" ? (
        <RecentTabPanel
          activeDocumentHash={document?.metadata.documentHash ?? null}
          onOpenFilePath={onOpenFilePath}
          onOpenFilePicker={onOpenFilePicker}
          recentDocuments={recentDocuments}
        />
      ) : null}
    </aside>
  );
};
