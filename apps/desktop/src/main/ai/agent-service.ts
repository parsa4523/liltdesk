import { randomUUID } from "node:crypto";

import { Agent } from "@mastra/core/agent";

import type {
  AiStreamEvent,
  ChatMessageRecord,
  ChatToolCallState,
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
const BASE64_DATA_URL_PREFIX = /^data:image\/[a-zA-Z0-9.+-]+;base64,/u;

export interface SendAgentMessageParams {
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

interface StreamAccumulator {
  fullText: string;
  toolCallMap: Map<string, ChatToolCallState>;
  toolCallOrder: string[];
}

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
    if (msg.role === "user") {
      messages.push({ content: msg.content, role: "user" });
    } else if (msg.role === "assistant") {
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

const handleStreamChunk = (
  chunk: { type: string; payload?: unknown },
  ctx: {
    requestId: string;
    messageId: string;
    acc: StreamAccumulator;
    onEvent: (event: AiStreamEvent) => void;
  }
): void => {
  if (chunk.type === "text-delta") {
    const payload = chunk.payload as { text?: string };
    const delta = payload.text ?? "";
    if (delta) {
      ctx.acc.fullText += delta;
      ctx.onEvent({
        delta,
        messageId: ctx.messageId,
        requestId: ctx.requestId,
        type: "text-delta",
      });
    }
    return;
  }

  if (chunk.type === "tool-call") {
    const payload = chunk.payload as {
      toolCallId: string;
      toolName: string;
      args?: unknown;
    };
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

    ctx.onEvent({
      args,
      messageId: ctx.messageId,
      requestId: ctx.requestId,
      toolCallId: payload.toolCallId,
      toolName: payload.toolName,
      type: "tool-call",
    });
    return;
  }

  if (chunk.type === "tool-result") {
    const payload = chunk.payload as {
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError?: boolean;
      args?: unknown;
    };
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
    }
    ctx.acc.toolCallMap.set(payload.toolCallId, updated);

    ctx.onEvent({
      isError: payload.isError,
      messageId: ctx.messageId,
      requestId: ctx.requestId,
      result: payload.result,
      toolCallId: payload.toolCallId,
      toolName: payload.toolName,
      type: "tool-result",
    });
    return;
  }

  if (chunk.type === "error") {
    const payload = chunk.payload as { error?: unknown };
    const errorMessage =
      payload.error instanceof Error
        ? payload.error.message
        : String(payload.error);
    ctx.onEvent({
      error: errorMessage,
      messageId: ctx.messageId,
      requestId: ctx.requestId,
      type: "error",
    });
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
    const requestId = randomUUID();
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
      fullText: "",
      toolCallMap: new Map(),
      toolCallOrder: [],
    };

    try {
      const priorMessages = await this.deps.loadThreadMessages(
        params.documentHash,
        params.threadId
      );
      await this.deps.saveMessage(userMessage);

      onEvent({
        messageId: assistantMessageId,
        requestId,
        threadId: params.threadId,
        type: "start",
      });

      const { chatModel, apiKey } = await this.deps.getChatModelConfig();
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
        handleStreamChunk(chunk, {
          acc,
          messageId: assistantMessageId,
          onEvent,
          requestId,
        });
      }

      const assistantMessage: ChatMessageRecord = {
        content: acc.fullText,
        createdAt: Date.now(),
        documentHash: params.documentHash,
        id: assistantMessageId,
        role: "assistant",
        threadId: params.threadId,
        toolCalls: collectOrderedToolCalls(acc),
      };

      await this.deps.saveMessage(assistantMessage);

      onEvent({
        fullText: acc.fullText,
        messageId: assistantMessageId,
        requestId,
        type: "finish",
      });

      return assistantMessage;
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
      const orderedToolCalls = collectOrderedToolCalls(ctx.acc);
      let savedPartial: ChatMessageRecord | null = null;
      if (ctx.acc.fullText.length > 0 || orderedToolCalls.length > 0) {
        savedPartial = {
          content: ctx.acc.fullText,
          createdAt: Date.now(),
          documentHash: ctx.params.documentHash,
          id: ctx.assistantMessageId,
          role: "assistant",
          threadId: ctx.params.threadId,
          toolCalls: orderedToolCalls,
        };
        await this.deps.saveMessage(savedPartial);
      }

      ctx.onEvent({
        fullText: ctx.acc.fullText,
        messageId: ctx.assistantMessageId,
        requestId: ctx.requestId,
        type: "finish",
      });
      return savedPartial;
    }

    const message =
      ctx.error instanceof Error
        ? ctx.error.message
        : "An unexpected error occurred while streaming the AI response.";
    ctx.onEvent({
      error: message,
      messageId: ctx.assistantMessageId,
      requestId: ctx.requestId,
      type: "error",
    });
    return null;
  }
}
