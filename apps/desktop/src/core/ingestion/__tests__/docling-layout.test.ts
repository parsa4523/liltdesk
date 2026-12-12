import { describe, expect, it } from "bun:test";

import {
  listDoclingRegions,
  mapDoclingRegionToBlockType,
  orderByDoclingReadingOrder,
} from "../docling-layout";
import type { DoclingRegion } from "../docling-layout";
import type { RawPageInput, RawTextFragment } from "../layout-analyzer";
import { analyzeDocumentLayout } from "../layout-analyzer";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const LINE_HEIGHT = 10.8;

const line = (
  text: string,
  x: number,
  yTop: number,
  width: number
): RawTextFragment => ({
  bbox: {
    h: LINE_HEIGHT / PAGE_HEIGHT,
    w: width / PAGE_WIDTH,
    x: x / PAGE_WIDTH,
    y: yTop / PAGE_HEIGHT,
  },
  fontName: "Times-Roman",
  fontSize: 10,
  isBold: false,
  isItalic: false,
  isMonospace: false,
  text,
});

const page = (fragments: RawTextFragment[]): RawPageInput => ({
  fragments,
  height: PAGE_HEIGHT,
  pageNumber: 1,
  rotation: 0,
  sourceType: "native_text",
  width: PAGE_WIDTH,
});

/**
 * A region given as `top` in the same top-left units the fragments use,
 * converted here to the bottom-left frame Docling reports.
 */
const region = (
  x: number,
  yTop: number,
  width: number,
  height: number,
  extra: Partial<DoclingRegion> = {}
): DoclingRegion => ({
  pageNumber: 1,
  x0: x,
  x1: x + width,
  y0: PAGE_HEIGHT - (yTop + height),
  y1: PAGE_HEIGHT - yTop,
  ...extra,
});

const textsOf = (pages: RawPageInput[]): string[] =>
  pages[0]?.fragments.map((fragment) => fragment.text) ?? [];

const sentenceTexts = (pages: RawPageInput[]): string[] =>
  analyzeDocumentLayout(pages, [])
    .sentences.filter((sentence) => sentence.rawText.length > 20)
    .map((sentence) => sentence.rawText);

const LEFT_COLUMN = [
  "Abstract scale datasets are always",
  "a crucial problem for",
  "query-aware summarization.",
];
const RIGHT_COLUMN = [
  "Query-aware summarization has",
  "crucial application in",
  "augmenting retrieval systems.",
];

// The shape of an AAAI title page: a centred block whose narrow lines each cross
// the page middle, above two columns that start at different heights. It is the
// centred block that defeats a geometric gutter detector.
const titlePage = (): RawPageInput =>
  page([
    line("The Thirty-Eighth Conference on Artificial", 195, 34, 220),
    line("A Multi-Document Summarization Dataset", 88, 100, 437),
    line("Augmented with Similar Query Clusters", 182, 114, 247),
    line("Yushan Liu, Zili Wang, Ruifeng Yuan", 202, 126, 208),
    line("Fudan University", 273, 138, 69),
    line("INF Technology Co., Ltd.", 225, 146, 154),
    line("The Hong Kong Polytechnic University", 228, 155, 158),
    // pdf.js emits each visual row left to right, so the columns interleave.
    line(LEFT_COLUMN[0] ?? "", 64, 215, 158),
    line(RIGHT_COLUMN[0] ?? "", 319, 219, 238),
    line(LEFT_COLUMN[1] ?? "", 64, 226, 139),
    line(RIGHT_COLUMN[1] ?? "", 319, 230, 157),
    line(LEFT_COLUMN[2] ?? "", 64, 237, 195),
    line(RIGHT_COLUMN[2] ?? "", 319, 241, 214),
  ]);

const titlePageRegions = (): DoclingRegion[] => [
  region(195, 34, 220, 11),
  region(88, 100, 437, 20),
  region(182, 114, 247, 20),
  region(202, 126, 208, 20),
  region(225, 138, 158, 28),
  region(64, 215, 195, 33),
  region(319, 219, 238, 33),
];

const splices = (text: string): boolean =>
  LEFT_COLUMN.some((left) => text.includes(left.slice(0, 14))) &&
  RIGHT_COLUMN.some((right) => text.includes(right.slice(0, 14)));

describe("docling-layout", () => {
  it("reads each column on its own where the geometric order splices them", () => {
    // The fixture must reproduce the bug first, or the assertion below is vacuous.
    expect(sentenceTexts([titlePage()]).some(splices)).toBe(true);

    const sentences = sentenceTexts(
      orderByDoclingReadingOrder([titlePage()], titlePageRegions())
    );

    expect(sentences.some(splices)).toBe(false);
    expect(sentences.join(" ")).toContain(LEFT_COLUMN.join(" "));
    expect(sentences.join(" ")).toContain(RIGHT_COLUMN.join(" "));
    expect(sentences.join(" ").indexOf(LEFT_COLUMN[0] ?? "")).toBeLessThan(
      sentences.join(" ").indexOf(RIGHT_COLUMN[0] ?? "")
    );
  });

  it("keeps every fragment, including text no region covers", () => {
    const orphan = line("27041 5519 150", 64, 60, 120);
    const reordered = orderByDoclingReadingOrder(
      [page([orphan, ...titlePage().fragments])],
      titlePageRegions()
    );

    expect(reordered[0]?.fragments).toHaveLength(
      titlePage().fragments.length + 1
    );
    const originalTexts = titlePage().fragments.map(
      (fragment) => fragment.text
    );
    expect(new Set(textsOf(reordered))).toEqual(
      new Set([...originalTexts, orphan.text])
    );
    expect(
      reordered[0]?.fragments.every(
        (fragment) => fragment.structOrder !== undefined
      )
    ).toBe(true);
  });

  it("reads a paragraph that runs over a page break where it continues", () => {
    // Page 1's introduction ends mid-sentence. Docling makes the paragraph one
    // item with a box on each page, and lists the box on page 2 among page 2's
    // regions in reading order.
    const head = [
      line("Text summarization as the process of generating a", 54, 600, 239),
      line("shorter version while preserving context is a", 54, 611, 239),
    ];
    const tail = [
      line("challenging task. Sequence-to-sequence models have", 54, 60, 239),
      line("recently improved on it.", 54, 71, 130),
    ];
    const nextPage = [
      line("18726", 293, 745, 24),
      line("DUC 2005-2007 is a classic dataset.", 54, 215, 239),
      line("Existing Datasets", 129, 200, 89),
      ...tail,
    ];

    const regions: DoclingRegion[] = [
      region(293, 745, 24, 10, {
        label: "page_footer",
        pageNumber: 1,
        text: "18725",
      }),
      // Docling lists the page number first on every page.
      region(293, 745, 24, 10, {
        label: "page_footer",
        pageNumber: 2,
        text: "18726",
      }),
      region(54, 60, 239, 22, {
        pageNumber: 2,
        text: "Text summarization as the process of generating a shorter version while preserving context is a challenging task. Sequence-to-sequence models have recently improved on it.",
      }),
      region(129, 200, 89, 11, {
        pageNumber: 2,
        text: "Existing Datasets",
      }),
      region(54, 215, 239, 11, {
        pageNumber: 2,
        text: "DUC 2005-2007 is a classic dataset.",
      }),
    ];

    const reordered = orderByDoclingReadingOrder(
      [
        { ...page(head), pageNumber: 1 },
        { ...page(nextPage), pageNumber: 2 },
      ],
      regions
    );

    expect(textsOf(reordered.slice(1))).toEqual([
      "18726",
      "challenging task. Sequence-to-sequence models have",
      "recently improved on it.",
      "Existing Datasets",
      "DUC 2005-2007 is a classic dataset.",
    ]);
  });

  it("reads a paragraph that continues in the other column of its page", () => {
    // Docling gives this paragraph one box, covering only its first part in the
    // left column. The rest is at the top of the right column.
    const start = line(
      "As shown in Table 2, Our model significantly",
      54,
      684,
      239
    );
    const rest = [
      line("outperforms the models. Compared with the models", 319, 427, 239),
      line("utilizing pre-training, ours improves.", 319, 438, 200),
    ];
    const later = line("Ablation Studies", 319, 603, 78);

    const regions: DoclingRegion[] = [
      region(54, 684, 239, 20, {
        text: "As shown in Table 2, Our model significantly outperforms the models. Compared with the models utilizing pre-training, ours improves.",
      }),
      region(319, 603, 78, 11, { text: "Ablation Studies" }),
    ];

    const reordered = orderByDoclingReadingOrder(
      [page([start, later, ...rest])],
      regions
    );

    expect(textsOf(reordered)).toEqual([
      start.text,
      ...rest.map((fragment) => fragment.text),
      later.text,
    ]);
  });

  it("gives a paragraph that runs over a page break a region on each page", () => {
    // The page-1 item carries two provenance entries. Docling lists a figure
    // ahead of the continuation, so the tail is read second: a rule that made it
    // loose text would push it to the top of its column instead.
    const doc = {
      body: {
        children: [{ $ref: "#/texts/0" }, { $ref: "#/texts/1" }],
      },
      texts: [
        {
          label: "text",
          prov: [
            {
              bbox: { b: 170, l: 54, r: 293, t: 192 },
              charspan: [0, 28],
              page_no: 1,
            },
            {
              bbox: { b: 703, l: 54, r: 293, t: 725 },
              charspan: [28, 103],
              page_no: 2,
            },
          ],
          self_ref: "#/texts/0",
          text: "Text summarization is hard. Challenging task. Sequence-to-sequence models have recently improved on it.",
        },
        {
          label: "caption",
          prov: [
            {
              bbox: { b: 721, l: 319, r: 558, t: 732 },
              charspan: [0, 39],
              page_no: 2,
            },
          ],
          self_ref: "#/texts/1",
          text: "Figure 1: an example of the pipeline.",
        },
      ],
    };

    const regions = listDoclingRegions(doc);
    // Each region carries only the part of the text that lies in its box.
    expect(regions.map((entry) => entry.text)).toEqual([
      "Text summarization is hard. ",
      "Challenging task. Sequence-to-sequence models have recently improved on it.",
      "Figure 1: an example of the pipeline.",
    ]);

    const tail = [
      line("Challenging task. Sequence-to-sequence models have", 54, 60, 239),
      line("recently improved on it.", 54, 71, 130),
    ];
    const figure = line("Figure 1: an example of the pipeline.", 319, 60, 239);
    const reordered = orderByDoclingReadingOrder(
      [{ ...page([figure, ...tail]), pageNumber: 2 }],
      regions
    );

    // The paragraph item is listed before the figure, so Docling reads the
    // continuation first. Loose text would be pushed to the top of its column
    // only by coincidence of position; here the order is Docling's own.
    expect(textsOf(reordered)).toEqual([
      ...tail.map((f) => f.text),
      figure.text,
    ]);
  });

  it("keeps a line whose region box was drawn a few points too small", () => {
    // Both lines belong to one caption whose box stops 2 points above the
    // second line's centre, so that line is covered only through the padding.
    const firstLine = line("Figure 1: An example of", 319, 262, 120);
    const shortLine = line("the pipeline.", 319, 275.9, 60);
    const caption = region(319, 261, 239, 17, {
      text: "Figure 1: An example of the pipeline.",
    });

    const reordered = orderByDoclingReadingOrder(
      [page([firstLine, shortLine])],
      [caption]
    );

    // Loose instead, the line would be read after the placed text.
    expect(textsOf(reordered)).toEqual([firstLine.text, shortLine.text]);
  });

  it("assigns a fragment to the region whose box contains its centre before one that only reaches it through padding", () => {
    // A caption sits directly under a picture and its box was drawn a point
    // too low. The caption's first line has its centre inside the caption's own
    // box and within the padding of the picture, which Docling lists first.
    const label = line("Seed Query", 433, 60, 28);
    const captionLine = line("Figure 1: An example.", 319, 259.4, 120);
    const picture = region(322, 57, 231, 204);
    const caption = region(319, 262, 239, 20, {
      label: "caption",
      text: "Figure 1: An example.",
    });

    const reordered = orderByDoclingReadingOrder(
      [page([captionLine, label])],
      [picture, caption]
    );

    // Taken by the picture, the caption would be read inside the picture's own
    // fragments, ahead of nothing; in the caption's region it follows the
    // picture, which is where Docling puts a figure's caption.
    expect(textsOf(reordered)).toEqual(["Seed Query", "Figure 1: An example."]);
  });

  it("places table cells at their table, not at the end of the page", () => {
    const cells = [
      line("Model", 186, 52, 27),
      line("Rouge-1", 294, 52, 35),
      line("Our model", 186, 152, 43),
    ];
    const body = line("BERTSUM is the first model of its kind.", 54, 362, 239);
    const regions: DoclingRegion[] = [
      region(293, 745, 24, 10, { label: "page_footer", text: "18730" }),
      region(179, 53, 253, 113),
      region(54, 362, 239, 74, { text: body.text }),
    ];

    const reordered = orderByDoclingReadingOrder(
      [page([body, ...cells])],
      regions
    );

    expect(textsOf(reordered)).toEqual([
      "Model",
      "Rouge-1",
      "Our model",
      body.text,
    ]);
  });

  it("walks nested groups so references are not skipped", () => {
    const doc = {
      body: { children: [{ $ref: "#/groups/0" }] },
      groups: [
        {
          children: [{ $ref: "#/texts/0" }, { $ref: "#/texts/1" }],
          self_ref: "#/groups/0",
        },
      ],
      texts: [
        {
          prov: [{ bbox: { b: 100, l: 54, r: 293, t: 130 }, page_no: 8 }],
          self_ref: "#/texts/0",
        },
        {
          prov: [{ bbox: { b: 60, l: 54, r: 293, t: 90 }, page_no: 8 }],
          self_ref: "#/texts/1",
        },
      ],
    };

    const regions = listDoclingRegions(doc);

    expect(regions.map((entry) => entry.y0)).toEqual([100, 60]);
  });

  it("lists a table as a region, in reading order and without text", () => {
    const doc = {
      body: {
        children: [{ $ref: "#/texts/0" }, { $ref: "#/tables/0" }],
      },
      tables: [
        {
          prov: [{ bbox: { b: 680, l: 95, r: 515, t: 739 }, page_no: 3 }],
          self_ref: "#/tables/0",
        },
      ],
      texts: [
        {
          label: "page_footer",
          prov: [{ bbox: { b: 37, l: 293, r: 317, t: 45 }, page_no: 3 }],
          self_ref: "#/texts/0",
          text: "18727",
        },
      ],
    };

    const regions = listDoclingRegions(doc);

    expect(regions).toEqual([
      {
        label: "page_footer",
        pageNumber: 3,
        text: "18727",
        x0: 293,
        x1: 317,
        y0: 37,
        y1: 45,
      },
      { pageNumber: 3, text: undefined, x0: 95, x1: 515, y0: 680, y1: 739 },
    ]);
  });

  it("skips a region whose box is incomplete instead of guessing", () => {
    const whole = {
      prov: [{ bbox: { b: 100, l: 54, r: 293, t: 130 }, page_no: 1 }],
      self_ref: "#/texts/0",
    };
    // No `t`: a box with only three edges would otherwise compute a bogus overlap.
    const incomplete = {
      prov: [{ bbox: { b: 60, l: 54, r: 293 }, page_no: 1 }],
      self_ref: "#/texts/1",
    };

    const regions = listDoclingRegions({
      body: { children: [{ $ref: "#/texts/0" }, { $ref: "#/texts/1" }] },
      texts: [whole, incomplete],
    });

    expect(regions).toHaveLength(1);
    expect(regions[0]?.y1).toBe(130);
  });

  it("lets a PDF's own structure-tree order win over the layout model", () => {
    const tagged = page([
      { ...line("Tagged first paragraph.", 61, 396, 244), structOrder: 0 },
      { ...line("Tagged second paragraph.", 61, 158, 244), structOrder: 1 },
    ]);
    // Read top to bottom, this box ranks the second paragraph first.
    const misleading = [region(61, 158, 244, 250)];

    const reordered = orderByDoclingReadingOrder([tagged], misleading);

    expect(reordered[0]?.fragments).toEqual(tagged.fragments);
    expect(reordered[0]?.fragments[0]?.structOrder).toBe(0);
  });

  it("extracts heading levels and doc.furniture entries from DoclingDocument JSON", () => {
    const doc = {
      body: {
        children: [{ $ref: "#/texts/0" }, { $ref: "#/texts/1" }],
      },
      furniture: {
        children: [{ $ref: "#/texts/2" }],
      },
      texts: [
        {
          label: "section_header",
          level: 1,
          prov: [{ bbox: { b: 680, l: 54, r: 240, t: 700 }, page_no: 1 }],
          self_ref: "#/texts/0",
          text: "Introduction",
        },
        {
          label: "section_header",
          level: 2,
          prov: [{ bbox: { b: 640, l: 54, r: 240, t: 656 }, page_no: 1 }],
          self_ref: "#/texts/1",
          text: "Motivation",
        },
        {
          label: "page_header",
          prov: [{ bbox: { b: 750, l: 180, r: 420, t: 765 }, page_no: 1 }],
          self_ref: "#/texts/2",
          text: "Journal of Machine Learning",
        },
      ],
    };

    const regions = listDoclingRegions(doc);

    expect(regions).toHaveLength(3);
    expect(regions[0]?.level).toBe(1);
    expect(regions[1]?.level).toBe(2);
    expect(regions[2]).toMatchObject({
      contentLayer: "furniture",
      label: "page_header",
      text: "Journal of Machine Learning",
    });
  });

  it("maps Docling semantic labels and furniture onto app BlockTypes", () => {
    expect(
      mapDoclingRegionToBlockType(
        region(0, 0, 100, 12, {
          contentLayer: "furniture",
          label: "page_header",
          text: "Conference Proceedings 2026",
        })
      )
    ).toBe("header_footer");
    expect(
      mapDoclingRegionToBlockType(
        region(0, 0, 30, 12, {
          contentLayer: "furniture",
          label: "page_footer",
          text: "42",
        })
      )
    ).toBe("page_number");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "title" }))
    ).toBe("title");
    expect(
      mapDoclingRegionToBlockType(
        region(0, 0, 100, 12, { label: "section_header" })
      )
    ).toBe("heading");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "caption" }))
    ).toBe("caption");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "footnote" }))
    ).toBe("footnote");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "table" }))
    ).toBe("table");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "code" }))
    ).toBe("code");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "formula" }))
    ).toBe("math");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "list_item" }))
    ).toBe("list_item");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "text" }))
    ).toBe("body");
    expect(
      mapDoclingRegionToBlockType(region(0, 0, 100, 12, { label: "picture" }))
    ).toBeUndefined();
  });

  it("uses Docling labels, furniture, and heading hierarchy in layout analysis", () => {
    // All fragments intentionally share identical 10pt regular font so only
    // Docling's semantic metadata can distinguish types and heading depths.
    const fragments: RawTextFragment[] = [
      line("Quarterly Technical Report", 180, 28, 220),
      line("A Unified Architecture for Audio Reading", 90, 80, 380),
      line("Overview", 54, 130, 100),
      line("System Design", 54, 160, 120),
      line("Streaming Pipeline", 54, 190, 140),
      line("All text flows through a single stage.", 54, 215, 240),
      line("Second closely spaced paragraph.", 54, 228, 240),
      line("Note on the experimental setup.", 54, 260, 220),
      line("Model Latency 12ms", 54, 300, 160),
      line("const x = compute(y);", 54, 340, 160),
      line("E = mc2", 54, 380, 80),
      line("Supporting observation below the table.", 54, 420, 240),
      line("References", 54, 470, 100),
      line("Vaswani et al. Attention Is All You Need.", 54, 495, 240),
      line("Appendix A", 54, 540, 100),
      line("Additional proof details live here.", 54, 565, 240),
      line("7", 295, 755, 16),
    ];

    const regions: DoclingRegion[] = [
      region(180, 28, 220, 12, {
        contentLayer: "furniture",
        label: "page_header",
        text: "Quarterly Technical Report",
      }),
      region(90, 80, 380, 14, {
        label: "title",
        text: "A Unified Architecture for Audio Reading",
      }),
      region(54, 130, 100, 12, {
        label: "section_header",
        level: 1,
        text: "Overview",
      }),
      region(54, 160, 120, 12, {
        label: "section_header",
        level: 2,
        text: "System Design",
      }),
      region(54, 190, 140, 12, {
        label: "section_header",
        level: 3,
        text: "Streaming Pipeline",
      }),
      region(54, 215, 240, 11, {
        label: "text",
        text: "All text flows through a single stage.",
      }),
      region(54, 228, 240, 11, {
        label: "text",
        text: "Second closely spaced paragraph.",
      }),
      region(54, 260, 220, 12, {
        label: "caption",
        text: "Note on the experimental setup.",
      }),
      region(54, 300, 160, 12, {
        label: "table",
        text: "Model Latency 12ms",
      }),
      region(54, 340, 160, 12, {
        label: "code",
        text: "const x = compute(y);",
      }),
      region(54, 380, 80, 12, {
        label: "formula",
        text: "E = mc2",
      }),
      region(54, 420, 240, 12, {
        label: "footnote",
        text: "Supporting observation below the table.",
      }),
      region(54, 470, 100, 12, {
        label: "section_header",
        level: 1,
        text: "References",
      }),
      region(54, 495, 240, 12, {
        label: "text",
        text: "Vaswani et al. Attention Is All You Need.",
      }),
      region(54, 540, 100, 12, {
        label: "section_header",
        level: 1,
        text: "Appendix A",
      }),
      region(54, 565, 240, 12, {
        label: "text",
        text: "Additional proof details live here.",
      }),
      region(295, 755, 16, 12, {
        contentLayer: "furniture",
        label: "page_footer",
        text: "7",
      }),
    ];

    const ordered = orderByDoclingReadingOrder([page(fragments)], regions);
    const analysis = analyzeDocumentLayout(ordered, []);

    const typeOf = (needle: string) =>
      analysis.blocks.find((b) => b.text.includes(needle))?.type;

    expect(typeOf("Quarterly Technical Report")).toBe("header_footer");
    expect(typeOf("7")).toBe("page_number");
    expect(typeOf("A Unified Architecture")).toBe("title");
    expect(typeOf("Overview")).toBe("heading");
    expect(typeOf("All text flows")).toBe("body");
    expect(typeOf("Second closely spaced")).toBe("body");
    // Adjacent Docling regions stay distinct blocks even when tightly spaced.
    expect(
      analysis.blocks.find((b) => b.text.includes("All text flows"))?.id
    ).not.toBe(
      analysis.blocks.find((b) => b.text.includes("Second closely spaced"))?.id
    );
    expect(typeOf("Note on the experimental setup")).toBe("caption");
    expect(typeOf("Model Latency 12ms")).toBe("table");
    expect(typeOf("const x = compute(y);")).toBe("code");
    expect(typeOf("E = mc2")).toBe("math");
    expect(typeOf("Supporting observation")).toBe("footnote");
    expect(typeOf("References")).toBe("heading");
    expect(typeOf("Vaswani et al.")).toBe("references");
    expect(typeOf("Appendix A")).toBe("heading");
    expect(typeOf("Additional proof details")).toBe("body");

    // Heading hierarchy from Docling drives nested outline & sections.
    expect(analysis.outline.map((item) => item.title)).toEqual([
      "Overview",
      "References",
      "Appendix A",
    ]);
    expect(analysis.outline[0]?.children[0]?.title).toBe("System Design");
    expect(analysis.outline[0]?.children[0]?.level).toBe(2);
    expect(analysis.outline[0]?.children[0]?.children[0]?.title).toBe(
      "Streaming Pipeline"
    );
    expect(analysis.outline[0]?.children[0]?.children[0]?.level).toBe(3);
  });
});
