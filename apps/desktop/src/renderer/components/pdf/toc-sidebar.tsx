import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  FolderOpen,
  Highlighter,
  ListTree,
  PanelRightClose,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { ANNOTATION_COLOR_STYLES } from "@/components/pdf/annotation-styles";
import { Segmented } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";
import { useTtsStore } from "@/store/tts-store";
import { useWorkspaceStore } from "@/store/workspace-store";

import type {
  OutlineItem,
  PdfAnnotation,
  RecentDocument,
  SectionNode,
} from "../../../shared/types/document";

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
      <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center">
        <div className="flex size-9 items-center justify-center rounded-2xl bg-white/[0.05]">
          <ListTree className="text-muted-foreground/70 size-4" />
        </div>
        <p className="text-foreground/80 text-xs font-medium">
          No outline available
        </p>
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          This PDF has no embedded bookmarks or detected section headings yet.
        </p>
      </div>
    );
  }

  return (
    <div
      aria-label="Document outline"
      className="flex-1 overflow-y-auto px-2.5 py-2.5"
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
          const indentPx = Math.min(row.depth, 5) * 14 + 6;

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
                  "flex w-full items-center gap-1 rounded-xl pr-2.5 transition-colors",
                  isCurrent
                    ? "text-foreground bg-white/[0.1]"
                    : "text-muted-foreground hover:text-foreground hover:bg-white/[0.05]"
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
                    className="text-muted-foreground/70 hover:text-foreground flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-white/[0.08]"
                    onClick={() => {
                      toggleNode(row.id);
                    }}
                    type="button"
                  >
                    {row.isCollapsed ? (
                      <ChevronRight className="size-3" />
                    ) : (
                      <ChevronDown className="size-3" />
                    )}
                  </button>
                ) : (
                  <FileText className="text-muted-foreground/50 size-3 shrink-0" />
                )}

                <button
                  className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 py-1.5 text-left"
                  onClick={() => {
                    onJumpToPage(row.pageNumber);
                  }}
                  title={row.title}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        "truncate text-xs",
                        row.depth === 0 ? "font-medium" : "font-normal"
                      )}
                    >
                      {row.title}
                    </span>
                    {isCurrent ? (
                      <span
                        aria-hidden="true"
                        className="bg-foreground/80 size-1.5 shrink-0 rounded-full"
                      />
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 font-mono text-[10px] tabular-nums",
                      isCurrent
                        ? "text-foreground/80"
                        : "text-muted-foreground/60"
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
      <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center">
        <div className="flex size-9 items-center justify-center rounded-2xl bg-white/[0.05]">
          <Highlighter className="text-muted-foreground/70 size-4" />
        </div>
        <p className="text-foreground/80 text-xs font-medium">
          No highlights yet
        </p>
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          Select text in the PDF to highlight it, or ask the AI companion to
          annotate key passages.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-2 overflow-y-auto p-3">
      {sortedAnnotations.map((annotation) => {
        const style = ANNOTATION_COLOR_STYLES[annotation.color];

        return (
          <div
            className="group rounded-xl bg-white/[0.045] p-3 transition-colors hover:bg-white/[0.075]"
            key={annotation.id}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <button
                className="flex cursor-pointer items-center gap-1.5 text-left"
                onClick={() => {
                  onJumpToAnnotation(annotation);
                }}
                type="button"
              >
                <span className={cn("size-2 rounded-full", style.dot)} />
                <span className="text-foreground/85 rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono text-[10px]">
                  p. {annotation.pageNumber}
                </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                    annotation.author === "agent"
                      ? "bg-brand/15 text-brand"
                      : "text-muted-foreground bg-white/[0.07]"
                  )}
                >
                  {annotation.author === "agent" ? (
                    <Sparkles className="size-2.5" />
                  ) : (
                    <User className="size-2.5" />
                  )}
                  {annotation.author === "agent" ? "AI" : "You"}
                </span>
              </button>

              <button
                aria-label={`Delete note on page ${annotation.pageNumber}`}
                className="text-muted-foreground hover:bg-negative/15 hover:text-negative inline-flex size-6 cursor-pointer items-center justify-center rounded-lg opacity-0 transition-all group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => {
                  onDeleteAnnotation(annotation);
                }}
                title="Delete highlight"
                type="button"
              >
                <Trash2 className="size-3" />
              </button>
            </div>

            <button
              className="block w-full cursor-pointer text-left"
              onClick={() => {
                onJumpToAnnotation(annotation);
              }}
              type="button"
            >
              {annotation.quote ? (
                <p
                  className={cn(
                    "text-muted-foreground line-clamp-3 border-l-2 pl-2 text-[11px] leading-snug italic",
                    style.border
                  )}
                >
                  “{annotation.quote}”
                </p>
              ) : null}

              {annotation.note ? (
                <p
                  className={cn(
                    "text-foreground/90 text-xs leading-relaxed",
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
      <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-3 px-5 text-center">
        <div className="flex size-9 items-center justify-center rounded-2xl bg-white/[0.05]">
          <Clock className="text-muted-foreground/70 size-4" />
        </div>
        <p className="text-foreground/80 text-xs font-medium">No recent PDFs</p>
        {onOpenFilePicker ? (
          <button
            className="text-foreground inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white/[0.08] px-3.5 py-1.5 text-xs font-medium transition-colors hover:bg-white/[0.14]"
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
    <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
      {recentDocuments.map((doc) => {
        const isActive = doc.documentHash === activeDocumentHash;
        const progressPercent =
          doc.pageCount > 0
            ? Math.min(100, Math.round((doc.lastPage / doc.pageCount) * 100))
            : 0;

        return (
          <button
            className={cn(
              "block w-full cursor-pointer rounded-xl p-2.5 text-left transition-colors",
              isActive
                ? "bg-white/[0.1] ring-1 ring-white/[0.12]"
                : "bg-white/[0.035] hover:bg-white/[0.075]"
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
                  isActive ? "text-foreground" : "text-muted-foreground/70"
                )}
              />
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    "truncate text-xs font-medium",
                    isActive ? "text-foreground" : "text-foreground/85"
                  )}
                  title={doc.title}
                >
                  {doc.title}
                </p>
                <div className="text-muted-foreground mt-1 flex items-center justify-between gap-2 text-[10px]">
                  <span className="font-mono">
                    p. {doc.lastPage} / {doc.pageCount}
                  </span>
                  <span>{formatRelativeTime(doc.lastOpenedAt)}</span>
                </div>
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      isActive ? "bg-foreground/80" : "bg-muted-foreground/50"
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

  let headerSubtitle = `${recentDocuments.length} recent ${recentDocuments.length === 1 ? "file" : "files"}`;
  if (activeTab === "outline") {
    headerSubtitle = `${outlineItems.length} ${outlineItems.length === 1 ? "section" : "sections"}`;
  } else if (activeTab === "notes") {
    headerSubtitle = `${annotations.length} ${annotations.length === 1 ? "note" : "notes"}`;
  }

  return (
    <aside
      aria-label="Document inspector sidebar"
      className={cn(
        "mac-sidebar text-foreground flex h-full w-full flex-col select-none",
        className
      )}
    >
      {/* Clean macOS inspector header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-4 pt-3.5 pb-3 [app-region:drag]">
        <div className="min-w-0 flex-1 [app-region:no-drag]">
          <h2 className="text-foreground truncate text-[13px] font-semibold tracking-tight">
            {document ? document.metadata.title : "Library"}
          </h2>
          <p className="text-muted-foreground truncate text-[11px]">
            {headerSubtitle}
          </p>
        </div>

        <div className="shrink-0 [app-region:no-drag]">
          <TooltipIconButton
            className="text-muted-foreground hover:text-foreground size-7 rounded-lg hover:bg-white/[0.07]"
            onClick={() => setTocOpen(false)}
            tooltip="Hide Inspector"
          >
            <PanelRightClose className="size-3.5" />
          </TooltipIconButton>
        </div>
      </header>

      {/* TuffUI spring-animated Segmented tab switcher */}
      <div className="shrink-0 border-b border-white/[0.06] px-3 py-2.5">
        <Segmented
          fullWidth
          label="Inspector sections"
          onValueChange={setActiveTab}
          options={[
            { label: "Outline", value: "outline" as const },
            {
              label:
                annotations.length > 0
                  ? `Notes (${annotations.length})`
                  : "Notes",
              value: "notes" as const,
            },
            { label: "Recent", value: "recent" as const },
          ]}
          size="xs"
          value={activeTab}
        />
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
