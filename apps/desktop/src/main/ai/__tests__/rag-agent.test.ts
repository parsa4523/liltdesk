import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AgentUiCommand } from "../../../shared/ipc";
import type {
  EmbeddingProfileConfig,
  ModelProfileConfig,
  RagIndexStatus,
  ReadingContextSnapshot,
  SearchResultChunk,
} from "../../../shared/types/ai";
import type {
  DocumentBlock,
  DocumentChunk,
  OutlineItem,
  PageRecord,
  PdfAnnotation,
  SectionNode,
  SentenceSpan,
} from "../../../shared/types/document";
import { AgentUiBridge } from "../agent-bridge";
import {
  buildAgentSystemInstructions,
  formatReadingContextBlock,
} from "../agent-service";
import type { EmbeddingClient } from "../embeddings";
import { discoverLocalModels } from "../model-factory";
import { RagIndexManager } from "../rag-index";
import type { AgentToolContext } from "../tools";
import { createAgentTools } from "../tools";

const TOKEN_SPLIT_RE = /\W+/u;

const createMockEmbeddings = (): {
  client: EmbeddingClient;
  getCallCount: () => number;
  resetCalls: () => void;
} => {
  const vocab = [
    "attention",
    "scaled",
    "dot",
    "product",
    "transformer",
    "rlhf",
    "reward",
    "policy",
    "gradient",
    "diffusion",
    "noise",
    "schedule",
  ];
  let callCount = 0;

  const encode = (text: string, dimensions: number): number[] => {
    const vec = Array.from<number>({ length: dimensions }).fill(0);
    const tokens = text.toLowerCase().split(TOKEN_SPLIT_RE).filter(Boolean);
    for (const token of tokens) {
      const idx = vocab.indexOf(token);
      if (idx !== -1 && idx < dimensions) {
        vec[idx] = (vec[idx] ?? 0) + 1;
      } else {
        let hash = 0;
        for (const ch of token) {
          hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % dimensions;
        }
        vec[hash] = (vec[hash] ?? 0) + 0.15;
      }
    }
    let sumSq = 0;
    for (const v of vec) {
      sumSq += v * v;
    }
    const norm = Math.sqrt(sumSq) || 1;
    return vec.map((v) => v / norm);
  };

  return {
    client: {
      embedQuery: (text, profile) => {
        callCount += 1;
        return Promise.resolve(encode(text, profile.dimensions));
      },
      embedTexts: (texts, profile) => {
        callCount += 1;
        return Promise.resolve(
          texts.map((text) => encode(text, profile.dimensions))
        );
      },
    },
    getCallCount: () => callCount,
    resetCalls: () => {
      callCount = 0;
    },
  };
};

const SAMPLE_CHUNKS: DocumentChunk[] = [
  {
    blockTypes: ["heading", "body", "math"],
    chunkId: "chunk_1",
    pageEnd: 4,
    pageStart: 4,
    sectionId: "sec_attention",
    sectionPath: "3. Method > 3.2 Scaled Dot-Product Attention",
    sentenceIds: ["s_401", "s_402"],
    text: "Scaled dot-product attention divides the dot products by the square root of d_k to prevent softmax saturation in large transformer layers.",
    tokenCount: 28,
  },
  {
    blockTypes: ["body"],
    chunkId: "chunk_2",
    pageEnd: 9,
    pageStart: 8,
    sectionId: "sec_rlhf",
    sectionPath: "4. Alignment > 4.1 RLHF Optimization",
    sentenceIds: ["s_801", "s_802"],
    text: "RLHF trains a reward model from human preference comparisons and optimizes the policy with PPO and a KL divergence penalty.",
    tokenCount: 25,
  },
  {
    blockTypes: ["body", "caption"],
    chunkId: "chunk_3",
    pageEnd: 12,
    pageStart: 12,
    sectionId: "sec_diffusion",
    sectionPath: "5. Generative Models > 5.1 Diffusion Noise Schedule",
    sentenceIds: ["s_1201"],
    text: "The cosine diffusion noise schedule preserves signal across intermediate timesteps compared to linear beta schedules.",
    tokenCount: 20,
  },
];

const BASE_EMBED_PROFILE: EmbeddingProfileConfig = {
  dimensions: 12,
  modelId: "Xenova/bge-small-en-v1.5",
  provider: "local-onnx",
};

const SAMPLE_READING_CONTEXT: ReadingContextSnapshot = {
  canvas: {
    boardId: "board_main",
    boardName: "Main Concept Map",
    isOpen: false,
    selectedElementIds: [],
    selectedLabels: [],
    totalElements: 2,
  },
  documentAuthor: "Vaswani et al.",
  documentHash: "doc_hash_123",
  documentTitle: "Attention Is All You Need",
  selection: {
    pageNumber: 4,
    rects: [{ h: 0.03, w: 0.1, x: 0.2, y: 0.3 }],
    selectedText: "sqrt(d_k)",
  },
  totalPages: 15,
  tts: {
    activePageNumber: 4,
    activeSentenceId: "s_401",
    activeSentenceText:
      "We compute the dot products of the query with all keys.",
    isPlaying: true,
    surroundingSentences: [
      {
        id: "s_401",
        pageNumber: 4,
        text: "We compute the dot products of the query with all keys.",
      },
      {
        id: "s_402",
        pageNumber: 4,
        text: "We divide each by sqrt(d_k) and apply a softmax function.",
      },
    ],
  },
  visiblePages: [4, 5],
};

const buildTestToolContext = (options?: {
  supportsVision?: boolean;
}): {
  ctx: AgentToolContext;
  commands: AgentUiCommand[];
  createdAnnotations: PdfAnnotation[];
} => {
  const commands: AgentUiCommand[] = [];
  const createdAnnotations: PdfAnnotation[] = [];

  const bridge = new AgentUiBridge((cmd) => {
    commands.push(cmd);
    queueMicrotask(() => {
      switch (cmd.type) {
        case "get_reading_context": {
          bridge.replyAgentCommand(cmd.correlationId, {
            data: SAMPLE_READING_CONTEXT,
            ok: true,
          });
          break;
        }
        case "inspect_page_visual": {
          bridge.replyAgentCommand(cmd.correlationId, {
            data: {
              height: 600,
              pngBase64:
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
              width: 800,
            },
            ok: true,
          });
          break;
        }
        case "canvas_get_scene": {
          bridge.replyAgentCommand(cmd.correlationId, {
            data: {
              boardId: "board_main",
              boardName: "Main Concept Map",
              edges: [],
              nodes: [
                {
                  height: 60,
                  id: "node_1",
                  label: "Attention",
                  type: "rectangle",
                  width: 160,
                  x: 100,
                  y: 100,
                },
              ],
              selectedElementIds: ["node_1"],
              totalElements: 1,
            },
            ok: true,
          });
          break;
        }
        default: {
          bridge.replyAgentCommand(cmd.correlationId, {
            data: { applied: true },
            ok: true,
          });
          break;
        }
      }
    });
  });

  const outline: OutlineItem[] = [
    {
      children: [],
      id: "sec_attention",
      level: 2,
      pageNumber: 4,
      title: "3.2 Scaled Dot-Product Attention",
    },
  ];
  const sections: SectionNode[] = [
    {
      id: "sec_attention",
      level: 2,
      pageEnd: 5,
      pageStart: 4,
      title: "3.2 Scaled Dot-Product Attention",
      tokenCount: 420,
    },
  ];
  const pages: PageRecord[] = [
    {
      height: 792,
      needsOcr: false,
      ocrCompleted: false,
      pageNumber: 4,
      rotation: 0,
      sourceType: "native_text",
      width: 612,
    },
  ];
  const blocks: DocumentBlock[] = [
    {
      bbox: { h: 0.1, w: 0.8, x: 0.1, y: 0.2 },
      columnIndex: 0,
      id: "b_401",
      pageNumber: 4,
      readingOrderIndex: 0,
      sectionId: "sec_attention",
      text: "Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V",
      type: "math",
    },
  ];
  const sentences: SentenceSpan[] = [
    {
      blockId: "b_401",
      blockType: "math",
      id: "s_401",
      orderIndex: 0,
      pageNumber: 4,
      rawText: "Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V",
      rects: [{ h: 0.05, w: 0.8, x: 0.1, y: 0.2 }],
      sectionId: "sec_attention",
      speakableText: "Equation 1: Scaled dot-product attention.",
      wordMap: [],
    },
  ];

  const visionSupported = options?.supportsVision ?? true;
  const modelProfile: ModelProfileConfig = {
    modelId: "claude-sonnet-4-20250514",
    provider: "anthropic",
    supportsVision: visionSupported,
  };

  const ctx: AgentToolContext = {
    analyzeVisualImage: ({ pageNumber }) =>
      Promise.resolve(
        `Page ${pageNumber} shows the scaled dot-product attention formula.`
      ),
    createAnnotation: (input) => {
      const record: PdfAnnotation = {
        ...input,
        createdAt: 1000,
        id: `ann_${createdAnnotations.length + 1}`,
        updatedAt: 1000,
      };
      createdAnnotations.push(record);
      return Promise.resolve(record);
    },
    documentHash: SAMPLE_READING_CONTEXT.documentHash,
    getDocumentOutline: () => Promise.resolve({ outline, sections }),
    getPages: () => Promise.resolve({ blocks, pages, sentences }),
    getSectionContent: (sectionId) => {
      const section = sections.find((s) => s.id === sectionId) ?? null;
      const chunks = SAMPLE_CHUNKS.filter((c) => c.sectionId === sectionId);
      return Promise.resolve({ childSections: [], chunks, section });
    },
    getSentencesByIds: (ids) =>
      Promise.resolve(sentences.filter((s) => ids.includes(s.id))),
    getVisionConfig: () => ({
      chatModel: modelProfile,
      visionModel: modelProfile,
    }),
    readingContext: SAMPLE_READING_CONTEXT,
    searchDocument: () => {
      const [firstChunk] = SAMPLE_CHUNKS;
      if (!firstChunk) {
        return Promise.resolve([]);
      }
      const hit: SearchResultChunk = {
        ...firstChunk,
        score: 0.94,
      };
      return Promise.resolve([hit]);
    },
    uiBridge: bridge,
  };

  return { commands, createdAnnotations, ctx };
};

describe("RagIndexManager", () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "pdf-reader-rag-test-"));
  });

  afterEach(() => {
    rmSync(tempRoot, { force: true, recursive: true });
  });

  it("indexes chunks, supports hybrid/lexical/semantic search and section filtering", async () => {
    const mockEmbeddings = createMockEmbeddings();
    const manager = new RagIndexManager({
      embeddings: mockEmbeddings.client,
      getDocumentDir: (hash) => path.join(tempRoot, hash),
    });

    const statuses: RagIndexStatus[] = [];
    const status = await manager.ensureIndexed(
      "doc_1",
      SAMPLE_CHUNKS,
      BASE_EMBED_PROFILE,
      undefined,
      (s) => statuses.push(s)
    );

    expect(status.state).toBe("ready");
    expect(status.indexedChunks).toBe(3);
    expect(statuses.some((s) => s.state === "indexing")).toBe(true);
    expect(statuses.at(-1)?.state).toBe("ready");

    const hybridHits = await manager.search({
      currentPage: 4,
      documentHash: "doc_1",
      mode: "hybrid",
      profile: BASE_EMBED_PROFILE,
      query: "scaled dot product attention transformer",
    });
    expect(hybridHits.length).toBeGreaterThan(0);
    expect(hybridHits[0]?.chunkId).toBe("chunk_1");
    expect(hybridHits[0]?.sentenceIds).toEqual(["s_401", "s_402"]);

    const lexicalHits = await manager.search({
      documentHash: "doc_1",
      mode: "lexical",
      profile: BASE_EMBED_PROFILE,
      query: "RLHF",
    });
    expect(lexicalHits.length).toBe(1);
    expect(lexicalHits[0]?.chunkId).toBe("chunk_2");

    const semanticHits = await manager.search({
      documentHash: "doc_1",
      mode: "semantic",
      profile: BASE_EMBED_PROFILE,
      query: "diffusion noise schedule",
    });
    expect(semanticHits.length).toBeGreaterThan(0);
    expect(semanticHits[0]?.chunkId).toBe("chunk_3");

    const scopedHits = await manager.search({
      documentHash: "doc_1",
      mode: "hybrid",
      profile: BASE_EMBED_PROFILE,
      query: "attention",
      sectionId: "sec_rlhf",
    });
    for (const hit of scopedHits) {
      expect(hit.sectionId).toBe("sec_rlhf");
    }
  });

  it("persists rag-orama.json, restores cleanly from disk, and re-indexes when embeddingModelId changes", async () => {
    const mockEmbeddings = createMockEmbeddings();
    const docHash = "doc_persist";
    const docDir = path.join(tempRoot, docHash);

    const firstManager = new RagIndexManager({
      embeddings: mockEmbeddings.client,
      getDocumentDir: (hash) => path.join(tempRoot, hash),
    });

    await firstManager.ensureIndexed(
      docHash,
      SAMPLE_CHUNKS,
      BASE_EMBED_PROFILE
    );
    expect(existsSync(path.join(docDir, "rag-orama.json"))).toBe(true);
    expect(existsSync(path.join(docDir, "rag-orama.meta.json"))).toBe(true);
    expect(mockEmbeddings.getCallCount()).toBe(1);

    mockEmbeddings.resetCalls();
    const secondManager = new RagIndexManager({
      embeddings: mockEmbeddings.client,
      getDocumentDir: (hash) => path.join(tempRoot, hash),
    });

    const restoredStatus = await secondManager.ensureIndexed(
      docHash,
      SAMPLE_CHUNKS,
      BASE_EMBED_PROFILE
    );
    expect(restoredStatus.state).toBe("ready");
    expect(restoredStatus.embeddingModelId).toBe(BASE_EMBED_PROFILE.modelId);
    expect(mockEmbeddings.getCallCount()).toBe(0);

    const restoredHits = await secondManager.search({
      documentHash: docHash,
      mode: "lexical",
      profile: BASE_EMBED_PROFILE,
      query: "RLHF",
    });
    expect(restoredHits[0]?.chunkId).toBe("chunk_2");

    const newProfile: EmbeddingProfileConfig = {
      dimensions: 16,
      modelId: "nomic-embed-text",
      provider: "ollama",
    };
    const rebuiltStatus = await secondManager.ensureIndexed(
      docHash,
      SAMPLE_CHUNKS,
      newProfile
    );
    expect(rebuiltStatus.state).toBe("ready");
    expect(rebuiltStatus.embeddingModelId).toBe("nomic-embed-text");
    expect(mockEmbeddings.getCallCount()).toBe(1);

    const metaOnDisk = JSON.parse(
      readFileSync(path.join(docDir, "rag-orama.meta.json"), "utf-8")
    ) as { embeddingModelId: string; dimensions: number };
    expect(metaOnDisk.embeddingModelId).toBe("nomic-embed-text");
    expect(metaOnDisk.dimensions).toBe(16);
  });
});

describe("AgentUiBridge", () => {
  it("correlates concurrent commands and rejects on error or timeout", async () => {
    const sent: AgentUiCommand[] = [];
    const bridge = new AgentUiBridge((cmd) => {
      sent.push(cmd);
    }, 120);

    const p1 = bridge.sendCommand<{ page: number }>({
      pageNumber: 4,
      sentenceId: "s_401",
      type: "navigate_to_location",
    });
    const p2 = bridge.sendCommand({
      action: "pause",
      type: "control_tts",
    });

    expect(bridge.pendingCount).toBe(2);
    expect(sent.length).toBe(2);

    const [firstCmd, secondCmd] = sent;
    expect(firstCmd).toBeDefined();
    expect(secondCmd).toBeDefined();

    const matchedSecond = bridge.replyAgentCommand(
      secondCmd?.correlationId ?? "",
      { error: "TTS engine busy", ok: false }
    );
    const matchedFirst = bridge.replyAgentCommand(
      firstCmd?.correlationId ?? "",
      { data: { page: 4 }, ok: true }
    );

    expect(matchedFirst).toBe(true);
    expect(matchedSecond).toBe(true);
    expect(await p1).toEqual({ page: 4 });
    await expect(p2).rejects.toThrow("TTS engine busy");
    expect(bridge.pendingCount).toBe(0);

    const timeoutPromise = bridge.sendCommand(
      { type: "get_reading_context" },
      { timeoutMs: 30 }
    );
    await expect(timeoutPromise).rejects.toThrow("Timed out");
    expect(bridge.pendingCount).toBe(0);

    const abortController = new AbortController();
    const abortPromise = bridge.sendCommand(
      { includeSnapshot: false, type: "canvas_get_scene" },
      { signal: abortController.signal, timeoutMs: 5000 }
    );
    abortController.abort();
    await expect(abortPromise).rejects.toThrow("aborted");
    expect(bridge.pendingCount).toBe(0);
  });
});

describe("Agent 12-tool suite", () => {
  it("registers and executes all 12 PDF, TTS, and Canvas tools cleanly", async () => {
    const { ctx, commands, createdAnnotations } = buildTestToolContext({
      supportsVision: true,
    });
    const tools = createAgentTools(ctx);

    const toolNames = Object.keys(tools).toSorted();
    expect(toolNames).toEqual([
      "canvas_create_from_mermaid",
      "canvas_get_scene",
      "canvas_upsert_elements",
      "control_tts",
      "create_pdf_annotation",
      "get_document_outline",
      "get_reading_context",
      "inspect_page_visual",
      "navigate_to_location",
      "read_pages",
      "read_section",
      "search_document",
    ]);

    const readingCtxRes = (await tools.get_reading_context.execute?.({})) as {
      source: string;
      context: ReadingContextSnapshot;
    };
    expect(readingCtxRes.source).toBe("live");
    expect(readingCtxRes.context.visiblePages).toEqual([4, 5]);

    const outlineRes = (await tools.get_document_outline.execute?.({})) as {
      sections: SectionNode[];
    };
    expect(outlineRes.sections).toHaveLength(1);
    expect(outlineRes.sections[0]?.id).toBe("sec_attention");

    const pagesRes = (await tools.read_pages.execute?.({
      endPage: 4,
      startPage: 4,
    })) as { pages: { pageNumber: number; blocks: unknown[] }[] };
    expect(pagesRes.pages).toHaveLength(1);
    expect(pagesRes.pages[0]?.blocks).toHaveLength(1);

    const sectionRes = (await tools.read_section.execute?.({
      sectionId: "sec_attention",
    })) as { found: boolean; chunks: DocumentChunk[] };
    expect(sectionRes.found).toBe(true);
    expect(sectionRes.chunks).toHaveLength(1);
    expect(sectionRes.chunks[0]?.chunkId).toBe("chunk_1");

    const searchRes = (await tools.search_document.execute?.({
      mode: "hybrid",
      query: "dot product",
    })) as { resultCount: number; results: SearchResultChunk[] };
    expect(searchRes.resultCount).toBe(1);
    expect(searchRes.results[0]?.chunkId).toBe("chunk_1");

    const visualRes = (await tools.inspect_page_visual.execute?.({
      pageNumber: 4,
      regionBbox: { h: 0.3, w: 0.5, x: 0.1, y: 0.2 },
    })) as { ok: boolean; analysis: string; thumbnailPngBase64: string };
    expect(visualRes.ok).toBe(true);
    expect(visualRes.analysis).toContain("Page 4");
    expect(visualRes.thumbnailPngBase64.length).toBeGreaterThan(10);

    const navRes = (await tools.navigate_to_location.execute?.({
      flashHighlight: true,
      pageNumber: 4,
      sentenceId: "s_401",
    })) as { ok: boolean; pageNumber: number };
    expect(navRes.ok).toBe(true);
    expect(navRes.pageNumber).toBe(4);

    const annRes = (await tools.create_pdf_annotation.execute?.({
      color: "emerald",
      note: "Core attention equation",
      pageNumber: 4,
      sentenceIds: ["s_401"],
    })) as { ok: boolean; annotation: PdfAnnotation };
    expect(annRes.ok).toBe(true);
    expect(createdAnnotations).toHaveLength(1);
    expect(annRes.annotation.rects).toHaveLength(1);
    expect(annRes.annotation.author).toBe("agent");

    const ttsRes = (await tools.control_tts.execute?.({
      action: "jump",
      sentenceId: "s_401",
    })) as { ok: boolean; action: string };
    expect(ttsRes.ok).toBe(true);
    expect(ttsRes.action).toBe("jump");

    const sceneRes = (await tools.canvas_get_scene.execute?.({
      includeSnapshot: false,
    })) as { ok: boolean; scene: { boardName: string } };
    expect(sceneRes.ok).toBe(true);
    expect(sceneRes.scene.boardName).toBe("Main Concept Map");

    const upsertRes = (await tools.canvas_upsert_elements.execute?.({
      elements: [
        {
          kind: "sticky",
          label: "Why sqrt(d_k)?",
          pdfAnchor: { pageNumber: 4, sentenceIds: ["s_401"] },
        },
      ],
      layoutHint: "auto",
      reveal: true,
    })) as { ok: boolean; upsertedCount: number; reveal: boolean };
    expect(upsertRes.ok).toBe(true);
    expect(upsertRes.upsertedCount).toBe(1);
    expect(upsertRes.reveal).toBe(true);

    const mermaidRes = (await tools.canvas_create_from_mermaid.execute?.({
      anchorPage: 4,
      anchorSectionTitle: "3.2 Scaled Dot-Product Attention",
      mermaidCode: "flowchart LR\nQ --> MatMul\nK --> MatMul\nMatMul --> Scale",
      reveal: true,
      title: "Scaled Dot-Product Flow",
    })) as { ok: boolean; openCanvasAction: boolean; anchorPage: number };
    expect(mermaidRes.ok).toBe(true);
    expect(mermaidRes.openCanvasAction).toBe(true);
    expect(mermaidRes.anchorPage).toBe(4);

    const commandTypes = commands.map((c) => c.type);
    expect(commandTypes).toContain("inspect_page_visual");
    expect(commandTypes).toContain("navigate_to_location");
    expect(commandTypes).toContain("annotation_created");
    expect(commandTypes).toContain("control_tts");
    expect(commandTypes).toContain("canvas_get_scene");
    expect(commandTypes).toContain("canvas_upsert_elements");
    expect(commandTypes).toContain("canvas_create_from_mermaid");
  });

  it("returns a clear warning from inspect_page_visual when active models lack vision", async () => {
    const { ctx, commands } = buildTestToolContext({ supportsVision: false });
    const tools = createAgentTools(ctx);

    const visualRes = (await tools.inspect_page_visual.execute?.({
      pageNumber: 4,
    })) as { ok: boolean; visionSupported: boolean; warning: string };

    expect(visualRes.ok).toBe(false);
    expect(visualRes.visionSupported).toBe(false);
    expect(visualRes.warning).toContain("supports vision");
    expect(commands).toHaveLength(0);
  });
});

describe("Model discovery & Agent prompt formatting", () => {
  it("discovers Ollama and LM Studio models and classifies embedding models", async () => {
    const mockFetch = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/tags")) {
        return Promise.resolve(
          Response.json(
            {
              models: [
                { details: { family: "llama" }, name: "llama3.2:latest" },
                {
                  details: { family: "nomic-bert" },
                  name: "nomic-embed-text:latest",
                },
              ],
            },
            { status: 200 }
          )
        );
      }
      if (url.endsWith("/v1/models")) {
        return Promise.resolve(
          Response.json(
            {
              data: [
                { id: "qwen2.5-coder-7b" },
                { id: "text-embedding-bge-small" },
              ],
            },
            { status: 200 }
          )
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    }) as typeof fetch;

    const models = await discoverLocalModels({
      fetchImpl: mockFetch,
      timeoutMs: 500,
    });
    expect(models).toHaveLength(4);
    expect(
      models.find((m) => m.modelId === "nomic-embed-text:latest")?.isEmbedding
    ).toBe(true);
    expect(
      models.find((m) => m.modelId === "llama3.2:latest")?.isEmbedding
    ).toBe(false);
    expect(
      models.find((m) => m.modelId === "text-embedding-bge-small")?.isEmbedding
    ).toBe(true);
  });

  it("formats reading context and system instructions with clickable citation syntax", () => {
    const instructions = buildAgentSystemInstructions(SAMPLE_READING_CONTEXT);
    expect(instructions).toContain("pdf://doc/page/14?sentence=s_418");
    expect(instructions).toContain("read_section");
    expect(instructions).toContain("inspect_page_visual");
    expect(instructions).toContain("canvas_create_from_mermaid");

    const block = formatReadingContextBlock(
      SAMPLE_READING_CONTEXT,
      undefined,
      true
    );
    expect(block).toContain("Visible Pages: 4, 5");
    expect(block).toContain("s_401");
    expect(block).toContain("sqrt(d_k)");
    expect(block).toContain("does not support vision");
  });
});
