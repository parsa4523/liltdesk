import { create } from "zustand";

import {
  appendReasoningPart,
  appendTextPart,
  appendToolCallPart,
  compactMessageParts,
} from "../../shared/chat-parts";
import type {
  AiStreamEvent,
  ChatMessageRecord,
  ChatThreadRecord,
  ChatToolCallState,
} from "../../shared/types/ai";

const WHITESPACE_COLLAPSE_RE = /\s+/gu;

export interface ChatStoreState {
  threads: ChatThreadRecord[];
  recentThreads: ChatThreadRecord[];
  activeThreadId: string | null;
  messages: ChatMessageRecord[];
  activeRequestId: string | null;
  streamingMessageId: string | null;
  isStreaming: boolean;
  includeCanvasContext: boolean;
  pendingPromptDraft: string;
  lastError: string | null;
  lastFailedPrompt: string | null;

  setThreads: (threads: ChatThreadRecord[]) => void;
  setRecentThreads: (threads: ChatThreadRecord[]) => void;
  upsertThread: (thread: ChatThreadRecord) => void;
  removeThread: (threadId: string) => void;
  setActiveThreadId: (threadId: string | null) => void;
  setMessages: (messages: ChatMessageRecord[]) => void;
  appendLocalUserMessage: (message: ChatMessageRecord) => void;
  beginStreamRequest: (
    requestId: string,
    userMessage: ChatMessageRecord
  ) => void;
  cancelLocalStream: () => void;
  setActiveRequestId: (requestId: string | null) => void;
  setIncludeCanvasContext: (include: boolean) => void;
  setPendingPromptDraft: (draft: string) => void;
  clearError: () => void;
  handleStreamEvent: (event: AiStreamEvent) => void;
  resetForDocument: () => void;
}

const isAssistantMessageEmpty = (msg: ChatMessageRecord): boolean =>
  msg.role === "assistant" &&
  msg.content.trim().length === 0 &&
  (msg.reasoning?.trim().length ?? 0) === 0 &&
  msg.toolCalls.length === 0;

const finalizeRunningToolCalls = (
  toolCalls: ChatToolCallState[],
  reason: string
): ChatToolCallState[] =>
  toolCalls.map((tc) =>
    tc.status === "running"
      ? { ...tc, error: reason, status: "error" as const }
      : tc
  );

const formatPreview = (text: string): string => {
  const compact = text.replaceAll(WHITESPACE_COLLAPSE_RE, " ").trim();
  return compact.length > 96 ? `${compact.slice(0, 95).trimEnd()}…` : compact;
};

const upsertAssistantMessage = (
  messages: ChatMessageRecord[],
  messageId: string,
  threadId: string,
  documentHash: string,
  updater: (msg: ChatMessageRecord) => ChatMessageRecord
): ChatMessageRecord[] => {
  const idx = messages.findIndex((m) => m.id === messageId);
  if (idx === -1) {
    const created: ChatMessageRecord = {
      content: "",
      createdAt: Date.now(),
      documentHash,
      id: messageId,
      parts: [],
      role: "assistant",
      threadId,
      toolCalls: [],
    };
    return [...messages, updater(created)];
  }
  const next = [...messages];
  const existing = next[idx];
  if (existing) {
    next[idx] = updater(existing);
  }
  return next;
};

const mergeThreadIntoList = (
  list: ChatThreadRecord[],
  updated: ChatThreadRecord
): ChatThreadRecord[] => {
  const idx = list.findIndex((item) => item.id === updated.id);
  if (idx === -1) {
    return [updated, ...list];
  }
  const next = [...list];
  next[idx] = { ...next[idx], ...updated };
  next.sort((a, b) => b.updatedAt - a.updatedAt);
  return next;
};

const bumpThreadSummary = (
  threads: ChatThreadRecord[],
  threadId: string | null,
  messageCount: number,
  previewText: string
): ChatThreadRecord[] => {
  if (!threadId) {
    return threads;
  }
  const preview = previewText.trim() ? formatPreview(previewText) : undefined;
  const now = Date.now();
  return threads
    .map((thread) =>
      thread.id === threadId
        ? {
            ...thread,
            lastMessagePreview: preview ?? thread.lastMessagePreview,
            messageCount,
            updatedAt: now,
          }
        : thread
    )
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
};

const cleanupStreamMessages = (
  messages: ChatMessageRecord[],
  targetMessageId: string | null,
  toolCancelReason: string
): ChatMessageRecord[] =>
  messages
    .map((msg) => {
      if (targetMessageId && msg.id !== targetMessageId) {
        return msg;
      }
      if (msg.role !== "assistant") {
        return msg;
      }
      const hasRunningTools = msg.toolCalls.some(
        (tc) => tc.status === "running"
      );
      if (!hasRunningTools) {
        return msg;
      }
      return {
        ...msg,
        toolCalls: finalizeRunningToolCalls(msg.toolCalls, toolCancelReason),
      };
    })
    .filter((msg) => {
      if (targetMessageId && msg.id === targetMessageId) {
        return !isAssistantMessageEmpty(msg);
      }
      return true;
    });

const applyToolCallEvent = (
  state: ChatStoreState,
  event: Extract<AiStreamEvent, { type: "tool-call" }>,
  threadId: string,
  docHash: string
): Partial<ChatStoreState> => {
  const nextToolCall: ChatToolCallState = {
    args: event.args,
    status: "running",
    toolCallId: event.toolCallId,
    toolName: event.toolName,
  };
  return {
    messages: upsertAssistantMessage(
      state.messages,
      event.messageId,
      threadId,
      docHash,
      (msg) => ({
        ...msg,
        parts: appendToolCallPart(msg.parts ?? [], event.toolCallId),
        toolCalls: [
          ...msg.toolCalls.filter((tc) => tc.toolCallId !== event.toolCallId),
          nextToolCall,
        ],
      })
    ),
  };
};

const applyToolResultEvent = (
  state: ChatStoreState,
  event: Extract<AiStreamEvent, { type: "tool-result" }>,
  threadId: string,
  docHash: string
): Partial<ChatStoreState> => ({
  messages: upsertAssistantMessage(
    state.messages,
    event.messageId,
    threadId,
    docHash,
    (msg) => ({
      ...msg,
      parts: appendToolCallPart(msg.parts ?? [], event.toolCallId),
      toolCalls: msg.toolCalls.map((tc) =>
        tc.toolCallId === event.toolCallId
          ? {
              ...tc,
              error: event.isError
                ? String(event.result ?? "Tool error")
                : undefined,
              result: event.result,
              status: event.isError ? "error" : "complete",
            }
          : tc
      ),
    })
  ),
});

const applyFinishEvent = (
  state: ChatStoreState,
  event: Extract<AiStreamEvent, { type: "finish" }>,
  threadId: string,
  docHash: string
): Partial<ChatStoreState> => {
  const updatedMessages = upsertAssistantMessage(
    state.messages,
    event.messageId,
    threadId,
    docHash,
    (msg) => {
      const nextParts =
        event.parts ?? (msg.parts ? compactMessageParts(msg.parts) : undefined);
      return {
        ...msg,
        content: event.fullText || msg.content,
        parts: nextParts && nextParts.length > 0 ? nextParts : undefined,
        reasoning: event.reasoning ?? msg.reasoning,
        toolCalls: finalizeRunningToolCalls(
          msg.toolCalls,
          "Interrupted before completion"
        ),
      };
    }
  ).filter((msg) =>
    msg.id === event.messageId ? !isAssistantMessageEmpty(msg) : true
  );

  const lastPreview =
    event.fullText ||
    updatedMessages.at(-1)?.content ||
    updatedMessages.at(-1)?.reasoning ||
    "";

  return {
    activeRequestId: null,
    isStreaming: false,
    messages: updatedMessages,
    streamingMessageId: null,
    threads: bumpThreadSummary(
      state.threads,
      state.activeThreadId,
      updatedMessages.length,
      lastPreview
    ),
  };
};

const applyErrorEvent = (
  state: ChatStoreState,
  event: Extract<AiStreamEvent, { type: "error" }>
): Partial<ChatStoreState> => {
  const targetMessageId = event.messageId ?? state.streamingMessageId;
  const cleanedMessages = cleanupStreamMessages(
    state.messages,
    targetMessageId,
    "Failed"
  );
  const lastMsg = cleanedMessages.at(-1);
  const failedPrompt =
    lastMsg?.role === "user" ? lastMsg.content : state.lastFailedPrompt;

  return {
    activeRequestId: null,
    isStreaming: false,
    lastError: event.error,
    lastFailedPrompt: failedPrompt,
    messages: cleanedMessages,
    streamingMessageId: null,
  };
};

const reduceActiveThreadEvent = (
  state: ChatStoreState,
  event: Exclude<AiStreamEvent, { type: "thread-updated" }>
): Partial<ChatStoreState> | null => {
  const docHash = state.messages[0]?.documentHash ?? "";
  const resolvedThreadId = event.threadId ?? state.activeThreadId ?? "";

  switch (event.type) {
    case "start": {
      return {
        activeRequestId: event.requestId,
        isStreaming: true,
        lastError: null,
        lastFailedPrompt: null,
        messages: upsertAssistantMessage(
          state.messages,
          event.messageId,
          event.threadId,
          docHash,
          (msg) => msg
        ),
        streamingMessageId: event.messageId,
      };
    }
    case "reasoning-delta": {
      return {
        messages: upsertAssistantMessage(
          state.messages,
          event.messageId,
          resolvedThreadId,
          docHash,
          (msg) => ({
            ...msg,
            parts: appendReasoningPart(msg.parts ?? [], event.delta),
            reasoning: `${msg.reasoning ?? ""}${event.delta}`,
          })
        ),
      };
    }
    case "text-delta": {
      return {
        messages: upsertAssistantMessage(
          state.messages,
          event.messageId,
          resolvedThreadId,
          docHash,
          (msg) => ({
            ...msg,
            content: `${msg.content}${event.delta}`,
            parts: appendTextPart(msg.parts ?? [], event.delta),
          })
        ),
      };
    }
    case "tool-call": {
      return applyToolCallEvent(state, event, resolvedThreadId, docHash);
    }
    case "tool-result": {
      return applyToolResultEvent(state, event, resolvedThreadId, docHash);
    }
    case "finish": {
      return applyFinishEvent(state, event, resolvedThreadId, docHash);
    }
    case "error": {
      return applyErrorEvent(state, event);
    }
    default: {
      return null;
    }
  }
};

const reduceStreamEvent = (
  state: ChatStoreState,
  event: AiStreamEvent
): Partial<ChatStoreState> | null => {
  if (event.type === "thread-updated") {
    return {
      recentThreads: state.recentThreads.some((t) => t.id === event.thread.id)
        ? mergeThreadIntoList(state.recentThreads, event.thread)
        : state.recentThreads,
      threads: mergeThreadIntoList(state.threads, event.thread),
    };
  }

  if (
    state.activeRequestId !== null &&
    event.requestId &&
    event.requestId !== state.activeRequestId
  ) {
    return null;
  }

  if (
    event.threadId &&
    state.activeThreadId &&
    event.threadId !== state.activeThreadId
  ) {
    const isTerminal = event.type === "finish" || event.type === "error";
    if (isTerminal && event.requestId === state.activeRequestId) {
      return {
        activeRequestId: null,
        isStreaming: false,
        streamingMessageId: null,
      };
    }
    return null;
  }

  return reduceActiveThreadEvent(state, event);
};

export const useChatStore = create<ChatStoreState>((set, get) => ({
  activeRequestId: null,
  activeThreadId: null,
  appendLocalUserMessage: (message) =>
    set((state) => ({
      lastError: null,
      lastFailedPrompt: null,
      messages: [...state.messages, message],
    })),
  beginStreamRequest: (requestId, userMessage) =>
    set((state) => ({
      activeRequestId: requestId,
      isStreaming: true,
      lastError: null,
      lastFailedPrompt: null,
      messages: [...state.messages, userMessage],
      streamingMessageId: null,
    })),
  cancelLocalStream: () =>
    set((state) => ({
      activeRequestId: null,
      isStreaming: false,
      messages: cleanupStreamMessages(
        state.messages,
        state.streamingMessageId,
        "Cancelled"
      ),
      streamingMessageId: null,
    })),
  clearError: () => set({ lastError: null, lastFailedPrompt: null }),
  handleStreamEvent: (event) => {
    const patch = reduceStreamEvent(get(), event);
    if (patch) {
      set(patch);
    }
  },
  includeCanvasContext: false,
  isStreaming: false,
  lastError: null,
  lastFailedPrompt: null,
  messages: [],
  pendingPromptDraft: "",
  recentThreads: [],
  removeThread: (threadId) =>
    set((state) => ({
      recentThreads: state.recentThreads.filter((t) => t.id !== threadId),
      threads: state.threads.filter((t) => t.id !== threadId),
    })),
  resetForDocument: () =>
    set({
      activeRequestId: null,
      activeThreadId: null,
      isStreaming: false,
      lastError: null,
      lastFailedPrompt: null,
      messages: [],
      streamingMessageId: null,
      threads: [],
    }),
  setActiveRequestId: (activeRequestId) =>
    set({
      activeRequestId,
      isStreaming: activeRequestId !== null,
    }),
  setActiveThreadId: (activeThreadId) =>
    set({
      activeThreadId,
      lastError: null,
      lastFailedPrompt: null,
    }),
  setIncludeCanvasContext: (includeCanvasContext) =>
    set({ includeCanvasContext }),
  setMessages: (messages) => set({ messages }),
  setPendingPromptDraft: (pendingPromptDraft) => set({ pendingPromptDraft }),
  setRecentThreads: (recentThreads) => set({ recentThreads }),
  setThreads: (threads) => set({ threads }),
  streamingMessageId: null,
  threads: [],
  upsertThread: (thread) =>
    set((state) => ({
      threads: mergeThreadIntoList(state.threads, thread),
    })),
}));
