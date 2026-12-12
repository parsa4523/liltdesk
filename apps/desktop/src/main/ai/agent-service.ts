import { randomUUID } from "node:crypto";

import { Agent } from "@mastra/core/agent";

import {
  appendReasoningPart,
  appendTextPart,
  appendToolCallPart,
  compactMessageParts,
} from "../../shared/chat-parts";
import type {
  AiStreamEvent,
  ChatMessagePart,
  ChatMessageRecord,
  ChatThreadRecord,
  ChatToolCallState,
  LlmProviderType,
  ModelProfileConfig,
  ReadingContextSnapshot,
} from "../../shared/types/ai";
import type { CanvasSceneSummary } from "../../shared/types/canvas";
import type { AppLanguageModel } from "./model-factory";
import { createLanguageModel } from "./model-factory";
import type { AgentToolContext } from "./tools";
import { createAgentTools } from "./tools";

const MAX_HISTORY_MESSAGES = 20;
const MAX_AGENT_STEPS = 10;
const LOCAL_PROBE_TIMEOUT_MS = 2500;
const BASE64_DATA_URL_PREFIX = /^data:image\/[a-zA-Z0-9.+-]+;base64,/u;
const TRAILING_SLASH_RE = /\/+$/u;
const TRAILING_V1_RE = /\/v1\/?$/iu;

const PROVIDER_DISPLAY_NAMES: Record<LlmProviderType, string> = {
  anthropic: "Anthropic",
  google: "Google Gemini",
  lmstudio: "LM Studio",
  ollama: "Ollama",
  openai: "OpenAI",
  "openai-compatible": "OpenAI-Compatible Server",
  openrouter: "OpenRouter",
};

const PROVIDERS_REQUIRING_API_KEY = new Set<LlmProviderType>([
  "anthropic",
  "google",
  "openai",
  "openrouter",
]);

const DEFAULT_LOCAL_BASE_URLS: Partial<Record<LlmProviderType, string>> = {
  lmstudio: "http://127.0.0.1:1234/v1",
  ollama: "http://127.0.0.1:11434/v1",
  "openai-compatible": "http://127.0.0.1:8080/v1",
};

export interface SendAgentMessageParams {
  requestId?: string;
  documentHash: string;
  threadId: string;
  prompt: string;
  readingContext: ReadingContextSnapshot;
  includeCanvasContext?: boolean;
  canvasSnapshotPngBase64?: string;
  canvasSummary?: CanvasSceneSummary;
}

export interface AgentServiceDependencies {
  createToolContext: (params: {
    documentHash: string;
    readingContext: ReadingContextSnapshot;
    abortSignal: AbortSignal;
  }) => AgentToolContext;
  getChatModelConfig: () => Promise<{
    chatModel: ModelProfileConfig;
    apiKey?: string;
  }>;
  loadThreadMessages: (
    documentHash: string,
    threadId: string
  ) => Promise<ChatMessageRecord[]>;
  saveMessage: (message: ChatMessageRecord) => Promise<void>;
  autoTitleThread?: (
    documentHash: string,
    threadId: string,
    prompt: string
  ) => Promise<ChatThreadRecord | null>;
  probeLocalModel?: (
    profile: ModelProfileConfig,
    signal: AbortSignal
  ) => Promise<string | null>;
  createModel?: (
    profile: ModelProfileConfig,
    apiKey?: string
  ) => AppLanguageModel;
}

export interface ActiveAgentStreamHandle {
  requestId: string;
  messageId: string;
  done: Promise<ChatMessageRecord | null>;
}

interface ThinkTagState {
  inThink: boolean;
  buffer: string;
}

interface StreamAccumulator {
  fullText: string;
  reasoningText: string;
  parts: ChatMessagePart[];
  sawNativeReasoning: boolean;
  thinkState: ThinkTagState;
  toolCallMap: Map<string, ChatToolCallState>;
  toolCallOrder: string[];
  streamError: string | null;
  emittedError: boolean;
}

const OPEN_THINK_TAG = "<think>";
const CLOSE_THINK_TAG = "</think>";

const findPartialSuffixLength = (text: string, tag: string): number => {
  const maxLen = Math.min(text.length, tag.length - 1);
  for (let len = maxLen; len >= 1; len -= 1) {
    if (text.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
};

/**
 * Splits streamed `text-delta` chunks into normal text and `<think>...</think>`
 * reasoning segments for local/custom models that inline reasoning tags.
 */
export const consumeThinkTaggedDelta = (
  state: ThinkTagState,
  delta: string
): { reasoning: string; text: string } => {
  state.buffer += delta;
  let reasoning = "";
  let text = "";

  while (state.buffer.length > 0) {
    if (state.inThink) {
      const closeIdx = state.buffer.indexOf(CLOSE_THINK_TAG);
      if (closeIdx !== -1) {
        reasoning += state.buffer.slice(0, closeIdx);
        state.buffer = state.buffer.slice(closeIdx + CLOSE_THINK_TAG.length);
        state.inThink = false;
        continue;
      }
      const keepLen = findPartialSuffixLength(state.buffer, CLOSE_THINK_TAG);
      const emitEnd = state.buffer.length - keepLen;
      if (emitEnd > 0) {
        reasoning += state.buffer.slice(0, emitEnd);
        state.buffer = state.buffer.slice(emitEnd);
      }
      break;
    }

    const openIdx = state.buffer.indexOf(OPEN_THINK_TAG);
    if (openIdx !== -1) {
      text += state.buffer.slice(0, openIdx);
      state.buffer = state.buffer.slice(openIdx + OPEN_THINK_TAG.length);
      state.inThink = true;
      continue;
    }
    const keepLen = findPartialSuffixLength(state.buffer, OPEN_THINK_TAG);
    const emitEnd = state.buffer.length - keepLen;
    if (emitEnd > 0) {
      text += state.buffer.slice(0, emitEnd);
      state.buffer = state.buffer.slice(emitEnd);
    }
    break;
  }

  return { reasoning, text };
};

const flushThinkTagBuffer = (
  state: ThinkTagState
): { reasoning: string; text: string } => {
  if (!state.buffer) {
    return { reasoning: "", text: "" };
  }
  const remaining = state.buffer;
  state.buffer = "";
  return state.inThink
    ? { reasoning: remaining, text: "" }
    : { reasoning: "", text: remaining };
};

const sanitizeToolArgs = (rawArgs: unknown): Record<string, unknown> => {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return {};
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(
    rawArgs as Record<string, unknown>
  )) {
    if (key === "__mastraMetadata") {
      continue;
    }
    result[key] = value;
  }
  return result;
};

const stripDataUrlPrefix = (base64: string): string =>
  base64.replace(BASE64_DATA_URL_PREFIX, "");

export const extractStreamErrorMessage = (rawError: unknown): string => {
  if (typeof rawError === "string" && rawError.trim().length > 0) {
    return rawError.trim();
  }
  if (rawError instanceof Error && rawError.message.trim().length > 0) {
    return rawError.message.trim();
  }
  if (rawError && typeof rawError === "object") {
    const obj = rawError as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim().length > 0) {
      return obj.message.trim();
    }
    if (obj.error !== undefined) {
      return extractStreamErrorMessage(obj.error);
    }
    if (obj.cause !== undefined) {
      return extractStreamErrorMessage(obj.cause);
    }
    if (obj.data && typeof obj.data === "object") {
      const dataObj = obj.data as Record<string, unknown>;
      if (dataObj.error !== undefined) {
        return extractStreamErrorMessage(dataObj.error);
      }
    }
  }
  return "The AI model failed to respond. Check your model configuration and try again.";
};

export const validateChatModelConfig = (
  chatModel: ModelProfileConfig,
  apiKey?: string
): string | null => {
  if (!chatModel.modelId.trim()) {
    return "No chat model is selected. Pick a model below or configure one in Settings.";
  }

  if (PROVIDERS_REQUIRING_API_KEY.has(chatModel.provider) && !apiKey?.trim()) {
    const providerLabel = PROVIDER_DISPLAY_NAMES[chatModel.provider];
    return `Missing API key for ${providerLabel} (${chatModel.modelId}). Add your API key in Settings → API Keys, or switch to a local model such as LM Studio or Ollama.`;
  }

  return null;
};

const defaultProbeLocalModel = async (
  profile: ModelProfileConfig,
  signal: AbortSignal
): Promise<string | null> => {
  if (profile.provider !== "lmstudio" && profile.provider !== "ollama") {
    return null;
  }

  const rawBaseUrl = (
    profile.baseUrl?.trim() ||
    DEFAULT_LOCAL_BASE_URLS[profile.provider] ||
    ""
  ).replace(TRAILING_SLASH_RE, "");
  if (!rawBaseUrl) {
    return null;
  }

  const probeUrl =
    profile.provider === "ollama"
      ? `${rawBaseUrl.replace(TRAILING_V1_RE, "")}/api/tags`
      : `${rawBaseUrl}/models`;

  const timeoutController = new AbortController();
  const onParentAbort = () => timeoutController.abort();
  signal.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timeoutController.abort();
  }, LOCAL_PROBE_TIMEOUT_MS);

  try {
    const response = await fetch(probeUrl, {
      method: "GET",
      signal: timeoutController.signal,
    });
    if (!response.ok) {
      const providerLabel = PROVIDER_DISPLAY_NAMES[profile.provider];
      return `${providerLabel} at ${rawBaseUrl} returned HTTP ${response.status}. Verify the server is running and try again.`;
    }
    if (profile.provider === "lmstudio") {
      const body = (await response.json()) as { data?: unknown[] };
      if (Array.isArray(body.data) && body.data.length === 0) {
        return `LM Studio is running at ${rawBaseUrl}, but no model is loaded. Load a model in LM Studio and try again.`;
      }
    }
    return null;
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    const providerLabel = PROVIDER_DISPLAY_NAMES[profile.provider];
    return `Cannot connect to ${providerLabel} at ${rawBaseUrl}. Make sure ${providerLabel} is running, or switch to another model.`;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onParentAbort);
  }
};

export const buildAgentSystemInstructions = (
  readingContext: ReadingContextSnapshot
): string => {
  const authorLine = readingContext.documentAuthor
    ? ` by ${readingContext.documentAuthor}`
    : "";

  return [
    `You are an extraordinary technical and academic PDF reading companion assisting the user with "${readingContext.documentTitle}"${authorLine} (${readingContext.totalPages} pages).`,
    "",
    "Core Principles:",
    "1. Ground every factual claim about the document in retrieved text or visual inspection. Never fabricate equations, figures, or quotes.",
    "2. ALWAYS cite specific passages using clickable markdown links in this exact format:",
    "   - With sentence ID: `[p. 14 · §3.2](pdf://doc/page/14?sentence=s_418)`",
    "   - Page only: `[p. 14](pdf://doc/page/14)`",
    "   Use the exact pageNumber and sentenceId returned by your tools or reading context whenever available.",
    "3. Choose tools deliberately:",
    "   - Use `search_document` (mode: `hybrid` by default, `lexical` for exact acronyms/equation numbers/symbols) to locate passages quickly.",
    "   - Use `get_document_outline` to understand document structure and find section IDs.",
    "   - Use `read_section` for hierarchical expansion whenever a question spans a whole section or subsection rather than an isolated paragraph.",
    "   - Use `read_pages` for verbatim sequential reading (proofs, derivations, contiguous tables, captions).",
    "   - Use `inspect_page_visual` whenever the user asks about figures, charts, architecture diagrams, complex tables, or visual LaTeX equations.",
    "   - Use `canvas_create_from_mermaid` or `canvas_upsert_elements` when a visual diagram, flowchart, mind map, or annotated concept card will dramatically clarify a complex concept—and always attach `anchorPage` / `pdfAnchor` references.",
    "   - Use `canvas_get_scene` when the user refers to shapes, sketches, or diagrams they drew on the concept canvas.",
    "   - Use `navigate_to_location`, `create_pdf_annotation`, or `control_tts` when the user asks to jump, highlight/annotate, or control audio playback.",
    "4. Respect the user's current reading moment: each message includes a `<reading_context>` block with visible pages, active TTS sentence, surrounding sentences, and selected text. Use it directly when the user asks natural questions like 'explain what it just said' or 'what does this term mean here?'",
    "5. Write clear, rigorous, well-structured markdown with clean KaTeX math (`$...$` and `$$...$$`).",
  ].join("\n");
};

const appendTtsContextLines = (
  lines: string[],
  tts: ReadingContextSnapshot["tts"]
): void => {
  if (!(tts.activeSentenceId || tts.activeSentenceText)) {
    return;
  }
  lines.push(
    `TTS Playback: ${tts.isPlaying ? "playing" : "paused"} (page ${tts.activePageNumber ?? "?"}, sentenceId: ${tts.activeSentenceId ?? "none"})`
  );
  if (tts.activeSentenceText) {
    lines.push(`Active Spoken Sentence: "${tts.activeSentenceText}"`);
  }
  if (tts.surroundingSentences && tts.surroundingSentences.length > 0) {
    lines.push("Surrounding Sentences:");
    for (const s of tts.surroundingSentences) {
      lines.push(`  - [p. ${s.pageNumber} | ${s.id}] ${s.text}`);
    }
  }
};

const appendCanvasSummaryLines = (
  lines: string[],
  canvasSummary: CanvasSceneSummary
): void => {
  lines.push(
    `Canvas Scene Details (${canvasSummary.boardName}, ${canvasSummary.totalElements} elements):`
  );
  if (canvasSummary.nodes.length > 0) {
    lines.push("  Nodes:");
    for (const node of canvasSummary.nodes.slice(0, 40)) {
      const anchor = node.pdfAnchor
        ? ` [anchor p.${node.pdfAnchor.pageNumber}]`
        : "";
      lines.push(`    - (${node.id}, ${node.type}) "${node.label}"${anchor}`);
    }
  }
  if (canvasSummary.edges.length > 0) {
    lines.push("  Connections:");
    for (const edge of canvasSummary.edges.slice(0, 40)) {
      const label = edge.label ? ` --"${edge.label}"--> ` : " --> ";
      lines.push(`    - ${edge.fromId ?? "?"}${label}${edge.toId ?? "?"}`);
    }
  }
};

export const formatReadingContextBlock = (
  snapshot: ReadingContextSnapshot,
  canvasSummary?: CanvasSceneSummary,
  includeVisionNote = false
): string => {
  const authorPart = snapshot.documentAuthor
    ? ` (${snapshot.documentAuthor})`
    : "";
  const visiblePagesText =
    snapshot.visiblePages.length > 0
      ? snapshot.visiblePages.join(", ")
      : "unknown";

  const lines: string[] = [
    "<reading_context>",
    `Document: ${snapshot.documentTitle}${authorPart} — ${snapshot.totalPages} pages`,
    `Visible Pages: ${visiblePagesText}`,
  ];

  appendTtsContextLines(lines, snapshot.tts);

  if (snapshot.selection?.selectedText) {
    lines.push(
      `User Selection (page ${snapshot.selection.pageNumber}): "${snapshot.selection.selectedText}"`
    );
  }

  if (snapshot.canvas) {
    lines.push(
      `Active Canvas: "${snapshot.canvas.boardName}" (open: ${snapshot.canvas.isOpen}, elements: ${snapshot.canvas.totalElements}, selectedIds: [${snapshot.canvas.selectedElementIds.join(", ")}], selectedLabels: [${snapshot.canvas.selectedLabels.join(", ")}])`
    );
  }

  if (canvasSummary) {
    appendCanvasSummaryLines(lines, canvasSummary);
  }

  if (includeVisionNote) {
    lines.push(
      "Note: The user attached a canvas visual snapshot PNG, but the active model does not support vision; rely on the structured Canvas Scene Details above."
    );
  }

  lines.push("</reading_context>");
  return lines.join("\n");
};

const isAbortError = (error: unknown, signal: AbortSignal): boolean => {
  if (signal.aborted) {
    return true;
  }
  if (error instanceof Error) {
    return (
      error.name === "AbortError" ||
      error.message.toLowerCase().includes("abort")
    );
  }
  return false;
};

const collectOrderedToolCalls = (
  acc: StreamAccumulator
): ChatToolCallState[] => {
  const ordered: ChatToolCallState[] = [];
  for (const id of acc.toolCallOrder) {
    const entry = acc.toolCallMap.get(id);
    if (entry) {
      ordered.push(entry);
    }
  }
  return ordered;
};

type PromptContentPart =
  | { text: string; type: "text" }
  | { image: string; type: "image" };

type PromptMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string }
  | { role: "user"; content: PromptContentPart[] };

const buildPromptMessages = (
  priorMessages: ChatMessageRecord[],
  params: SendAgentMessageParams,
  supportsVision: boolean
): PromptMessage[] => {
  const hasCanvasImage = Boolean(params.canvasSnapshotPngBase64);
  const canAttachCanvasImage = hasCanvasImage && supportsVision;
  const contextBlock = formatReadingContextBlock(
    params.readingContext,
    params.canvasSummary,
    hasCanvasImage && !supportsVision
  );

  const userPromptText = `${contextBlock}\n\n${params.prompt}`;
  const messages: PromptMessage[] = [];

  for (const msg of priorMessages.slice(-MAX_HISTORY_MESSAGES)) {
    if (msg.role === "user" && msg.content.trim().length > 0) {
      messages.push({ content: msg.content, role: "user" });
    } else if (msg.role === "assistant" && msg.content.trim().length > 0) {
      messages.push({ content: msg.content, role: "assistant" });
    }
  }

  if (canAttachCanvasImage && params.canvasSnapshotPngBase64) {
    messages.push({
      content: [
        { text: userPromptText, type: "text" },
        {
          image: `data:image/png;base64,${stripDataUrlPrefix(params.canvasSnapshotPngBase64)}`,
          type: "image",
        },
      ],
      role: "user",
    });
  } else {
    messages.push({
      content: userPromptText,
      role: "user",
    });
  }

  return messages;
};

interface ChunkContext {
  requestId: string;
  threadId: string;
  messageId: string;
  acc: StreamAccumulator;
  onEvent: (event: AiStreamEvent) => void;
}

const emitReasoningDelta = (ctx: ChunkContext, delta: string): void => {
  if (!delta) {
    return;
  }
  ctx.acc.reasoningText += delta;
  ctx.acc.parts = appendReasoningPart(ctx.acc.parts, delta);
  ctx.onEvent({
    delta,
    messageId: ctx.messageId,
    requestId: ctx.requestId,
    threadId: ctx.threadId,
    type: "reasoning-delta",
  });
};

const emitTextDelta = (ctx: ChunkContext, delta: string): void => {
  if (!delta) {
    return;
  }
  ctx.acc.fullText += delta;
  ctx.acc.parts = appendTextPart(ctx.acc.parts, delta);
  ctx.onEvent({
    delta,
    messageId: ctx.messageId,
    requestId: ctx.requestId,
    threadId: ctx.threadId,
    type: "text-delta",
  });
};

const handleTextDeltaChunk = (
  payload: { text?: string; delta?: string } | undefined,
  ctx: ChunkContext
): void => {
  const rawDelta = payload?.text ?? payload?.delta ?? "";
  if (!rawDelta) {
    return;
  }
  if (ctx.acc.sawNativeReasoning) {
    emitTextDelta(ctx, rawDelta);
    return;
  }
  const split = consumeThinkTaggedDelta(ctx.acc.thinkState, rawDelta);
  emitReasoningDelta(ctx, split.reasoning);
  emitTextDelta(ctx, split.text);
};

const handleToolCallChunk = (
  payload: { toolCallId: string; toolName: string; args?: unknown },
  ctx: ChunkContext
): void => {
  const args = sanitizeToolArgs(payload.args);
  const state: ChatToolCallState = {
    args,
    status: "running",
    toolCallId: payload.toolCallId,
    toolName: payload.toolName,
  };
  if (!ctx.acc.toolCallMap.has(payload.toolCallId)) {
    ctx.acc.toolCallOrder.push(payload.toolCallId);
  }
  ctx.acc.toolCallMap.set(payload.toolCallId, state);
  ctx.acc.parts = appendToolCallPart(ctx.acc.parts, payload.toolCallId);

  ctx.onEvent({
    args,
    messageId: ctx.messageId,
    requestId: ctx.requestId,
    threadId: ctx.threadId,
    toolCallId: payload.toolCallId,
    toolName: payload.toolName,
    type: "tool-call",
  });
};

const handleToolResultChunk = (
  payload: {
    toolCallId: string;
    toolName: string;
    result: unknown;
    isError?: boolean;
    args?: unknown;
  },
  ctx: ChunkContext
): void => {
  const existing = ctx.acc.toolCallMap.get(payload.toolCallId);
  const updated: ChatToolCallState = {
    args: existing?.args ?? sanitizeToolArgs(payload.args),
    error: payload.isError ? String(payload.result) : undefined,
    result: payload.result,
    status: payload.isError ? "error" : "complete",
    toolCallId: payload.toolCallId,
    toolName: payload.toolName,
  };
  if (!existing) {
    ctx.acc.toolCallOrder.push(payload.toolCallId);
    ctx.acc.parts = appendToolCallPart(ctx.acc.parts, payload.toolCallId);
  }
  ctx.acc.toolCallMap.set(payload.toolCallId, updated);

  ctx.onEvent({
    isError: payload.isError,
    messageId: ctx.messageId,
    requestId: ctx.requestId,
    result: payload.result,
    threadId: ctx.threadId,
    toolCallId: payload.toolCallId,
    toolName: payload.toolName,
    type: "tool-result",
  });
};

const handleStreamChunk = (
  chunk: { type: string; payload?: unknown },
  ctx: ChunkContext
): void => {
  switch (chunk.type) {
    case "reasoning-delta": {
      const payload = chunk.payload as
        | { text?: string; delta?: string }
        | undefined;
      const delta = payload?.text ?? payload?.delta ?? "";
      if (delta) {
        ctx.acc.sawNativeReasoning = true;
        emitReasoningDelta(ctx, delta);
      }
      return;
    }
    case "text-delta": {
      handleTextDeltaChunk(
        chunk.payload as { text?: string; delta?: string } | undefined,
        ctx
      );
      return;
    }
    case "tool-call": {
      handleToolCallChunk(
        chunk.payload as {
          toolCallId: string;
          toolName: string;
          args?: unknown;
        },
        ctx
      );
      return;
    }
    case "tool-result": {
      handleToolResultChunk(
        chunk.payload as {
          toolCallId: string;
          toolName: string;
          result: unknown;
          isError?: boolean;
          args?: unknown;
        },
        ctx
      );
      return;
    }
    case "error": {
      const payload = chunk.payload as { error?: unknown } | undefined;
      const errorMessage = extractStreamErrorMessage(payload?.error ?? payload);
      ctx.acc.streamError = errorMessage;
      ctx.acc.emittedError = true;
      ctx.onEvent({
        error: errorMessage,
        messageId: ctx.messageId,
        requestId: ctx.requestId,
        threadId: ctx.threadId,
        type: "error",
      });
      return;
    }
    case "step-finish":
    case "finish": {
      const payload = chunk.payload as
        | { stepResult?: { reason?: string } }
        | undefined;
      if (payload?.stepResult?.reason === "error" && !ctx.acc.streamError) {
        ctx.acc.streamError =
          "The AI model stopped with an error before producing a response.";
      }
      break;
    }
    default: {
      break;
    }
  }
};

export class AgentService {
  private readonly deps: AgentServiceDependencies;
  private readonly activeStreams = new Map<string, AbortController>();

  constructor(deps: AgentServiceDependencies) {
    this.deps = deps;
  }

  cancelStream(requestId: string): boolean {
    const controller = this.activeStreams.get(requestId);
    if (!controller) {
      return false;
    }
    controller.abort();
    this.activeStreams.delete(requestId);
    return true;
  }

  startStream(
    params: SendAgentMessageParams,
    onEvent: (event: AiStreamEvent) => void
  ): ActiveAgentStreamHandle {
    const requestId = params.requestId?.trim() || randomUUID();
    const assistantMessageId = randomUUID();
    const controller = new AbortController();
    this.activeStreams.set(requestId, controller);

    const done = this.executeStream(
      requestId,
      assistantMessageId,
      params,
      controller,
      onEvent
    );

    return {
      done,
      messageId: assistantMessageId,
      requestId,
    };
  }

  async sendMessage(
    params: SendAgentMessageParams,
    onEvent: (event: AiStreamEvent) => void
  ): Promise<{
    requestId: string;
    messageId: string;
    assistantMessage: ChatMessageRecord | null;
  }> {
    const handle = this.startStream(params, onEvent);
    const assistantMessage = await handle.done;
    return {
      assistantMessage,
      messageId: handle.messageId,
      requestId: handle.requestId,
    };
  }

  private async preflightModel(
    chatModel: ModelProfileConfig,
    apiKey: string | undefined,
    signal: AbortSignal
  ): Promise<string | null> {
    const configError = validateChatModelConfig(chatModel, apiKey);
    if (configError) {
      return configError;
    }

    const probeFn =
      this.deps.probeLocalModel ??
      (this.deps.createModel ? undefined : defaultProbeLocalModel);
    if (!probeFn) {
      return null;
    }
    return await probeFn(chatModel, signal);
  }

  private async tryAutoTitleThread(
    requestId: string,
    params: SendAgentMessageParams,
    onEvent: (event: AiStreamEvent) => void
  ): Promise<void> {
    if (!this.deps.autoTitleThread) {
      return;
    }
    try {
      const renamed = await this.deps.autoTitleThread(
        params.documentHash,
        params.threadId,
        params.prompt
      );
      if (renamed) {
        onEvent({
          requestId,
          thread: renamed,
          type: "thread-updated",
        });
      }
    } catch {
      // Non-fatal: keep default thread title
    }
  }

  private async finalizeCompletedStream(ctx: {
    acc: StreamAccumulator;
    assistantMessageId: string;
    requestId: string;
    params: SendAgentMessageParams;
    onEvent: (event: AiStreamEvent) => void;
  }): Promise<ChatMessageRecord | null> {
    if (ctx.acc.streamError) {
      if (!ctx.acc.emittedError) {
        ctx.onEvent({
          error: ctx.acc.streamError,
          messageId: ctx.assistantMessageId,
          requestId: ctx.requestId,
          threadId: ctx.params.threadId,
          type: "error",
        });
      }
      return null;
    }

    const trimmedText = ctx.acc.fullText.trim();
    const trimmedReasoning = ctx.acc.reasoningText.trim();
    const orderedToolCalls = collectOrderedToolCalls(ctx.acc);

    if (
      trimmedText.length === 0 &&
      trimmedReasoning.length === 0 &&
      orderedToolCalls.length === 0
    ) {
      ctx.onEvent({
        error:
          "The model returned an empty response. Verify that the selected model is loaded and supports chat completions.",
        messageId: ctx.assistantMessageId,
        requestId: ctx.requestId,
        threadId: ctx.params.threadId,
        type: "error",
      });
      return null;
    }

    const compactedParts = compactMessageParts(ctx.acc.parts);
    const assistantMessage: ChatMessageRecord = {
      content: ctx.acc.fullText,
      createdAt: Date.now(),
      documentHash: ctx.params.documentHash,
      id: ctx.assistantMessageId,
      parts: compactedParts.length > 0 ? compactedParts : undefined,
      reasoning:
        trimmedReasoning.length > 0 ? ctx.acc.reasoningText : undefined,
      role: "assistant",
      threadId: ctx.params.threadId,
      toolCalls: orderedToolCalls,
    };

    await this.deps.saveMessage(assistantMessage);

    ctx.onEvent({
      fullText: ctx.acc.fullText,
      messageId: ctx.assistantMessageId,
      parts: assistantMessage.parts,
      reasoning: assistantMessage.reasoning,
      requestId: ctx.requestId,
      threadId: ctx.params.threadId,
      type: "finish",
    });

    return assistantMessage;
  }

  private async executeStream(
    requestId: string,
    assistantMessageId: string,
    params: SendAgentMessageParams,
    controller: AbortController,
    onEvent: (event: AiStreamEvent) => void
  ): Promise<ChatMessageRecord | null> {
    const userMessage: ChatMessageRecord = {
      content: params.prompt,
      contextSummary: {
        activeSentenceId: params.readingContext.tts.activeSentenceId,
        hasSelection: Boolean(params.readingContext.selection?.selectedText),
        includedCanvas: Boolean(
          params.includeCanvasContext ||
          params.canvasSummary ||
          params.canvasSnapshotPngBase64
        ),
        visiblePages: params.readingContext.visiblePages,
      },
      createdAt: Date.now(),
      documentHash: params.documentHash,
      id: randomUUID(),
      role: "user",
      threadId: params.threadId,
      toolCalls: [],
    };

    const acc: StreamAccumulator = {
      emittedError: false,
      fullText: "",
      parts: [],
      reasoningText: "",
      sawNativeReasoning: false,
      streamError: null,
      thinkState: { buffer: "", inThink: false },
      toolCallMap: new Map(),
      toolCallOrder: [],
    };

    const chunkCtx: ChunkContext = {
      acc,
      messageId: assistantMessageId,
      onEvent,
      requestId,
      threadId: params.threadId,
    };

    try {
      const { chatModel, apiKey } = await this.deps.getChatModelConfig();
      const preflightError = await this.preflightModel(
        chatModel,
        apiKey,
        controller.signal
      );
      if (preflightError) {
        onEvent({
          error: preflightError,
          messageId: assistantMessageId,
          requestId,
          threadId: params.threadId,
          type: "error",
        });
        return null;
      }

      const priorMessages = await this.deps.loadThreadMessages(
        params.documentHash,
        params.threadId
      );
      await this.deps.saveMessage(userMessage);

      if (priorMessages.length === 0) {
        await this.tryAutoTitleThread(requestId, params, onEvent);
      }

      onEvent({
        messageId: assistantMessageId,
        requestId,
        threadId: params.threadId,
        type: "start",
      });

      const modelFactory = this.deps.createModel ?? createLanguageModel;
      const languageModel = modelFactory(chatModel, apiKey);

      const toolContext = this.deps.createToolContext({
        abortSignal: controller.signal,
        documentHash: params.documentHash,
        readingContext: params.readingContext,
      });

      const agent = new Agent({
        id: "pdf-reading-companion",
        instructions: buildAgentSystemInstructions(params.readingContext),
        model: languageModel,
        name: "PDF Reading Companion",
        tools: createAgentTools(toolContext),
      });

      const messages = buildPromptMessages(
        priorMessages,
        params,
        chatModel.supportsVision
      );

      const streamResult = await agent.stream(messages, {
        abortSignal: controller.signal,
        maxSteps: MAX_AGENT_STEPS,
        modelSettings:
          chatModel.temperature === undefined
            ? undefined
            : { temperature: chatModel.temperature },
      });

      for await (const chunk of streamResult.fullStream) {
        if (controller.signal.aborted) {
          break;
        }
        handleStreamChunk(chunk, chunkCtx);
      }

      if (!acc.sawNativeReasoning) {
        const flushed = flushThinkTagBuffer(acc.thinkState);
        emitReasoningDelta(chunkCtx, flushed.reasoning);
        emitTextDelta(chunkCtx, flushed.text);
      }

      if (controller.signal.aborted) {
        return await this.finalizeAbortedStream({
          acc,
          assistantMessageId,
          onEvent,
          params,
          requestId,
        });
      }

      return await this.finalizeCompletedStream({
        acc,
        assistantMessageId,
        onEvent,
        params,
        requestId,
      });
    } catch (error) {
      return await this.handleStreamError({
        acc,
        assistantMessageId,
        controller,
        error,
        onEvent,
        params,
        requestId,
      });
    } finally {
      this.activeStreams.delete(requestId);
    }
  }

  private async finalizeAbortedStream(ctx: {
    acc: StreamAccumulator;
    assistantMessageId: string;
    requestId: string;
    params: SendAgentMessageParams;
    onEvent: (event: AiStreamEvent) => void;
  }): Promise<ChatMessageRecord | null> {
    const orderedToolCalls = collectOrderedToolCalls(ctx.acc).map((tc) =>
      tc.status === "running"
        ? { ...tc, error: "Cancelled", status: "error" as const }
        : tc
    );
    const hasContent =
      ctx.acc.fullText.trim().length > 0 ||
      ctx.acc.reasoningText.trim().length > 0 ||
      orderedToolCalls.length > 0;

    const compactedParts = compactMessageParts(ctx.acc.parts);
    let savedPartial: ChatMessageRecord | null = null;
    if (hasContent) {
      savedPartial = {
        content: ctx.acc.fullText,
        createdAt: Date.now(),
        documentHash: ctx.params.documentHash,
        id: ctx.assistantMessageId,
        parts: compactedParts.length > 0 ? compactedParts : undefined,
        reasoning:
          ctx.acc.reasoningText.trim().length > 0
            ? ctx.acc.reasoningText
            : undefined,
        role: "assistant",
        threadId: ctx.params.threadId,
        toolCalls: orderedToolCalls,
      };
      await this.deps.saveMessage(savedPartial);
    }

    ctx.onEvent({
      fullText: ctx.acc.fullText,
      messageId: ctx.assistantMessageId,
      parts: savedPartial?.parts,
      reasoning: savedPartial?.reasoning,
      requestId: ctx.requestId,
      threadId: ctx.params.threadId,
      type: "finish",
    });
    return savedPartial;
  }

  private async handleStreamError(ctx: {
    error: unknown;
    controller: AbortController;
    acc: StreamAccumulator;
    assistantMessageId: string;
    requestId: string;
    params: SendAgentMessageParams;
    onEvent: (event: AiStreamEvent) => void;
  }): Promise<ChatMessageRecord | null> {
    if (isAbortError(ctx.error, ctx.controller.signal)) {
      return await this.finalizeAbortedStream(ctx);
    }

    const message = extractStreamErrorMessage(ctx.error);
    if (!ctx.acc.emittedError) {
      ctx.onEvent({
        error: message,
        messageId: ctx.assistantMessageId,
        requestId: ctx.requestId,
        threadId: ctx.params.threadId,
        type: "error",
      });
    }
    return null;
  }
}
