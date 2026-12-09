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

export interface ChatMessageRecord {
  id: string;
  threadId: string;
  documentHash: string;
  role: "user" | "assistant" | "system";
  content: string;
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
}

export type AiStreamEvent =
  | {
      type: "start";
      requestId: string;
      threadId: string;
      messageId: string;
    }
  | {
      type: "text-delta";
      requestId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "tool-call";
      requestId: string;
      messageId: string;
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool-result";
      requestId: string;
      messageId: string;
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError?: boolean;
    }
  | {
      type: "finish";
      requestId: string;
      messageId: string;
      fullText: string;
    }
  | {
      type: "error";
      requestId: string;
      messageId?: string;
      error: string;
    };

export interface DiscoveredLocalModel {
  provider: "ollama" | "lmstudio";
  modelId: string;
  baseUrl: string;
  isEmbedding: boolean;
}
