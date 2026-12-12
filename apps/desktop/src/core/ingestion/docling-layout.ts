import type { BlockType } from "../../shared/types/document";
import type { RawPageInput, RawTextFragment } from "./layout-analyzer";

/**
 * Reading-order and semantic-region helper around Docling's layout model (via
 * `docling.rs`).
 *
 * Docling ORDERS and LABELS the fragments this app extracts with pdf.js; it
 * never decides what the text is. Every fragment survives, with its own box,
 * font and style flags, so word boxes and TTS highlighting are untouched.
 *
 * Docling's own structure does most of the work. It labels page furniture,
 * headings (with hierarchy levels), captions, footnotes, tables, code and
 * formulas, gives a paragraph that runs over a page break one box per page,
 * and orders every region. The one gap is a paragraph that continues in the
 * other column of the same page: that is one item with a single box which
 * covers only its first part. The lines such a box misses are attached to the
 * item whose text they continue.
 */

/** A region in PDF points, origin bottom-left, the frame Docling reports. */
export interface DoclingRegion {
  /** `furniture` for a running header or page number, `body` for everything else. */
  contentLayer?: string;
  /** Docling's label, such as `text`, `section_header` or `page_footer`. */
  label?: string;
  /** 1-based heading level from Docling's HeadingHierarchyModel, when present. */
  level?: number;
  pageNumber: number;
  /** Only text items carry text; tables and pictures do not. */
  text?: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

interface DoclingBox {
  b: number;
  l: number;
  r: number;
  t: number;
}

interface DoclingProvenance {
  bbox: DoclingBox;
  charspan?: [number, number];
  page_no: number;
}

interface DoclingNode {
  children?: { $ref: string }[];
  content_layer?: string;
  label?: string;
  level?: number;
  prov?: DoclingProvenance[];
  self_ref?: string;
  text?: string;
}

interface DoclingDocumentLike {
  [key: string]: unknown;
  body?: DoclingNode;
  furniture?: DoclingNode;
}

const STANDALONE_PAGE_NUM_RE =
  /^(?:(?:page|p\.?)\s*)?\d{1,5}(?:\s*(?:of|\/)\s*\d{1,5})?$|^[—–-]\s*\d{1,5}\s*[—–-]$|^[ivxlcdm]{1,5}$/iu;

/**
 * Structure-tree positions are small, dense integers starting at 0. Starting
 * layout-model ranks far above them keeps a page that carries both orders from
 * ever interleaving the two.
 */
const DOCLING_ORDER_BASE = 1_000_000;

/** How far a fragment's centre may sit outside a region's box and still belong. */
const REGION_PADDING = 4;

/**
 * A line is treated as part of the one above it when the gap between them is
 * no larger than this multiple of the line height.
 */
const BLOCK_GAP = 1.7;

/** Shorter lines are too common to name the one item they came from. */
const MIN_OWNER_TEXT_LENGTH = 12;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const refOf = (value: unknown): string | null =>
  isRecord(value) && typeof value.self_ref === "string" ? value.self_ref : null;

const normalise = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");

const isCompleteBox = (
  prov: DoclingProvenance | undefined
): prov is DoclingProvenance =>
  prov !== undefined &&
  Number.isFinite(prov.bbox?.l) &&
  Number.isFinite(prov.bbox?.r) &&
  Number.isFinite(prov.bbox?.b) &&
  Number.isFinite(prov.bbox?.t) &&
  Number.isFinite(prov.page_no);

/**
 * Flattens a DoclingDocument tree into one ordered list of regions.
 *
 * The walk is recursive on purpose: `body.children` holds groups such as lists
 * and references whose items live one level down, so a flat pass over the body
 * skips every reference of a paper. Tables and pictures are regions too. A
 * table has no item for its cells and a picture's labels sit inside its box, so
 * leaving them out would leave real text with nothing to attach to.
 *
 * An item has one region per provenance entry. A paragraph that runs over a
 * page break is one item with a box on each page, and each box's `charspan`
 * says which part of the text lies there. A region with an incomplete box is
 * skipped rather than guessed at.
 */
export const listDoclingRegions = (
  doc: DoclingDocumentLike
): DoclingRegion[] => {
  const byRef = new Map<string, DoclingNode>();
  for (const value of Object.values(doc)) {
    if (!Array.isArray(value)) {
      continue;
    }
    for (const entry of value) {
      const ref = refOf(entry);
      if (ref) {
        byRef.set(ref, entry as DoclingNode);
      }
    }
  }

  const ordered: DoclingRegion[] = [];
  const seen = new Set<string>();

  const visit = (node: DoclingNode, defaultContentLayer?: string): void => {
    for (const child of node.children ?? []) {
      const ref = child.$ref;
      if (!ref || seen.has(ref)) {
        continue;
      }
      seen.add(ref);
      const hit = byRef.get(ref);
      if (!hit) {
        continue;
      }
      const contentLayer = hit.content_layer ?? defaultContentLayer;
      const level =
        typeof hit.level === "number" &&
        Number.isFinite(hit.level) &&
        hit.level >= 1
          ? Math.trunc(hit.level)
          : undefined;
      for (const prov of hit.prov ?? []) {
        if (!isCompleteBox(prov)) {
          continue;
        }
        const [start, end] = prov.charspan ?? [];
        const entry: DoclingRegion = {
          contentLayer,
          label: hit.label,
          pageNumber: prov.page_no,
          text:
            typeof hit.text === "string"
              ? hit.text.slice(start ?? 0, end)
              : undefined,
          x0: prov.bbox.l,
          x1: prov.bbox.r,
          y0: prov.bbox.b,
          y1: prov.bbox.t,
        };
        if (level !== undefined) {
          entry.level = level;
        }
        ordered.push(entry);
      }
      visit(hit, contentLayer);
    }
  };

  if (doc.body) {
    visit(doc.body);
  }
  if (doc.furniture) {
    visit(doc.furniture, "furniture");
  }
  return ordered;
};

const DOCLING_LABEL_TO_BLOCK_TYPE: Readonly<Record<string, BlockType>> = {
  bibliography: "references",
  caption: "caption",
  code: "code",
  footnote: "footnote",
  formula: "math",
  list_item: "list_item",
  paragraph: "body",
  reference: "references",
  section_header: "heading",
  table: "table",
  text: "body",
  title: "title",
};

/**
 * Maps a Docling region's semantic label / content layer onto this app's
 * `BlockType`. Returns `undefined` for non-textual or ambiguous container
 * regions (such as `picture`) so the downstream layout analyzer falls back to
 * its own heuristics for any fragments inside them.
 */
export const mapDoclingRegionToBlockType = (
  region: DoclingRegion
): BlockType | undefined => {
  const normalizedLabel = region.label?.trim().toLowerCase();
  const isFurniture =
    region.contentLayer?.trim().toLowerCase() === "furniture" ||
    normalizedLabel === "page_header" ||
    normalizedLabel === "page_footer";

  if (isFurniture) {
    const trimmedText = region.text?.trim() ?? "";
    const isPageNum =
      trimmedText.length > 0 &&
      trimmedText.length <= 16 &&
      STANDALONE_PAGE_NUM_RE.test(trimmedText);
    return isPageNum ? "page_number" : "header_footer";
  }

  return normalizedLabel
    ? DOCLING_LABEL_TO_BLOCK_TYPE[normalizedLabel]
    : undefined;
};

/**
 * Vertical extent of a fragment in PDF points, measured from the BOTTOM of the
 * page. `RawTextFragment.bbox.y` is a normalised distance from the top, while
 * pdf.js text and Docling's boxes both use a bottom-left frame, so the flip
 * happens here once.
 */
const fragmentY = (fragment: RawTextFragment, page: RawPageInput) => {
  const y1 = (1 - fragment.bbox.y) * page.height;
  return [y1 - fragment.bbox.h * page.height, y1] as const;
};

/**
 * True when a page already carries a reading order of its own: a PDF's
 * structure tree, the one source the document itself declares.
 */
const hasStructOrder = (page: RawPageInput): boolean =>
  page.fragments.some((fragment) => fragment.structOrder !== undefined);

/**
 * The region a fragment sits in, or -1. Only the line's vertical centre has to
 * fall inside the region: judging the whole box loses lines whose region was
 * drawn a few points too small. A region that contains the centre outright wins
 * over one that only reaches it through the padding, so a caption is not taken
 * by the picture it sits under.
 */
const regionRankOf = (
  fragment: RawTextFragment,
  page: RawPageInput,
  regions: readonly DoclingRegion[]
): number => {
  const x0 = fragment.bbox.x * page.width;
  const x1 = x0 + fragment.bbox.w * page.width;
  const [bottom, top] = fragmentY(fragment, page);
  const centre = (bottom + top) / 2;

  let padded = -1;
  for (const [rank, region] of regions.entries()) {
    if (x1 <= region.x0 - REGION_PADDING || x0 >= region.x1 + REGION_PADDING) {
      continue;
    }
    if (
      centre < region.y0 - REGION_PADDING ||
      centre > region.y1 + REGION_PADDING
    ) {
      continue;
    }
    if (
      centre >= region.y0 &&
      centre <= region.y1 &&
      x1 > region.x0 &&
      x0 < region.x1
    ) {
      return rank;
    }
    if (padded < 0) {
      padded = rank;
    }
  }
  return padded;
};

interface LooseBlock {
  /** Distance from the top of the page to the block's lowest line. */
  bottom: number;
  fragments: RawTextFragment[];
}

/** A block while it is being assembled, before its fragments are resolved. */
interface BlockAssembly {
  bottom: number;
  indices: number[];
}

/**
 * Groups the fragments no region covers into blocks of consecutive lines. The
 * lines of one paragraph end up beside each other, so a block can be identified
 * by its longest line even when its last line is too short to mean anything on
 * its own.
 *
 * Position decides only which block a fragment belongs to, never its place
 * inside the block. A subscript sits a few points off the baseline of the text
 * it belongs to, so sorting by position would lift it out of its line and it
 * would be read as a stray word; the incoming order already runs left to right.
 */
const groupIntoBlocks = (
  fragments: readonly RawTextFragment[],
  page: RawPageInput
): LooseBlock[] => {
  const byPosition = fragments
    .map((fragment, index) => ({ fragment, index }))
    .toSorted(
      (a, b) =>
        a.fragment.bbox.y - b.fragment.bbox.y ||
        a.fragment.bbox.x - b.fragment.bbox.x
    );

  const lines: { bottom: number; indices: number[]; top: number }[] = [];
  for (const { fragment, index } of byPosition) {
    const top = fragment.bbox.y * page.height;
    const bottom = top + fragment.bbox.h * page.height;
    const line = lines.at(-1);
    if (line && top < line.bottom) {
      line.indices.push(index);
      line.bottom = Math.max(line.bottom, bottom);
    } else {
      lines.push({ bottom, indices: [index], top });
    }
  }

  const blocks: BlockAssembly[] = [];
  let current: BlockAssembly | null = null;

  for (const { bottom, indices, top } of lines) {
    const height = bottom - top;
    if (current && top - current.bottom <= BLOCK_GAP * Math.max(height, 4)) {
      current.indices.push(...indices);
      current.bottom = bottom;
    } else {
      current = { bottom, indices: [...indices] };
      blocks.push(current);
    }
  }

  return blocks.map(({ bottom, indices }) => ({
    bottom,
    fragments: indices
      .toSorted((a, b) => a - b)
      .map((index) => fragments[index] as RawTextFragment),
  }));
};

const inSameColumn = (
  region: DoclingRegion,
  xCentre: number,
  pageWidth: number
): boolean =>
  (region.x0 + region.x1) / 2 < pageWidth / 2 === xCentre < pageWidth / 2;

/**
 * The region that ends closest above a block in its column, or -1. Comparing
 * columns keeps a block beside a figure in its own column instead of pulling it
 * under the figure.
 */
const rankAbove = (
  block: LooseBlock,
  page: RawPageInput,
  pageRegions: readonly DoclingRegion[]
): number => {
  const [first] = block.fragments;
  if (!first) {
    return -1;
  }
  const xCentre = (first.bbox.x + first.bbox.w / 2) * page.width;
  const top = (1 - first.bbox.y) * page.height;

  let best = -1;
  let bestBottom = Number.NEGATIVE_INFINITY;
  for (const [rank, region] of pageRegions.entries()) {
    if (
      inSameColumn(region, xCentre, page.width) &&
      region.y1 <= top &&
      region.y1 > bestBottom
    ) {
      best = rank;
      bestBottom = region.y1;
    }
  }

  return best;
};

/**
 * The position, among the page's regions, of the one whose text a block
 * continues, or -1. The block's longest line has to be long enough to name one
 * region's text in the whole document and no other's. Docling gives the
 * continuation of a cross-page paragraph a region of its own, so the region
 * continued is always one on this page.
 */
const rankOfContinuation = (
  block: LooseBlock,
  regions: readonly DoclingRegion[],
  pageRegions: readonly DoclingRegion[]
): number => {
  const [longest] = block.fragments
    .map((fragment) => normalise(fragment.text))
    .toSorted((a, b) => b.length - a.length);

  if (!longest || longest.length < MIN_OWNER_TEXT_LENGTH) {
    return -1;
  }

  let owner: DoclingRegion | undefined;
  for (const region of regions) {
    if (!region.text || !normalise(region.text).includes(longest)) {
      continue;
    }
    if (owner) {
      return -1;
    }
    owner = region;
  }

  return owner ? pageRegions.indexOf(owner) : -1;
};

/**
 * Reorders each page's fragments into Docling's reading order.
 *
 * A fragment takes the position of the region its line sits in, so table cells
 * land at their table and a page number stays where Docling puts it. The lines
 * no region covers are grouped into blocks and each block is read straight
 * after the region whose text it continues, or after the one closest above it
 * in its column when it continues nothing. A block above every region of its
 * column is read first there. No block is ever dropped or moved to the end of
 * the page.
 *
 * Pages without any Docling region are returned untouched, and so are pages
 * that already have a structure-tree order, which is the document's own.
 *
 * Every fragment that ends up in the sequence receives its position as
 * `structOrder`, offset clear of any structure-tree order so the two can never
 * collide. The layout analyzer sorts by `structOrder` first, which is what
 * makes the order stick; without it the analyzer re-sorts every page by
 * position and undoes this.
 */
export const orderByDoclingReadingOrder = (
  pages: RawPageInput[],
  regions: readonly DoclingRegion[]
): RawPageInput[] =>
  pages.map((page) => {
    const pageRegions = regions.filter(
      (region) => region.pageNumber === page.pageNumber
    );

    if (pageRegions.length === 0 || hasStructOrder(page)) {
      return page;
    }

    // Each region's own fragments, plus the blocks read just before and just
    // after it.
    const own: RawTextFragment[][] = pageRegions.map(() => []);
    const after: RawTextFragment[][] = pageRegions.map(() => []);
    const firstInColumn: RawTextFragment[][] = pageRegions.map(() => []);
    const loose: RawTextFragment[] = [];

    const regionMeta = pageRegions.map((region, rank) => ({
      blockType: mapDoclingRegionToBlockType(region),
      headingLevel:
        region.label?.trim().toLowerCase() === "section_header"
          ? region.level
          : undefined,
      regionId: `p${page.pageNumber}_r${rank}`,
    }));

    const attachRegionMeta = (
      fragment: RawTextFragment,
      rank: number
    ): RawTextFragment => {
      const meta = regionMeta[rank];
      if (!meta) {
        return fragment;
      }
      return {
        ...fragment,
        ...(meta.blockType ? { doclingBlockType: meta.blockType } : {}),
        ...(meta.headingLevel === undefined
          ? {}
          : { doclingHeadingLevel: meta.headingLevel }),
        doclingRegionId: meta.regionId,
      };
    };

    for (const fragment of page.fragments) {
      const rank = regionRankOf(fragment, page, pageRegions);
      if (rank >= 0) {
        own[rank]?.push(attachRegionMeta(fragment, rank));
      } else {
        loose.push(fragment);
      }
    }

    for (const block of groupIntoBlocks(loose, page)) {
      const continued = rankOfContinuation(block, regions, pageRegions);
      if (continued >= 0) {
        after[continued]?.push(
          ...block.fragments.map((fragment) =>
            attachRegionMeta(fragment, continued)
          )
        );
        continue;
      }
      const above = rankAbove(block, page, pageRegions);
      if (above >= 0) {
        after[above]?.push(...block.fragments);
      } else {
        const [first] = block.fragments;
        const xCentre =
          ((first?.bbox.x ?? 0) + (first?.bbox.w ?? 0) / 2) * page.width;
        const start = pageRegions.findIndex((region) =>
          inSameColumn(region, xCentre, page.width)
        );
        firstInColumn[Math.max(start, 0)]?.push(...block.fragments);
      }
    }

    // Stable: fragments sharing a region keep their incoming (left-to-right,
    // top-to-bottom) order inside it.
    const sequence: RawTextFragment[] = [];
    for (const [rank, fragments] of own.entries()) {
      sequence.push(
        ...(firstInColumn[rank] ?? []),
        ...fragments,
        ...(after[rank] ?? [])
      );
    }

    return {
      ...page,
      fragments: sequence.map((fragment, index) => ({
        ...fragment,
        structOrder: DOCLING_ORDER_BASE + index,
      })),
    };
  });
