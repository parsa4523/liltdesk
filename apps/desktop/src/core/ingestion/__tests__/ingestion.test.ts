import { describe, expect, it } from "bun:test";

import type {
  DocumentBlock,
  ParsedDocument,
  SectionNode,
  SentenceSpan,
} from "../../../shared/types/document";
import type { OcrResult } from "../../../shared/types/ocr";
import type { PronunciationEntry } from "../../../shared/types/tts";
import { buildDocumentChunks, estimateTokenCount } from "../chunker";
import type { RawPageInput, RawTextFragment } from "../layout-analyzer";
import { analyzeDocumentLayout, ocrResultToRawPage } from "../layout-analyzer";
import { detectNeedsOcr, reanalyzeWithOcrPage } from "../pdf-ingestor";
import {
  mapAlignedTimingsToSource,
  normalizeForSpeech,
  renormalizeSentencesForSpeech,
} from "../text-normalizer";

const frag = (
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: Partial<RawTextFragment> = {}
): RawTextFragment => ({
  bbox: { h, w, x, y },
  fontName: opts.fontName ?? "Times-Roman",
  fontSize: opts.fontSize ?? 10,
  isBold: opts.isBold ?? false,
  isItalic: opts.isItalic ?? false,
  isMonospace: opts.isMonospace ?? false,
  mcid: opts.mcid,
  structOrder: opts.structOrder,
  structRole: opts.structRole,
  text,
});

describe("text-normalizer", () => {
  it("normalizes numbers, scientific notation, math, percentages, ordinals, units, and abbreviations", () => {
    const sample =
      "Attention weights are scaled by 1/√d_k with lr = 10⁻³ (10^-3) and 1.5e-4, reaching 95% accuracy on the 1st, 2nd, 3rd, and 4th runs in 3.5 ms at 2.4 GHz and 25°C.";
    const result = normalizeForSpeech(sample);

    expect(result.speakableText).not.toMatch(/\d/u);
    expect(result.speakableText).toContain("one over square root of d sub k");
    expect(result.speakableText).toContain("ten to the minus three");
    expect(result.speakableText).toContain(
      "one point five times ten to the minus four"
    );
    expect(result.speakableText).toContain("ninety five percent");
    expect(result.speakableText).toContain("first");
    expect(result.speakableText).toContain("second");
    expect(result.speakableText).toContain("third");
    expect(result.speakableText).toContain("fourth");
    expect(result.speakableText).toContain("three point five milliseconds");
    expect(result.speakableText).toContain("two point four gigahertz");
    expect(result.speakableText).toContain("twenty five degrees Celsius");
  });

  it("expands Greek symbols, math operators, units, ligatures, and academic abbreviations", () => {
    const raw =
      "As shown by Vaswani et al. in Fig. 2 and Eq. (4) (cf. Sec. 3, e.g., α + β ≤ γ × π → ∞, 16 GB, 5 km, vs. ﬁxed ﬂows, i.e., θ ≈ λ ≠ σ, Σ ≥ 0).";
    const result = normalizeForSpeech(raw);

    expect(result.speakableText).toContain("et al");
    expect(result.speakableText).toContain("Figure two");
    expect(result.speakableText).toContain("Equation four");
    expect(result.speakableText).toContain("compare Section three");
    expect(result.speakableText).toContain("for example");
    expect(result.speakableText).toContain("alpha");
    expect(result.speakableText).toContain("beta");
    expect(result.speakableText).toContain("less than or equal to");
    expect(result.speakableText).toContain("gamma times pi to infinity");
    expect(result.speakableText).toContain("sixteen gigabytes");
    expect(result.speakableText).toContain("five kilometers");
    expect(result.speakableText).toContain("versus fixed flows");
    expect(result.speakableText).toContain("that is");
    expect(result.speakableText).toContain(
      "theta approximately equal to lambda not equal to sigma"
    );
    expect(result.speakableText).toContain(
      "Sigma greater than or equal to zero"
    );
  });

  it("applies custom user pronunciation dictionary entries", () => {
    const dictionary: PronunciationEntry[] = [
      {
        caseSensitive: true,
        id: "d1",
        replacement: "R L H F",
        term: "RLHF",
      },
      {
        caseSensitive: false,
        id: "d2",
        replacement: "rope",
        term: "RoPE",
      },
    ];

    const result = normalizeForSpeech(
      "We combine RLHF with RoPE embeddings.",
      dictionary
    );
    expect(result.speakableText).toBe(
      "We combine R L H F with rope embeddings."
    );
  });

  it("preserves prosodic punctuation and Unicode words while keeping wordMap offsets strictly on words", () => {
    const raw =
      "In practice, however, Schrödinger's naïve method — unlike audio.cpp or Node.js — converges fast; e.g., within 3.5 ms! Really?!";
    const result = normalizeForSpeech(raw);

    expect(result.speakableText).toBe(
      "In practice, however, Schrödinger's naïve method, unlike audio cpp or Node js, converges fast; for example, within three point five milliseconds! Really?!"
    );

    for (const mapping of result.wordMap) {
      expect(
        result.speakableText.slice(
          mapping.spokenStartChar,
          mapping.spokenEndChar
        )
      ).toBe(mapping.spokenWord);
    }

    const renormalized = renormalizeSentencesForSpeech([
      {
        blockId: "b_0",
        blockType: "body",
        id: "s_0",
        orderIndex: 0,
        pageNumber: 1,
        rawText: "Hello, world.",
        rects: [{ h: 0.02, w: 0.4, x: 0.1, y: 0.1 }],
        speakableText: "Hello world",
        wordMap: [],
        words: [
          {
            endChar: 6,
            rect: { h: 0.02, w: 0.2, x: 0.1, y: 0.1 },
            startChar: 0,
            text: "Hello,",
          },
          {
            endChar: 13,
            rect: { h: 0.02, w: 0.2, x: 0.3, y: 0.1 },
            startChar: 7,
            text: "world.",
          },
        ],
      },
    ]);
    expect(renormalized[0]?.speakableText).toBe("Hello, world.");
    expect(renormalized[0]?.wordMap[0]?.sourceWordIndex).toBe(0);
    expect(renormalized[0]?.wordMap[1]?.sourceWordIndex).toBe(1);
  });

  it("maps forced-aligned spoken words accurately back to original rawText character offsets", () => {
    const rawText = "Loss dropped by 3.5% at 10⁻³ in Vaswani et al.";
    const norm = normalizeForSpeech(rawText);

    const aligned = norm.wordMap.map((m, idx) => ({
      endMs: (idx + 1) * 100,
      startMs: idx * 100,
      word: m.spokenWord,
    }));

    const timings = mapAlignedTimingsToSource(aligned, norm.wordMap);

    const pctTiming = timings.find(
      (t) => rawText.slice(t.startChar, t.endChar) === "3.5%"
    );
    expect(pctTiming).toBeDefined();
    expect(pctTiming?.word).toBe("three point five percent");

    const sciTiming = timings.find(
      (t) => rawText.slice(t.startChar, t.endChar) === "10⁻³"
    );
    expect(sciTiming).toBeDefined();
    expect(sciTiming?.word).toBe("ten to the minus three");

    const etAlTiming = timings.find(
      (t) => rawText.slice(t.startChar, t.endChar) === "et al."
    );
    expect(etAlTiming).toBeDefined();
    expect(etAlTiming?.word).toBe("et al");

    const lossTiming = timings.find(
      (t) => rawText.slice(t.startChar, t.endChar) === "Loss"
    );
    expect(lossTiming).toBeDefined();
    expect(lossTiming?.startMs).toBe(0);
    expect(lossTiming?.endMs).toBe(100);
  });
});

describe("layout-analyzer", () => {
  it("orders 2-column IEEE/ACM paper with full-width title/abstract, floating figure caption, footnotes, repeating header/footer, and page numbers", () => {
    const page1: RawPageInput = {
      fragments: [
        frag(
          "IEEE Transactions on Neural Networks, Vol. 35",
          0.25,
          0.03,
          0.5,
          0.015,
          {
            fontSize: 8,
          }
        ),
        frag("1", 0.49, 0.94, 0.02, 0.015, { fontSize: 9 }),
        frag(
          "Figure 1: Overview of the scaled attention layer.",
          0.53,
          0.34,
          0.39,
          0.016,
          { fontSize: 9, isItalic: true }
        ),
        frag("2. Method", 0.53, 0.4, 0.2, 0.02, { fontSize: 12, isBold: true }),
        frag(
          "Second column method paragraph begins here.",
          0.53,
          0.44,
          0.39,
          0.016
        ),
        frag(
          "It explains the architecture in detail.",
          0.53,
          0.46,
          0.39,
          0.016
        ),
        frag("Attention Is All You Need", 0.18, 0.1, 0.64, 0.03, {
          fontSize: 18,
          isBold: true,
        }),
        frag("Abstract", 0.44, 0.17, 0.12, 0.018, {
          fontSize: 11,
          isBold: true,
        }),
        frag(
          "The dominant sequence transduction models are based on recurrent networks spanning the full page width.",
          0.1,
          0.2,
          0.8,
          0.016
        ),
        frag("1. Introduction", 0.08, 0.34, 0.22, 0.02, {
          fontSize: 12,
          isBold: true,
        }),
        frag(
          "First column introduction paragraph starts here.",
          0.08,
          0.38,
          0.39,
          0.016
        ),
        frag("Recurrent models compute sequentially.", 0.08, 0.4, 0.39, 0.016),
        frag(
          "1 Equal contribution by the first two authors.",
          0.08,
          0.84,
          0.39,
          0.012,
          {
            fontSize: 8,
          }
        ),
      ],
      height: 792,
      pageNumber: 1,
      rotation: 0,
      sourceType: "native_text",
      width: 612,
    };

    const page2: RawPageInput = {
      fragments: [
        frag(
          "IEEE Transactions on Neural Networks, Vol. 35",
          0.25,
          0.03,
          0.5,
          0.015,
          {
            fontSize: 8,
          }
        ),
        frag("2", 0.49, 0.94, 0.02, 0.015, { fontSize: 9 }),
        frag("References", 0.08, 0.12, 0.2, 0.02, {
          fontSize: 12,
          isBold: true,
        }),
        frag(
          "[1] Vaswani et al. Attention is all you need. 2017.",
          0.08,
          0.16,
          0.39,
          0.016
        ),
      ],
      height: 792,
      pageNumber: 2,
      rotation: 0,
      sourceType: "native_text",
      width: 612,
    };

    const result = analyzeDocumentLayout([page1, page2], []);

    const p1Blocks = result.blocks.filter((b) => b.pageNumber === 1);
    const headerBlock = p1Blocks.find((b) => b.type === "header_footer");
    const pageNumBlock = p1Blocks.find((b) => b.type === "page_number");
    const titleBlock = p1Blocks.find((b) => b.type === "title");
    const captionBlock = p1Blocks.find((b) => b.type === "caption");
    const footnoteBlock = p1Blocks.find((b) => b.type === "footnote");

    expect(headerBlock?.text).toContain("IEEE Transactions");
    expect(pageNumBlock?.text).toBe("1");
    expect(titleBlock?.text).toBe("Attention Is All You Need");
    expect(captionBlock?.text).toContain("Figure 1:");
    expect(footnoteBlock?.text).toContain("Equal contribution");

    const contentBlocks = p1Blocks.filter(
      (b) => b.type !== "header_footer" && b.type !== "page_number"
    );
    const introIdx = contentBlocks.findIndex((b) =>
      b.text.includes("1. Introduction")
    );
    const col1BodyIdx = contentBlocks.findIndex((b) =>
      b.text.includes("First column introduction")
    );
    const methodIdx = contentBlocks.findIndex((b) =>
      b.text.includes("2. Method")
    );
    const col2BodyIdx = contentBlocks.findIndex((b) =>
      b.text.includes("Second column method")
    );

    expect(introIdx).toBeGreaterThan(-1);
    expect(col1BodyIdx).toBeGreaterThan(introIdx);
    expect(methodIdx).toBeGreaterThan(col1BodyIdx);
    expect(col2BodyIdx).toBeGreaterThan(methodIdx);

    const p2RefBlock = result.blocks.find(
      (b) => b.pageNumber === 2 && b.type === "references"
    );
    expect(p2RefBlock?.text).toContain("Vaswani et al.");
  });

  it("uses the tagged-PDF fast path when structOrder is present", () => {
    const taggedPage: RawPageInput = {
      fragments: [
        frag("Tagged first paragraph.", 0.1, 0.5, 0.4, 0.02, {
          mcid: "p1R_mc0",
          structOrder: 0,
        }),
        frag("Tagged second paragraph.", 0.1, 0.2, 0.4, 0.02, {
          mcid: "p1R_mc1",
          structOrder: 1,
        }),
      ],
      height: 792,
      pageNumber: 1,
      rotation: 0,
      sourceType: "native_text",
      width: 612,
    };

    const result = analyzeDocumentLayout([taggedPage], []);
    expect(result.blocks.length).toBe(2);
    expect(result.blocks[0]?.text).toBe("Tagged first paragraph.");
    expect(result.blocks[1]?.text).toBe("Tagged second paragraph.");
  });

  it("repairs trailing line-break hyphens while preserving multi-line bounding rects", () => {
    const page: RawPageInput = {
      fragments: [
        frag("We learn a dense repre-", 0.1, 0.2, 0.35, 0.018),
        frag("sentation of the ﬁgure.", 0.1, 0.225, 0.32, 0.018),
      ],
      height: 792,
      pageNumber: 1,
      rotation: 0,
      sourceType: "native_text",
      width: 612,
    };

    const result = analyzeDocumentLayout([page], []);
    expect(result.sentences.length).toBe(1);
    const [sentence] = result.sentences;
    expect(sentence?.rawText).toBe(
      "We learn a dense representation of the figure."
    );
    expect(sentence?.rects.length).toBe(2);
    expect(sentence?.rects[0]?.y).toBeCloseTo(0.2, 2);
    expect(sentence?.rects[1]?.y).toBeCloseTo(0.225, 2);
  });

  it("protects academic abbreviations during sentence segmentation", () => {
    const page: RawPageInput = {
      fragments: [
        frag(
          "Vaswani et al. introduced self-attention in Fig. 2 and Eq. (4) with Dr. Smith.",
          0.1,
          0.2,
          0.8,
          0.018
        ),
        frag(
          "The second sentence confirms the gains in Sec. 3.",
          0.1,
          0.225,
          0.7,
          0.018
        ),
      ],
      height: 792,
      pageNumber: 1,
      rotation: 0,
      sourceType: "native_text",
      width: 612,
    };

    const result = analyzeDocumentLayout([page], []);
    expect(result.sentences.length).toBe(2);
    expect(result.sentences[0]?.rawText).toBe(
      "Vaswani et al. introduced self-attention in Fig. 2 and Eq. (4) with Dr. Smith."
    );
    expect(result.sentences[1]?.rawText).toBe(
      "The second sentence confirms the gains in Sec. 3."
    );
  });
});

describe("section-aware chunker", () => {
  it("builds section-aware chunks with sectionPath hierarchy, overlap, and skips header_footer/page_number", () => {
    const sections: SectionNode[] = [
      {
        id: "sec_method",
        level: 1,
        pageEnd: 2,
        pageStart: 1,
        title: "3. Method",
        tokenCount: 0,
      },
      {
        id: "sec_sdpa",
        level: 2,
        pageEnd: 2,
        pageStart: 1,
        parentId: "sec_method",
        title: "3.2 Scaled Dot-Product Attention",
        tokenCount: 0,
      },
    ];

    const sentences: SentenceSpan[] = [];
    const blocks: DocumentBlock[] = [
      {
        bbox: { h: 0.015, w: 0.6, x: 0.2, y: 0.02 },
        columnIndex: 0,
        id: "b_hdr",
        pageNumber: 1,
        readingOrderIndex: 0,
        sectionId: "sec_sdpa",
        text: "Running Paper Header",
        type: "header_footer",
      },
      {
        bbox: { h: 0.015, w: 0.04, x: 0.48, y: 0.95 },
        columnIndex: 0,
        id: "b_pnum",
        pageNumber: 1,
        readingOrderIndex: 1,
        sectionId: "sec_sdpa",
        text: "1",
        type: "page_number",
      },
    ];

    const sampleSentenceText =
      "We compute the dot products of the query with all keys, divide each by the square root of dimension k, and apply a softmax function to obtain the attention weights over the values.";
    let sOrder = 0;

    for (let bIdx = 0; bIdx < 3; bIdx += 1) {
      const blockId = `b_body_${bIdx}`;
      const pageNumber = bIdx < 2 ? 1 : 2;
      const blockSentences: string[] = [];

      for (let k = 0; k < 5; k += 1) {
        const text = `Paragraph ${bIdx + 1} sentence ${k + 1}: ${sampleSentenceText}`;
        blockSentences.push(text);
        const norm = normalizeForSpeech(text);
        sentences.push({
          blockId,
          blockType: "body",
          id: `s_${sOrder}`,
          orderIndex: sOrder,
          pageNumber,
          rawText: text,
          rects: [{ h: 0.02, w: 0.8, x: 0.1, y: 0.2 }],
          sectionId: "sec_sdpa",
          speakableText: norm.speakableText,
          wordMap: norm.wordMap,
        });
        sOrder += 1;
      }

      blocks.push({
        bbox: { h: 0.12, w: 0.8, x: 0.1, y: 0.2 + bIdx * 0.15 },
        columnIndex: 0,
        id: blockId,
        pageNumber,
        readingOrderIndex: bIdx + 2,
        sectionId: "sec_sdpa",
        text: blockSentences.join(" "),
        type: "body",
      });
    }

    const chunks = buildDocumentChunks(blocks, sentences, sections, {
      maxTokens: 480,
      overlapRatio: 0.15,
      targetTokens: 380,
    });

    expect(chunks.length).toBeGreaterThanOrEqual(2);

    for (const chunk of chunks) {
      expect(chunk.sectionId).toBe("sec_sdpa");
      expect(chunk.sectionPath).toBe(
        "3. Method > 3.2 Scaled Dot-Product Attention"
      );
      expect(chunk.blockTypes).not.toContain("header_footer");
      expect(chunk.blockTypes).not.toContain("page_number");
      expect(chunk.text).not.toContain("Running Paper Header");
      expect(chunk.tokenCount).toBe(estimateTokenCount(chunk.text));
      expect(chunk.tokenCount).toBeLessThanOrEqual(520);
    }

    const firstIds = new Set(chunks[0]?.sentenceIds);
    const secondIds = chunks[1]?.sentenceIds ?? [];
    const overlappingIds = secondIds.filter((id) => firstIds.has(id));
    expect(overlappingIds.length).toBeGreaterThan(0);
  });
});

describe("pdf-ingestor OCR detection and reanalysis", () => {
  it("flags scanned and garbled CMap pages for OCR while passing normal native pages", () => {
    const emptyScanned: RawTextFragment[] = [];
    expect(detectNeedsOcr(emptyScanned, 612, 792)).toBe(true);

    const tinyPageNumOnly: RawTextFragment[] = [
      frag("12", 0.5, 0.94, 0.03, 0.015),
    ];
    expect(detectNeedsOcr(tinyPageNumOnly, 612, 792)).toBe(true);

    const garbledCmap: RawTextFragment[] = [
      frag(
        "Th\uFFFDs \uFFFDs g\uFFFD\uFFFDbl\uFFFDd t\uFFFDxt fr\uFFFDm a br\uFFFDk\uFFFDn font.",
        0.1,
        0.2,
        0.8,
        0.02
      ),
    ];
    expect(detectNeedsOcr(garbledCmap, 612, 792)).toBe(true);

    const privateUseGarbled: RawTextFragment[] = [
      frag(
        "\uE001\uE002\uE003\uE004\uE005\uE006\uE007\uE008\uE009\uE00A\uE00B\uE00C\uE00D\uE00E\uE00F\uE010",
        0.1,
        0.2,
        0.8,
        0.02
      ),
    ];
    expect(detectNeedsOcr(privateUseGarbled, 612, 792)).toBe(true);

    const normalNative: RawTextFragment[] = [
      frag(
        "The Transformer allows for significantly more parallelization and reaches new state of the art translation quality.",
        0.1,
        0.2,
        0.8,
        0.02
      ),
    ];
    expect(detectNeedsOcr(normalNative, 612, 792)).toBe(false);
  });

  it("converts OCR results to RawPageInput and cleanly updates a ParsedDocument via reanalyzeWithOcrPage", () => {
    const ocrResult: OcrResult = {
      durationMs: 42,
      lines: [
        {
          bbox: { h: 0.02, w: 0.7, x: 0.1, y: 0.2 },
          confidence: 0.98,
          text: "Scanned page paragraph recovered by OCR.",
          words: [
            {
              bbox: { h: 0.02, w: 0.12, x: 0.1, y: 0.2 },
              confidence: 0.99,
              text: "Scanned",
            },
            {
              bbox: { h: 0.02, w: 0.08, x: 0.23, y: 0.2 },
              confidence: 0.98,
              text: "page",
            },
            {
              bbox: { h: 0.02, w: 0.15, x: 0.32, y: 0.2 },
              confidence: 0.98,
              text: "paragraph",
            },
            {
              bbox: { h: 0.02, w: 0.14, x: 0.48, y: 0.2 },
              confidence: 0.97,
              text: "recovered",
            },
            {
              bbox: { h: 0.02, w: 0.04, x: 0.63, y: 0.2 },
              confidence: 0.99,
              text: "by",
            },
            {
              bbox: { h: 0.02, w: 0.08, x: 0.68, y: 0.2 },
              confidence: 0.98,
              text: "OCR.",
            },
          ],
        },
      ],
      providerId: "apple-vision",
    };

    const rawOcr = ocrResultToRawPage(2, 612, 792, 0, ocrResult);
    expect(rawOcr.sourceType).toBe("ocr");
    expect(rawOcr.fragments.length).toBe(6);

    const existingDoc: ParsedDocument = {
      blocks: [
        {
          bbox: { h: 0.02, w: 0.8, x: 0.1, y: 0.2 },
          columnIndex: 0,
          id: "b_p1_0",
          pageNumber: 1,
          readingOrderIndex: 0,
          sectionId: "sec_0",
          text: "Native page one sentence.",
          type: "body",
        },
      ],
      chunks: [],
      metadata: {
        createdAt: 1,
        documentHash: "abc123",
        fileName: "test.pdf",
        filePath: "/tmp/test.pdf",
        lastOpenedAt: 1,
        pageCount: 2,
        title: "Test Paper",
      },
      outline: [],
      pages: [
        {
          height: 792,
          needsOcr: false,
          ocrCompleted: false,
          pageNumber: 1,
          rotation: 0,
          sourceType: "native_text",
          width: 612,
        },
        {
          height: 792,
          needsOcr: true,
          ocrCompleted: false,
          pageNumber: 2,
          rotation: 0,
          sourceType: "native_text",
          width: 612,
        },
      ],
      sections: [
        {
          id: "sec_0",
          level: 1,
          pageEnd: 2,
          pageStart: 1,
          title: "1. Intro",
          tokenCount: 5,
        },
      ],
      sentences: [
        {
          blockId: "b_p1_0",
          blockType: "body",
          id: "s_0",
          orderIndex: 0,
          pageNumber: 1,
          rawText: "Native page one sentence.",
          rects: [{ h: 0.02, w: 0.8, x: 0.1, y: 0.2 }],
          sectionId: "sec_0",
          speakableText: "Native page one sentence",
          wordMap: [],
        },
      ],
    };

    const updated = reanalyzeWithOcrPage(existingDoc, 2, ocrResult);
    const p2 = updated.pages.find((p) => p.pageNumber === 2);
    expect(p2?.sourceType).toBe("ocr");
    expect(p2?.needsOcr).toBe(false);
    expect(p2?.ocrCompleted).toBe(true);
    expect(updated.sentences.length).toBe(2);
    expect(updated.sentences[1]?.rawText).toBe(
      "Scanned page paragraph recovered by OCR."
    );
    expect(updated.chunks.length).toBeGreaterThan(0);
    expect(updated.chunks[0]?.text).toContain("Scanned page paragraph");
  });
});
