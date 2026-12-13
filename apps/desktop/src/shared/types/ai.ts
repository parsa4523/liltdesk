import type { BlockType, NormalizedRect } from "./document";

export type LlmProviderType =
  | "anthropic"
  | "openai"
  | "google"
  | "openrouter"
  | "ollama"
  | "lmstudio"
  | "openai-compatible";

export type EmbeddingProviderType =
  | "local-onnx"
  | "ollama"
  | "openai"
  | "google";

export interface ModelProfileConfig {
  provider: LlmProviderType;
  modelId: string;
  baseUrl?: string;
  supportsVision: boolean;
  temperature?: number;
}

export interface EmbeddingProfileConfig {
  provider: EmbeddingProviderType;
  modelId: string;
  baseUrl?: string;
  dimensions: number;
}

export interface ReadingContextSnapshot {
  documentHash: string;
  documentTitle: string;
  documentAuthor?: string;
  totalPages: number;
  visiblePages: number[];
  tts: {
    isPlaying: boolean;
    activeSentenceId?: string;
    activeSentenceText?: string;
    activePageNumber?: number;
    surroundingSentences?: {
      id: string;
      pageNumber: number;
      text: string;
    }[];
  };
  selection?: {
    selectedText: string;
    pageNumber: number;
    rects: NormalizedRect[];
  };
  canvas?: {
    boardId: string;
    boardName: string;
    isOpen: boolean;
    selectedElementIds: string[];
    selectedLabels: string[];
    totalElements: number;
  };
}

export type SearchMode = "hybrid" | "lexical" | "semantic";

export interface SearchResultChunk {
  chunkId: string;
  sectionId: string;
  sectionPath: string;
  pageStart: number;
  pageEnd: number;
  sentenceIds: string[];
  blockTypes: BlockType[];
  text: string;
  score: number;
  rerankScore?: number;
}

export interface RagIndexStatus {
  documentHash: string;
  state: "idle" | "indexing" | "ready" | "disabled" | "error";
  embeddingModelId?: string;
  indexedChunks: number;
  totalChunks: number;
  error?: string;
}

export interface CitationRef {
  pageNumber: number;
  sentenceId?: string;
  sectionLabel?: string;
}

export interface ChatToolCallState {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result?: unknown;
  status: "running" | "complete" | "error";
  error?: string;
}

export type ChatMessagePart =
  | { type: "reasoning"; text: string }
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string };

export interface ChatMessageRecord {
  id: string;
  threadId: string;
  documentHash: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning?: string;
  parts?: ChatMessagePart[];
  toolCalls: ChatToolCallState[];
  contextSummary?: {
    visiblePages: number[];
    activeSentenceId?: string;
    hasSelection: boolean;
    includedCanvas: boolean;
  };
  createdAt: number;
}

export interface ChatThreadRecord {
  id: string;
  documentHash: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount?: number;
  lastMessagePreview?: string;
  documentTitle?: string;
  filePath?: string;
}

export type AiStreamEvent =
  | {
      type: "start";
      requestId: string;
      threadId: string;
      messageId: string;
    }
  | {
      type: "reasoning-delta";
      requestId: string;
      threadId?: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "text-delta";
      requestId: string;
      threadId?: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "tool-call";
      requestId: string;
      threadId?: string;
      messageId: string;
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool-result";
      requestId: string;
      threadId?: string;
      messageId: string;
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError?: boolean;
    }
  | {
      type: "thread-updated";
      requestId: string;
      thread: ChatThreadRecord;
    }
  | {
      type: "finish";
      requestId: string;
      threadId?: string;
      messageId: string;
      fullText: string;
      reasoning?: string;
      parts?: ChatMessagePart[];
    }
  | {
      type: "error";
      requestId: string;
      threadId?: string;
      messageId?: string;
      error: string;
    };

export interface DiscoveredLocalModel {
  provider: "ollama" | "lmstudio";
  modelId: string;
  baseUrl: string;
  isEmbedding: boolean;
}

export type CloudLlmProviderType =
  | "anthropic"
  | "openai"
  | "google"
  | "openrouter";

export interface RemoteProviderModel {
  provider: CloudLlmProviderType;
  modelId: string;
  name: string;
  contextLength?: number;
  supportsVision?: boolean;
  isEmbedding?: boolean;
  dimensions?: number;
  capabilities?: ("vision" | "tools" | "reasoning")[];
}
