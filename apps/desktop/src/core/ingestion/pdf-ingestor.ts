import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type {
  PDFDocumentProxy,
  PDFPageProxy,
  StructTreeContent,
  StructTreeNode,
  TextItem,
  TextMarkedContent,
} from "pdfjs-dist/types/src/display/api";

import type {
  DocumentBlock,
  IngestionProgressEvent,
  NormalizedRect,
  OutlineItem,
  PageRecord,
  ParsedDocument,
  SectionNode,
  SentenceSpan,
} from "../../shared/types/document";
import type { OcrProvider, OcrResult } from "../../shared/types/ocr";
import type { PronunciationEntry } from "../../shared/types/tts";
import { buildDocumentChunks, estimateTokenCount } from "./chunker";
import {
  listDoclingRegions,
  orderByDoclingReadingOrder,
} from "./docling-layout";
import type { RawPageInput, RawTextFragment } from "./layout-analyzer";
import { analyzeDocumentLayout, ocrResultToRawPage } from "./layout-analyzer";
import { ensureLayoutModel } from "./layout-model";

export interface IngestPdfOptions {
  dictionary?: PronunciationEntry[];
  filePath: string;
  /**
   * Controls whether Docling ML layout detection runs synchronously during
   * `ingestPdfFile` (`"blocking"`, default) or is skipped so the caller can
   * return the PDF immediately and refine reading order in the background
   * via `refinePdfWithDocling` (`"skip"`).
   */
  layoutMode?: "blocking" | "skip";
  /**
   * Directory the Docling layout model lives in (`<layoutModelsDir>/layout/`).
   * When omitted, or when the model is missing and cannot be fetched, ingestion
   * falls back to the geometric reading order.
   */
  layoutModelsDir?: string;
  /**
   * Optional per-document timeout (seconds) for Docling layout analysis.
   * Defaults to 120 seconds so oversized PDFs return partial results instead
   * of monopolizing background CPU indefinitely.
   */
  layoutTimeoutSeconds?: number;
  ocrProvider?: OcrProvider;
  onProgress?: (event: IngestionProgressEvent) => void;
  renderPageForOcr?: (pageNumber: number) => Promise<Uint8Array>;
}

export interface FastIngestionResult {
  document: ParsedDocument;
  /** True when at least one page lacks a native PDF structure tree and can benefit from Docling. */
  needsLayoutRefinement: boolean;
  pdfOutline: OutlineItem[];
  rawPages: RawPageInput[];
}

interface PdfOutlineNodeLike {
  dest: string | unknown[] | null;
  items?: PdfOutlineNodeLike[];
  title: string;
}

interface PageExtractionOutcome {
  needsOcr: boolean;
  ocrCompleted: boolean;
  pageNumber: number;
  rawPage: RawPageInput;
}

const WHITESPACE_RE = /\s+/gu;
const BOLD_FONT_RE = /bold|black|heavy|semibold|demi|cmbx|\bbx\b/iu;
const ITALIC_FONT_RE = /italic|oblique|slant|cmti|\bti\b/iu;
const MONO_FONT_RE =
  /mono|courier|consolas|menlo|fira\s*code|source\s*code|inconsolata|cmtt|\btt\b/iu;
const PDF_EXT_RE = /\.pdf$/iu;
const NORMAL_READABLE_CHAR_RE =
  /[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u2000-\u206F\u2190-\u22FF.,;:!?'"()[\]{}\-–—/+*=<>%$@#&~`^_|\\]/u;

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
};

const isTextItem = (item: TextItem | TextMarkedContent): item is TextItem =>
  "str" in item;

const isStructTreeNode = (
  node: StructTreeNode | StructTreeContent
): node is StructTreeNode => "children" in node && Array.isArray(node.children);

const isPrivateOrControlCode = (code: number): boolean =>
  (code >= 0xe0_00 && code <= 0xf8_ff) ||
  (code >= 0x00_00 && code <= 0x00_1f) ||
  (code >= 0x00_7f && code <= 0x00_9f);

/**
 * Computes a streaming SHA-256 hex digest of a PDF file on disk.
 */
export const computeFileSha256 = async (filePath: string): Promise<string> => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
};

/**
 * Detects whether a parsed PDF page requires OCR based on low selectable text
 * density or garbled ToUnicode CMap artifacts (replacement characters, private
 * use glyphs, control characters, or unreadable symbol noise).
 */
export const detectNeedsOcr = (
  fragments: RawTextFragment[],
  pageWidth: number,
  pageHeight: number
): boolean => {
  let nonWsChars = 0;
  let replacementChars = 0;
  let privateOrControlChars = 0;
  let normalReadableChars = 0;

  for (const frag of fragments) {
    const compact = frag.text.replaceAll(WHITESPACE_RE, "");
    for (const ch of compact) {
      nonWsChars += 1;
      const code = ch.codePointAt(0) ?? 0;
      if (code === 0xff_fd) {
        replacementChars += 1;
      } else if (isPrivateOrControlCode(code)) {
        privateOrControlChars += 1;
      } else if (NORMAL_READABLE_CHAR_RE.test(ch)) {
        normalReadableChars += 1;
      }
    }
  }

  if (nonWsChars < 15 && pageWidth * pageHeight > 0) {
    return true;
  }

  if (nonWsChars === 0) {
    return false;
  }

  if (replacementChars >= 3 || replacementChars / nonWsChars >= 0.05) {
    return true;
  }

  if (privateOrControlChars / nonWsChars >= 0.15) {
    return true;
  }

  return nonWsChars >= 40 && normalReadableChars / nonWsChars < 0.35;
};

const collectStructTreeOrder = (
  root: StructTreeNode | null | undefined
): Map<string, { order: number; role: string }> => {
  const orderMap = new Map<string, { order: number; role: string }>();
  if (!root) {
    return orderMap;
  }

  let nextOrder = 0;

  const walk = (node: StructTreeNode, parentRole: string): void => {
    const role = node.role || parentRole;
    for (const child of node.children) {
      if (isStructTreeNode(child)) {
        walk(child, role);
      } else if (child.id && !orderMap.has(child.id)) {
        orderMap.set(child.id, { order: nextOrder, role });
        nextOrder += 1;
      }
    }
  };

  walk(root, root.role || "Document");
  return orderMap;
};

const multiplyTransform = (m1: number[], m2: number[]): number[] => {
  const [a1 = 1, b1 = 0, c1 = 0, d1 = 1, e1 = 0, f1 = 0] = m1;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = m2;

  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
};

const updateMcidStack = (stack: string[], item: TextMarkedContent): void => {
  if (item.type === "beginMarkedContentProps") {
    stack.push(item.id ?? "");
  } else if (item.type === "beginMarkedContent") {
    stack.push("");
  } else if (item.type === "endMarkedContent") {
    stack.pop();
  }
};

const findActiveMcid = (stack: string[]): string | undefined => {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const candidate = stack[i];
    if (candidate && candidate.length > 0) {
      return candidate;
    }
  }
  return undefined;
};

const buildFragmentFromTextItem = (
  item: TextItem,
  viewportTransform: number[],
  pageWidth: number,
  pageHeight: number,
  fontFamily: string,
  activeMcid: string | undefined,
  structInfo: { order: number; role: string } | undefined
): RawTextFragment => {
  const rawTransform = item.transform.map((v) =>
    typeof v === "number" ? v : 0
  );
  const tx = multiplyTransform(viewportTransform, rawTransform);
  const fontSize =
    Math.hypot(tx[2] ?? 0, tx[3] ?? 0) ||
    Math.hypot(tx[0] ?? 0, tx[1] ?? 0) ||
    item.height ||
    10;

  const itemHeight = item.height > 0 ? item.height : fontSize;
  const itemWidth =
    item.width > 0 ? item.width : Math.max(1, item.str.length * fontSize * 0.5);

  const vx = tx[4] ?? 0;
  const vy = tx[5] ?? 0;
  const bbox: NormalizedRect = {
    h: clamp01(itemHeight / pageHeight),
    w: clamp01(itemWidth / pageWidth),
    x: clamp01(vx / pageWidth),
    y: clamp01((vy - itemHeight) / pageHeight),
  };

  const fontDesc = `${item.fontName} ${fontFamily}`;

  return {
    bbox,
    fontName: item.fontName,
    fontSize,
    isBold: BOLD_FONT_RE.test(fontDesc),
    isItalic: ITALIC_FONT_RE.test(fontDesc),
    isMonospace: MONO_FONT_RE.test(fontDesc),
    mcid: activeMcid,
    structOrder: structInfo?.order,
    structRole: structInfo?.role,
    text: item.str,
  };
};

const extractNativePageFragments = async (
  page: PDFPageProxy,
  pageNumber: number
): Promise<{
  needsOcr: boolean;
  rawPage: RawPageInput;
}> => {
  const viewport = page.getViewport({ scale: 1 });
  const width = viewport.width || 612;
  const height = viewport.height || 792;
  const rotation = viewport.rotation || 0;

  const textContent = await page.getTextContent({
    includeMarkedContent: true,
  });

  let structOrderMap = new Map<string, { order: number; role: string }>();
  try {
    const structTree = await page.getStructTree();
    structOrderMap = collectStructTreeOrder(structTree);
  } catch {
    // Untagged or malformed structure tree: fall back cleanly to geometric XY-cut
  }

  const mcidStack: string[] = [];
  const fragments: RawTextFragment[] = [];

  for (const item of textContent.items) {
    if (!isTextItem(item)) {
      updateMcidStack(mcidStack, item);
      continue;
    }

    if (item.str.trim().length === 0) {
      continue;
    }

    const activeMcid = findActiveMcid(mcidStack);
    const structInfo = activeMcid ? structOrderMap.get(activeMcid) : undefined;
    const style = textContent.styles[item.fontName];

    fragments.push(
      buildFragmentFromTextItem(
        item,
        viewport.transform,
        width,
        height,
        style?.fontFamily ?? "",
        activeMcid,
        structInfo
      )
    );
  }

  return {
    needsOcr: detectNeedsOcr(fragments, width, height),
    rawPage: {
      fragments,
      height,
      pageNumber,
      rotation,
      sourceType: "native_text",
      width,
    },
  };
};

const resolveOutlineDestPage = async (
  pdfDoc: PDFDocumentProxy,
  dest: string | unknown[] | null
): Promise<number> => {
  if (!dest) {
    return 1;
  }

  try {
    let explicitDest: unknown[] | null = null;
    if (typeof dest === "string") {
      const resolved = await pdfDoc.getDestination(dest);
      explicitDest = Array.isArray(resolved) ? resolved : null;
    } else if (Array.isArray(dest)) {
      explicitDest = dest;
    }

    const ref = explicitDest?.[0];
    if (typeof ref === "number") {
      return Math.max(1, ref + 1);
    }
    if (ref !== undefined && ref !== null && typeof ref === "object") {
      const pageIndex = await pdfDoc.getPageIndex(
        ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]
      );
      return Math.max(1, pageIndex + 1);
    }
  } catch {
    // Fallback to page 1 when destination cannot be resolved
  }

  return 1;
};

const extractOutline = async (
  pdfDoc: PDFDocumentProxy
): Promise<OutlineItem[]> => {
  let rawOutline: PdfOutlineNodeLike[] | null = null;
  try {
    rawOutline = (await pdfDoc.getOutline()) as PdfOutlineNodeLike[] | null;
  } catch {
    return [];
  }

  if (!rawOutline || rawOutline.length === 0) {
    return [];
  }

  let counter = 0;

  const convertNode = async (
    node: PdfOutlineNodeLike,
    level: number
  ): Promise<OutlineItem> => {
    const id = `outline_${counter}`;
    counter += 1;
    const [pageNumber, children] = await Promise.all([
      resolveOutlineDestPage(pdfDoc, node.dest),
      node.items && node.items.length > 0
        ? Promise.all(
            node.items.map((child) =>
              convertNode(child, Math.min(3, level + 1))
            )
          )
        : Promise.resolve<OutlineItem[]>([]),
    ]);
    return {
      children,
      id,
      level,
      pageNumber,
      title: node.title.trim() || "Untitled",
    };
  };

  return Promise.all(rawOutline.map((node) => convertNode(node, 1)));
};

const extractDocumentMetadata = async (
  pdfDoc: PDFDocumentProxy,
  defaultTitle: string
): Promise<{ author?: string; title: string }> => {
  let title = defaultTitle;
  let author: string | undefined;

  try {
    const meta = await pdfDoc.getMetadata();
    const info = meta.info as Record<string, unknown> | undefined;
    if (typeof info?.Title === "string" && info.Title.trim().length > 0) {
      title = info.Title.trim();
    }
    if (typeof info?.Author === "string" && info.Author.trim().length > 0) {
      author = info.Author.trim();
    }
  } catch {
    // Metadata dictionary optional
  }

  return { author, title };
};

const processSinglePdfPage = async (
  pdfDoc: PDFDocumentProxy,
  pageNum: number,
  pageCount: number,
  documentHash: string,
  options: IngestPdfOptions
): Promise<PageExtractionOutcome> => {
  const { ocrProvider, onProgress, renderPageForOcr } = options;

  onProgress?.({
    currentPage: pageNum,
    documentHash,
    message: `Extracting text & structure for page ${pageNum}/${pageCount}`,
    stage: "parsing_pages",
    totalPages: pageCount,
  });

  const page = await pdfDoc.getPage(pageNum);
  const extracted = await extractNativePageFragments(page, pageNum);
  let finalRawPage = extracted.rawPage;
  let { needsOcr } = extracted;
  let ocrCompleted = false;

  if (needsOcr && ocrProvider && renderPageForOcr) {
    onProgress?.({
      currentPage: pageNum,
      documentHash,
      message: `Running OCR on page ${pageNum}/${pageCount}`,
      stage: "ocr",
      totalPages: pageCount,
    });
    const imageBytes = await renderPageForOcr(pageNum);
    const ocrResult = await ocrProvider.recognize(imageBytes);
    finalRawPage = ocrResultToRawPage(
      pageNum,
      extracted.rawPage.width,
      extracted.rawPage.height,
      extracted.rawPage.rotation,
      ocrResult
    );
    needsOcr = false;
    ocrCompleted = true;
  }

  page.cleanup();

  return {
    needsOcr,
    ocrCompleted,
    pageNumber: pageNum,
    rawPage: finalRawPage,
  };
};

export type LayoutOrderOutcome =
  | { reason: string; status: "fallback" }
  | { itemCount: number; partial?: boolean; status: "reordered" };

type DoclingProgressEvent =
  | {
      completed_pages: number;
      kind: "page_completed";
      page_no: number;
      success: boolean;
      total_pages: number;
    }
  | { kind: string };

type DoclingProgressCallback = (event: DoclingProgressEvent) => void;

interface DoclingPipelineOptions {
  documentTimeout?: number;
  geometricTables: boolean;
  headingHierarchy: boolean;
  noOcr: boolean;
  noTableFormer: boolean;
}

interface DoclingPipelineLike {
  convertFileAsync: (
    filePath: string,
    options: { to: string },
    progress?: DoclingProgressCallback | null
  ) => Promise<{ content: string; status: string }>;
}

interface DoclingConvertModule {
  Pipeline?: new (options: DoclingPipelineOptions) => DoclingPipelineLike;
  convertFileAsync: (
    filePath: string,
    options: DoclingPipelineOptions & { to: string },
    progress?: DoclingProgressCallback | null
  ) => Promise<{ content: string; status: string }>;
}

const DEFAULT_DOCLING_TIMEOUT_SECONDS = 120;

let warmDoclingPipeline: {
  modelsHome: string;
  pipeline: DoclingPipelineLike;
  timeoutSeconds: number;
} | null = null;

/**
 * Drops the cached warm `docling.rs` Pipeline instance (call if the model
 * storage directory changes at runtime).
 */
export const resetDoclingPipeline = (): void => {
  warmDoclingPipeline = null;
};

const pagesNeedDoclingOrder = (rawPages: readonly RawPageInput[]): boolean =>
  rawPages.some(
    (page) =>
      page.fragments.length > 0 &&
      !page.fragments.some((fragment) => fragment.structOrder !== undefined)
  );

/**
 * Reads the PDF with Docling's layout model and returns `rawPages` with
 * Docling reading order, semantic region labels, furniture flags, and heading
 * hierarchy levels attached.
 *
 * `docling.rs` must not be imported before this runs: its native loader reads
 * the environment once, so the two variables below have to be in place first.
 * They point at a models directory of the app's choosing, which keeps the
 * lookup independent of the process's working directory.
 *
 * Uses a warm `Pipeline` with `noOcr: true`, `noTableFormer: true`,
 * `geometricTables: true`, `headingHierarchy: true`, and `documentTimeout` so
 * only the lightweight RT-DETR layout pass runs, ONNX weights stay resident
 * across opens, and oversized PDFs return partial results instead of stalling.
 */
const applyDoclingReadingOrder = async (
  filePath: string,
  rawPages: RawPageInput[],
  layoutModelsDir: string | undefined,
  onProgress?: (event: IngestionProgressEvent) => void,
  documentHash = "",
  timeoutSeconds = DEFAULT_DOCLING_TIMEOUT_SECONDS
): Promise<{ orderedPages: RawPageInput[]; outcome: LayoutOrderOutcome }> => {
  if (!layoutModelsDir) {
    return {
      orderedPages: rawPages,
      outcome: {
        reason: "No layout models directory given",
        status: "fallback",
      },
    };
  }

  if (!pagesNeedDoclingOrder(rawPages)) {
    return {
      orderedPages: rawPages,
      outcome: {
        reason: "All pages already have a native PDF structure tree",
        status: "fallback",
      },
    };
  }

  try {
    // Downloads on first use, and verifies the digest of what is already there.
    const modelsHome = await ensureLayoutModel(layoutModelsDir);
    process.env.DOCLING_RS_HOME = modelsHome;
    process.env.DOCLING_RS_MODELS_DIR = path.join(modelsHome, ".models");

    onProgress?.({
      documentHash,
      message: "Refining layout",
      stage: "layout_analysis",
      totalPages: rawPages.length,
    });

    const handleDoclingProgress: DoclingProgressCallback | undefined =
      onProgress
        ? (event) => {
            if (event.kind === "page_completed") {
              const pageEvent = event as Extract<
                DoclingProgressEvent,
                { kind: "page_completed" }
              >;
              onProgress({
                currentPage: pageEvent.completed_pages,
                documentHash,
                message: "Refining layout",
                stage: "layout_analysis",
                totalPages: pageEvent.total_pages,
              });
            }
          }
        : undefined;

    // Loaded only after the variables above are set.
    const docling = (await import(
      /* webpackIgnore: true */
      /* @vite-ignore */
      "docling.rs"
    )) as DoclingConvertModule;

    const pipelineOptions: DoclingPipelineOptions = {
      documentTimeout: timeoutSeconds,
      geometricTables: true,
      headingHierarchy: true,
      noOcr: true,
      noTableFormer: true,
    };

    let result: { content: string; status: string };
    if (typeof docling.Pipeline === "function") {
      if (
        warmDoclingPipeline?.modelsHome !== modelsHome ||
        warmDoclingPipeline.timeoutSeconds !== timeoutSeconds
      ) {
        warmDoclingPipeline = {
          modelsHome,
          pipeline: new docling.Pipeline(pipelineOptions),
          timeoutSeconds,
        };
      }
      result = await warmDoclingPipeline.pipeline.convertFileAsync(
        filePath,
        { to: "json" },
        handleDoclingProgress
      );
    } else {
      result = await docling.convertFileAsync(
        filePath,
        { ...pipelineOptions, to: "json" },
        handleDoclingProgress
      );
    }

    if (result.status !== "success" && result.status !== "partial_success") {
      return {
        orderedPages: rawPages,
        outcome: {
          reason: `Layout model returned status "${result.status}"`,
          status: "fallback",
        },
      };
    }

    const regions = listDoclingRegions(
      JSON.parse(result.content) as Record<string, unknown>
    );
    if (regions.length === 0) {
      return {
        orderedPages: rawPages,
        outcome: {
          reason:
            result.status === "partial_success"
              ? "Layout model timed out before completing any page"
              : "Layout model returned no regions",
          status: "fallback",
        },
      };
    }

    return {
      orderedPages: orderByDoclingReadingOrder(rawPages, regions),
      outcome: {
        itemCount: regions.length,
        partial: result.status === "partial_success",
        status: "reordered",
      },
    };
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : "Unknown layout model error";
    return {
      orderedPages: rawPages,
      outcome: {
        reason: `Layout model unavailable: ${reason}`,
        status: "fallback",
      },
    };
  }
};

const assembleParsedDocument = (params: {
  author?: string;
  defaultFileTitle: string;
  dictionary?: PronunciationEntry[];
  documentHash: string;
  fileName: string;
  filePath: string;
  metaTitle: string;
  needsOcrByPage: ReadonlyMap<number, boolean>;
  ocrCompletedByPage: ReadonlyMap<number, boolean>;
  orderedPages: RawPageInput[];
  pageCount: number;
  pdfOutline: OutlineItem[];
}): ParsedDocument => {
  const layout = analyzeDocumentLayout(
    params.orderedPages,
    params.pdfOutline,
    params.dictionary
  );
  const pages: PageRecord[] = layout.pages.map((p) => ({
    ...p,
    needsOcr: params.needsOcrByPage.get(p.pageNumber) ?? false,
    ocrCompleted: params.ocrCompletedByPage.get(p.pageNumber) ?? p.ocrCompleted,
  }));

  const titleBlock = layout.blocks.find((b) => b.type === "title");
  const finalTitle =
    params.metaTitle === params.defaultFileTitle &&
    titleBlock &&
    titleBlock.text.length >= 4
      ? titleBlock.text
      : params.metaTitle;

  const chunks = buildDocumentChunks(
    layout.blocks,
    layout.sentences,
    layout.sections
  );

  const now = Date.now();
  return {
    blocks: layout.blocks,
    chunks,
    metadata: {
      author: params.author,
      createdAt: now,
      documentHash: params.documentHash,
      fileName: params.fileName,
      filePath: params.filePath,
      lastOpenedAt: now,
      pageCount: params.pageCount,
      title: finalTitle,
    },
    outline: layout.outline,
    pages,
    sections: layout.sections,
    sentences: layout.sentences,
  };
};

/**
 * Fast-path PDF ingestion: extracts native text, structure tree, outline, and
 * geometric XY-cut reading order immediately without blocking on the ML layout
 * model. Returns `rawPages` and `pdfOutline` so the caller can optionally
 * refine reading order in the background with `refineDocumentWithDocling`.
 */
export const ingestPdfFast = async (
  options: IngestPdfOptions
): Promise<FastIngestionResult> => {
  const { dictionary, filePath, onProgress } = options;
  const fileName = path.basename(filePath);

  onProgress?.({
    documentHash: "",
    message: `Computing SHA-256 hash for ${fileName}`,
    stage: "hashing",
  });

  const documentHash = await computeFileSha256(filePath);
  const fileBytes = await readFile(filePath);

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  try {
    const nodeRequire = createRequire(import.meta.url);
    const workerPath = nodeRequire.resolve(
      "pdfjs-dist/legacy/build/pdf.worker.mjs"
    );
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  } catch {
    // Fallback to PDF.js default worker resolution when resolve fails
  }
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(fileBytes),
    disableFontFace: true,
    useSystemFonts: true,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;

  try {
    const pageCount = pdfDoc.numPages;
    const defaultFileTitle = fileName.replace(PDF_EXT_RE, "");
    const [meta, pdfOutline] = await Promise.all([
      extractDocumentMetadata(pdfDoc, defaultFileTitle),
      extractOutline(pdfDoc),
    ]);

    const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);
    const outcomes = await Promise.all(
      pageNumbers.map((pageNum) =>
        processSinglePdfPage(pdfDoc, pageNum, pageCount, documentHash, options)
      )
    );

    const rawPages: RawPageInput[] = [];
    const needsOcrByPage = new Map<number, boolean>();
    const ocrCompletedByPage = new Map<number, boolean>();

    for (const outcome of outcomes) {
      rawPages.push(outcome.rawPage);
      needsOcrByPage.set(outcome.pageNumber, outcome.needsOcr);
      ocrCompletedByPage.set(outcome.pageNumber, outcome.ocrCompleted);
    }

    onProgress?.({
      documentHash,
      message: "Analyzing document layout and chunking",
      stage: "layout_analysis",
      totalPages: pageCount,
    });

    const parsed = assembleParsedDocument({
      author: meta.author,
      defaultFileTitle,
      dictionary,
      documentHash,
      fileName,
      filePath,
      metaTitle: meta.title,
      needsOcrByPage,
      ocrCompletedByPage,
      orderedPages: rawPages,
      pageCount,
      pdfOutline,
    });

    const needsLayoutRefinement = pagesNeedDoclingOrder(rawPages);

    onProgress?.({
      currentPage: pageCount,
      documentHash,
      message: `Indexed ${pageCount} pages (${parsed.sentences.length} sentences, ${parsed.chunks.length} chunks)`,
      stage: "complete",
      totalPages: pageCount,
    });

    return {
      document: parsed,
      needsLayoutRefinement,
      pdfOutline,
      rawPages,
    };
  } finally {
    await loadingTask.destroy();
  }
};

/**
 * Refines an already-opened fast-path `ParsedDocument` using Docling's ML
 * layout reading order in the background. Returns the updated `ParsedDocument`
 * when Docling reordered pages, or `null` when it fell back / was unneeded.
 */
export const refineDocumentWithDocling = async (params: {
  dictionary?: PronunciationEntry[];
  existing: ParsedDocument;
  filePath: string;
  layoutModelsDir?: string;
  layoutTimeoutSeconds?: number;
  onProgress?: (event: IngestionProgressEvent) => void;
  pdfOutline: OutlineItem[];
  rawPages: RawPageInput[];
}): Promise<{
  document: ParsedDocument;
  outcome: LayoutOrderOutcome;
} | null> => {
  const { orderedPages, outcome } = await applyDoclingReadingOrder(
    params.filePath,
    params.rawPages,
    params.layoutModelsDir,
    params.onProgress,
    params.existing.metadata.documentHash,
    params.layoutTimeoutSeconds
  );

  if (outcome.status !== "reordered") {
    return null;
  }

  const needsOcrByPage = new Map<number, boolean>();
  const ocrCompletedByPage = new Map<number, boolean>();
  for (const page of params.existing.pages) {
    needsOcrByPage.set(page.pageNumber, page.needsOcr);
    ocrCompletedByPage.set(page.pageNumber, page.ocrCompleted);
  }

  const defaultFileTitle = params.existing.metadata.fileName.replace(
    PDF_EXT_RE,
    ""
  );
  const refined = assembleParsedDocument({
    author: params.existing.metadata.author,
    defaultFileTitle,
    dictionary: params.dictionary,
    documentHash: params.existing.metadata.documentHash,
    fileName: params.existing.metadata.fileName,
    filePath: params.existing.metadata.filePath,
    metaTitle: params.existing.metadata.title,
    needsOcrByPage,
    ocrCompletedByPage,
    orderedPages,
    pageCount: params.existing.metadata.pageCount,
    pdfOutline: params.pdfOutline,
  });

  return { document: refined, outcome };
};

/**
 * Ingests a PDF file from disk using `pdfjs-dist` legacy Node build, running
 * per-page extraction, optional OCR for scanned/garbled pages, §4.2 layout
 * analysis, speech normalization, and section-aware RAG chunking.
 */
export const ingestPdfFile = async (
  options: IngestPdfOptions
): Promise<ParsedDocument> => {
  const fast = await ingestPdfFast(options);
  if (
    options.layoutMode === "skip" ||
    !options.layoutModelsDir ||
    !fast.needsLayoutRefinement
  ) {
    return fast.document;
  }

  const refined = await refineDocumentWithDocling({
    dictionary: options.dictionary,
    existing: fast.document,
    filePath: options.filePath,
    layoutModelsDir: options.layoutModelsDir,
    layoutTimeoutSeconds: options.layoutTimeoutSeconds,
    onProgress: options.onProgress,
    pdfOutline: fast.pdfOutline,
    rawPages: fast.rawPages,
  });

  if (refined) {
    options.onProgress?.({
      currentPage: refined.document.metadata.pageCount,
      documentHash: refined.document.metadata.documentHash,
      message: `Indexed ${refined.document.metadata.pageCount} pages (${refined.document.sentences.length} sentences, ${refined.document.chunks.length} chunks), reading order refined`,
      stage: "complete",
      totalPages: refined.document.metadata.pageCount,
    });
    return refined.document;
  }

  return fast.document;
};

const findSectionIdForPage = (
  sections: SectionNode[],
  pageNumber: number
): string => {
  let matched = sections[0]?.id ?? "sec_0";
  for (const section of sections) {
    if (section.pageStart <= pageNumber) {
      matched = section.id;
    }
  }
  return matched;
};

const recomputeSectionTokenCounts = (
  sections: SectionNode[],
  blocks: DocumentBlock[]
): SectionNode[] => {
  const updatedSections: SectionNode[] = sections.map((s) => ({
    ...s,
    tokenCount: 0,
  }));
  const sectionById = new Map<string, SectionNode>();
  for (const s of updatedSections) {
    sectionById.set(s.id, s);
  }

  for (const block of blocks) {
    if (block.type === "header_footer" || block.type === "page_number") {
      continue;
    }
    const tokens = estimateTokenCount(block.text);
    const visited = new Set<string>();
    let currId = block.sectionId;
    while (currId && !visited.has(currId)) {
      visited.add(currId);
      const sec = sectionById.get(currId);
      if (!sec) {
        break;
      }
      sec.tokenCount += tokens;
      currId = sec.parentId;
    }
  }

  return updatedSections;
};

/**
 * Updates a previously parsed document with fresh OCR results for a single page,
 * running the shared §4.2 layout analyzer on that page and cleanly refreshing
 * `pages`, `blocks`, `sentences`, `sections` token counts, and `chunks`.
 */
export const reanalyzeWithOcrPage = (
  existing: ParsedDocument,
  pageNumber: number,
  ocrResult: OcrResult,
  dictionary?: PronunciationEntry[]
): ParsedDocument => {
  const existingPage = existing.pages.find((p) => p.pageNumber === pageNumber);
  const width = existingPage?.width ?? 612;
  const height = existingPage?.height ?? 792;
  const rotation = existingPage?.rotation ?? 0;

  const rawOcrPage = ocrResultToRawPage(
    pageNumber,
    width,
    height,
    rotation,
    ocrResult
  );
  const ocrLayout = analyzeDocumentLayout([rawOcrPage], [], dictionary);
  const targetSectionId = findSectionIdForPage(existing.sections, pageNumber);

  const newPageBlocks: DocumentBlock[] = ocrLayout.blocks.map((block) => ({
    ...block,
    sectionId: targetSectionId,
  }));

  const newPageSentences: SentenceSpan[] = ocrLayout.sentences.map(
    (sentence, idx) => ({
      ...sentence,
      id: `s_ocr_p${pageNumber}_${idx}`,
      sectionId: targetSectionId,
    })
  );

  const updatedPages: PageRecord[] = existing.pages.map((p) =>
    p.pageNumber === pageNumber
      ? {
          ...p,
          needsOcr: false,
          ocrCompleted: true,
          sourceType: "ocr",
        }
      : p
  );

  if (!existingPage) {
    updatedPages.push({
      height,
      needsOcr: false,
      ocrCompleted: true,
      pageNumber,
      rotation,
      sourceType: "ocr",
      width,
    });
    updatedPages.sort((a, b) => a.pageNumber - b.pageNumber);
  }

  const updatedBlocks: DocumentBlock[] = [
    ...existing.blocks.filter((b) => b.pageNumber !== pageNumber),
    ...newPageBlocks,
  ].toSorted((a, b) => {
    if (a.pageNumber !== b.pageNumber) {
      return a.pageNumber - b.pageNumber;
    }
    return a.readingOrderIndex - b.readingOrderIndex;
  });

  const blockOrderLookup = new Map<string, number>();
  for (const [idx, block] of updatedBlocks.entries()) {
    blockOrderLookup.set(block.id, idx);
  }

  const combinedSentences: SentenceSpan[] = [
    ...existing.sentences.filter((s) => s.pageNumber !== pageNumber),
    ...newPageSentences,
  ].toSorted((a, b) => {
    const ba = blockOrderLookup.get(a.blockId) ?? 0;
    const bb = blockOrderLookup.get(b.blockId) ?? 0;
    if (ba !== bb) {
      return ba - bb;
    }
    return a.orderIndex - b.orderIndex;
  });

  const updatedSentences: SentenceSpan[] = combinedSentences.map((s, idx) => ({
    ...s,
    orderIndex: idx,
  }));

  const updatedSections = recomputeSectionTokenCounts(
    existing.sections,
    updatedBlocks
  );
  const updatedChunks = buildDocumentChunks(
    updatedBlocks,
    updatedSentences,
    updatedSections
  );

  return {
    ...existing,
    blocks: updatedBlocks,
    chunks: updatedChunks,
    pages: updatedPages,
    sections: updatedSections,
    sentences: updatedSentences,
  };
};
