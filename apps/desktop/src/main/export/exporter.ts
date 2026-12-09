import fs from "node:fs";
import path from "node:path";

import type { ChatMessageRecord } from "../../shared/types/ai";
import type {
  CanvasBoard,
  CanvasDocumentState,
  CanvasElementData,
} from "../../shared/types/canvas";
import type {
  AnnotationColor,
  OutlineItem,
  ParsedDocument,
  PdfAnnotation,
  SectionNode,
} from "../../shared/types/document";
import type { ExportRequest, ExportResult } from "../../shared/types/settings";

export interface ExportBundleOptions {
  request: ExportRequest;
  outputPath: string;
  document: ParsedDocument;
  annotations: PdfAnnotation[];
  chatMessages: ChatMessageRecord[];
  canvasState: CanvasDocumentState;
}

interface ExtractedBoardNode {
  id: string;
  type: string;
  label: string;
  anchorPage?: number;
  anchorSection?: string;
}

interface ExtractedBoardEdge {
  id: string;
  fromId: string;
  toId: string;
  label?: string;
}

interface ExtractedBoardGraph {
  nodes: ExtractedBoardNode[];
  edges: ExtractedBoardEdge[];
}

const DATA_URI_PNG_PREFIX = /^data:image\/png;base64,/iu;
const DATA_URI_SVG_BASE64_PREFIX = /^data:image\/svg\+xml;base64,/iu;
const DATA_URI_SVG_RAW_PREFIX = /^data:image\/svg\+xml(?:;charset=[^,]+)?,/iu;
const NON_ALNUM_PATTERN = /[^a-zA-Z0-9_]/gu;
const LEADING_DIGIT_PATTERN = /^[0-9]/u;
const QUOTE_ESCAPE_PATTERN = /"/gu;
const NEWLINE_PATTERN = /\r?\n/gu;
const BACKSLASH_PATTERN = /\\/gu;
const PDF_SUFFIX_PATTERN = /\.pdf$/iu;
const WIKILINK_UNSAFE_PATTERN = /[[\]|#]/gu;

const OBSIDIAN_CALLOUT_BY_COLOR: Record<AnnotationColor, string> = {
  amber: "quote",
  emerald: "tip",
  rose: "important",
  sky: "note",
  violet: "abstract",
};

const escapeYamlString = (value: string): string => {
  const escaped = value
    .replaceAll(BACKSLASH_PATTERN, "\\\\")
    .replaceAll(QUOTE_ESCAPE_PATTERN, '\\"');
  return `"${escaped}"`;
};

const getObsidianDocLinkName = (document: ParsedDocument): string => {
  const baseName = document.metadata.title.trim() || document.metadata.fileName;
  return baseName
    .replace(PDF_SUFFIX_PATTERN, "")
    .replaceAll(WIKILINK_UNSAFE_PATTERN, "");
};

const formatCalloutLines = (text: string): string =>
  text
    .split(NEWLINE_PATTERN)
    .map((line) => `> ${line}`)
    .join("\n");

const renderOutlineMarkdown = (
  items: readonly OutlineItem[],
  depth = 0
): string[] => {
  const lines: string[] = [];
  const indent = "  ".repeat(depth);
  for (const item of items) {
    lines.push(`${indent}- ${item.title} [p. ${item.pageNumber}]`);
    if (item.children.length > 0) {
      lines.push(...renderOutlineMarkdown(item.children, depth + 1));
    }
  }
  return lines;
};

const renderSectionsMarkdown = (sections: readonly SectionNode[]): string[] => {
  const lines: string[] = [];
  for (const section of sections) {
    const indent = "  ".repeat(Math.max(0, section.level - 1));
    lines.push(
      `${indent}- ${section.title} [p. ${section.pageStart}–${section.pageEnd}]`
    );
  }
  return lines;
};

const renderOutlineObsidian = (
  items: readonly OutlineItem[],
  docLinkName: string,
  depth = 0
): string[] => {
  const lines: string[] = [];
  const indent = "  ".repeat(depth);
  for (const item of items) {
    lines.push(
      `${indent}- ${item.title} — [[${docLinkName}#Page ${item.pageNumber}|p. ${item.pageNumber}]]`
    );
    if (item.children.length > 0) {
      lines.push(
        ...renderOutlineObsidian(item.children, docLinkName, depth + 1)
      );
    }
  }
  return lines;
};

const renderSectionsObsidian = (
  sections: readonly SectionNode[],
  docLinkName: string
): string[] => {
  const lines: string[] = [];
  for (const section of sections) {
    const indent = "  ".repeat(Math.max(0, section.level - 1));
    lines.push(
      `${indent}- ${section.title} — [[${docLinkName}#Page ${section.pageStart}|p. ${section.pageStart}]]`
    );
  }
  return lines;
};

const groupAnnotationsByPage = (
  annotations: readonly PdfAnnotation[]
): Map<number, PdfAnnotation[]> => {
  const sorted = annotations.toSorted((a, b) => {
    if (a.pageNumber !== b.pageNumber) {
      return a.pageNumber - b.pageNumber;
    }
    return a.createdAt - b.createdAt;
  });

  const grouped = new Map<number, PdfAnnotation[]>();
  for (const ann of sorted) {
    const list = grouped.get(ann.pageNumber) ?? [];
    list.push(ann);
    grouped.set(ann.pageNumber, list);
  }
  return grouped;
};

const getContainerId = (el: CanvasElementData): string | undefined =>
  typeof el.containerId === "string" ? el.containerId : undefined;

const collectBoundLabels = (
  elements: readonly CanvasElementData[]
): Map<string, string> => {
  const textByContainerId = new Map<string, string>();
  for (const el of elements) {
    const containerId = getContainerId(el);
    if (el.type === "text" && containerId && typeof el.text === "string") {
      textByContainerId.set(containerId, el.text.trim());
    }
  }
  return textByContainerId;
};

const resolveElementLabel = (
  el: CanvasElementData,
  textByContainerId: Map<string, string>
): string => {
  const boundText = textByContainerId.get(el.id);
  if (boundText) {
    return boundText;
  }
  if (typeof el.text === "string" && el.text.trim().length > 0) {
    return el.text.trim();
  }
  if (el.customData?.pdfAnchor?.excerpt) {
    return el.customData.pdfAnchor.excerpt.trim();
  }
  return `${el.type} (${el.id})`;
};

const extractEdgeFromElement = (
  el: CanvasElementData,
  textByContainerId: Map<string, string>
): ExtractedBoardEdge | null => {
  const fromId = el.startBinding?.elementId;
  const toId = el.endBinding?.elementId;
  if (!fromId || !toId) {
    return null;
  }
  return {
    fromId,
    id: el.id,
    label: textByContainerId.get(el.id) ?? el.text?.trim() ?? undefined,
    toId,
  };
};

const extractBoardGraph = (board: CanvasBoard): ExtractedBoardGraph => {
  const activeElements = board.elements.filter((el) => !el.isDeleted);
  const textByContainerId = collectBoundLabels(activeElements);
  const nodes: ExtractedBoardNode[] = [];
  const edges: ExtractedBoardEdge[] = [];

  for (const el of activeElements) {
    if (el.type === "arrow" || el.type === "line") {
      const edge = extractEdgeFromElement(el, textByContainerId);
      if (edge) {
        edges.push(edge);
      }
      continue;
    }

    if (el.type === "text" && getContainerId(el)) {
      continue;
    }

    nodes.push({
      anchorPage: el.customData?.pdfAnchor?.pageNumber,
      anchorSection: el.customData?.pdfAnchor?.sectionTitle,
      id: el.id,
      label: resolveElementLabel(el, textByContainerId),
      type: el.type,
    });
  }

  return { edges, nodes };
};

const sanitizeMermaidId = (rawId: string, index: number): string => {
  const cleaned = rawId.replaceAll(NON_ALNUM_PATTERN, "_");
  if (!cleaned || LEADING_DIGIT_PATTERN.test(cleaned)) {
    return `n_${index}_${cleaned}`;
  }
  return cleaned;
};

const sanitizeMermaidLabel = (label: string): string =>
  label
    .replaceAll(QUOTE_ESCAPE_PATTERN, "'")
    .replaceAll(NEWLINE_PATTERN, " ")
    .trim();

const buildMermaidFlowchart = (graph: ExtractedBoardGraph): string => {
  const lines: string[] = ["```mermaid", "flowchart TD"];
  const idMap = new Map<string, string>();

  let nodeIndex = 0;
  for (const node of graph.nodes) {
    const safeId = sanitizeMermaidId(node.id, nodeIndex);
    nodeIndex += 1;
    idMap.set(node.id, safeId);
    const suffix =
      node.anchorPage === undefined ? "" : ` (p. ${node.anchorPage})`;
    const safeLabel = sanitizeMermaidLabel(`${node.label}${suffix}`);
    lines.push(`  ${safeId}["${safeLabel}"]`);
  }

  for (const edge of graph.edges) {
    const fromSafe = idMap.get(edge.fromId);
    const toSafe = idMap.get(edge.toId);
    if (!fromSafe || !toSafe) {
      continue;
    }
    if (edge.label) {
      const safeEdgeLabel = sanitizeMermaidLabel(edge.label);
      lines.push(`  ${fromSafe} -->|"${safeEdgeLabel}"| ${toSafe}`);
    } else {
      lines.push(`  ${fromSafe} --> ${toSafe}`);
    }
  }

  lines.push("```");
  return lines.join("\n");
};

const formatRoleTitle = (role: ChatMessageRecord["role"]): string => {
  if (role === "user") {
    return "User";
  }
  if (role === "assistant") {
    return "AI Assistant";
  }
  return "System";
};

const buildMarkdownAnnotationsSection = (
  annotations: readonly PdfAnnotation[]
): string[] => {
  const lines: string[] = ["## Highlights & Margin Notes", ""];
  if (annotations.length === 0) {
    lines.push("_No annotations recorded for this document._", "");
    return lines;
  }

  const grouped = groupAnnotationsByPage(annotations);
  for (const [pageNumber, pageAnnotations] of grouped.entries()) {
    lines.push(`### Page ${pageNumber}`, "");
    for (const ann of pageAnnotations) {
      const authorLabel = ann.author === "agent" ? "AI" : "User";
      lines.push(`- **[p. ${pageNumber}]** (${ann.color}, ${authorLabel})`);
      if (ann.quote) {
        lines.push("", formatCalloutLines(ann.quote));
      }
      if (ann.note) {
        lines.push("", `  **Note:** ${ann.note}`);
      }
      lines.push("");
    }
  }
  return lines;
};

const buildMarkdownCanvasSection = (
  canvasState: CanvasDocumentState
): string[] => {
  const lines: string[] = ["## Concept Canvas", ""];
  for (const board of canvasState.boards) {
    const graph = extractBoardGraph(board);
    lines.push(`### ${board.name}`, "");
    if (graph.nodes.length === 0 && graph.edges.length === 0) {
      lines.push("_Empty board._", "");
      continue;
    }

    const labelById = new Map<string, string>();
    lines.push("#### Nodes", "");
    for (const node of graph.nodes) {
      labelById.set(node.id, node.label);
      const anchorText =
        node.anchorPage === undefined ? "" : ` [p. ${node.anchorPage}]`;
      lines.push(`- **${node.label}** (${node.type})${anchorText}`);
    }
    lines.push("");

    if (graph.edges.length > 0) {
      lines.push("#### Connections", "");
      for (const edge of graph.edges) {
        const fromLabel = labelById.get(edge.fromId) ?? edge.fromId;
        const toLabel = labelById.get(edge.toId) ?? edge.toId;
        const rel = edge.label ? ` — _${edge.label}_` : "";
        lines.push(`- ${fromLabel} -> ${toLabel}${rel}`);
      }
      lines.push("");
    }
  }
  return lines;
};

const buildMarkdownChatSection = (
  chatMessages: readonly ChatMessageRecord[]
): string[] => {
  const lines: string[] = ["## AI Q&A Transcript", ""];
  if (chatMessages.length === 0) {
    lines.push("_No chat messages recorded._", "");
    return lines;
  }

  for (const message of chatMessages) {
    const timestamp = new Date(message.createdAt).toISOString();
    lines.push(
      `### ${formatRoleTitle(message.role)} (${timestamp})`,
      "",
      message.content,
      ""
    );
  }
  return lines;
};

export const renderMarkdownExport = (options: {
  annotations: PdfAnnotation[];
  canvasState: CanvasDocumentState;
  chatMessages: ChatMessageRecord[];
  document: ParsedDocument;
  request: ExportRequest;
}): string => {
  const { request, document, annotations, chatMessages, canvasState } = options;
  const exportedIso = new Date().toISOString();
  const out: string[] = [
    `# ${document.metadata.title}`,
    "",
    "## Document Metadata",
    "",
  ];

  if (document.metadata.author) {
    out.push(`- **Author:** ${document.metadata.author}`);
  }
  out.push(
    `- **File:** ${document.metadata.fileName}`,
    `- **Pages:** ${document.metadata.pageCount}`,
    `- **Document Hash:** \`${document.metadata.documentHash}\``,
    `- **Exported:** ${exportedIso}`,
    ""
  );

  if (document.outline.length > 0 || document.sections.length > 0) {
    const tocLines =
      document.outline.length > 0
        ? renderOutlineMarkdown(document.outline)
        : renderSectionsMarkdown(document.sections);
    out.push("## Table of Contents", "", ...tocLines, "");
  }

  if (request.includeAnnotations) {
    out.push(...buildMarkdownAnnotationsSection(annotations));
  }

  if (request.includeCanvas) {
    out.push(...buildMarkdownCanvasSection(canvasState));
  }

  if (request.includeChatHistory) {
    out.push(...buildMarkdownChatSection(chatMessages));
  }

  return `${out.join("\n").trimEnd()}\n`;
};

const buildObsidianAnnotationsSection = (
  annotations: readonly PdfAnnotation[],
  docLinkName: string
): string[] => {
  const lines: string[] = ["## Highlights & Notes", ""];
  if (annotations.length === 0) {
    lines.push("_No highlights or margin notes._", "");
    return lines;
  }

  const grouped = groupAnnotationsByPage(annotations);
  for (const [pageNumber, pageAnnotations] of grouped.entries()) {
    lines.push(`### Page ${pageNumber}`, "");
    for (const ann of pageAnnotations) {
      const calloutType = OBSIDIAN_CALLOUT_BY_COLOR[ann.color] ?? "quote";
      const pageLink = `[[${docLinkName}#Page ${pageNumber}]]`;
      lines.push(
        `> [!${calloutType}] ${pageLink} #highlight/${ann.color} #pdf-notes`
      );
      if (ann.quote) {
        lines.push(formatCalloutLines(ann.quote));
      }
      if (ann.note) {
        lines.push(">", `> **Note (${ann.author}):** ${ann.note}`);
      }
      lines.push("");
    }
  }
  return lines;
};

const buildObsidianCanvasSection = (
  canvasState: CanvasDocumentState,
  docLinkName: string
): string[] => {
  const lines: string[] = ["## Concept Canvas", ""];
  for (const board of canvasState.boards) {
    const graph = extractBoardGraph(board);
    lines.push(`### ${board.name}`, "");
    if (graph.nodes.length === 0 && graph.edges.length === 0) {
      lines.push("_Empty board._", "");
      continue;
    }

    lines.push(buildMermaidFlowchart(graph), "");

    const anchoredNodes = graph.nodes.filter(
      (node) => node.anchorPage !== undefined
    );
    if (anchoredNodes.length > 0) {
      lines.push("#### Linked PDF Passages", "");
      for (const node of anchoredNodes) {
        lines.push(
          `- **${node.label}** — [[${docLinkName}#Page ${node.anchorPage}]]`
        );
      }
      lines.push("");
    }
  }
  return lines;
};

const buildObsidianChatSection = (
  chatMessages: readonly ChatMessageRecord[]
): string[] => {
  const lines: string[] = ["## AI Reading Companion Transcript", ""];
  if (chatMessages.length === 0) {
    lines.push("_No conversation history._", "");
    return lines;
  }

  for (const message of chatMessages) {
    const calloutType = message.role === "user" ? "question" : "note";
    lines.push(
      `> [!${calloutType}] ${formatRoleTitle(message.role)}`,
      formatCalloutLines(message.content),
      ""
    );
  }
  return lines;
};

export const renderObsidianExport = (options: {
  annotations: PdfAnnotation[];
  canvasState: CanvasDocumentState;
  chatMessages: ChatMessageRecord[];
  document: ParsedDocument;
  request: ExportRequest;
}): string => {
  const { request, document, annotations, chatMessages, canvasState } = options;
  const exportedIso = new Date().toISOString();
  const docLinkName = getObsidianDocLinkName(document);
  const out: string[] = [
    "---",
    `title: ${escapeYamlString(document.metadata.title)}`,
  ];

  if (document.metadata.author) {
    out.push(`author: ${escapeYamlString(document.metadata.author)}`);
  }
  out.push(
    `source: ${escapeYamlString(document.metadata.fileName)}`,
    `pages: ${document.metadata.pageCount}`,
    `document_hash: ${escapeYamlString(document.metadata.documentHash)}`,
    `exported_at: ${escapeYamlString(exportedIso)}`,
    "tags:",
    "  - pdf-notes",
    "---",
    "",
    `# ${document.metadata.title}`,
    "",
    "#pdf-notes",
    ""
  );

  if (document.outline.length > 0 || document.sections.length > 0) {
    const tocLines =
      document.outline.length > 0
        ? renderOutlineObsidian(document.outline, docLinkName)
        : renderSectionsObsidian(document.sections, docLinkName);
    out.push("## Table of Contents", "", ...tocLines, "");
  }

  if (request.includeAnnotations) {
    out.push(...buildObsidianAnnotationsSection(annotations, docLinkName));
  }

  if (request.includeCanvas) {
    out.push(...buildObsidianCanvasSection(canvasState, docLinkName));
  }

  if (request.includeChatHistory) {
    out.push(...buildObsidianChatSection(chatMessages));
  }

  return `${out.join("\n").trimEnd()}\n`;
};

const decodePngPayload = (raw: string): Buffer => {
  const base64Body = raw.replace(DATA_URI_PNG_PREFIX, "").trim();
  if (!base64Body) {
    throw new Error("PNG export payload is empty.");
  }
  return Buffer.from(base64Body, "base64");
};

const decodeSvgPayload = (raw: string): Buffer => {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("SVG export payload is empty.");
  }
  if (trimmed.startsWith("<svg") || trimmed.startsWith("<?xml")) {
    return Buffer.from(trimmed, "utf-8");
  }
  if (DATA_URI_SVG_BASE64_PREFIX.test(trimmed)) {
    const base64Body = trimmed.replace(DATA_URI_SVG_BASE64_PREFIX, "");
    return Buffer.from(base64Body, "base64");
  }
  if (DATA_URI_SVG_RAW_PREFIX.test(trimmed)) {
    const encodedBody = trimmed.replace(DATA_URI_SVG_RAW_PREFIX, "");
    return Buffer.from(decodeURIComponent(encodedBody), "utf-8");
  }
  return Buffer.from(trimmed, "base64");
};

export const exportDocumentBundle = async (
  options: ExportBundleOptions
): Promise<ExportResult> => {
  const {
    request,
    outputPath,
    document,
    annotations,
    chatMessages,
    canvasState,
  } = options;

  let payload: Buffer;

  switch (request.format) {
    case "markdown": {
      const markdown = renderMarkdownExport({
        annotations,
        canvasState,
        chatMessages,
        document,
        request,
      });
      payload = Buffer.from(markdown, "utf-8");
      break;
    }
    case "obsidian": {
      const obsidian = renderObsidianExport({
        annotations,
        canvasState,
        chatMessages,
        document,
        request,
      });
      payload = Buffer.from(obsidian, "utf-8");
      break;
    }
    case "png": {
      if (!request.canvasSvgOrPngBase64) {
        throw new Error(
          "PNG export requires request.canvasSvgOrPngBase64 to be provided."
        );
      }
      payload = decodePngPayload(request.canvasSvgOrPngBase64);
      break;
    }
    case "svg": {
      if (!request.canvasSvgOrPngBase64) {
        throw new Error(
          "SVG export requires request.canvasSvgOrPngBase64 to be provided."
        );
      }
      payload = decodeSvgPayload(request.canvasSvgOrPngBase64);
      break;
    }
    default: {
      const exhaustiveCheck: never = request.format;
      throw new Error(`Unsupported export format: ${String(exhaustiveCheck)}`);
    }
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await fs.promises.writeFile(outputPath, payload);

  return {
    bytesWritten: payload.byteLength,
    canceled: false,
    outputPath,
  };
};
