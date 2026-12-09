import type {
  AppendMessage,
  AssistantRuntime,
  TextMessagePartProps,
  ThreadMessageLike,
} from "@assistant-ui/react";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  Database,
  Layers,
  Loader2,
  MessageSquarePlus,
  Play,
  SendHorizontal,
  Sparkles,
  Square,
  Volume2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  ChatMessageRecord,
  RagIndexStatus,
  ReadingContextSnapshot,
} from "../../../shared/types/ai";
import type { CanvasSceneSummary } from "../../../shared/types/canvas";
import { cn } from "../../lib/cn";
import { useCanvasStore } from "../../store/canvas-store";
import { useChatStore } from "../../store/chat-store";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import {
  extractCanvasSceneSummary,
  extractSelectedElementLabels,
} from "../canvas/canvas-adapter";
import { MarkdownRenderer } from "./markdown-renderer";
import { AssistantToolCallFallback } from "./tool-call-cards";

interface SurroundingSentenceItem {
  id: string;
  pageNumber: number;
  text: string;
}

type AssistantMessagePartLike =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool-call";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly args: Record<string, never>;
      readonly result?: unknown;
      readonly isError?: boolean;
    };

const MARKDOWN_SYNTAX_STRIP_REGEX = /\[(?<label>[^\]]+)\]\([^)]+\)/gu;
const MARKDOWN_FORMATTING_REGEX = /[*_`#>-]+/gu;
const WHITESPACE_COLLAPSE_REGEX = /\s+/gu;

const STARTER_PROMPTS = [
  "Summarize the current page and highlight key takeaways.",
  "Explain the main equations or figures on this page.",
  "Create a concept diagram of this section on the Canvas.",
  "Explain what TTS just read in simpler terms.",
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

  const parts: AssistantMessagePartLike[] = [];

  for (const tc of message.toolCalls) {
    parts.push({
      args: tc.args as unknown as Record<string, never>,
      isError: tc.status === "error",
      result: tc.result,
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      type: "tool-call",
    });
  }

  if (message.content.length > 0) {
    parts.push({
      text: message.content,
      type: "text",
    });
  }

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
  <MarkdownRenderer content={text} isStreaming={status.type === "running"} />
);

const AssistantEmptyState = () => (
  <div className="flex items-center gap-2 py-1 text-xs text-zinc-400">
    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
    <span>Thinking…</span>
  </div>
);

const ASSISTANT_MESSAGE_COMPONENTS = {
  Empty: AssistantEmptyState,
  Text: AssistantMarkdownText,
  tools: {
    Fallback: AssistantToolCallFallback,
  },
};

const UserMessageItem = () => {
  const custom = useAuiState((s) => s.message.metadata.custom);
  const summary = custom?.contextSummary as
    | ChatMessageRecord["contextSummary"]
    | undefined;

  return (
    <MessagePrimitive.Root className="mb-3 flex flex-col items-end">
      <div className="max-w-[92%] rounded-2xl rounded-tr-sm border border-sky-500/30 bg-sky-500/15 px-3 py-2 text-[13px] leading-relaxed text-zinc-100">
        <MessagePrimitive.Parts />
      </div>
      {summary ? (
        <div className="mt-1 flex flex-wrap items-center justify-end gap-1 text-[10px] text-zinc-500">
          {summary.visiblePages.length > 0 ? (
            <span>p. {summary.visiblePages[0]}</span>
          ) : null}
          {summary.hasSelection ? <span>· selection</span> : null}
          {summary.activeSentenceId ? <span>· TTS</span> : null}
          {summary.includedCanvas ? <span>· canvas</span> : null}
        </div>
      ) : null}
    </MessagePrimitive.Root>
  );
};

const AssistantMessageItem = () => {
  const messageId = useAuiState((s) => s.message.id);
  const custom = useAuiState((s) => s.message.metadata.custom);
  const statusType = useAuiState((s) => s.message.status?.type);
  const wasPlayingBeforeAsk = useTtsStore((s) => s.wasPlayingBeforeAsk);
  const [copied, setCopied] = useState(false);

  const rawContent =
    typeof custom?.rawContent === "string" ? custom.rawContent : "";
  const isRunning = statusType === "running";

  const handleCopy = (): void => {
    if (!rawContent || typeof navigator === "undefined") {
      return;
    }
    void navigator.clipboard.writeText(rawContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleSpeakAnswer = (): void => {
    const speakable = toPlainSpeakableText(rawContent);
    if (!speakable) {
      return;
    }
    void useTtsStore.getState().speakExplanationAndResume(speakable);
  };

  return (
    <MessagePrimitive.Root
      className="mb-4 flex flex-col items-start"
      data-message-id={messageId}
    >
      <div className="w-full rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-3 py-2.5">
        <MessagePrimitive.Parts components={ASSISTANT_MESSAGE_COMPONENTS} />

        {!isRunning && rawContent.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-zinc-800/70 pt-2">
            <button
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-800/70 px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition-colors hover:border-sky-500/50 hover:bg-sky-500/15 hover:text-sky-200"
              onClick={handleSpeakAnswer}
              title="Read this answer aloud (and resume book audio if paused)"
              type="button"
            >
              <Volume2 className="h-3 w-3" />
              <span>Speak Answer</span>
            </button>

            {wasPlayingBeforeAsk ? (
              <button
                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25"
                onClick={handleResumeBookAudio}
                title="Resume synchronized PDF audio playback"
                type="button"
              >
                <Play className="h-3 w-3 fill-current" />
                <span>Resume Book Audio</span>
              </button>
            ) : null}

            <button
              aria-label="Copy answer markdown"
              className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
              onClick={handleCopy}
              type="button"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span className="text-emerald-300">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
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

  let label = "Lazy";
  let pillStyle = "border-zinc-700 bg-zinc-800/80 text-zinc-300";

  if (isIndexing) {
    const progress =
      ragStatus && ragStatus.totalChunks > 0
        ? ` ${ragStatus.indexedChunks}/${ragStatus.totalChunks}`
        : "";
    label = `Indexing…${progress}`;
    pillStyle = "border-sky-500/40 bg-sky-500/15 text-sky-200";
  } else if (state === "ready") {
    label = `Indexed (${ragStatus?.indexedChunks ?? 0})`;
    pillStyle = "border-emerald-500/40 bg-emerald-500/15 text-emerald-200";
  } else if (state === "disabled") {
    label = "Disabled";
    pillStyle = "border-zinc-700/70 bg-zinc-900 text-zinc-500";
  } else if (state === "error") {
    label = "RAG Error";
    pillStyle = "border-rose-500/40 bg-rose-500/15 text-rose-200";
  }

  return (
    <div
      className={cn(
        "inline-flex items-center overflow-hidden rounded-full border text-[10px] font-medium",
        pillStyle
      )}
    >
      <button
        className="inline-flex items-center gap-1 px-2 py-0.5 transition-opacity hover:opacity-85 disabled:opacity-60"
        disabled={isIndexing}
        onClick={() => {
          void handlePrimaryClick();
        }}
        title={getRagTooltip(isDisabled, state)}
        type="button"
      >
        {isIndexing ? (
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
        ) : (
          <Database className="h-2.5 w-2.5" />
        )}
        <span>{label}</span>
      </button>
      <button
        aria-label={isDisabled ? "Enable RAG indexing" : "Disable RAG indexing"}
        className="border-l border-current/20 px-1.5 py-0.5 text-[9px] opacity-75 hover:opacity-100"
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

const getCanvasToggleLabel = (
  selectedCount: number,
  activeCanvasCount: number
): string => {
  if (selectedCount > 0) {
    return `Include Canvas (${selectedCount} sel)`;
  }
  if (activeCanvasCount > 0) {
    return `Include Canvas (${activeCanvasCount})`;
  }
  return "Include Canvas";
};

interface ContextStripProps {
  visiblePages: number[];
  currentPage: number;
}

const ContextStrip = ({ visiblePages, currentPage }: ContextStripProps) => {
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

  return (
    <div
      aria-label="Attached reading context"
      className="flex flex-wrap items-center gap-1.5 border-t border-zinc-800/80 bg-zinc-900/70 px-3 py-1.5"
    >
      <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-800/80 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
        <BookOpen className="h-2.5 w-2.5 text-sky-400" />
        <span>{pageLabel}</span>
      </span>

      {playback.activeSentenceId ? (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
            playback.isPlaying && !playback.isPaused
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
              : "border-zinc-700/80 bg-zinc-800/80 text-zinc-300"
          )}
          title={`Active TTS sentence: ${playback.activeSentenceId}`}
        >
          <Volume2 className="h-2.5 w-2.5" />
          <span>
            TTS p. {playback.activePageNumber ?? currentPage}
            {playback.isPlaying && !playback.isPaused ? " · Live" : ""}
          </span>
        </span>
      ) : null}

      {selection ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 py-0.5 pr-1 pl-2 text-[10px] font-medium text-amber-200">
          <span
            className="max-w-[120px] truncate"
            title={selection.selectedText}
          >
            “{selection.selectedText}”
          </span>
          <button
            aria-label="Clear selected PDF text"
            className="rounded-full p-0.5 hover:bg-amber-500/25"
            onClick={() => useWorkspaceStore.getState().setSelection(null)}
            type="button"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </span>
      ) : null}

      <button
        aria-pressed={includeCanvasContext}
        className={cn(
          "ml-auto inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors",
          includeCanvasContext
            ? "border-violet-500/50 bg-violet-500/20 text-violet-100"
            : "border-zinc-700/80 bg-zinc-800/70 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
        )}
        onClick={() =>
          useChatStore.getState().setIncludeCanvasContext(!includeCanvasContext)
        }
        title="Include active concept canvas nodes, connections, and visual snapshot"
        type="button"
      >
        <Layers className="h-2.5 w-2.5" />
        <span>
          {getCanvasToggleLabel(selectedElementIds.length, activeCanvasCount)}
        </span>
      </button>
    </div>
  );
};

export interface AiChatPanelProps {
  className?: string;
}

export const AiChatPanel = ({ className }: AiChatPanelProps) => {
  const document = useWorkspaceStore((s) => s.document);
  const currentPage = useWorkspaceStore((s) => s.currentPage);
  const visiblePages = useWorkspaceStore((s) => s.visiblePages);
  const ragStatus = useWorkspaceStore((s) => s.ragStatus);
  const chatModel = useWorkspaceStore((s) => s.settings.chatModel);

  const threads = useChatStore((s) => s.threads);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const messages = useChatStore((s) => s.messages);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const streamingMessageId = useChatStore((s) => s.streamingMessageId);
  const lastError = useChatStore((s) => s.lastError);

  const viewportEndRef = useRef<HTMLDivElement | null>(null);
  const documentHash = document?.metadata.documentHash;

  const handleSelectThread = async (nextThreadId: string): Promise<void> => {
    if (!documentHash || !nextThreadId) {
      return;
    }
    useChatStore.getState().setActiveThreadId(nextThreadId);
    const loaded = await window.desktop.listChatMessages(
      documentHash,
      nextThreadId
    );
    useChatStore.getState().setMessages(loaded);
  };

  const handleNewChat = async (): Promise<void> => {
    if (!documentHash) {
      return;
    }
    const created = await window.desktop.createChatThread(
      documentHash,
      `Chat ${threads.length + 1}`
    );
    const currentThreads = useChatStore.getState().threads;
    useChatStore.getState().setThreads([created, ...currentThreads]);
    useChatStore.getState().setActiveThreadId(created.id);
    useChatStore.getState().setMessages([]);
    useChatStore.getState().clearError();
  };

  const handleSendMessage = useCallback(async (message: AppendMessage) => {
    const prompt = extractAppendMessageText(message);
    if (!prompt) {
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
        prompt.slice(0, 60)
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

    const optimisticUserMessage: ChatMessageRecord = {
      content: prompt,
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
    useChatStore.getState().appendLocalUserMessage(optimisticUserMessage);

    try {
      const { requestId } = await window.desktop.sendChatMessage({
        canvasSnapshotPngBase64,
        canvasSummary,
        documentHash: docHash,
        includeCanvasContext,
        prompt,
        readingContext,
        threadId,
      });
      useChatStore.getState().setActiveRequestId(requestId);
    } catch (error) {
      useChatStore.getState().handleStreamEvent({
        error:
          error instanceof Error
            ? error.message
            : "Failed to send message to AI companion.",
        requestId: "",
        type: "error",
      });
    }
  }, []);

  const handleCancelRun = useCallback(async () => {
    const requestId = useChatStore.getState().activeRequestId;
    if (!requestId) {
      return;
    }
    await window.desktop.cancelChatStream(requestId);
    useChatStore.getState().setActiveRequestId(null);
  }, []);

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

  const activeModelLabel = useMemo(
    () => `${chatModel.provider} · ${chatModel.modelId}`,
    [chatModel.modelId, chatModel.provider]
  );

  return (
    <aside
      aria-label="AI Reading Companion"
      className={cn(
        "flex h-full w-full flex-col overflow-hidden border-l border-zinc-800/90 bg-zinc-950 text-zinc-100",
        className
      )}
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-zinc-800/90 bg-zinc-900/90 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <select
            aria-label="Select chat thread"
            className="max-w-[140px] truncate rounded border border-zinc-700/80 bg-zinc-950 px-2 py-0.5 text-xs font-medium text-zinc-100 outline-none hover:border-zinc-600 focus:border-sky-500 disabled:opacity-50"
            disabled={!document || threads.length === 0}
            onChange={(event) => {
              void handleSelectThread(event.target.value);
            }}
            value={activeThreadId ?? ""}
          >
            {threads.length === 0 ? (
              <option value="">New Chat</option>
            ) : (
              threads.map((thread) => (
                <option key={thread.id} value={thread.id}>
                  {thread.title}
                </option>
              ))
            )}
          </select>

          <button
            aria-label="Start new chat thread"
            className="inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-800/70 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:opacity-40"
            disabled={!document}
            onClick={() => {
              void handleNewChat();
            }}
            title="New Chat"
            type="button"
          >
            <MessageSquarePlus className="h-3 w-3" />
            <span className="hidden sm:inline">New</span>
          </button>
        </div>

        <RagStatusPill documentHash={documentHash} ragStatus={ragStatus} />
      </header>

      <AssistantRuntimeProvider runtime={runtime}>
        <ComposerDraftSync runtime={runtime} />

        <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
          <ThreadPrimitive.Viewport className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            <ThreadPrimitive.Empty>
              <div className="flex h-full flex-col items-center justify-center gap-4 px-3 py-8 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/10">
                  <Sparkles className="h-5 w-5 text-sky-400" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-100">
                    AI Reading Companion
                  </h2>
                  <p className="max-w-[260px] text-xs text-zinc-400">
                    {document
                      ? `Ask about "${document.metadata.title}", inspect figures, or build diagrams on the Concept Canvas.`
                      : "Open a PDF to chat with full page, TTS, and concept canvas awareness."}
                  </p>
                </div>

                {document ? (
                  <div className="flex w-full max-w-[300px] flex-col gap-1.5">
                    {STARTER_PROMPTS.map((starter) => (
                      <button
                        className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 text-left text-[11px] text-zinc-300 transition-colors hover:border-sky-500/40 hover:bg-sky-500/10 hover:text-sky-100"
                        key={starter}
                        onClick={() => {
                          useChatStore
                            .getState()
                            .setPendingPromptDraft(starter);
                        }}
                        type="button"
                      >
                        {starter}
                      </button>
                    ))}
                  </div>
                ) : null}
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

            <div ref={viewportEndRef} />
          </ThreadPrimitive.Viewport>

          {lastError ? (
            <div
              className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-200"
              role="alert"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span className="min-w-0 flex-1 break-words">{lastError}</span>
              <button
                aria-label="Dismiss error"
                className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20"
                onClick={() => useChatStore.getState().clearError()}
                type="button"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : null}

          {document ? (
            <ContextStrip
              currentPage={currentPage}
              visiblePages={visiblePages}
            />
          ) : null}

          <div className="shrink-0 border-t border-zinc-800/80 bg-zinc-900/85 p-2.5">
            <ComposerPrimitive.Root className="flex items-end gap-2 rounded-xl border border-zinc-700/80 bg-zinc-950 px-2.5 py-2 focus-within:border-sky-500/60">
              <ComposerPrimitive.Input
                aria-label="Ask AI reading companion"
                className="max-h-36 min-h-[22px] flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
                maxRows={6}
                placeholder={
                  document
                    ? "Ask about this page, equations, or request a diagram…"
                    : "Open a PDF to start chatting…"
                }
                submitMode="enter"
              />

              {isStreaming ? (
                <ComposerPrimitive.Cancel
                  aria-label="Stop generating response"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-500/20 text-rose-200 transition-colors hover:bg-rose-500/35"
                  title="Stop generating"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </ComposerPrimitive.Cancel>
              ) : (
                <ComposerPrimitive.Send
                  aria-label="Send message"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-500 text-zinc-950 transition-colors hover:bg-sky-400 disabled:bg-zinc-800 disabled:text-zinc-500"
                  title="Send message (Enter)"
                >
                  <SendHorizontal className="h-3.5 w-3.5" />
                </ComposerPrimitive.Send>
              )}
            </ComposerPrimitive.Root>

            <div className="mt-1 flex items-center justify-between px-1 text-[10px] text-zinc-500">
              <span className="truncate">{activeModelLabel}</span>
              <span>Enter to send · Shift+Enter newline</span>
            </div>
          </div>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </aside>
  );
};
