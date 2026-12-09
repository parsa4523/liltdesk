import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ChatMessageRecord } from "../../../shared/types/ai";
import type { CanvasDocumentState } from "../../../shared/types/canvas";
import type {
  ParsedDocument,
  PdfAnnotation,
} from "../../../shared/types/document";
import { exportDocumentBundle } from "../exporter";

const createSampleFixtures = (): {
  annotations: PdfAnnotation[];
  canvasState: CanvasDocumentState;
  chatMessages: ChatMessageRecord[];
  document: ParsedDocument;
} => {
  const now = 1_733_700_000_000;
  const documentHash = "sample_doc_hash";

  const document: ParsedDocument = {
    blocks: [],
    chunks: [],
    metadata: {
      author: "Ashish Vaswani et al.",
      createdAt: now,
      documentHash,
      fileName: "transformer.pdf",
      filePath: "/papers/transformer.pdf",
      lastOpenedAt: now,
      pageCount: 15,
      title: "Attention Is All You Need",
    },
    outline: [
      {
        children: [],
        id: "o1",
        level: 1,
        pageNumber: 1,
        title: "1. Introduction",
      },
      {
        children: [
          {
            children: [],
            id: "o2_1",
            level: 2,
            pageNumber: 4,
            title: "3.2 Attention",
          },
        ],
        id: "o2",
        level: 1,
        pageNumber: 3,
        title: "3. Model Architecture",
      },
    ],
    pages: [],
    sections: [],
    sentences: [],
  };

  const annotations: PdfAnnotation[] = [
    {
      author: "user",
      color: "amber",
      createdAt: now,
      documentHash,
      id: "ann_1",
      note: "Scaling keeps softmax gradients healthy.",
      pageNumber: 4,
      quote:
        "We suspect that for large values of d_k, the dot products grow large.",
      rects: [{ h: 0.03, w: 0.7, x: 0.1, y: 0.3 }],
      sentenceIds: ["s_40"],
      updatedAt: now,
    },
    {
      author: "agent",
      color: "emerald",
      createdAt: now + 1000,
      documentHash,
      id: "ann_2",
      note: "Key architectural insight",
      pageNumber: 4,
      quote:
        "Multi-head attention allows the model to jointly attend to information.",
      rects: [{ h: 0.03, w: 0.7, x: 0.1, y: 0.4 }],
      sentenceIds: ["s_45"],
      updatedAt: now + 1000,
    },
  ];

  const chatMessages: ChatMessageRecord[] = [
    {
      content: "Why divide by sqrt(d_k)?",
      createdAt: now,
      documentHash,
      id: "m_1",
      role: "user",
      threadId: "t_1",
      toolCalls: [],
    },
    {
      content:
        "Dividing by sqrt(d_k) keeps dot-product variance near 1 [p. 4].",
      createdAt: now + 2000,
      documentHash,
      id: "m_2",
      role: "assistant",
      threadId: "t_1",
      toolCalls: [],
    },
  ];

  const canvasState: CanvasDocumentState = {
    activeBoardId: "board_main",
    boards: [
      {
        createdAt: now,
        elements: [
          {
            customData: {
              pdfAnchor: { pageNumber: 4, sectionTitle: "3.2 Attention" },
            },
            height: 60,
            id: "node-qkv",
            text: "Q, K, V Projections",
            type: "rectangle",
            width: 140,
            x: 10,
            y: 20,
          },
          {
            customData: {
              pdfAnchor: { pageNumber: 4 },
            },
            height: 60,
            id: "node-softmax",
            text: "Scaled Softmax",
            type: "rectangle",
            width: 160,
            x: 240,
            y: 20,
          },
          {
            endBinding: { elementId: "node-softmax" },
            height: 0,
            id: "edge-1",
            startBinding: { elementId: "node-qkv" },
            text: "1/sqrt(d_k)",
            type: "arrow",
            width: 90,
            x: 150,
            y: 50,
          },
        ],
        id: "board_main",
        name: "Main Concept Map",
        updatedAt: now,
      },
    ],
    documentHash,
    updatedAt: now,
  };

  return { annotations, canvasState, chatMessages, document };
};

describe("Document Exporter", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-reader-export-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { force: true, recursive: true });
  });

  it("exports structured Markdown report with metadata, TOC, highlights, canvas, and chat", async () => {
    const fixtures = createSampleFixtures();
    const outPath = path.join(tmpDir, "notes.md");

    const result = await exportDocumentBundle({
      ...fixtures,
      outputPath: outPath,
      request: {
        documentHash: fixtures.document.metadata.documentHash,
        format: "markdown",
        includeAnnotations: true,
        includeCanvas: true,
        includeChatHistory: true,
      },
    });

    expect(result.canceled).toBe(false);
    expect(result.outputPath).toBe(outPath);
    expect((result.bytesWritten ?? 0) > 100).toBe(true);

    const content = fs.readFileSync(outPath, "utf-8");
    expect(content).toContain("# Attention Is All You Need");
    expect(content).toContain("## Table of Contents");
    expect(content).toContain("3.2 Attention [p. 4]");
    expect(content).toContain("## Highlights & Margin Notes");
    expect(content).toContain("### Page 4");
    expect(content).toContain("Scaling keeps softmax gradients healthy.");
    expect(content).toContain("## Concept Canvas");
    expect(content).toContain("Q, K, V Projections -> Scaled Softmax");
    expect(content).toContain("## AI Q&A Transcript");
    expect(content).toContain("Why divide by sqrt(d_k)?");
  });

  it("exports Obsidian Markdown with YAML frontmatter, callouts, wikilinks, and Mermaid graph", async () => {
    const fixtures = createSampleFixtures();
    const outPath = path.join(tmpDir, "obsidian.md");

    const result = await exportDocumentBundle({
      ...fixtures,
      outputPath: outPath,
      request: {
        documentHash: fixtures.document.metadata.documentHash,
        format: "obsidian",
        includeAnnotations: true,
        includeCanvas: true,
        includeChatHistory: true,
      },
    });

    expect(result.canceled).toBe(false);
    const content = fs.readFileSync(outPath, "utf-8");

    expect(content.startsWith("---\n")).toBe(true);
    expect(content).toContain('title: "Attention Is All You Need"');
    expect(content).toContain("#pdf-notes");
    expect(content).toContain(
      "> [!quote] [[Attention Is All You Need#Page 4]] #highlight/amber #pdf-notes"
    );
    expect(content).toContain(
      "> [!tip] [[Attention Is All You Need#Page 4]] #highlight/emerald #pdf-notes"
    );
    expect(content).toContain("```mermaid\nflowchart TD");
    expect(content).toContain('node_qkv["Q, K, V Projections (p. 4)"]');
    expect(content).toContain('node_qkv -->|"1/sqrt(d_k)"| node_softmax');
    expect(content).toContain("> [!question] User");
  });

  it("exports PNG and SVG canvas assets cleanly", async () => {
    const fixtures = createSampleFixtures();
    // Minimal 1x1 transparent PNG base64
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const pngPath = path.join(tmpDir, "nested", "canvas.png");

    const pngResult = await exportDocumentBundle({
      ...fixtures,
      outputPath: pngPath,
      request: {
        canvasSvgOrPngBase64: `data:image/png;base64,${pngBase64}`,
        documentHash: fixtures.document.metadata.documentHash,
        format: "png",
        includeAnnotations: false,
        includeCanvas: true,
        includeChatHistory: false,
      },
    });

    expect(pngResult.canceled).toBe(false);
    const pngBytes = fs.readFileSync(pngPath);
    // PNG magic bytes: 89 50 4E 47
    expect(pngBytes[0]).toBe(0x89);
    expect(pngBytes[1]).toBe(0x50);
    expect(pngBytes[2]).toBe(0x4e);
    expect(pngBytes[3]).toBe(0x47);

    const svgRaw =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><text>Concept Map</text></svg>';
    const svgPath = path.join(tmpDir, "canvas.svg");
    const svgResult = await exportDocumentBundle({
      ...fixtures,
      outputPath: svgPath,
      request: {
        canvasSvgOrPngBase64: svgRaw,
        documentHash: fixtures.document.metadata.documentHash,
        format: "svg",
        includeAnnotations: false,
        includeCanvas: true,
        includeChatHistory: false,
      },
    });

    expect(svgResult.canceled).toBe(false);
    expect(fs.readFileSync(svgPath, "utf-8")).toBe(svgRaw);
  });
});
