import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { useChatStore } from "../../../renderer/store/chat-store";
import { buildAssistantMessageParts } from "../../../shared/chat-parts";
import type {
  AiStreamEvent,
  ChatMessageRecord,
  ModelProfileConfig,
  ReadingContextSnapshot,
} from "../../../shared/types/ai";
import { DatabaseManager } from "../../storage/database";
import { createAppPaths } from "../../storage/paths";
import { AgentUiBridge } from "../agent-bridge";
import {
  AgentService,
  consumeThinkTaggedDelta,
  extractStreamErrorMessage,
  validateChatModelConfig,
} from "../agent-service";
import type { AgentToolContext } from "../tools";

const SAMPLE_CONTEXT: ReadingContextSnapshot = {
  documentAuthor: "Vaswani et al.",
  documentHash: "doc_chat_test",
  documentTitle: "Attention Is All You Need",
  totalPages: 15,
  tts: { isPlaying: false },
  visiblePages: [1],
};

const createMinimalToolContext = (docHash: string): AgentToolContext => ({
  createAnnotation: () => Promise.reject(new Error("unused")),
  documentHash: docHash,
  getDocumentOutline: () => Promise.resolve({ outline: [], sections: [] }),
  getPages: () => Promise.resolve({ blocks: [], pages: [], sentences: [] }),
  getSectionContent: () =>
    Promise.resolve({ childSections: [], chunks: [], section: null }),
  getSentencesByIds: () => Promise.resolve([]),
  getVisionConfig: () => ({
    chatModel: {
      modelId: "qwen/qwen3-4b",
      provider: "lmstudio",
      supportsVision: false,
    },
    visionModel: {
      modelId: "qwen/qwen3-4b",
      provider: "lmstudio",
      supportsVision: false,
    },
  }),
  readingContext: SAMPLE_CONTEXT,
  searchDocument: () => Promise.resolve([]),
  uiBridge: new AgentUiBridge(() => {
    // noop
  }),
});

describe("AgentService error handling, reasoning parsing & chat store", () => {
  let tmpDir: string;
  let db: DatabaseManager;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-reader-chat-test-"));
    db = new DatabaseManager(createAppPaths(tmpDir));
    useChatStore.getState().resetForDocument();
  });

  afterEach(() => {
    db.closeAll();
    fs.rmSync(tmpDir, { force: true, recursive: true });
  });

  it("extracts readable error messages from Error objects and nested API payloads", () => {
    expect(extractStreamErrorMessage(new Error("Invalid API key"))).toBe(
      "Invalid API key"
    );
    expect(
      extractStreamErrorMessage({
        error: { message: "Model not loaded in LM Studio" },
      })
    ).toBe("Model not loaded in LM Studio");
    expect(
      extractStreamErrorMessage({
        data: { error: { message: "Rate limit exceeded" } },
      })
    ).toBe("Rate limit exceeded");
  });

  it("validates missing API keys for cloud models and allows local models without keys", () => {
    const anthropicErr = validateChatModelConfig({
      modelId: "claude-sonnet-4-20250514",
      provider: "anthropic",
      supportsVision: true,
    });
    expect(anthropicErr).toContain("Missing API key for Anthropic");

    const okAnthropic = validateChatModelConfig(
      {
        modelId: "claude-sonnet-4-20250514",
        provider: "anthropic",
        supportsVision: true,
      },
      "sk-ant-test"
    );
    expect(okAnthropic).toBeNull();

    const okLocal = validateChatModelConfig({
      modelId: "qwen/qwen3-4b",
      provider: "lmstudio",
      supportsVision: false,
    });
    expect(okLocal).toBeNull();
  });

  it("splits streamed inline <think>...</think> blocks cleanly across chunk boundaries", () => {
    const state = { buffer: "", inThink: false };
    const deltas = [
      "<thi",
      "nk>Let me compute ",
      "2+2=4.</th",
      "ink>The answer is 4.",
    ];
    let reasoning = "";
    let text = "";
    for (const d of deltas) {
      const out = consumeThinkTaggedDelta(state, d);
      reasoning += out.reasoning;
      text += out.text;
    }
    expect(reasoning).toBe("Let me compute 2+2=4.");
    expect(text).toBe("The answer is 4.");
  });

  it("fails immediately without sticking in thinking state when API key is missing", async () => {
    const docHash = SAMPLE_CONTEXT.documentHash;
    const thread = db.createChatThread(docHash, "Reading Session");
    const events: AiStreamEvent[] = [];

    const service = new AgentService({
      autoTitleThread: (h, tid, p) =>
        Promise.resolve(db.autoTitleChatThreadIfDefault(h, tid, p)),
      createToolContext: ({ documentHash }) =>
        createMinimalToolContext(documentHash),
      getChatModelConfig: () =>
        Promise.resolve({
          apiKey: undefined,
          chatModel: {
            modelId: "claude-sonnet-4-20250514",
            provider: "anthropic",
            supportsVision: true,
          },
        }),
      loadThreadMessages: (h, tid) =>
        Promise.resolve(db.listChatMessages(h, tid)),
      saveMessage: (msg) => {
        db.appendChatMessage(msg);
        return Promise.resolve();
      },
    });

    const requestId = "req_missing_key";
    const store = useChatStore.getState();
    store.setThreads([thread]);
    store.setActiveThreadId(thread.id);
    store.beginStreamRequest(requestId, {
      content: "Explain attention",
      createdAt: Date.now(),
      documentHash: docHash,
      id: "local_user_1",
      role: "user",
      threadId: thread.id,
      toolCalls: [],
    });

    const result = await service.sendMessage(
      {
        documentHash: docHash,
        prompt: "Explain attention",
        readingContext: SAMPLE_CONTEXT,
        requestId,
        threadId: thread.id,
      },
      (event) => {
        events.push(event);
        useChatStore.getState().handleStreamEvent(event);
      }
    );

    expect(result.assistantMessage).toBeNull();
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("error");
    expect(events.some((e) => e.type === "finish")).toBe(false);

    const finalState = useChatStore.getState();
    expect(finalState.isStreaming).toBe(false);
    expect(finalState.activeRequestId).toBeNull();
    expect(finalState.streamingMessageId).toBeNull();
    expect(finalState.lastError).toContain("Missing API key for Anthropic");
    expect(finalState.lastFailedPrompt).toBe("Explain attention");
    // No ghost empty assistant message left in store or SQLite
    expect(
      finalState.messages.filter((m) => m.role === "assistant")
    ).toHaveLength(0);
    expect(db.listChatMessages(docHash, thread.id)).toHaveLength(0);
  });

  it("fails cleanly when local model server is unreachable", async () => {
    const docHash = SAMPLE_CONTEXT.documentHash;
    const thread = db.createChatThread(docHash, "Reading Session");
    const events: AiStreamEvent[] = [];

    const service = new AgentService({
      createToolContext: ({ documentHash }) =>
        createMinimalToolContext(documentHash),
      getChatModelConfig: () =>
        Promise.resolve({
          apiKey: undefined,
          chatModel: {
            baseUrl: "http://127.0.0.1:19998/v1",
            modelId: "llama3.2",
            provider: "ollama",
            supportsVision: false,
          } satisfies ModelProfileConfig,
        }),
      loadThreadMessages: (h, tid) =>
        Promise.resolve(db.listChatMessages(h, tid)),
      saveMessage: (msg) => {
        db.appendChatMessage(msg);
        return Promise.resolve();
      },
    });

    const requestId = "req_offline_local";
    useChatStore.getState().setActiveThreadId(thread.id);
    useChatStore.getState().beginStreamRequest(requestId, {
      content: "Hello",
      createdAt: Date.now(),
      documentHash: docHash,
      id: "local_user_2",
      role: "user",
      threadId: thread.id,
      toolCalls: [],
    });

    const result = await service.sendMessage(
      {
        documentHash: docHash,
        prompt: "Hello",
        readingContext: SAMPLE_CONTEXT,
        requestId,
        threadId: thread.id,
      },
      (event) => {
        events.push(event);
        useChatStore.getState().handleStreamEvent(event);
      }
    );

    expect(result.assistantMessage).toBeNull();
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("error");
    expect(useChatStore.getState().isStreaming).toBe(false);
    expect(useChatStore.getState().lastError).toContain(
      "Cannot connect to Ollama"
    );
    expect(
      useChatStore.getState().messages.filter((m) => m.role === "assistant")
    ).toHaveLength(0);
  });

  it("cleans up empty assistant placeholder when an error arrives after stream start", () => {
    const store = useChatStore.getState();
    store.setActiveThreadId("thread_1");
    store.beginStreamRequest("req_1", {
      content: "Test prompt",
      createdAt: Date.now(),
      documentHash: "doc_1",
      id: "u_1",
      role: "user",
      threadId: "thread_1",
      toolCalls: [],
    });

    store.handleStreamEvent({
      messageId: "a_1",
      requestId: "req_1",
      threadId: "thread_1",
      type: "start",
    });
    expect(useChatStore.getState().messages).toHaveLength(2);
    expect(useChatStore.getState().isStreaming).toBe(true);

    store.handleStreamEvent({
      error: "Upstream 500 error",
      messageId: "a_1",
      requestId: "req_1",
      threadId: "thread_1",
      type: "error",
    });

    const after = useChatStore.getState();
    expect(after.isStreaming).toBe(false);
    expect(after.streamingMessageId).toBeNull();
    expect(after.lastError).toBe("Upstream 500 error");
    expect(after.messages.map((m: ChatMessageRecord) => m.id)).toEqual(["u_1"]);
  });

  it("preserves exact chronological order across interleaved reasoning, text, and tool calls", () => {
    const store = useChatStore.getState();
    store.setActiveThreadId("thread_timeline");
    store.beginStreamRequest("req_timeline", {
      content: "Check page 4 and explain",
      createdAt: Date.now(),
      documentHash: "doc_1",
      id: "u_t1",
      role: "user",
      threadId: "thread_timeline",
      toolCalls: [],
    });

    store.handleStreamEvent({
      messageId: "a_t1",
      requestId: "req_timeline",
      threadId: "thread_timeline",
      type: "start",
    });
    store.handleStreamEvent({
      delta: "First I should read page 4.",
      messageId: "a_t1",
      requestId: "req_timeline",
      threadId: "thread_timeline",
      type: "reasoning-delta",
    });
    store.handleStreamEvent({
      delta: "Let me look up page 4.",
      messageId: "a_t1",
      requestId: "req_timeline",
      threadId: "thread_timeline",
      type: "text-delta",
    });
    store.handleStreamEvent({
      args: { endPage: 4, startPage: 4 },
      messageId: "a_t1",
      requestId: "req_timeline",
      threadId: "thread_timeline",
      toolCallId: "tc_read",
      toolName: "read_pages",
      type: "tool-call",
    });
    store.handleStreamEvent({
      messageId: "a_t1",
      requestId: "req_timeline",
      result: { pages: [{ pageNumber: 4 }] },
      threadId: "thread_timeline",
      toolCallId: "tc_read",
      toolName: "read_pages",
      type: "tool-result",
    });
    store.handleStreamEvent({
      delta: "Now I can summarize the equation.",
      messageId: "a_t1",
      requestId: "req_timeline",
      threadId: "thread_timeline",
      type: "reasoning-delta",
    });
    store.handleStreamEvent({
      delta: "Page 4 defines scaled dot-product attention.",
      messageId: "a_t1",
      requestId: "req_timeline",
      threadId: "thread_timeline",
      type: "text-delta",
    });
    store.handleStreamEvent({
      fullText:
        "Let me look up page 4.Page 4 defines scaled dot-product attention.",
      messageId: "a_t1",
      requestId: "req_timeline",
      threadId: "thread_timeline",
      type: "finish",
    });

    const assistantMsg = useChatStore
      .getState()
      .messages.find((m) => m.id === "a_t1");
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg?.parts).toEqual([
      { text: "First I should read page 4.", type: "reasoning" },
      { text: "Let me look up page 4.", type: "text" },
      { toolCallId: "tc_read", type: "tool-call" },
      { text: "Now I can summarize the equation.", type: "reasoning" },
      { text: "Page 4 defines scaled dot-product attention.", type: "text" },
    ]);

    const renderedParts = assistantMsg
      ? buildAssistantMessageParts(assistantMsg)
      : [];
    expect(renderedParts.map((p) => p.type)).toEqual([
      "reasoning",
      "text",
      "tool-call",
      "reasoning",
      "text",
    ]);
  });
});
