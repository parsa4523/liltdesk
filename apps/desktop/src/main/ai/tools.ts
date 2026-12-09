import { createTool } from "@mastra/core/tools";
import { generateText } from "ai";
import { z } from "zod";

import { NormalizedRectSchema } from "../../shared/ipc";
import type {
  ModelProfileConfig,
  ReadingContextSnapshot,
  SearchMode,
  SearchResultChunk,
} from "../../shared/types/ai";
import type {
  CanvasSceneSummary,
  CanvasUpsertNodeSpec,
  PdfAnchor,
} from "../../shared/types/canvas";
import type {
  AnnotationColor,
  DocumentBlock,
  DocumentChunk,
  NormalizedRect,
  OutlineItem,
  PageRecord,
  PdfAnnotation,
  SectionNode,
  SentenceSpan,
} from "../../shared/types/document";
import type { AgentUiBridge } from "./agent-bridge";
import { createLanguageModel } from "./model-factory";

const MAX_PAGES_PER_READ = 15;
const DEFAULT_SEARCH_LIMIT = 8;
const BASE64_DATA_URL_PREFIX = /^data:image\/[a-zA-Z0-9.+-]+;base64,/u;

export interface VisualInspectionParams {
  imageBase64: string;
  pageNumber: number;
  question?: string;
  regionBbox?: NormalizedRect;
  visionModel: ModelProfileConfig;
  apiKey?: string;
  abortSignal?: AbortSignal;
}

export interface AgentToolContext {
  documentHash: string;
  readingContext: ReadingContextSnapshot;
  getDocumentOutline: () => Promise<{
    outline: OutlineItem[];
    sections: SectionNode[];
  }>;
  getPages: (
    startPage: number,
    endPage: number
  ) => Promise<{
    pages: PageRecord[];
    blocks: DocumentBlock[];
    sentences: SentenceSpan[];
  }>;
  getSectionContent: (sectionId: string) => Promise<{
    section: SectionNode | null;
    childSections: SectionNode[];
    chunks: DocumentChunk[];
  }>;
  searchDocument: (params: {
    query: string;
    mode: SearchMode;
    sectionId?: string;
    currentPage?: number;
    limit?: number;
  }) => Promise<SearchResultChunk[]>;
  createAnnotation: (input: {
    documentHash: string;
    pageNumber: number;
    sentenceIds: string[];
    rects: NormalizedRect[];
    color: AnnotationColor;
    note?: string;
    quote?: string;
    author: "agent";
  }) => Promise<PdfAnnotation>;
  getSentencesByIds: (sentenceIds: string[]) => Promise<SentenceSpan[]>;
  uiBridge: AgentUiBridge;
  getVisionConfig: () => {
    chatModel: ModelProfileConfig;
    visionModel: ModelProfileConfig;
    visionApiKey?: string;
    chatApiKey?: string;
  };
  analyzeVisualImage?: (params: VisualInspectionParams) => Promise<string>;
  abortSignal?: AbortSignal;
}

const PdfAnchorSchema = z.object({
  excerpt: z.string().optional(),
  pageNumber: z.number().int().min(1),
  sectionTitle: z.string().optional(),
  sentenceIds: z.array(z.string()).optional(),
});

const CanvasUpsertNodeSpecSchema = z.object({
  backgroundColor: z.string().optional(),
  fromId: z.string().optional(),
  groupId: z.string().optional(),
  height: z.number().optional(),
  id: z.string().optional(),
  kind: z.enum(["rectangle", "ellipse", "diamond", "sticky", "text", "arrow"]),
  label: z.string().optional(),
  pdfAnchor: PdfAnchorSchema.optional(),
  strokeColor: z.string().optional(),
  toId: z.string().optional(),
  width: z.number().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
});

const AnnotationColorSchema = z.enum([
  "amber",
  "sky",
  "emerald",
  "rose",
  "violet",
]);

const stripDataUrlPrefix = (base64: string): string =>
  base64.replace(BASE64_DATA_URL_PREFIX, "");

const resolveActiveVisionProfile = (
  config: ReturnType<AgentToolContext["getVisionConfig"]>
): { model: ModelProfileConfig | null; apiKey?: string } => {
  if (config.visionModel.supportsVision) {
    return { apiKey: config.visionApiKey, model: config.visionModel };
  }
  if (config.chatModel.supportsVision) {
    return { apiKey: config.chatApiKey, model: config.chatModel };
  }
  return { model: null };
};

const defaultAnalyzeVisualImage = async (
  params: VisualInspectionParams
): Promise<string> => {
  const model = createLanguageModel(params.visionModel, params.apiKey);
  const cleanBase64 = stripDataUrlPrefix(params.imageBase64);
  const promptText = params.question
    ? `Inspect this rendered image from page ${params.pageNumber} of a PDF document and answer: ${params.question}. Transcribe any equations in clean LaTeX, describe axes/labels/trends in charts or diagrams precisely, and note any figure/table captions.`
    : `Inspect this rendered image from page ${params.pageNumber} of a PDF document. Precisely transcribe any equations or formulas in LaTeX, describe diagrams/plots/tables (axes, labels, components, relationships), and capture captions or annotations.`;

  const result = await generateText({
    abortSignal: params.abortSignal,
    messages: [
      {
        content: [
          { text: promptText, type: "text" },
          {
            image: Buffer.from(cleanBase64, "base64"),
            mediaType: "image/png",
            type: "image",
          },
        ],
        role: "user",
      },
    ],
    model,
    temperature: params.visionModel.temperature ?? 0.2,
  });

  return result.text;
};

export const createAgentTools = (ctx: AgentToolContext) => {
  const get_reading_context = createTool({
    description:
      "Fetch the live reading context: visible PDF pages, active TTS playback state and surrounding sentences, current user text selection, and active canvas summary.",
    execute: async () => {
      try {
        const live = await ctx.uiBridge.sendCommand<ReadingContextSnapshot>(
          { type: "get_reading_context" },
          { signal: ctx.abortSignal }
        );
        return {
          context: live ?? ctx.readingContext,
          source: "live" as const,
        };
      } catch {
        return {
          context: ctx.readingContext,
          source: "snapshot" as const,
        };
      }
    },
    id: "get_reading_context",
    inputSchema: z.object({}),
  });

  const get_document_outline = createTool({
    description:
      "Return the document's full Table of Contents (TOC) and hierarchical section tree with section IDs, page ranges, and token counts.",
    execute: async () => {
      const { outline, sections } = await ctx.getDocumentOutline();
      return {
        documentTitle: ctx.readingContext.documentTitle,
        outline,
        sections: sections.map((section) => ({
          id: section.id,
          level: section.level,
          pageEnd: section.pageEnd,
          pageStart: section.pageStart,
          parentId: section.parentId,
          summary: section.summary,
          title: section.title,
          tokenCount: section.tokenCount,
        })),
        totalPages: ctx.readingContext.totalPages,
      };
    },
    id: "get_document_outline",
    inputSchema: z.object({}),
  });

  const read_pages = createTool({
    description:
      "Read exact verbatim text, block types (heading, body, math, caption, code, table, etc.), and sentence IDs across a contiguous page range for sequential comprehension.",
    execute: async (inputData) => {
      const rawStart = Math.min(inputData.startPage, inputData.endPage);
      const rawEnd = Math.max(inputData.startPage, inputData.endPage);
      const clampedEnd = Math.min(
        rawEnd,
        rawStart + MAX_PAGES_PER_READ - 1,
        Math.max(1, ctx.readingContext.totalPages)
      );
      const truncated = rawEnd > clampedEnd;

      const { pages, blocks, sentences } = await ctx.getPages(
        rawStart,
        clampedEnd
      );

      const blocksByPage = new Map<number, DocumentBlock[]>();
      for (const block of blocks) {
        const list = blocksByPage.get(block.pageNumber);
        if (list) {
          list.push(block);
        } else {
          blocksByPage.set(block.pageNumber, [block]);
        }
      }

      const sentencesByPage = new Map<number, SentenceSpan[]>();
      for (const sentence of sentences) {
        const list = sentencesByPage.get(sentence.pageNumber);
        if (list) {
          list.push(sentence);
        } else {
          sentencesByPage.set(sentence.pageNumber, [sentence]);
        }
      }

      return {
        endPage: clampedEnd,
        pages: pages.map((page) => ({
          blocks: (blocksByPage.get(page.pageNumber) ?? []).map((block) => ({
            id: block.id,
            sectionId: block.sectionId,
            text: block.text,
            type: block.type,
          })),
          pageNumber: page.pageNumber,
          sentences: (sentencesByPage.get(page.pageNumber) ?? []).map(
            (sentence) => ({
              blockType: sentence.blockType,
              id: sentence.id,
              sectionId: sentence.sectionId,
              text: sentence.rawText,
            })
          ),
          sourceType: page.sourceType,
        })),
        startPage: rawStart,
        truncated,
      };
    },
    id: "read_pages",
    inputSchema: z.object({
      endPage: z.number().int().min(1),
      startPage: z.number().int().min(1),
    }),
  });

  const read_section = createTool({
    description:
      "Hierarchical retrieval step: return every chunk belonging to a section (or subsection) from the structural index when a question requires full section context rather than a single paragraph.",
    execute: async (inputData) => {
      const { section, childSections, chunks } = await ctx.getSectionContent(
        inputData.sectionId
      );

      if (!section && chunks.length === 0) {
        return {
          childSections: [],
          chunks: [],
          found: false,
          message: `No section or chunks found for sectionId "${inputData.sectionId}". Call get_document_outline to list valid section IDs.`,
          sectionId: inputData.sectionId,
        };
      }

      return {
        childSections,
        chunks: chunks.map((chunk) => ({
          blockTypes: chunk.blockTypes,
          chunkId: chunk.chunkId,
          pageEnd: chunk.pageEnd,
          pageStart: chunk.pageStart,
          sectionId: chunk.sectionId,
          sectionPath: chunk.sectionPath,
          sentenceIds: chunk.sentenceIds,
          text: chunk.text,
          tokenCount: chunk.tokenCount,
        })),
        found: true,
        section,
        sectionId: inputData.sectionId,
      };
    },
    id: "read_section",
    inputSchema: z.object({
      sectionId: z.string().min(1),
    }),
  });

  const search_document = createTool({
    description:
      "Search the PDF using hybrid (BM25 lexical + vector semantic with optional reranking), lexical-only (exact symbols/acronyms/equations), or semantic-only search. Returns matching chunks with page numbers, sentence IDs, and scores.",
    execute: async (inputData) => {
      const mode: SearchMode = inputData.mode ?? "hybrid";
      const results = await ctx.searchDocument({
        currentPage: ctx.readingContext.visiblePages[0],
        limit: inputData.limit ?? DEFAULT_SEARCH_LIMIT,
        mode,
        query: inputData.query,
        sectionId: inputData.sectionId,
      });

      return {
        mode,
        query: inputData.query,
        resultCount: results.length,
        results,
        sectionId: inputData.sectionId,
      };
    },
    id: "search_document",
    inputSchema: z.object({
      limit: z.number().int().min(1).max(20).optional(),
      mode: z.enum(["hybrid", "lexical", "semantic"]).default("hybrid"),
      query: z.string().min(1),
      sectionId: z.string().optional(),
    }),
  });

  const inspect_page_visual = createTool({
    description:
      "Render a PDF page (or cropped normalized regionBbox) as PNG and inspect it with a vision-capable model. Essential for figures, plots, architecture diagrams, tables, and complex LaTeX equations.",
    execute: async (inputData) => {
      const { model: activeVisionModel, apiKey: activeVisionApiKey } =
        resolveActiveVisionProfile(ctx.getVisionConfig());

      if (!activeVisionModel) {
        return {
          ok: false,
          pageNumber: inputData.pageNumber,
          regionBbox: inputData.regionBbox,
          visionSupported: false,
          warning:
            "Visual inspection is unavailable because neither the configured Vision model nor the active Chat model supports vision inputs. Switch to a vision-capable model in Settings, or use read_pages to inspect extracted text and captions.",
        };
      }

      const rendered = await ctx.uiBridge.sendCommand<{
        pngBase64: string;
        width?: number;
        height?: number;
      }>(
        {
          pageNumber: inputData.pageNumber,
          regionBbox: inputData.regionBbox,
          type: "inspect_page_visual",
        },
        { signal: ctx.abortSignal }
      );

      if (!rendered?.pngBase64) {
        return {
          ok: false,
          pageNumber: inputData.pageNumber,
          regionBbox: inputData.regionBbox,
          visionSupported: true,
          warning: `Renderer could not capture an image for page ${inputData.pageNumber}.`,
        };
      }

      const analyzer = ctx.analyzeVisualImage ?? defaultAnalyzeVisualImage;
      const analysis = await analyzer({
        abortSignal: ctx.abortSignal,
        apiKey: activeVisionApiKey,
        imageBase64: rendered.pngBase64,
        pageNumber: inputData.pageNumber,
        question: inputData.question,
        regionBbox: inputData.regionBbox,
        visionModel: activeVisionModel,
      });

      return {
        analysis,
        height: rendered.height,
        ok: true,
        pageNumber: inputData.pageNumber,
        regionBbox: inputData.regionBbox,
        thumbnailPngBase64: stripDataUrlPrefix(rendered.pngBase64),
        visionSupported: true,
        width: rendered.width,
      };
    },
    id: "inspect_page_visual",
    inputSchema: z.object({
      pageNumber: z.number().int().min(1),
      question: z.string().optional(),
      regionBbox: NormalizedRectSchema.optional(),
    }),
  });

  const navigate_to_location = createTool({
    description:
      "Scroll the PDF viewport to a target page and optionally flash-highlight a specific sentence.",
    execute: async (inputData) => {
      await ctx.uiBridge.sendCommand(
        {
          flashHighlight: inputData.flashHighlight ?? true,
          pageNumber: inputData.pageNumber,
          sentenceId: inputData.sentenceId,
          type: "navigate_to_location",
        },
        { signal: ctx.abortSignal }
      );

      return {
        flashHighlight: inputData.flashHighlight ?? true,
        ok: true,
        pageNumber: inputData.pageNumber,
        sentenceId: inputData.sentenceId,
      };
    },
    id: "navigate_to_location",
    inputSchema: z.object({
      flashHighlight: z.boolean().optional().default(true),
      pageNumber: z.number().int().min(1),
      sentenceId: z.string().optional(),
    }),
  });

  const create_pdf_annotation = createTool({
    description:
      "Create a persistent, user-visible highlight or margin note anchored to one or more sentence IDs on a PDF page.",
    execute: async (inputData) => {
      const matchedSentences = await ctx.getSentencesByIds(
        inputData.sentenceIds
      );
      const rects: NormalizedRect[] = [];
      const quoteParts: string[] = [];

      for (const sentence of matchedSentences) {
        for (const rect of sentence.rects) {
          rects.push(rect);
        }
        if (sentence.rawText.trim()) {
          quoteParts.push(sentence.rawText.trim());
        }
      }

      const quote = quoteParts.length > 0 ? quoteParts.join(" ") : undefined;
      const annotation = await ctx.createAnnotation({
        author: "agent",
        color: inputData.color ?? "amber",
        documentHash: ctx.documentHash,
        note: inputData.note,
        pageNumber: inputData.pageNumber,
        quote,
        rects,
        sentenceIds: inputData.sentenceIds,
      });

      try {
        await ctx.uiBridge.sendCommand(
          {
            annotation,
            type: "annotation_created",
          },
          { signal: ctx.abortSignal }
        );
      } catch {
        // Annotation is already persisted; UI refresh failure should not fail the tool
      }

      return {
        annotation,
        ok: true,
      };
    },
    id: "create_pdf_annotation",
    inputSchema: z.object({
      color: AnnotationColorSchema.default("amber"),
      note: z.string().optional(),
      pageNumber: z.number().int().min(1),
      sentenceIds: z.array(z.string().min(1)).min(1),
    }),
  });

  const control_tts = createTool({
    description:
      "Control synchronized TTS reading playback: play, pause, resume, jump to a specific sentenceId, or speak a brief explanation aloud.",
    execute: async (inputData) => {
      const reply = await ctx.uiBridge.sendCommand<
        Record<string, unknown> | undefined
      >(
        {
          action: inputData.action,
          sentenceId: inputData.sentenceId,
          text: inputData.text,
          type: "control_tts",
        },
        { signal: ctx.abortSignal }
      );

      return {
        action: inputData.action,
        ok: true,
        sentenceId: inputData.sentenceId,
        status: reply ?? { executed: true },
      };
    },
    id: "control_tts",
    inputSchema: z.object({
      action: z.enum(["play", "pause", "resume", "jump", "speak_explanation"]),
      sentenceId: z.string().optional(),
      text: z.string().optional(),
    }),
  });

  const canvas_get_scene = createTool({
    description:
      "Read structured nodes, arrows/connections, pdfAnchors, and selected elements from the active concept canvas, plus an optional PNG visual snapshot. Does NOT force-open a hidden canvas.",
    execute: async (inputData) => {
      const scene = await ctx.uiBridge.sendCommand<CanvasSceneSummary>(
        {
          includeSnapshot: inputData.includeSnapshot ?? false,
          type: "canvas_get_scene",
        },
        { signal: ctx.abortSignal }
      );

      return {
        ok: true,
        scene,
      };
    },
    id: "canvas_get_scene",
    inputSchema: z.object({
      includeSnapshot: z.boolean().default(false),
    }),
  });

  const canvas_upsert_elements = createTool({
    description:
      "Add or update concept nodes, sticky notes, text labels, or arrows on the active concept canvas in collision-free space. Auto-reveals the canvas by default (reveal: true).",
    execute: async (inputData) => {
      const elements: CanvasUpsertNodeSpec[] = inputData.elements.map(
        (element) => ({
          ...element,
          pdfAnchor: element.pdfAnchor as PdfAnchor | undefined,
        })
      );
      const reveal = inputData.reveal ?? true;

      const reply = await ctx.uiBridge.sendCommand<
        Record<string, unknown> | undefined
      >(
        {
          input: {
            elements,
            layoutHint: inputData.layoutHint,
            reveal,
            title: inputData.title,
          },
          type: "canvas_upsert_elements",
        },
        { signal: ctx.abortSignal }
      );

      return {
        canvasResult: reply ?? { applied: true },
        ok: true,
        reveal,
        title: inputData.title,
        upsertedCount: elements.length,
      };
    },
    id: "canvas_upsert_elements",
    inputSchema: z.object({
      elements: z.array(CanvasUpsertNodeSpecSchema).min(1),
      layoutHint: z.enum(["auto", "horizontal", "vertical", "grid"]).optional(),
      reveal: z.boolean().optional().default(true),
      title: z.string().optional(),
    }),
  });

  const canvas_create_from_mermaid = createTool({
    description:
      "Convert Mermaid syntax (flowchart, sequence diagram, mindmap, ER diagram) into native editable Excalidraw canvas elements anchored to a PDF page/section, and auto-reveal the canvas by default.",
    execute: async (inputData) => {
      const reveal = inputData.reveal ?? true;

      const reply = await ctx.uiBridge.sendCommand<
        Record<string, unknown> | undefined
      >(
        {
          input: {
            anchorPage: inputData.anchorPage,
            anchorSectionTitle: inputData.anchorSectionTitle,
            mermaidCode: inputData.mermaidCode,
            reveal,
            title: inputData.title,
          },
          type: "canvas_create_from_mermaid",
        },
        { signal: ctx.abortSignal }
      );

      return {
        anchorPage: inputData.anchorPage,
        anchorSectionTitle: inputData.anchorSectionTitle,
        canvasResult: reply ?? { applied: true },
        ok: true,
        openCanvasAction: true,
        reveal,
        title: inputData.title,
      };
    },
    id: "canvas_create_from_mermaid",
    inputSchema: z.object({
      anchorPage: z.number().int().min(1).optional(),
      anchorSectionTitle: z.string().optional(),
      mermaidCode: z.string().min(1),
      reveal: z.boolean().optional().default(true),
      title: z.string().optional(),
    }),
  });

  return {
    canvas_create_from_mermaid,
    canvas_get_scene,
    canvas_upsert_elements,
    control_tts,
    create_pdf_annotation,
    get_document_outline,
    get_reading_context,
    inspect_page_visual,
    navigate_to_location,
    read_pages,
    read_section,
    search_document,
  };
};

export type AgentToolSet = ReturnType<typeof createAgentTools>;
