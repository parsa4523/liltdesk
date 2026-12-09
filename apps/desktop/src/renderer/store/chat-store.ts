import { create } from "zustand";

import type {
  AiStreamEvent,
  ChatMessageRecord,
  ChatThreadRecord,
  ChatToolCallState,
} from "../../shared/types/ai";

export interface ChatStoreState {
  threads: ChatThreadRecord[];
  activeThreadId: string | null;
  messages: ChatMessageRecord[];
  activeRequestId: string | null;
  streamingMessageId: string | null;
  isStreaming: boolean;
  includeCanvasContext: boolean;
  pendingPromptDraft: string;
  lastError: string | null;

  setThreads: (threads: ChatThreadRecord[]) => void;
  setActiveThreadId: (threadId: string | null) => void;
  setMessages: (messages: ChatMessageRecord[]) => void;
  appendLocalUserMessage: (message: ChatMessageRecord) => void;
  setActiveRequestId: (requestId: string | null) => void;
  setIncludeCanvasContext: (include: boolean) => void;
  setPendingPromptDraft: (draft: string) => void;
  clearError: () => void;
  handleStreamEvent: (event: AiStreamEvent) => void;
  resetForDocument: () => void;
}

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

export const useChatStore = create<ChatStoreState>((set, get) => ({
  activeRequestId: null,
  activeThreadId: null,
  appendLocalUserMessage: (message) =>
    set((state) => ({
      lastError: null,
      messages: [...state.messages, message],
    })),
  clearError: () => set({ lastError: null }),
  handleStreamEvent: (event) => {
    const state = get();
    const docHash = state.messages[0]?.documentHash ?? "";

    switch (event.type) {
      case "start": {
        set({
          activeRequestId: event.requestId,
          isStreaming: true,
          lastError: null,
          messages: upsertAssistantMessage(
            state.messages,
            event.messageId,
            event.threadId,
            docHash,
            (msg) => msg
          ),
          streamingMessageId: event.messageId,
        });
        break;
      }

      case "text-delta": {
        set({
          messages: upsertAssistantMessage(
            state.messages,
            event.messageId,
            state.activeThreadId ?? "",
            docHash,
            (msg) => ({
              ...msg,
              content: `${msg.content}${event.delta}`,
            })
          ),
        });
        break;
      }

      case "tool-call": {
        const nextToolCall: ChatToolCallState = {
          args: event.args,
          status: "running",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
        };
        set({
          messages: upsertAssistantMessage(
            state.messages,
            event.messageId,
            state.activeThreadId ?? "",
            docHash,
            (msg) => ({
              ...msg,
              toolCalls: [
                ...msg.toolCalls.filter(
                  (tc) => tc.toolCallId !== event.toolCallId
                ),
                nextToolCall,
              ],
            })
          ),
        });
        break;
      }

      case "tool-result": {
        set({
          messages: upsertAssistantMessage(
            state.messages,
            event.messageId,
            state.activeThreadId ?? "",
            docHash,
            (msg) => ({
              ...msg,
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
        break;
      }

      case "finish": {
        set({
          activeRequestId: null,
          isStreaming: false,
          messages: upsertAssistantMessage(
            state.messages,
            event.messageId,
            state.activeThreadId ?? "",
            docHash,
            (msg) => ({
              ...msg,
              content: event.fullText || msg.content,
            })
          ),
          streamingMessageId: null,
        });
        break;
      }

      case "error": {
        set({
          activeRequestId: null,
          isStreaming: false,
          lastError: event.error,
          streamingMessageId: null,
        });
        break;
      }

      default: {
        break;
      }
    }
  },
  includeCanvasContext: false,
  isStreaming: false,
  lastError: null,
  messages: [],
  pendingPromptDraft: "",
  resetForDocument: () =>
    set({
      activeRequestId: null,
      activeThreadId: null,
      isStreaming: false,
      lastError: null,
      messages: [],
      streamingMessageId: null,
      threads: [],
    }),
  setActiveRequestId: (activeRequestId) =>
    set({
      activeRequestId,
      isStreaming: activeRequestId !== null,
    }),
  setActiveThreadId: (activeThreadId) => set({ activeThreadId }),
  setIncludeCanvasContext: (includeCanvasContext) =>
    set({ includeCanvasContext }),
  setMessages: (messages) => set({ messages }),
  setPendingPromptDraft: (pendingPromptDraft) => set({ pendingPromptDraft }),
  setThreads: (threads) => set({ threads }),
  streamingMessageId: null,
  threads: [],
}));
