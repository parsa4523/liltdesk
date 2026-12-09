import { Dialog } from "@base-ui/react/dialog";
import { Command } from "cmdk";
import {
  BookOpen,
  Clock,
  Download,
  FileSearch,
  Hash,
  Loader2,
  PanelLeft,
  Play,
  Search,
  Settings,
  Shapes,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { SearchMode, SearchResultChunk } from "../../../shared/types/ai";
import type { OutlineItem } from "../../../shared/types/document";
import { cn } from "../../lib/cn";
import { useCanvasStore } from "../../store/canvas-store";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import { Badge } from "../ui/primitives";

const PAGE_NUMBER_REGEX = /^\d+$/u;
const WHITESPACE_SPLIT_REGEX = /\s+/u;
const SEARCH_DEBOUNCE_MS = 200;
const MAX_OUTLINE_RESULTS = 12;
const MAX_RECENT_RESULTS = 6;

export interface CommandPaletteProps {
  onOpenFilePath: (filePath: string) => void | Promise<void>;
}

interface FlatOutlineEntry {
  id: string;
  title: string;
  pageNumber: number;
  level: number;
}

const flattenOutline = (items: OutlineItem[]): FlatOutlineEntry[] => {
  const result: FlatOutlineEntry[] = [];
  const stack: OutlineItem[] = items.toReversed();
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    result.push({
      id: current.id,
      level: current.level,
      pageNumber: current.pageNumber,
      title: current.title,
    });
    for (let i = current.children.length - 1; i >= 0; i -= 1) {
      const child = current.children[i];
      if (child) {
        stack.push(child);
      }
    }
  }
  return result;
};

const matchesFuzzyQuery = (haystack: string, rawQuery: string): boolean => {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) {
    return true;
  }
  const target = haystack.toLowerCase();
  const terms = trimmed.split(WHITESPACE_SPLIT_REGEX);
  for (const term of terms) {
    if (term && !target.includes(term)) {
      return false;
    }
  }
  return true;
};

const truncateSnippet = (text: string, maxLength = 150): string => {
  const cleaned = text.replaceAll("\n", " ").trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength).trimEnd()}…`;
};

const ITEM_CLASS =
  "flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-xs text-zinc-200 transition-colors aria-selected:bg-amber-400/15 aria-selected:text-amber-100 data-[selected=true]:bg-amber-400/15 data-[selected=true]:text-amber-100";

const GROUP_HEADING_CLASS =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-zinc-500 [&_[cmdk-group-heading]]:uppercase";

interface WorkspaceActionItem {
  id: string;
  label: string;
  keywords: string;
  shortcut?: string;
  requiresDocument?: boolean;
  icon: "canvas" | "toc" | "ai" | "tts" | "settings" | "export";
  run: () => void;
}

const executeDocumentSearch = async (
  documentHash: string,
  query: string,
  searchMode: SearchMode
): Promise<SearchResultChunk[]> => {
  try {
    return await window.desktop.searchDocument({
      documentHash,
      limit: 8,
      mode: searchMode,
      query,
    });
  } catch {
    if (searchMode !== "lexical") {
      try {
        return await window.desktop.searchDocument({
          documentHash,
          limit: 8,
          mode: "lexical",
          query,
        });
      } catch {
        return [];
      }
    }
    return [];
  }
};

const ActionIcon = ({ icon }: { icon: WorkspaceActionItem["icon"] }) => {
  switch (icon) {
    case "canvas": {
      return <Shapes className="h-3.5 w-3.5 text-amber-400" />;
    }
    case "toc": {
      return <PanelLeft className="h-3.5 w-3.5 text-zinc-400" />;
    }
    case "ai": {
      return <Sparkles className="h-3.5 w-3.5 text-amber-400" />;
    }
    case "tts": {
      return <Play className="h-3.5 w-3.5 text-emerald-400" />;
    }
    case "settings": {
      return <Settings className="h-3.5 w-3.5 text-zinc-400" />;
    }
    case "export": {
      return <Download className="h-3.5 w-3.5 text-sky-400" />;
    }
    default: {
      return null;
    }
  }
};

export const CommandPalette = ({ onOpenFilePath }: CommandPaletteProps) => {
  const open = useWorkspaceStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const document = useWorkspaceStore((s) => s.document);
  const recentDocuments = useWorkspaceStore((s) => s.recentDocuments);
  const settings = useWorkspaceStore((s) => s.settings);
  const navigateToLocation = useWorkspaceStore((s) => s.navigateToLocation);
  const toggleToc = useWorkspaceStore((s) => s.toggleToc);
  const toggleAiPanel = useWorkspaceStore((s) => s.toggleAiPanel);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const setExportDialogOpen = useWorkspaceStore((s) => s.setExportDialogOpen);

  const toggleCanvas = useCanvasStore((s) => s.toggleCanvas);
  const togglePlayPause = useTtsStore((s) => s.togglePlayPause);

  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<SearchMode>("lexical");
  const [searchHits, setSearchHits] = useState<SearchResultChunk[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  // Reset search state when closed
  useEffect(() => {
    if (!open) {
      setQuery("");
      setSearchHits([]);
      setIsSearching(false);
    }
  }, [open]);

  // Debounced live document search
  useEffect(() => {
    const trimmed = query.trim();
    if (
      !open ||
      !document ||
      trimmed.length < 2 ||
      PAGE_NUMBER_REGEX.test(trimmed)
    ) {
      setSearchHits([]);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);

    const timer = setTimeout(async () => {
      const hits = await executeDocumentSearch(
        document.metadata.documentHash,
        trimmed,
        searchMode
      );
      if (!cancelled) {
        setSearchHits(hits);
        setIsSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, document, query, searchMode]);

  const parsedPageJump = useMemo(() => {
    const trimmed = query.trim();
    if (!document || !PAGE_NUMBER_REGEX.test(trimmed)) {
      return null;
    }
    const pageNum = Math.trunc(Number(trimmed));
    if (pageNum < 1 || pageNum > document.metadata.pageCount) {
      return null;
    }
    return pageNum;
  }, [document, query]);

  const flatOutline = useMemo(
    () => (document ? flattenOutline(document.outline) : []),
    [document]
  );

  const filteredOutline = useMemo(() => {
    const matches: FlatOutlineEntry[] = [];
    for (const entry of flatOutline) {
      if (matchesFuzzyQuery(`${entry.title} p.${entry.pageNumber}`, query)) {
        matches.push(entry);
        if (matches.length >= MAX_OUTLINE_RESULTS) {
          break;
        }
      }
    }
    return matches;
  }, [flatOutline, query]);

  const filteredRecentDocs = useMemo(() => {
    const currentHash = document?.metadata.documentHash;
    const matches = [];
    for (const doc of recentDocuments) {
      if (doc.documentHash === currentHash) {
        continue;
      }
      const searchable = `${doc.title} ${doc.fileName} ${doc.author ?? ""}`;
      if (matchesFuzzyQuery(searchable, query)) {
        matches.push(doc);
        if (matches.length >= MAX_RECENT_RESULTS) {
          break;
        }
      }
    }
    return matches;
  }, [recentDocuments, document, query]);

  const workspaceCommands = useMemo<WorkspaceActionItem[]>(
    () => [
      {
        icon: "canvas",
        id: "cmd-toggle-canvas",
        keywords: "canvas whiteboard diagram excalidraw concept map",
        label: "Toggle Canvas",
        requiresDocument: true,
        run: () => toggleCanvas(settings.canvas.preferredRevealMode),
        shortcut: "⌘⇧C",
      },
      {
        icon: "toc",
        id: "cmd-toggle-toc",
        keywords: "toc outline table of contents sidebar chapters",
        label: "Toggle TOC",
        requiresDocument: true,
        run: () => toggleToc(),
      },
      {
        icon: "ai",
        id: "cmd-toggle-ai",
        keywords: "ai chat companion assistant panel",
        label: "Toggle AI Companion",
        run: () => toggleAiPanel(),
      },
      {
        icon: "tts",
        id: "cmd-toggle-tts",
        keywords: "play pause audio speech tts read aloud voice",
        label: "Play / Pause Audio",
        requiresDocument: true,
        run: () => {
          togglePlayPause();
        },
        shortcut: "Space",
      },
      {
        icon: "settings",
        id: "cmd-open-settings",
        keywords: "settings preferences api keys models tts rag ocr",
        label: "Open Settings",
        run: () => setSettingsOpen(true),
        shortcut: "⌘,",
      },
      {
        icon: "export",
        id: "cmd-open-export",
        keywords: "export markdown obsidian png svg notes highlights canvas",
        label: "Export Notes & Canvas",
        requiresDocument: true,
        run: () => setExportDialogOpen(true),
      },
    ],
    [
      settings.canvas.preferredRevealMode,
      setExportDialogOpen,
      setSettingsOpen,
      toggleAiPanel,
      toggleCanvas,
      togglePlayPause,
      toggleToc,
    ]
  );

  const filteredCommands = useMemo(() => {
    const matches: WorkspaceActionItem[] = [];
    for (const cmd of workspaceCommands) {
      if (cmd.requiresDocument && !document) {
        continue;
      }
      if (matchesFuzzyQuery(`${cmd.label} ${cmd.keywords}`, query)) {
        matches.push(cmd);
      }
    }
    return matches;
  }, [workspaceCommands, document, query]);

  const closeAndRun = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  const hasAnyResults =
    parsedPageJump !== null ||
    searchHits.length > 0 ||
    filteredOutline.length > 0 ||
    filteredRecentDocs.length > 0 ||
    filteredCommands.length > 0;

  return (
    <Dialog.Root onOpenChange={(nextOpen) => setOpen(nextOpen)} open={open}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup className="fixed top-[14%] left-1/2 z-50 w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl shadow-black/80 transition-all duration-150 focus:outline-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
          <Dialog.Title className="sr-only">
            Command Palette and Document Search
          </Dialog.Title>
          <Command
            className="flex flex-col"
            label="Command Palette"
            loop
            shouldFilter={false}
          >
            {/* Search Input Header */}
            <div className="flex items-center gap-2 border-b border-zinc-800/90 bg-zinc-900/50 px-3.5 py-2.5">
              {isSearching ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-400" />
              ) : (
                <Search className="h-4 w-4 shrink-0 text-zinc-400" />
              )}
              <Command.Input
                autoFocus
                className="w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                onValueChange={setQuery}
                placeholder={
                  document
                    ? "Search document, jump to page #, outline, or run command…"
                    : "Search recent documents or run a command…"
                }
                value={query}
              />
              {document ? (
                <div className="flex shrink-0 items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-[10px]">
                  <button
                    className={cn(
                      "cursor-pointer rounded px-1.5 py-0.5 transition-colors",
                      searchMode === "hybrid"
                        ? "bg-amber-400/20 font-medium text-amber-300"
                        : "text-zinc-400 hover:text-zinc-200"
                    )}
                    onClick={() => setSearchMode("hybrid")}
                    type="button"
                  >
                    Hybrid
                  </button>
                  <button
                    className={cn(
                      "cursor-pointer rounded px-1.5 py-0.5 transition-colors",
                      searchMode === "lexical"
                        ? "bg-amber-400/20 font-medium text-amber-300"
                        : "text-zinc-400 hover:text-zinc-200"
                    )}
                    onClick={() => setSearchMode("lexical")}
                    type="button"
                  >
                    Lexical
                  </button>
                </div>
              ) : null}
              <kbd className="hidden shrink-0 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 sm:inline">
                ESC
              </kbd>
            </div>

            {/* Results List */}
            <Command.List className="max-h-[60vh] overflow-y-auto p-2">
              {!hasAnyResults && !isSearching ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  No matching passages, outline sections, or commands.
                </div>
              ) : null}

              {/* Jump to Page */}
              {parsedPageJump === null ? null : (
                <Command.Group
                  className={GROUP_HEADING_CLASS}
                  heading="Navigation"
                >
                  <Command.Item
                    className={ITEM_CLASS}
                    onSelect={() =>
                      closeAndRun(() =>
                        navigateToLocation(parsedPageJump, undefined, false)
                      )
                    }
                    value={`jump-page-${parsedPageJump}`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Hash className="h-3.5 w-3.5 text-amber-400" />
                      <span className="font-medium">
                        Jump to Page {parsedPageJump}
                      </span>
                    </div>
                    <Badge variant="amber">
                      p.{parsedPageJump} / {document?.metadata.pageCount}
                    </Badge>
                  </Command.Item>
                </Command.Group>
              )}

              {/* Live Document Search Hits */}
              {searchHits.length > 0 ? (
                <Command.Group
                  className={GROUP_HEADING_CLASS}
                  heading={`Document Matches (${searchMode})`}
                >
                  {searchHits.map((hit) => (
                    <Command.Item
                      className={cn(ITEM_CLASS, "items-start")}
                      key={hit.chunkId}
                      onSelect={() =>
                        closeAndRun(() =>
                          navigateToLocation(
                            hit.pageStart,
                            hit.sentenceIds[0],
                            true
                          )
                        )
                      }
                      value={`hit-${hit.chunkId}`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2">
                          <FileSearch className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                          <span className="truncate font-medium text-zinc-100">
                            {hit.sectionPath || `Page ${hit.pageStart}`}
                          </span>
                        </div>
                        <p className="line-clamp-2 pl-5.5 text-[11px] leading-relaxed text-zinc-400">
                          {truncateSnippet(hit.text)}
                        </p>
                      </div>
                      <Badge className="mt-0.5 shrink-0" variant="amber">
                        p.{hit.pageStart}
                      </Badge>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {/* Outline Sections */}
              {filteredOutline.length > 0 ? (
                <Command.Group
                  className={GROUP_HEADING_CLASS}
                  heading="Outline Sections"
                >
                  {filteredOutline.map((entry) => (
                    <Command.Item
                      className={ITEM_CLASS}
                      key={entry.id}
                      onSelect={() =>
                        closeAndRun(() =>
                          navigateToLocation(entry.pageNumber, undefined, false)
                        )
                      }
                      value={`outline-${entry.id}`}
                    >
                      <div
                        className="flex min-w-0 items-center gap-2"
                        style={{
                          paddingLeft: `${Math.min(entry.level, 3) * 12}px`,
                        }}
                      >
                        <BookOpen className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <span className="truncate">{entry.title}</span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                        p.{entry.pageNumber}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {/* Recent Documents */}
              {filteredRecentDocs.length > 0 ? (
                <Command.Group
                  className={GROUP_HEADING_CLASS}
                  heading="Recent Documents"
                >
                  {filteredRecentDocs.map((recent) => (
                    <Command.Item
                      className={ITEM_CLASS}
                      key={recent.documentHash}
                      onSelect={() =>
                        closeAndRun(() => {
                          onOpenFilePath(recent.filePath);
                        })
                      }
                      value={`recent-${recent.documentHash}`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <div className="min-w-0">
                          <div className="truncate font-medium">
                            {recent.title}
                          </div>
                          <div className="truncate text-[10px] text-zinc-500">
                            {recent.fileName} · {recent.pageCount} pages
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                        p.{recent.lastPage}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {/* Workspace Commands */}
              {filteredCommands.length > 0 ? (
                <Command.Group
                  className={GROUP_HEADING_CLASS}
                  heading="Workspace Commands"
                >
                  {filteredCommands.map((cmd) => (
                    <Command.Item
                      className={ITEM_CLASS}
                      key={cmd.id}
                      onSelect={() => closeAndRun(cmd.run)}
                      value={cmd.id}
                    >
                      <div className="flex items-center gap-2.5">
                        <ActionIcon icon={cmd.icon} />
                        <span>{cmd.label}</span>
                      </div>
                      {cmd.shortcut ? (
                        <kbd className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                          {cmd.shortcut}
                        </kbd>
                      ) : null}
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
            </Command.List>
          </Command>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
