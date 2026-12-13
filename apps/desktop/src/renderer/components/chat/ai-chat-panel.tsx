import type {
  AppendMessage,
  AssistantRuntime,
  ReasoningMessagePartProps,
  TextMessagePartProps,
  ThreadMessageLike,
} from "@assistant-ui/react";
import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Database,
  FileText,
  Headphones,
  History,
  Layers,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  PanelRightClose,
  Play,
  RotateCcw,
  Settings,
  Shapes,
  Sparkles,
  Square,
  Volume2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  CollapsibleContent,
  CollapsibleRoot,
  CollapsibleTrigger,
} from "@/components/assistant-ui/elements/collapsible-root";
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from "@/components/assistant-ui/elements/tool-group.aui";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import {
  extractCanvasSceneSummary,
  extractSelectedElementLabels,
} from "@/components/canvas/canvas-adapter";
import { ChatHistoryView } from "@/components/chat/chat-history-view";
import { MarkdownRenderer } from "@/components/chat/markdown-renderer";
import { AssistantToolCallFallback } from "@/components/chat/tool-call-cards";
import { SearchableModelPicker } from "@/components/ui/model-picker";
import { PromptSuggestions } from "@/components/ui/prompt-suggestions";
import type { PromptSuggestion } from "@/components/ui/prompt-suggestions";
import { buildLlmRoleOptions, makeOptionKey } from "@/lib/model-catalog";
import type { RoleModelOption } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/store/canvas-store";
import { useChatStore } from "@/store/chat-store";
import { useTtsStore } from "@/store/tts-store";
import { useWorkspaceStore } from "@/store/workspace-store";

import { buildAssistantMessageParts } from "../../../shared/chat-parts";
import type {
  ChatMessageRecord,
  ChatThreadRecord,
  LlmProviderType,
  RagIndexStatus,
  ReadingContextSnapshot,
} from "../../../shared/types/ai";
import type { CanvasSceneSummary } from "../../../shared/types/canvas";

interface SurroundingSentenceItem {
  id: string;
  pageNumber: number;
  text: string;
}

const MARKDOWN_SYNTAX_STRIP_REGEX = /\[(?<label>[^\]]+)\]\([^)]+\)/gu;
const MARKDOWN_FORMATTING_REGEX = /[*_`#>-]+/gu;
const WHITESPACE_COLLAPSE_REGEX = /\s+/gu;
const API_KEY_ERROR_RE = /api key|settings|unauthorized|401/iu;

const STARTER_SUGGESTIONS: readonly PromptSuggestion[] = [
  {
    hint: "Key findings and takeaways on this page",
    icon: FileText,
    id: "summarize-page",
    prompt: "Summarize the current page and highlight key takeaways.",
    title: "Summarize current page",
  },
  {
    hint: "Break down notation, charts, or figures",
    icon: Sparkles,
    id: "explain-figures",
    prompt: "Explain the main equations or figures on this page.",
    title: "Explain equations & figures",
  },
  {
    hint: "Map core relationships visually",
    icon: Shapes,
    id: "build-diagram",
    prompt: "Create a concept diagram of this section on the Canvas.",
    title: "Generate concept diagram",
  },
  {
    hint: "Clarify the passage being read aloud",
    icon: Headphones,
    id: "explain-tts",
    prompt: "Explain what TTS just read in simpler terms.",
    title: "Explain recent audio passage",
  },
];

const toPlainSpeakableText = (markdown: string): string =>
  markdown
    .replaceAll(MARKDOWN_SYNTAX_STRIP_REGEX, "$<label>")
    .replaceAll(MARKDOWN_FORMATTING_REGEX, " ")
    .replaceAll(WHITESPACE_COLLAPSE_REGEX, " ")
    .trim();

const extractAppendMessageText = (message: AppendMessage): string => {
  const parts: string[] = [];
  for (const part of message.content) {
    if (part.type === "text" && part.text.trim()) {
      parts.push(part.text);
    }
  }
  return parts.join("\n").trim();
};

const formatCompactRelativeTime = (timestamp: number): string => {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) {
    return "Just now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d`;
};

const handleResumeBookAudio = (): void => {
  void useTtsStore.getState().resumeAfterAskIfNeeded();
};

const buildLiveTtsSnapshot = (): ReadingContextSnapshot["tts"] => {
  const { playback } = useTtsStore.getState();
  const doc = useWorkspaceStore.getState().document;
  if (!playback.activeSentenceId) {
    return {
      isPlaying: playback.isPlaying && !playback.isPaused,
    };
  }

  const sentences = doc?.sentences ?? [];
  const activeIdx = sentences.findIndex(
    (s) => s.id === playback.activeSentenceId
  );
  const activeSentence = activeIdx === -1 ? undefined : sentences[activeIdx];
  const surroundingSentences: SurroundingSentenceItem[] = [];

  if (activeIdx !== -1) {
    const start = Math.max(0, activeIdx - 2);
    const end = Math.min(sentences.length - 1, activeIdx + 2);
    for (let i = start; i <= end; i += 1) {
      const sentence = sentences[i];
      if (sentence && i !== activeIdx) {
        surroundingSentences.push({
          id: sentence.id,
          pageNumber: sentence.pageNumber,
          text: sentence.rawText,
        });
      }
    }
  }

  return {
    activePageNumber:
      playback.activePageNumber ?? activeSentence?.pageNumber ?? undefined,
    activeSentenceId: playback.activeSentenceId,
    activeSentenceText: activeSentence?.rawText,
    isPlaying: playback.isPlaying && !playback.isPaused,
    surroundingSentences:
      surroundingSentences.length > 0 ? surroundingSentences : undefined,
  };
};

const buildLiveCanvasMetadata = (): ReadingContextSnapshot["canvas"] => {
  const canvasStore = useCanvasStore.getState();
  const { canvasState } = canvasStore;
  if (!canvasState) {
    return undefined;
  }
  const activeBoard =
    canvasState.boards.find((b) => b.id === canvasState.activeBoardId) ??
    canvasState.boards[0];
  if (!activeBoard) {
    return undefined;
  }
  const activeElements = activeBoard.elements.filter((el) => !el.isDeleted);
  return {
    boardId: activeBoard.id,
    boardName: activeBoard.name,
    isOpen: canvasStore.isOpen,
    selectedElementIds: canvasStore.selectedElementIds,
    selectedLabels: extractSelectedElementLabels(
      activeElements,
      canvasStore.selectedElementIds
    ),
    totalElements: activeElements.length,
  };
};

const convertChatMessageToThreadLike = (
  message: ChatMessageRecord,
  isStreamingNow: boolean,
  streamingMessageId: string | null
): ThreadMessageLike => {
  if (message.role === "user") {
    return {
      content: [{ text: message.content, type: "text" }],
      createdAt: new Date(message.createdAt),
      id: message.id,
      metadata: {
        custom: {
          contextSummary: message.contextSummary,
        },
      },
      role: "user",
    };
  }

  const parts = buildAssistantMessageParts(message);

  const isThisMessageRunning =
    isStreamingNow && streamingMessageId === message.id;

  return {
    content: parts,
    createdAt: new Date(message.createdAt),
    id: message.id,
    metadata: {
      custom: {
        rawContent: message.content,
      },
    },
    role: message.role === "system" ? "system" : "assistant",
    status: isThisMessageRunning
      ? { type: "running" }
      : { reason: "stop", type: "complete" },
  };
};

interface ComposerDraftSyncProps {
  runtime: AssistantRuntime;
}

const ComposerDraftSync = ({ runtime }: ComposerDraftSyncProps) => {
  const pendingPromptDraft = useChatStore((s) => s.pendingPromptDraft);

  useEffect(() => {
    if (!pendingPromptDraft) {
      return;
    }
    runtime.thread.composer.setText(pendingPromptDraft);
    useChatStore.getState().setPendingPromptDraft("");
  }, [pendingPromptDraft, runtime]);

  return null;
};

const AssistantMarkdownText = ({ text, status }: TextMessagePartProps) => (
  <MarkdownRenderer
    className="my-2 first:mt-0 last:mb-0"
    content={text}
    isStreaming={status.type === "running"}
  />
);

const AssistantReasoningPart = ({
  text,
  status,
}: ReasoningMessagePartProps) => {
  const isActivelyThinking = status.type === "running";
  const [open, setOpen] = useState(false);

  const wordCount = useMemo(() => {
    const trimmed = text.trim();
    if (!trimmed) {
      return 0;
    }
    return trimmed.split(WHITESPACE_COLLAPSE_REGEX).length;
  }, [text]);

  return (
    <CollapsibleRoot
      className="my-2 rounded-xl border border-white/[0.07] bg-black/20 first:mt-0 last:mb-0"
      onOpenChange={setOpen}
      open={open}
    >
      <CollapsibleTrigger className="text-muted-foreground hover:text-foreground flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[11px] transition-colors">
        {isActivelyThinking ? (
          <Loader2 className="text-brand size-3 shrink-0 animate-spin" />
        ) : (
          <Brain className="text-muted-foreground/80 size-3 shrink-0" />
        )}
        <span
          className={cn(
            "font-medium",
            isActivelyThinking && "shimmer motion-reduce:animate-none"
          )}
        >
          {isActivelyThinking ? "Thinking…" : "Thought process"}
        </span>
        {wordCount > 0 ? (
          <span className="text-muted-foreground/60 font-mono text-[10px]">
            · {wordCount} {wordCount === 1 ? "word" : "words"}
          </span>
        ) : null}
        <ChevronDown
          className={cn(
            "ml-auto size-3 shrink-0 transition-transform duration-150",
            open ? "rotate-0" : "-rotate-90"
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden border-t border-white/[0.06]">
        <div className="text-muted-foreground/90 max-h-60 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
          {text.trim()}
        </div>
      </CollapsibleContent>
    </CollapsibleRoot>
  );
};

const AssistantEmptyState = () => {
  const isRunning = useAuiState((s) => s.message.status?.type === "running");

  if (!isRunning) {
    return (
      <p className="text-muted-foreground/75 py-0.5 text-xs italic">
        No response generated.
      </p>
    );
  }

  return (
    <div className="text-muted-foreground flex items-center gap-2 py-1 text-xs">
      <Loader2 className="text-muted-foreground size-3.5 animate-spin" />
      <span className="shimmer motion-reduce:animate-none">Thinking…</span>
    </div>
  );
};

const AgentAvatar = () => (
  <div
    aria-hidden="true"
    className="text-foreground/85 mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-white/[0.12] bg-white/[0.05]"
  >
    <Sparkles className="size-3" />
  </div>
);

const UserMessageItem = () => {
  const custom = useAuiState((s) => s.message.metadata.custom);
  const summary = custom?.contextSummary as
    | ChatMessageRecord["contextSummary"]
    | undefined;

  return (
    <MessagePrimitive.Root className="mb-4 flex flex-col items-end">
      <div className="text-foreground max-w-[90%] rounded-2xl bg-white/[0.09] px-3.5 py-2.5 text-[13px] leading-relaxed">
        <MessagePrimitive.Parts />
      </div>
      {summary ? (
        <div className="text-muted-foreground/80 mt-1.5 flex flex-wrap items-center justify-end gap-1.5 px-1 text-[10px]">
          {summary.visiblePages.length > 0 ? (
            <span className="font-mono">p. {summary.visiblePages[0]}</span>
          ) : null}
          {summary.hasSelection ? <span>· selection</span> : null}
          {summary.activeSentenceId ? <span>· TTS</span> : null}
          {summary.includedCanvas ? <span>· canvas</span> : null}
        </div>
      ) : null}
    </MessagePrimitive.Root>
  );
};

const AssistantToolGroupWrapper = ({
  children,
  startIndex,
  endIndex,
}: {
  children?: React.ReactNode;
  startIndex: number;
  endIndex: number;
}) => {
  const isGroupRunning = useAuiState((s) => {
    if (s.message.status?.type !== "running") {
      return false;
    }
    for (let i = startIndex; i <= endIndex; i += 1) {
      const part = s.message.parts[i];
      if (part?.type === "tool-call" && part.result === undefined) {
        return true;
      }
    }
    return false;
  });
  const count = endIndex - startIndex + 1;

  return (
    <ToolGroupRoot
      className="my-2 first:mt-0 last:mb-0"
      defaultOpen
      variant="ghost"
    >
      <ToolGroupTrigger
        active={isGroupRunning}
        className="text-muted-foreground hover:text-foreground"
        count={count}
        label={
          isGroupRunning
            ? `Working through ${count} ${count === 1 ? "step" : "steps"}`
            : `Used ${count} ${count === 1 ? "tool" : "tools"}`
        }
      />
      <ToolGroupContent className="ml-1.5 border-l border-white/[0.08] pl-2.5">
        {children}
      </ToolGroupContent>
    </ToolGroupRoot>
  );
};

const ASSISTANT_MESSAGE_COMPONENTS = {
  Empty: AssistantEmptyState,
  Reasoning: AssistantReasoningPart,
  Text: AssistantMarkdownText,
  ToolGroup: AssistantToolGroupWrapper,
  tools: {
    Fallback: AssistantToolCallFallback,
  },
};

const AssistantMessageItem = () => {
  const messageId = useAuiState((s) => s.message.id);
  const custom = useAuiState((s) => s.message.metadata.custom);
  const statusType = useAuiState((s) => s.message.status?.type);
  const wasPlayingBeforeAsk = useTtsStore((s) => s.wasPlayingBeforeAsk);

  const rawContent =
    typeof custom?.rawContent === "string" ? custom.rawContent : "";
  const isRunning = statusType === "running";

  const handleSpeakAnswer = (): void => {
    const speakable = toPlainSpeakableText(rawContent);
    if (!speakable) {
      return;
    }
    void useTtsStore.getState().speakExplanationAndResume(speakable);
  };

  return (
    <MessagePrimitive.Root
      className="group/assistant mb-5 flex items-start gap-2.5"
      data-message-id={messageId}
    >
      <AgentAvatar />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="rounded-2xl bg-white/[0.045] px-3.5 py-3">
          <MessagePrimitive.Parts components={ASSISTANT_MESSAGE_COMPONENTS} />
        </div>

        {!isRunning && rawContent.length > 0 ? (
          <ActionBarPrimitive.Root
            className="text-muted-foreground flex flex-wrap items-center gap-1 px-0.5"
            hideWhenRunning
          >
            <button
              className="text-muted-foreground hover:text-foreground inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-white/[0.05] px-2.5 text-[11px] font-medium transition-colors hover:bg-white/[0.1]"
              onClick={handleSpeakAnswer}
              title="Read this answer aloud (and resume book audio if paused)"
              type="button"
            >
              <Volume2 className="size-3" />
              <span>Speak</span>
            </button>

            {wasPlayingBeforeAsk ? (
              <button
                className="bg-positive/15 text-positive hover:bg-positive/25 inline-flex h-6 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
                onClick={handleResumeBookAudio}
                title="Resume synchronized PDF audio playback"
                type="button"
              >
                <Play className="size-3 fill-current" />
                <span>Resume Audio</span>
              </button>
            ) : null}

            <ActionBarPrimitive.Copy asChild>
              <TooltipIconButton
                className="text-muted-foreground hover:text-foreground ml-auto size-6 rounded-full hover:bg-white/[0.08]"
                tooltip="Copy response"
              >
                <AuiIf condition={(s) => s.message.isCopied}>
                  <Check className="text-positive size-3" />
                </AuiIf>
                <AuiIf condition={(s) => !s.message.isCopied}>
                  <Copy className="size-3" />
                </AuiIf>
              </TooltipIconButton>
            </ActionBarPrimitive.Copy>
          </ActionBarPrimitive.Root>
        ) : null}
      </div>
    </MessagePrimitive.Root>
  );
};

const getRagTooltip = (
  isDisabled: boolean,
  state: RagIndexStatus["state"]
): string => {
  if (isDisabled) {
    return "Click to enable and build hybrid RAG index";
  }
  if (state === "ready") {
    return "Click to rebuild hybrid RAG index";
  }
  return "Click to build hybrid RAG index now";
};

interface RagStatusPillProps {
  documentHash: string | undefined;
  ragStatus: RagIndexStatus | null;
}

const RagStatusPill = ({ documentHash, ragStatus }: RagStatusPillProps) => {
  const [isBusy, setIsBusy] = useState(false);

  if (!documentHash) {
    return null;
  }

  const state = ragStatus?.state ?? "idle";
  const isDisabled = state === "disabled";
  const isIndexing = state === "indexing" || isBusy;

  const handlePrimaryClick = async (): Promise<void> => {
    if (isIndexing) {
      return;
    }
    setIsBusy(true);
    try {
      if (isDisabled) {
        await window.desktop.setRagDisabled(documentHash, false);
      }
      const nextStatus = await window.desktop.indexDocumentForRag(
        documentHash,
        state === "ready"
      );
      useWorkspaceStore.getState().setRagStatus(nextStatus);
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleDisable = async (): Promise<void> => {
    if (isIndexing) {
      return;
    }
    const nextDisabled = !isDisabled;
    await window.desktop.setRagDisabled(documentHash, nextDisabled);
    const updated = await window.desktop.getRagStatus(documentHash);
    useWorkspaceStore.getState().setRagStatus(updated);
  };

  let label = "Index";
  let toneClass = "bg-white/[0.06] text-muted-foreground";

  if (isIndexing) {
    const progress =
      ragStatus && ragStatus.totalChunks > 0
        ? ` ${ragStatus.indexedChunks}/${ragStatus.totalChunks}`
        : "";
    label = `Indexing${progress}`;
    toneClass = "bg-brand/15 text-brand";
  } else if (state === "ready") {
    label = `RAG · ${ragStatus?.indexedChunks ?? 0}`;
    toneClass = "bg-positive/15 text-positive";
  } else if (state === "disabled") {
    label = "RAG Off";
    toneClass = "bg-white/[0.04] text-muted-foreground/60";
  } else if (state === "error") {
    label = "RAG Error";
    toneClass = "bg-negative/15 text-negative";
  }

  return (
    <div
      className={cn(
        "inline-flex items-center overflow-hidden rounded-full text-[10px] font-medium",
        toneClass
      )}
    >
      <button
        className="inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 transition-opacity hover:opacity-80 disabled:opacity-60"
        disabled={isIndexing}
        onClick={() => {
          void handlePrimaryClick();
        }}
        title={getRagTooltip(isDisabled, state)}
        type="button"
      >
        {isIndexing ? (
          <Loader2 className="size-2.5 animate-spin" />
        ) : (
          <Database className="size-2.5" />
        )}
        <span>{label}</span>
      </button>
      <button
        aria-label={isDisabled ? "Enable RAG indexing" : "Disable RAG indexing"}
        className="cursor-pointer border-l border-current/15 px-1.5 py-0.5 text-[9px] opacity-70 hover:opacity-100"
        disabled={isIndexing}
        onClick={() => {
          void handleToggleDisable();
        }}
        title={isDisabled ? "Enable RAG" : "Disable RAG for this document"}
        type="button"
      >
        {isDisabled ? "On" : "Off"}
      </button>
    </div>
  );
};

interface ContextBarProps {
  visiblePages: number[];
  currentPage: number;
}

const ContextBar = ({ visiblePages, currentPage }: ContextBarProps) => {
  const selection = useWorkspaceStore((s) => s.selection);
  const playback = useTtsStore((s) => s.playback);
  const includeCanvasContext = useChatStore((s) => s.includeCanvasContext);
  const canvasState = useCanvasStore((s) => s.canvasState);
  const selectedElementIds = useCanvasStore((s) => s.selectedElementIds);

  const pageLabel =
    visiblePages.length > 1
      ? `pp. ${visiblePages[0]}–${visiblePages.at(-1)}`
      : `p. ${visiblePages[0] ?? currentPage}`;

  const activeBoard = canvasState?.boards.find(
    (b) => b.id === canvasState.activeBoardId
  );
  const activeCanvasCount =
    activeBoard?.elements.filter((el) => !el.isDeleted).length ?? 0;

  let canvasChipLabel = "Canvas";
  if (selectedElementIds.length > 0) {
    canvasChipLabel = `Canvas (${selectedElementIds.length} sel)`;
  } else if (activeCanvasCount > 0) {
    canvasChipLabel = `Canvas (${activeCanvasCount})`;
  }

  return (
    <div
      aria-label="Attached reading context"
      className="mb-2 flex flex-wrap items-center gap-1.5 px-0.5"
    >
      <span className="text-foreground/80 inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium">
        <BookOpen className="text-muted-foreground size-3" />
        <span className="font-mono text-[10px]">{pageLabel}</span>
      </span>

      {playback.activeSentenceId ? (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium",
            playback.isPlaying && !playback.isPaused
              ? "bg-positive/15 text-positive"
              : "text-muted-foreground bg-white/[0.06]"
          )}
          title={`Active TTS sentence: ${playback.activeSentenceId}`}
        >
          <Volume2 className="size-2.5" />
          <span>TTS p.{playback.activePageNumber ?? currentPage}</span>
        </span>
      ) : null}

      {selection ? (
        <span className="bg-warm/15 text-warm inline-flex items-center gap-1 rounded-full py-0.5 pr-1 pl-2 text-[10px] font-medium">
          <span
            className="max-w-[110px] truncate"
            title={selection.selectedText}
          >
            “{selection.selectedText}”
          </span>
          <button
            aria-label="Clear selected PDF text"
            className="hover:bg-warm/20 cursor-pointer rounded-full p-0.5"
            onClick={() => useWorkspaceStore.getState().setSelection(null)}
            type="button"
          >
            <X className="size-2.5" />
          </button>
        </span>
      ) : null}

      <button
        aria-pressed={includeCanvasContext}
        className={cn(
          "ml-auto inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors",
          includeCanvasContext
            ? "bg-brand/18 text-brand"
            : "text-muted-foreground hover:text-foreground bg-white/[0.05] hover:bg-white/[0.09]"
        )}
        onClick={() =>
          useChatStore.getState().setIncludeCanvasContext(!includeCanvasContext)
        }
        title="Include active concept canvas nodes, connections, and visual snapshot"
        type="button"
      >
        <Layers className="size-2.5" />
        <span>{canvasChipLabel}</span>
      </button>
    </div>
  );
};

interface RecentChatsQuickListProps {
  activeDocumentHash?: string;
  threads: readonly ChatThreadRecord[];
  onOpenAllHistory: () => void;
  onSelect: (thread: ChatThreadRecord) => void;
}

const RecentChatsQuickList = ({
  activeDocumentHash,
  threads,
  onOpenAllHistory,
  onSelect,
}: RecentChatsQuickListProps) => {
  if (threads.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2 pt-1">
      <div className="flex items-center justify-between px-1">
        <span className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
          Previous Chats
        </span>
        <button
          className="text-muted-foreground hover:text-foreground cursor-pointer text-[11px] font-medium transition-colors"
          onClick={onOpenAllHistory}
          type="button"
        >
          View all
        </button>
      </div>
      <div className="space-y-1.5">
        {threads.slice(0, 4).map((thread) => (
          <button
            className="flex w-full cursor-pointer items-center gap-2 rounded-xl bg-white/[0.04] px-2.5 py-2 text-left transition-colors hover:bg-white/[0.08]"
            key={`${thread.documentHash}:${thread.id}`}
            onClick={() => onSelect(thread)}
            type="button"
          >
            <MessageSquare className="text-muted-foreground/75 size-3.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-foreground/90 truncate text-xs font-medium">
                {thread.title}
              </p>
              {thread.documentTitle &&
              thread.documentHash !== activeDocumentHash ? (
                <p className="text-muted-foreground truncate text-[10px]">
                  {thread.documentTitle}
                </p>
              ) : null}
            </div>
            <span className="text-muted-foreground/70 inline-flex shrink-0 items-center gap-0.5 font-mono text-[10px]">
              <Clock className="size-2.5" />
              {formatCompactRelativeTime(thread.updatedAt)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

interface ChatErrorBannerProps {
  error: string;
  isStreaming: boolean;
  lastFailedPrompt: string | null;
  onDismiss: () => void;
  onOpenSettings: () => void;
  onRetry: () => void;
}

const ChatErrorBanner = ({
  error,
  isStreaming,
  lastFailedPrompt,
  onDismiss,
  onOpenSettings,
  onRetry,
}: ChatErrorBannerProps) => {
  const isKeyRelated = API_KEY_ERROR_RE.test(error);

  return (
    <div
      className="bg-negative/12 text-negative mx-3.5 mb-2 flex flex-col gap-2 rounded-xl border border-red-500/20 px-3 py-2.5 text-xs"
      role="alert"
    >
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 leading-relaxed break-words">
          {error}
        </span>
        <button
          aria-label="Dismiss error"
          className="hover:bg-negative/20 cursor-pointer rounded-md p-0.5"
          onClick={onDismiss}
          type="button"
        >
          <X className="size-3" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pl-5.5">
        {lastFailedPrompt && !isStreaming ? (
          <button
            className="text-foreground inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/[0.1] px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-white/[0.16]"
            onClick={onRetry}
            type="button"
          >
            <RotateCcw className="size-2.5" />
            <span>Retry</span>
          </button>
        ) : null}

        {isKeyRelated ? (
          <button
            className="text-foreground inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/[0.1] px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-white/[0.16]"
            onClick={onOpenSettings}
            type="button"
          >
            <Settings className="size-2.5" />
            <span>API Keys</span>
          </button>
        ) : null}
      </div>
    </div>
  );
};

interface ChatPanelHeaderProps {
  activeThreadTitle: string;
  hasDocument: boolean;
  showHistory: boolean;
  subtitle: string;
  totalSavedChatCount: number;
  onClosePanel: () => void;
  onNewChat: () => void;
  onToggleHistory: () => void;
}

const ChatPanelHeader = ({
  activeThreadTitle,
  hasDocument,
  showHistory,
  subtitle,
  totalSavedChatCount,
  onClosePanel,
  onNewChat,
  onToggleHistory,
}: ChatPanelHeaderProps) => (
  <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-3 select-none">
    <div className="min-w-0 flex-1">
      <button
        aria-expanded={showHistory}
        aria-label="Toggle previous chat history"
        className="group/title text-foreground inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md py-0.5 text-left text-[13px] font-semibold tracking-tight transition-colors hover:text-white"
        onClick={onToggleHistory}
        title={`${activeThreadTitle} — click to browse previous chats`}
        type="button"
      >
        <span className="truncate">{activeThreadTitle}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "text-muted-foreground group-hover/title:text-foreground size-3 shrink-0 transition-transform duration-150",
            showHistory && "rotate-180"
          )}
        />
      </button>
      <p className="text-muted-foreground truncate text-[11px]">{subtitle}</p>
    </div>

    <div className="flex shrink-0 items-center gap-0.5">
      <TooltipIconButton
        className={cn(
          "relative size-7 rounded-lg transition-colors",
          showHistory
            ? "text-foreground bg-white/[0.12]"
            : "text-muted-foreground hover:text-foreground hover:bg-white/[0.07]"
        )}
        onClick={onToggleHistory}
        tooltip={
          totalSavedChatCount > 0
            ? `Previous chats (${totalSavedChatCount})`
            : "Previous chats"
        }
      >
        <History className="size-3.5" />
      </TooltipIconButton>

      <TooltipIconButton
        className="text-muted-foreground hover:text-foreground size-7 rounded-lg hover:bg-white/[0.07]"
        disabled={!hasDocument}
        onClick={onNewChat}
        tooltip="New chat"
      >
        <MessageSquarePlus className="size-3.5" />
      </TooltipIconButton>

      <TooltipIconButton
        className="text-muted-foreground hover:text-foreground size-7 rounded-lg hover:bg-white/[0.07]"
        onClick={onClosePanel}
        tooltip="Hide AI Companion"
      >
        <PanelRightClose className="size-3.5" />
      </TooltipIconButton>
    </div>
  </header>
);

export interface AiChatPanelProps {
  className?: string;
  onOpenDocumentAndThread?: (
    filePath: string,
    threadId: string
  ) => void | Promise<void>;
}

export const AiChatPanel = ({
  className,
  onOpenDocumentAndThread,
}: AiChatPanelProps) => {
  const document = useWorkspaceStore((s) => s.document);
  const currentPage = useWorkspaceStore((s) => s.currentPage);
  const visiblePages = useWorkspaceStore((s) => s.visiblePages);
  const ragStatus = useWorkspaceStore((s) => s.ragStatus);
  const settings = useWorkspaceStore((s) => s.settings);
  const setSettings = useWorkspaceStore((s) => s.setSettings);
  const secretStatuses = useWorkspaceStore((s) => s.secretStatuses);
  const discoveredLocalModels = useWorkspaceStore(
    (s) => s.discoveredLocalModels
  );
  const remoteProviderModels = useWorkspaceStore((s) => s.remoteProviderModels);
  const { chatModel } = settings;
  const setAiPanelOpen = useWorkspaceStore((s) => s.setAiPanelOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);

  const threads = useChatStore((s) => s.threads);
  const recentThreads = useChatStore((s) => s.recentThreads);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const messages = useChatStore((s) => s.messages);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const streamingMessageId = useChatStore((s) => s.streamingMessageId);
  const lastError = useChatStore((s) => s.lastError);
  const lastFailedPrompt = useChatStore((s) => s.lastFailedPrompt);

  const [showHistory, setShowHistory] = useState(false);
  const viewportEndRef = useRef<HTMLDivElement | null>(null);
  const documentHash = document?.metadata.documentHash;

  const refreshHistoryLists = useCallback(async () => {
    try {
      const [recentList, docList] = await Promise.all([
        window.desktop.listRecentChatThreads(30),
        documentHash
          ? window.desktop.listChatThreads(documentHash)
          : Promise.resolve(null),
      ]);
      useChatStore.getState().setRecentThreads(recentList);
      if (docList) {
        useChatStore.getState().setThreads(docList);
      }
    } catch {
      // Non-blocking refresh
    }
  }, [documentHash]);

  useEffect(() => {
    void refreshHistoryLists();
  }, [refreshHistoryLists]);

  useEffect(() => {
    if (showHistory) {
      void refreshHistoryLists();
    }
  }, [showHistory, refreshHistoryLists]);

  const cancelRunningStreamIfAny = useCallback(async (): Promise<void> => {
    const requestId = useChatStore.getState().activeRequestId;
    if (!requestId) {
      return;
    }
    useChatStore.getState().cancelLocalStream();
    try {
      await window.desktop.cancelChatStream(requestId);
    } catch {
      // Stream may have already terminated
    }
  }, []);

  const handleSelectThread = useCallback(
    async (nextThreadId: string): Promise<void> => {
      if (!documentHash || !nextThreadId) {
        return;
      }
      await cancelRunningStreamIfAny();
      useChatStore.getState().setActiveThreadId(nextThreadId);
      const loaded = await window.desktop.listChatMessages(
        documentHash,
        nextThreadId
      );
      useChatStore.getState().setMessages(loaded);
    },
    [cancelRunningStreamIfAny, documentHash]
  );

  const handleNewChat = useCallback(async (): Promise<void> => {
    if (!documentHash) {
      return;
    }
    await cancelRunningStreamIfAny();
    const currentThreads = useChatStore.getState().threads;
    const created = await window.desktop.createChatThread(
      documentHash,
      `Session ${currentThreads.length + 1}`
    );
    useChatStore.getState().setThreads([created, ...currentThreads]);
    useChatStore.getState().setActiveThreadId(created.id);
    useChatStore.getState().setMessages([]);
    useChatStore.getState().clearError();
    setShowHistory(false);
  }, [cancelRunningStreamIfAny, documentHash]);

  const handleRenameThread = useCallback(
    async (thread: ChatThreadRecord, nextTitle: string): Promise<void> => {
      try {
        const updated = await window.desktop.renameChatThread(
          thread.documentHash,
          thread.id,
          nextTitle
        );
        if (updated) {
          useChatStore.getState().upsertThread(updated);
          void refreshHistoryLists();
        }
      } catch {
        // Keep UI responsive
      }
    },
    [refreshHistoryLists]
  );

  const handleDeleteThread = useCallback(
    async (thread: ChatThreadRecord): Promise<void> => {
      const isDeletingActive =
        thread.documentHash === documentHash && thread.id === activeThreadId;
      if (isDeletingActive) {
        await cancelRunningStreamIfAny();
      }
      try {
        await window.desktop.deleteChatThread(thread.documentHash, thread.id);
        useChatStore.getState().removeThread(thread.id);

        if (isDeletingActive && documentHash) {
          const remaining = useChatStore.getState().threads;
          const [nextThread] = remaining;
          if (nextThread) {
            useChatStore.getState().setActiveThreadId(nextThread.id);
            const loaded = await window.desktop.listChatMessages(
              documentHash,
              nextThread.id
            );
            useChatStore.getState().setMessages(loaded);
          } else {
            const created = await window.desktop.createChatThread(
              documentHash,
              "Reading Session"
            );
            useChatStore.getState().setThreads([created]);
            useChatStore.getState().setActiveThreadId(created.id);
            useChatStore.getState().setMessages([]);
          }
        }
        void refreshHistoryLists();
      } catch {
        // Keep UI responsive
      }
    },
    [
      activeThreadId,
      cancelRunningStreamIfAny,
      documentHash,
      refreshHistoryLists,
    ]
  );

  const handleOpenOtherDocThread = useCallback(
    (thread: ChatThreadRecord) => {
      if (thread.documentHash === documentHash) {
        void handleSelectThread(thread.id);
        return;
      }
      if (thread.filePath && onOpenDocumentAndThread) {
        void onOpenDocumentAndThread(thread.filePath, thread.id);
      }
    },
    [documentHash, handleSelectThread, onOpenDocumentAndThread]
  );

  const sendPromptText = useCallback(async (prompt: string) => {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      return;
    }

    const workspace = useWorkspaceStore.getState();
    const doc = workspace.document;
    if (!doc) {
      return;
    }
    const docHash = doc.metadata.documentHash;

    if (workspace.settings.tts.askAndResumeEnabled) {
      await useTtsStore.getState().pauseForAskAndResume();
    }

    let threadId = useChatStore.getState().activeThreadId;
    if (!threadId) {
      const created = await window.desktop.createChatThread(
        docHash,
        trimmedPrompt.slice(0, 56)
      );
      threadId = created.id;
      const existingThreads = useChatStore.getState().threads;
      useChatStore.getState().setThreads([created, ...existingThreads]);
      useChatStore.getState().setActiveThreadId(threadId);
    }

    const ttsSnapshot = buildLiveTtsSnapshot();
    const canvasMetadata = buildLiveCanvasMetadata();
    const readingContext = workspace.buildReadingContextSnapshot({
      canvas: canvasMetadata,
      tts: ttsSnapshot,
    });
    if (!readingContext) {
      return;
    }

    const { includeCanvasContext } = useChatStore.getState();
    let canvasSummary: CanvasSceneSummary | undefined;
    let canvasSnapshotPngBase64: string | undefined;

    if (includeCanvasContext) {
      const canvasStore = useCanvasStore.getState();
      if (canvasStore.controller) {
        const scene = await canvasStore.controller.getSceneSummary(true);
        canvasSummary = scene;
        canvasSnapshotPngBase64 = scene.snapshotPngBase64;
      } else if (canvasStore.canvasState) {
        const board =
          canvasStore.canvasState.boards.find(
            (b) => b.id === canvasStore.canvasState?.activeBoardId
          ) ?? canvasStore.canvasState.boards[0];
        if (board) {
          canvasSummary = extractCanvasSceneSummary(
            board,
            canvasStore.selectedElementIds
          );
        }
      }
    }

    const requestId = crypto.randomUUID();
    const optimisticUserMessage: ChatMessageRecord = {
      content: trimmedPrompt,
      contextSummary: {
        activeSentenceId: readingContext.tts.activeSentenceId,
        hasSelection: Boolean(readingContext.selection?.selectedText),
        includedCanvas: includeCanvasContext,
        visiblePages: readingContext.visiblePages,
      },
      createdAt: Date.now(),
      documentHash: docHash,
      id: `local_${crypto.randomUUID()}`,
      role: "user",
      threadId,
      toolCalls: [],
    };
    useChatStore
      .getState()
      .beginStreamRequest(requestId, optimisticUserMessage);

    try {
      await window.desktop.sendChatMessage({
        canvasSnapshotPngBase64,
        canvasSummary,
        documentHash: docHash,
        includeCanvasContext,
        prompt: trimmedPrompt,
        readingContext,
        requestId,
        threadId,
      });
    } catch (error) {
      useChatStore.getState().handleStreamEvent({
        error:
          error instanceof Error
            ? error.message
            : "Failed to send message to AI companion.",
        requestId,
        threadId,
        type: "error",
      });
    }
  }, []);

  const handleSendMessage = useCallback(
    async (message: AppendMessage) => {
      const prompt = extractAppendMessageText(message);
      await sendPromptText(prompt);
    },
    [sendPromptText]
  );

  const handleRetryLastFailed = useCallback(() => {
    const failed = useChatStore.getState().lastFailedPrompt;
    if (!failed || useChatStore.getState().isStreaming) {
      return;
    }
    // Remove the trailing unanswered optimistic user message before resending
    const currentMsgs = useChatStore.getState().messages;
    const lastMsg = currentMsgs.at(-1);
    if (lastMsg?.role === "user" && lastMsg.content === failed) {
      useChatStore.getState().setMessages(currentMsgs.slice(0, -1));
    }
    void sendPromptText(failed);
  }, [sendPromptText]);

  const handleCancelRun = useCallback(async () => {
    await cancelRunningStreamIfAny();
  }, [cancelRunningStreamIfAny]);

  const convertMessage = useCallback(
    (msg: ChatMessageRecord): ThreadMessageLike =>
      convertChatMessageToThreadLike(msg, isStreaming, streamingMessageId),
    [isStreaming, streamingMessageId]
  );

  const runtime = useExternalStoreRuntime<ChatMessageRecord>({
    convertMessage,
    isDisabled: !document,
    isRunning: isStreaming,
    messages,
    onCancel: handleCancelRun,
    onNew: handleSendMessage,
  });

  useEffect(() => {
    viewportEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, isStreaming]);

  const chatModelOptions = useMemo(
    () =>
      buildLlmRoleOptions({
        activeProfile: chatModel,
        discoveredLocalModels,
        remoteProviderModels,
        role: "chat",
        secretStatuses,
      }),
    [chatModel, discoveredLocalModels, remoteProviderModels, secretStatuses]
  );

  const handleSelectComposerModel = useCallback(
    async (option: RoleModelOption): Promise<void> => {
      const nextChatModel = {
        ...chatModel,
        baseUrl: option.baseUrl,
        modelId: option.modelId,
        provider: option.providerKey as LlmProviderType,
        supportsVision: option.supportsVision ?? chatModel.supportsVision,
      };
      try {
        const updated = await window.desktop.updateSettings({
          chatModel: nextChatModel,
        });
        setSettings(updated);
      } catch {
        // Keep UI responsive
      }
    },
    [chatModel, setSettings]
  );

  const handleSelectCustomComposerModel = useCallback(
    async (customModelId: string): Promise<void> => {
      try {
        const updated = await window.desktop.updateSettings({
          chatModel: {
            ...chatModel,
            modelId: customModelId,
          },
        });
        setSettings(updated);
      } catch {
        // Keep UI responsive
      }
    },
    [chatModel, setSettings]
  );

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [activeThreadId, threads]
  );

  const quickResumeThreads = useMemo(() => {
    const currentNonEmpty = threads.filter(
      (t) => t.id !== activeThreadId && (t.messageCount ?? 0) > 0
    );
    const otherDocs = recentThreads.filter(
      (t) => t.documentHash !== documentHash
    );
    return [...currentNonEmpty, ...otherDocs];
  }, [activeThreadId, documentHash, recentThreads, threads]);

  const totalSavedChatCount = useMemo(() => {
    const currentCount = threads.filter(
      (t) => (t.messageCount ?? 0) > 0
    ).length;
    const otherCount = recentThreads.filter(
      (t) => t.documentHash !== documentHash
    ).length;
    return currentCount + otherCount;
  }, [documentHash, recentThreads, threads]);

  const showConnectingPlaceholder = isStreaming && streamingMessageId === null;
  const headerSubtitle = document
    ? `Reading p. ${currentPage} of ${document.metadata.pageCount}`
    : "Open a PDF to begin";

  return (
    <aside
      aria-label="AI Reading Companion"
      className={cn(
        "mac-sidebar text-foreground flex h-full w-full flex-col overflow-hidden",
        className
      )}
    >
      <ChatPanelHeader
        activeThreadTitle={activeThread?.title ?? "AI Companion"}
        hasDocument={Boolean(document)}
        onClosePanel={() => setAiPanelOpen(false)}
        onNewChat={() => {
          void handleNewChat();
        }}
        onToggleHistory={() => setShowHistory((prev) => !prev)}
        showHistory={showHistory}
        subtitle={headerSubtitle}
        totalSavedChatCount={totalSavedChatCount}
      />

      {showHistory ? (
        <ChatHistoryView
          activeDocumentHash={documentHash}
          activeThreadId={activeThreadId}
          documentThreads={threads}
          onClose={() => setShowHistory(false)}
          onCreateNewChat={() => {
            void handleNewChat();
          }}
          onDeleteThread={(thread) => {
            void handleDeleteThread(thread);
          }}
          onOpenOtherDocThread={handleOpenOtherDocThread}
          onRenameThread={(thread, nextTitle) => {
            void handleRenameThread(thread, nextTitle);
          }}
          onSelectThread={(nextId) => {
            void handleSelectThread(nextId);
          }}
          recentThreads={recentThreads}
        />
      ) : (
        <AssistantRuntimeProvider runtime={runtime}>
          <ComposerDraftSync runtime={runtime} />

          <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col">
            <ThreadPrimitive.Viewport className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
              <ThreadPrimitive.Empty>
                <div className="flex min-h-full flex-col justify-center gap-5 py-4">
                  <div className="space-y-2 px-1">
                    <div className="text-foreground/90 flex size-9 items-center justify-center rounded-2xl bg-white/[0.07]">
                      <Sparkles className="size-4" />
                    </div>
                    <h2 className="text-foreground text-[15px] font-semibold tracking-tight">
                      {document
                        ? document.metadata.title
                        : "AI Study Companion"}
                    </h2>
                    <p className="text-muted-foreground text-xs leading-relaxed">
                      {document
                        ? "Ask questions grounded in your current page, inspect equations or charts, or map ideas on the Concept Canvas."
                        : "Open any PDF paper or book for page-aware discussion, citations, synchronized TTS, and concept mapping."}
                    </p>
                  </div>

                  {document ? (
                    <PromptSuggestions
                      data={STARTER_SUGGESTIONS}
                      onSelect={(_suggestion, prompt) => {
                        useChatStore.getState().setPendingPromptDraft(prompt);
                      }}
                      variant="cards"
                    />
                  ) : null}

                  <RecentChatsQuickList
                    activeDocumentHash={documentHash}
                    onOpenAllHistory={() => setShowHistory(true)}
                    onSelect={handleOpenOtherDocThread}
                    threads={quickResumeThreads}
                  />
                </div>
              </ThreadPrimitive.Empty>

              <ThreadPrimitive.Messages>
                {({ message }) =>
                  message.role === "user" ? (
                    <UserMessageItem />
                  ) : (
                    <AssistantMessageItem />
                  )
                }
              </ThreadPrimitive.Messages>

              {showConnectingPlaceholder ? (
                <div className="mb-5 flex items-start gap-2.5">
                  <AgentAvatar />
                  <div className="min-w-0 flex-1 rounded-2xl bg-white/[0.045] px-3.5 py-3">
                    <div className="text-muted-foreground flex items-center gap-2 py-0.5 text-xs">
                      <Loader2 className="text-muted-foreground size-3.5 animate-spin" />
                      <span className="shimmer motion-reduce:animate-none">
                        Connecting to model…
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}

              <div ref={viewportEndRef} />
            </ThreadPrimitive.Viewport>

            {/* Floating scroll-to-bottom trigger from @assistant-ui */}
            <ThreadPrimitive.ScrollToBottom asChild>
              <TooltipIconButton
                className="text-foreground absolute right-4 bottom-36 z-10 size-7 rounded-full border border-white/[0.1] bg-[#222226]/90 shadow-lg backdrop-blur-md hover:bg-[#2c2c32] disabled:invisible"
                tooltip="Scroll to latest"
              >
                <ArrowDown className="size-3.5" />
              </TooltipIconButton>
            </ThreadPrimitive.ScrollToBottom>

            {lastError ? (
              <ChatErrorBanner
                error={lastError}
                isStreaming={isStreaming}
                lastFailedPrompt={lastFailedPrompt}
                onDismiss={() => useChatStore.getState().clearError()}
                onOpenSettings={() => setSettingsOpen(true)}
                onRetry={handleRetryLastFailed}
              />
            ) : null}

            {/* Recessed macOS glass composer */}
            <div className="shrink-0 px-3.5 pt-1 pb-3.5">
              {document ? (
                <ContextBar
                  currentPage={currentPage}
                  visiblePages={visiblePages}
                />
              ) : null}

              <ComposerPrimitive.Root className="flex flex-col rounded-2xl bg-black/30 ring-1 ring-white/[0.08] transition-shadow focus-within:ring-white/[0.2]">
                <ComposerPrimitive.Input
                  aria-label="Ask AI reading companion"
                  className="text-foreground placeholder:text-muted-foreground/75 max-h-36 min-h-[44px] w-full resize-none bg-transparent px-3.5 pt-3 pb-1.5 text-[13px] leading-relaxed focus:outline-none disabled:opacity-45"
                  maxRows={6}
                  placeholder={
                    document
                      ? "Type something…"
                      : "Open a PDF to start chatting…"
                  }
                  submitMode="enter"
                />

                <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <SearchableModelPicker
                      align="start"
                      allowCustom
                      ariaLabel="Select chat model"
                      onSelect={(option) => {
                        void handleSelectComposerModel(option);
                      }}
                      onSelectCustom={(customId) => {
                        void handleSelectCustomComposerModel(customId);
                      }}
                      options={chatModelOptions}
                      searchPlaceholder="Search chat models…"
                      side="top"
                      value={makeOptionKey(
                        chatModel.provider,
                        chatModel.modelId
                      )}
                      variant="pill"
                    />

                    <RagStatusPill
                      documentHash={documentHash}
                      ragStatus={ragStatus}
                    />
                  </div>

                  {isStreaming ? (
                    <ComposerPrimitive.Cancel
                      aria-label="Stop generating response"
                      className="text-foreground inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/[0.14] transition-colors hover:bg-white/[0.22]"
                      title="Stop generating"
                    >
                      <Square className="size-3 fill-current" />
                    </ComposerPrimitive.Cancel>
                  ) : (
                    <ComposerPrimitive.Send
                      aria-label="Send message"
                      className="bg-foreground text-background disabled:text-muted-foreground/60 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[background-color,scale,opacity] duration-150 hover:bg-white active:scale-[0.94] disabled:bg-white/[0.08]"
                      title="Send message (Enter)"
                    >
                      <ArrowUp className="size-3.5 stroke-[2.25]" />
                    </ComposerPrimitive.Send>
                  )}
                </div>
              </ComposerPrimitive.Root>
            </div>
          </ThreadPrimitive.Root>
        </AssistantRuntimeProvider>
      )}
    </aside>
  );
};
