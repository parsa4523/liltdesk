import type {
  BlockType,
  DocumentBlock,
  NormalizedRect,
  OutlineItem,
  PageRecord,
  PageSourceType,
  SectionNode,
  SentenceSpan,
  WordToken,
} from "../../shared/types/document";
import type { OcrResult } from "../../shared/types/ocr";
import type { PronunciationEntry } from "../../shared/types/tts";
import { estimateTokenCount } from "./chunker";
import { normalizeForSpeech } from "./text-normalizer";

export interface RawTextFragment {
  bbox: NormalizedRect;
  /** Semantic block type supplied by an ML layout model (e.g. Docling). */
  doclingBlockType?: BlockType;
  /** 1-based heading level from Docling's HeadingHierarchyModel, when present. */
  doclingHeadingLevel?: number;
  /** Stable per-page region identifier from Docling so adjacent regions stay distinct blocks. */
  doclingRegionId?: string;
  fontName: string;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  isMonospace: boolean;
  mcid?: string;
  structOrder?: number;
  structRole?: string;
  text: string;
}

export interface RawPageInput {
  fragments: RawTextFragment[];
  height: number;
  pageNumber: number;
  rotation: number;
  sourceType: PageSourceType;
  structTreeOrder?: number[];
  width: number;
}

export interface LayoutAnalysisResult {
  blocks: DocumentBlock[];
  outline: OutlineItem[];
  pages: PageRecord[];
  sections: SectionNode[];
  sentences: SentenceSpan[];
}

interface VisualLine {
  bbox: NormalizedRect;
  chromeType?: "header_footer" | "page_number";
  columnIndex: number;
  doclingBlockType?: BlockType;
  doclingHeadingLevel?: number;
  doclingRegionId?: string;
  fontSize: number;
  fragments: RawTextFragment[];
  isBold: boolean;
  isItalic: boolean;
  isMonospace: boolean;
  isTableRow?: boolean;
  structOrder?: number;
  structRole?: string;
  text: string;
}

interface AssembledBlock {
  bbox: NormalizedRect;
  columnIndex: number;
  doclingBlockType?: BlockType;
  doclingHeadingLevel?: number;
  fontSize: number;
  forcedType?: BlockType;
  isBold: boolean;
  isMonospace: boolean;
  isTableCandidate: boolean;
  lines: VisualLine[];
  pageNumber: number;
  text: string;
  words: WordToken[];
}

interface GutterCandidate {
  center: number;
  end: number;
  start: number;
  width: number;
}

const LIGATURE_RE = /[\uFB00-\uFB06]/gu;
const LIGATURE_REPLACEMENTS: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

const PAGE_NUMBER_RE =
  /^(?:(?:page|p\.?)\s*)?\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$|^[—–-]\s*\d{1,4}\s*[—–-]$/iu;
const ROMAN_PAGE_NUM_RE = /^[ivxlcdm]{1,5}$/iu;
const DIGITS_RE = /\d+/gu;
const MULTI_SPACE_RE = /\s+/gu;
const CAPTION_START_RE =
  /^(?:Figure|Fig\.|Table|Tab\.|Algorithm|Listing)\s*\d+\s*(?:[:.—–-]|\s|$)/iu;
const LIST_ITEM_START_RE =
  /^(?:[•◦▪▫‣●○■□–—*-]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s+/u;
const REFERENCES_HEADING_RE =
  /^(?:(?:\d+\.?|[IVX]+\.?)\s+)?(?:references|bibliography|works\s+cited|literature\s+cited)$/iu;
const APPENDIX_HEADING_RE =
  /^(?:appendix(?:\s+[A-Z0-9]+)?|supplementary\s+material)/iu;
const KNOWN_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*\.?|[IVX]+\.?)\s+)?(?:abstract|introduction|background|related\s+work|preliminaries|method|methodology|approach|model|architecture|experiments?|experimental\s+setup|evaluation|results?|analysis|discussion|limitations?|conclusion|conclusions|future\s+work|acknowledgments?|acknowledgements?|references|bibliography|appendix)\b/iu;
const NUMBERED_HEADING_L3_RE = /^\d+\.\d+\.\d+\.?\s+\S/u;
const NUMBERED_HEADING_L2_RE = /^\d+\.\d+\.?\s+\S/u;
const NUMBERED_HEADING_L1_RE = /^(?:\d+|[IVX]+)\.\s+[A-Z]/u;
const NUMBERED_HEADING_NO_DOT_RE = /^\d+\s+[A-Z][A-Za-z]/u;
const FOOTNOTE_START_RE = /^(?:\d{1,2}|[*†‡§¶])\s+[A-Z]/u;
const TRAILING_HYPHEN_RE = /[A-Za-z][-‐\u00AD]$/u;
const DOUBLE_HYPHEN_RE = /--$/u;
const LOWERCASE_START_RE = /^[a-z]/u;
const SENTENCE_END_PUNCT_RE = /[.!?:]$/u;
const EQUATION_TAG_RE = /\(\d+(?:\.\d+)?\)\s*$/u;
const MATH_SYMBOL_RE = /[=<>≤≥≠≈×÷±→←↔⇒∞∑∏∫∂∇∈∉⊂⊆∪∩∀∃√α-ωΑ-Ω^_{}\\|[\]]/gu;
const NON_SPACE_RE = /\S+/gu;
const MCID_DIGITS_RE = /(?<digits>\d+)$/u;

const PROTECTED_ABBREV_END_RE =
  /(?:^|[\s(])(?:et\s+al|e\.g|i\.e|fig|figs|eq|eqs|eqn|eqns|sec|secs|sect|tab|tabs|ref|refs|app|ch|vol|no|vs|cf|etc|alg|thm|def|prop|lem|cor|ex|dr|prof|mr|mrs|ms|st|jr|sr|inc|ltd|approx|ca|pp|p|al|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|[A-Z])\.$/iu;

const SENTENCE_SEGMENTER = new Intl.Segmenter("en", {
  granularity: "sentence",
});

const normalizeLigatures = (text: string): string =>
  text.replaceAll(LIGATURE_RE, (m) => LIGATURE_REPLACEMENTS[m] ?? m);

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
};

const unionRects = (rects: NormalizedRect[]): NormalizedRect => {
  if (rects.length === 0) {
    return { h: 0, w: 0, x: 0, y: 0 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }

  return {
    h: clamp01(maxY - minY),
    w: clamp01(maxX - minX),
    x: clamp01(minX),
    y: clamp01(minY),
  };
};

const computeBodyFontSize = (pages: RawPageInput[]): number => {
  const buckets = new Map<number, number>();
  for (const page of pages) {
    for (const frag of page.fragments) {
      const len = frag.text.trim().length;
      if (len === 0 || frag.fontSize <= 0) {
        continue;
      }
      const rounded = Math.round(frag.fontSize * 2) / 2;
      buckets.set(rounded, (buckets.get(rounded) ?? 0) + len);
    }
  }

  let bestSize = 10;
  let bestWeight = -1;
  for (const [size, weight] of buckets) {
    if (weight > bestWeight) {
      bestWeight = weight;
      bestSize = size;
    }
  }

  return bestSize;
};

const joinLineFragments = (fragments: RawTextFragment[]): string => {
  if (fragments.length === 0) {
    return "";
  }
  let result = "";
  let prevFrag: RawTextFragment | undefined;

  for (const frag of fragments) {
    const clean = normalizeLigatures(frag.text);
    if (clean.length === 0) {
      continue;
    }
    if (prevFrag && result.length > 0) {
      const prevEnd = prevFrag.bbox.x + prevFrag.bbox.w;
      const gap = frag.bbox.x - prevEnd;
      const avgCharW =
        prevFrag.text.length > 0
          ? prevFrag.bbox.w / prevFrag.text.length
          : 0.008;
      const needsSpace =
        !result.endsWith(" ") &&
        !clean.startsWith(" ") &&
        gap > Math.max(0.0015, avgCharW * 0.25);
      if (needsSpace) {
        result += " ";
      }
    }
    result += clean;
    prevFrag = frag;
  }

  return result.trim();
};

const makeVisualLine = (
  fragments: RawTextFragment[],
  columnIndex: number
): VisualLine => {
  const sorted = [...fragments].toSorted((a, b) => a.bbox.x - b.bbox.x);
  const text = joinLineFragments(sorted);
  const bbox = unionRects(sorted.map((f) => f.bbox));

  let totalChars = 0;
  let weightedSize = 0;
  let boldChars = 0;
  let italicChars = 0;
  let monoChars = 0;
  let minStructOrder: number | undefined;
  let structRole: string | undefined;
  let doclingBlockType: BlockType | undefined;
  let doclingHeadingLevel: number | undefined;
  let doclingRegionId: string | undefined;

  for (const frag of sorted) {
    const len = Math.max(1, frag.text.trim().length);
    totalChars += len;
    weightedSize += frag.fontSize * len;
    if (frag.isBold) {
      boldChars += len;
    }
    if (frag.isItalic) {
      italicChars += len;
    }
    if (frag.isMonospace) {
      monoChars += len;
    }
    if (frag.structOrder !== undefined) {
      minStructOrder =
        minStructOrder === undefined
          ? frag.structOrder
          : Math.min(minStructOrder, frag.structOrder);
    }
    if (!structRole && frag.structRole) {
      ({ structRole } = frag);
    }
    if (!doclingBlockType && frag.doclingBlockType) {
      ({ doclingBlockType } = frag);
    }
    if (
      doclingHeadingLevel === undefined &&
      frag.doclingHeadingLevel !== undefined
    ) {
      ({ doclingHeadingLevel } = frag);
    }
    if (!doclingRegionId && frag.doclingRegionId) {
      ({ doclingRegionId } = frag);
    }
  }

  return {
    bbox,
    columnIndex,
    doclingBlockType,
    doclingHeadingLevel,
    doclingRegionId,
    fontSize: totalChars > 0 ? weightedSize / totalChars : 10,
    fragments: sorted,
    isBold: totalChars > 0 && boldChars / totalChars >= 0.55,
    isItalic: totalChars > 0 && italicChars / totalChars >= 0.55,
    isMonospace: totalChars > 0 && monoChars / totalChars >= 0.65,
    structOrder: minStructOrder,
    structRole,
    text,
  };
};

const groupTaggedFragmentsIntoLines = (
  nonEmpty: RawTextFragment[]
): VisualLine[] => {
  const ordered = [...nonEmpty].toSorted((a, b) => {
    const oa = a.structOrder ?? Number.POSITIVE_INFINITY;
    const ob = b.structOrder ?? Number.POSITIVE_INFINITY;
    if (oa !== ob) {
      return oa - ob;
    }
    if (Math.abs(a.bbox.y - b.bbox.y) > 0.005) {
      return a.bbox.y - b.bbox.y;
    }
    return a.bbox.x - b.bbox.x;
  });

  const lines: VisualLine[] = [];
  let current: RawTextFragment[] = [];

  for (const frag of ordered) {
    const prev = current.at(-1);
    if (!prev) {
      current = [frag];
      continue;
    }

    const prevCy = prev.bbox.y + prev.bbox.h / 2;
    const currCy = frag.bbox.y + frag.bbox.h / 2;
    const yTol = Math.max(Math.min(prev.bbox.h, frag.bbox.h) * 0.6, 0.006);
    const sameLine = Math.abs(currCy - prevCy) <= yTol;
    const sameRegion = prev.doclingRegionId === frag.doclingRegionId;
    const xGap = frag.bbox.x - (prev.bbox.x + prev.bbox.w);
    const adjacent = frag.bbox.x >= prev.bbox.x - 0.01 && xGap <= 0.06;

    if (sameLine && sameRegion && adjacent) {
      current.push(frag);
    } else {
      lines.push(makeVisualLine(current, 0));
      current = [frag];
    }
  }

  if (current.length > 0) {
    lines.push(makeVisualLine(current, 0));
  }
  return lines;
};

const groupGeometricFragmentsIntoLines = (
  nonEmpty: RawTextFragment[]
): VisualLine[] => {
  const byY = [...nonEmpty].toSorted((a, b) => {
    const aCy = a.bbox.y + a.bbox.h / 2;
    const bCy = b.bbox.y + b.bbox.h / 2;
    if (Math.abs(aCy - bCy) > 0.002) {
      return aCy - bCy;
    }
    return a.bbox.x - b.bbox.x;
  });

  const rows: RawTextFragment[][] = [];
  for (const frag of byY) {
    const fragCy = frag.bbox.y + frag.bbox.h / 2;
    const lastRow = rows.at(-1);
    if (!lastRow) {
      rows.push([frag]);
      continue;
    }

    const rowRect = unionRects(lastRow.map((f) => f.bbox));
    const rowCy = rowRect.y + rowRect.h / 2;
    const yTol = Math.max(Math.min(rowRect.h, frag.bbox.h) * 0.55, 0.005);

    if (Math.abs(fragCy - rowCy) <= yTol) {
      lastRow.push(frag);
    } else {
      rows.push([frag]);
    }
  }

  const segments: VisualLine[] = [];
  for (const row of rows) {
    const sortedRow = [...row].toSorted((a, b) => a.bbox.x - b.bbox.x);
    let currentSeg: RawTextFragment[] = [];

    for (const frag of sortedRow) {
      const prev = currentSeg.at(-1);
      if (!prev) {
        currentSeg = [frag];
        continue;
      }

      const gap = frag.bbox.x - (prev.bbox.x + prev.bbox.w);
      const avgCharW =
        prev.text.length > 0 ? prev.bbox.w / prev.text.length : 0.007;
      const splitThreshold = Math.max(0.03, Math.min(0.055, avgCharW * 3.8));

      if (gap > splitThreshold) {
        segments.push(makeVisualLine(currentSeg, 0));
        currentSeg = [frag];
      } else {
        currentSeg.push(frag);
      }
    }

    if (currentSeg.length > 0) {
      segments.push(makeVisualLine(currentSeg, 0));
    }
  }

  return segments;
};

const groupFragmentsIntoHorizontalSegments = (
  fragments: RawTextFragment[],
  respectStructOrder: boolean
): VisualLine[] => {
  const nonEmpty = fragments.filter((f) => f.text.trim().length > 0);
  if (nonEmpty.length === 0) {
    return [];
  }
  return respectStructOrder
    ? groupTaggedFragmentsIntoLines(nonEmpty)
    : groupGeometricFragmentsIntoLines(nonEmpty);
};

const normalizeChromeKey = (text: string): string =>
  text
    .replaceAll(DIGITS_RE, "#")
    .replaceAll(MULTI_SPACE_RE, " ")
    .trim()
    .toLowerCase();

const isStandalonePageNumber = (line: VisualLine): boolean => {
  const trimmed = line.text.trim();
  if (trimmed.length === 0 || trimmed.length > 16) {
    return false;
  }
  const inTopBand = line.bbox.y < 0.095;
  const inBottomBand = line.bbox.y + line.bbox.h > 0.905;
  if (!inTopBand && !inBottomBand) {
    return false;
  }
  if (PAGE_NUMBER_RE.test(trimmed)) {
    return true;
  }
  return inBottomBand && ROMAN_PAGE_NUM_RE.test(trimmed);
};

const detectRepeatingChromeKeys = (
  pageSegmentsMap: Map<number, VisualLine[]>,
  totalPages: number
): Set<string> => {
  if (totalPages < 2) {
    return new Set();
  }

  const keyPages = new Map<string, Set<number>>();

  for (const [pageNumber, segments] of pageSegmentsMap) {
    const topLines = segments.filter((s) => s.bbox.y < 0.095);
    const bottomLines = segments.filter((s) => s.bbox.y + s.bbox.h > 0.905);

    const recordBand = (bandName: string, lines: VisualLine[]): void => {
      for (const line of lines) {
        if (isStandalonePageNumber(line)) {
          continue;
        }
        const norm = normalizeChromeKey(line.text);
        if (norm.length < 2) {
          continue;
        }
        const yBucket = Math.round(line.bbox.y * 25);
        const key = `${bandName}:${yBucket}:${norm}`;
        const set = keyPages.get(key) ?? new Set<number>();
        set.add(pageNumber);
        keyPages.set(key, set);
      }
    };

    recordBand("top", topLines);
    recordBand("bottom", bottomLines);
  }

  const minPages =
    totalPages >= 4 ? Math.max(2, Math.floor(totalPages * 0.35)) : 2;
  const repeating = new Set<string>();

  for (const [key, pagesSet] of keyPages) {
    if (pagesSet.size >= minPages) {
      repeating.add(key);
    }
  }

  return repeating;
};

const resolveStructOrderForPage = (
  page: RawPageInput
): { fragments: RawTextFragment[]; useTaggedPath: boolean } => {
  const orderIndexByMcid = new Map<number, number>();
  if (page.structTreeOrder && page.structTreeOrder.length > 0) {
    for (const [idx, mcidNum] of page.structTreeOrder.entries()) {
      orderIndexByMcid.set(mcidNum, idx);
    }
  }

  let taggedCount = 0;
  let totalNonEmpty = 0;

  const resolved: RawTextFragment[] = [];
  for (const frag of page.fragments) {
    let { structOrder } = frag;
    if (
      structOrder === undefined &&
      frag.mcid !== undefined &&
      orderIndexByMcid.size > 0
    ) {
      const mcidMatch = MCID_DIGITS_RE.exec(frag.mcid);
      const digits = mcidMatch?.groups?.digits;
      if (digits) {
        structOrder = orderIndexByMcid.get(Math.trunc(Number(digits)));
      }
    }

    if (frag.text.trim().length > 0) {
      totalNonEmpty += 1;
      if (structOrder !== undefined) {
        taggedCount += 1;
      }
    }

    resolved.push(
      structOrder === frag.structOrder ? frag : { ...frag, structOrder }
    );
  }

  const useTaggedPath = totalNonEmpty > 0 && taggedCount / totalNonEmpty >= 0.6;

  return { fragments: resolved, useTaggedPath };
};

const detectTableRows = (segments: VisualLine[]): Set<VisualLine> => {
  const rows: VisualLine[][] = [];
  const byY = [...segments].toSorted((a, b) => a.bbox.y - b.bbox.y);

  for (const seg of byY) {
    const segCy = seg.bbox.y + seg.bbox.h / 2;
    const lastRow = rows.at(-1);
    const first = lastRow?.[0];
    if (!lastRow || !first) {
      rows.push([seg]);
      continue;
    }
    const rowCy = first.bbox.y + first.bbox.h / 2;
    const tol = Math.max(Math.min(first.bbox.h, seg.bbox.h) * 0.6, 0.006);
    if (Math.abs(segCy - rowCy) <= tol) {
      lastRow.push(seg);
    } else {
      rows.push([seg]);
    }
  }

  const tableLines = new Set<VisualLine>();
  let runStart = -1;

  const isMultiCellRow = (row: VisualLine[]): boolean =>
    row.length >= 3 && row.filter((s) => s.bbox.w < 0.25).length >= 3;

  for (let i = 0; i <= rows.length; i += 1) {
    const row = rows[i];
    const qualifies = row !== undefined && isMultiCellRow(row);
    if (qualifies && runStart === -1) {
      runStart = i;
    } else if (!qualifies && runStart !== -1) {
      if (i - runStart >= 2) {
        for (let r = runStart; r < i; r += 1) {
          for (const seg of rows[r] ?? []) {
            tableLines.add(seg);
          }
        }
      }
      runStart = -1;
    }
  }

  return tableLines;
};

const findEmptyGutterCandidates = (narrow: VisualLine[]): GutterCandidate[] => {
  const bins = 200;
  const counts = Array.from({ length: bins }, () => 0);

  for (const seg of narrow) {
    const startBin = Math.max(0, Math.floor(seg.bbox.x * bins));
    const endBin = Math.min(
      bins - 1,
      Math.ceil((seg.bbox.x + seg.bbox.w) * bins)
    );
    for (let b = startBin; b <= endBin; b += 1) {
      counts[b] = (counts[b] ?? 0) + 1;
    }
  }

  const minBin = Math.floor(0.22 * bins);
  const maxBin = Math.ceil(0.78 * bins);
  const minGutterWidthBins = 4;
  // A real gutter can be crossed by a handful of outliers (a wide table header,
  // a stray page number). Requiring every bin to be perfectly empty lets one
  // such line hide the whole gutter, after which both columns get read
  // line-by-line as a single stream. Ignore a small fraction of crossings.
  const maxGutterCrossings = Math.max(2, Math.ceil(narrow.length * 0.04));

  const candidates: GutterCandidate[] = [];
  let gStart = -1;

  for (let b = minBin; b <= maxBin; b += 1) {
    const isEmpty = (counts[b] ?? 0) <= maxGutterCrossings;
    if (isEmpty && gStart === -1) {
      gStart = b;
    } else if (!isEmpty && gStart !== -1) {
      const widthBins = b - gStart;
      if (widthBins >= minGutterWidthBins) {
        candidates.push({
          center: (gStart + b) / (2 * bins),
          end: b / bins,
          start: gStart / bins,
          width: widthBins / bins,
        });
      }
      gStart = -1;
    }
  }
  if (gStart !== -1 && maxBin - gStart >= minGutterWidthBins) {
    candidates.push({
      center: (gStart + maxBin) / (2 * bins),
      end: maxBin / bins,
      start: gStart / bins,
      width: (maxBin - gStart) / bins,
    });
  }

  return candidates;
};

const detectColumnGutters = (segments: VisualLine[]): number[] => {
  const narrow = segments.filter((s) => !s.isTableRow && s.bbox.w < 0.52);
  if (narrow.length < 4) {
    return [];
  }

  const candidates = findEmptyGutterCandidates(narrow);
  if (candidates.length === 0) {
    return [];
  }

  const leftThird = candidates.find(
    (c) => c.center >= 0.26 && c.center <= 0.41
  );
  const rightThird = candidates.find(
    (c) => c.center >= 0.59 && c.center <= 0.74
  );
  if (leftThird && rightThird) {
    const col0 = narrow.filter((s) => s.bbox.x + s.bbox.w <= leftThird.end);
    const col1 = narrow.filter(
      (s) =>
        s.bbox.x >= leftThird.start && s.bbox.x + s.bbox.w <= rightThird.end
    );
    const col2 = narrow.filter((s) => s.bbox.x >= rightThird.start);
    if (col0.length >= 2 && col1.length >= 2 && col2.length >= 2) {
      return [leftThird.center, rightThird.center];
    }
  }

  const centerCandidates = candidates
    .filter((c) => c.center >= 0.36 && c.center <= 0.64)
    .toSorted(
      (a, b) =>
        Math.abs(a.center - 0.5) - Math.abs(b.center - 0.5) || b.width - a.width
    );

  for (const cand of centerCandidates) {
    const leftLines = narrow.filter((s) => s.bbox.x + s.bbox.w <= cand.end);
    const rightLines = narrow.filter((s) => s.bbox.x >= cand.start);
    const leftMaxW = Math.max(0, ...leftLines.map((s) => s.bbox.w));
    const rightMaxW = Math.max(0, ...rightLines.map((s) => s.bbox.w));

    const validTwoCol =
      leftLines.length >= 2 &&
      rightLines.length >= 2 &&
      ((leftMaxW >= 0.16 && rightMaxW >= 0.16) ||
        (leftLines.length >= 3 && rightLines.length >= 3));

    if (validTwoCol) {
      return [cand.center];
    }
  }

  return [];
};

const assignColumnIndex = (rect: NormalizedRect, gutters: number[]): number => {
  if (gutters.length === 0) {
    return 0;
  }
  const cx = rect.x + rect.w / 2;
  let col = 0;
  for (const g of gutters) {
    if (cx > g) {
      col += 1;
    }
  }
  return col;
};

const crossesAnyGutter = (rect: NormalizedRect, gutters: number[]): boolean => {
  for (const g of gutters) {
    if (rect.x < g - 0.01 && rect.x + rect.w > g + 0.01) {
      return true;
    }
  }
  return false;
};

const orderSegmentsXYCut = (
  segments: VisualLine[],
  gutters: number[]
): VisualLine[][] => {
  if (segments.length === 0) {
    return [];
  }

  const sortedByY = [...segments].toSorted((a, b) => {
    if (Math.abs(a.bbox.y - b.bbox.y) > 0.004) {
      return a.bbox.y - b.bbox.y;
    }
    return a.bbox.x - b.bbox.x;
  });

  if (gutters.length === 0) {
    return [sortedByY];
  }

  interface Band {
    kind: "multicolumn" | "span" | "table";
    lines: VisualLine[];
  }

  const bands: Band[] = [];
  for (const seg of sortedByY) {
    let kind: Band["kind"] = "multicolumn";
    if (seg.isTableRow) {
      kind = "table";
    } else if (crossesAnyGutter(seg.bbox, gutters)) {
      kind = "span";
    }

    const last = bands.at(-1);
    if (last && last.kind === kind) {
      last.lines.push(seg);
    } else {
      bands.push({ kind, lines: [seg] });
    }
  }

  const orderedGroups: VisualLine[][] = [];
  for (const band of bands) {
    if (band.kind === "span" || band.kind === "table") {
      orderedGroups.push(
        band.lines.map((line) => ({ ...line, columnIndex: 0 }))
      );
    } else {
      const colCount = gutters.length + 1;
      const columns: VisualLine[][] = Array.from(
        { length: colCount },
        () => []
      );
      for (const line of band.lines) {
        const colIdx = assignColumnIndex(line.bbox, gutters);
        columns[colIdx]?.push({ ...line, columnIndex: colIdx });
      }
      for (const colLines of columns) {
        if (colLines.length > 0) {
          colLines.sort((a, b) => {
            if (Math.abs(a.bbox.y - b.bbox.y) > 0.004) {
              return a.bbox.y - b.bbox.y;
            }
            return a.bbox.x - b.bbox.x;
          });
          orderedGroups.push(colLines);
        }
      }
    }
  }

  return orderedGroups;
};

const isHeadingStarter = (line: VisualLine, bodyFontSize: number): boolean => {
  const trimmed = line.text.trim();
  if (trimmed.length === 0 || trimmed.length > 140) {
    return false;
  }
  if (line.fontSize >= bodyFontSize * 1.12) {
    return true;
  }
  return (
    line.isBold &&
    (KNOWN_HEADING_RE.test(trimmed) ||
      NUMBERED_HEADING_L1_RE.test(trimmed) ||
      NUMBERED_HEADING_L2_RE.test(trimmed) ||
      NUMBERED_HEADING_L3_RE.test(trimmed) ||
      NUMBERED_HEADING_NO_DOT_RE.test(trimmed))
  );
};

const isFootnoteTransition = (
  prev: VisualLine,
  curr: VisualLine,
  bodyFontSize: number
): boolean =>
  curr.bbox.y > 0.72 &&
  curr.fontSize <= bodyFontSize * 0.88 &&
  (prev.fontSize > bodyFontSize * 0.88 || FOOTNOTE_START_RE.test(curr.text));

const hasStructuralSplit = (
  prev: VisualLine,
  curr: VisualLine,
  bodyFontSize: number
): boolean => {
  if (
    prev.columnIndex !== curr.columnIndex ||
    prev.isMonospace !== curr.isMonospace
  ) {
    return true;
  }
  if (curr.bbox.y < prev.bbox.y - Math.max(prev.bbox.h * 0.5, 0.008)) {
    return true;
  }
  if (Math.abs(curr.fontSize - prev.fontSize) / bodyFontSize > 0.14) {
    return true;
  }
  if (CAPTION_START_RE.test(curr.text) || LIST_ITEM_START_RE.test(curr.text)) {
    return true;
  }
  return isFootnoteTransition(prev, curr, bodyFontSize);
};

const shouldStartNewBlock = (
  prev: VisualLine,
  curr: VisualLine,
  bodyFontSize: number,
  colLeftX: number,
  colRightX: number
): boolean => {
  if (prev.doclingRegionId || curr.doclingRegionId) {
    return prev.doclingRegionId !== curr.doclingRegionId;
  }
  if (prev.isTableRow !== curr.isTableRow) {
    return true;
  }
  if (prev.isTableRow && curr.isTableRow) {
    const gapY = curr.bbox.y - (prev.bbox.y + prev.bbox.h);
    return gapY > Math.max(prev.bbox.h * 1.6, 0.02);
  }
  if (hasStructuralSplit(prev, curr, bodyFontSize)) {
    return true;
  }

  const prevLooksHeading =
    prev.isBold &&
    prev.text.length <= 120 &&
    !SENTENCE_END_PUNCT_RE.test(prev.text);
  const currLooksHeading = isHeadingStarter(curr, bodyFontSize);
  if (
    (prevLooksHeading && !curr.isBold) ||
    (!prev.isBold && currLooksHeading)
  ) {
    return true;
  }

  const lineHeight = Math.max(prev.bbox.h, curr.bbox.h, 0.01);
  const gapY = curr.bbox.y - (prev.bbox.y + prev.bbox.h);
  if (gapY > Math.max(lineHeight * 0.72, 0.012)) {
    return true;
  }

  const colWidth = Math.max(0.05, colRightX - colLeftX);
  const prevEndedEarly =
    prev.bbox.x + prev.bbox.w < colRightX - colWidth * 0.14;
  const currIndented = curr.bbox.x - colLeftX > 0.014;
  return (
    prevEndedEarly &&
    SENTENCE_END_PUNCT_RE.test(prev.text.trim()) &&
    (currIndented || gapY > lineHeight * 0.25)
  );
};

const extractLineWordTokens = (
  line: VisualLine
): { rect: NormalizedRect; text: string }[] => {
  const tokens: { rect: NormalizedRect; text: string }[] = [];

  for (const frag of line.fragments) {
    const cleanText = normalizeLigatures(frag.text);
    const totalLen = Math.max(1, cleanText.length);
    const re = new RegExp(NON_SPACE_RE.source, "gu");

    for (
      let match = re.exec(cleanText);
      match !== null;
      match = re.exec(cleanText)
    ) {
      const [word] = match;
      const startRatio = match.index / totalLen;
      const widthRatio = word.length / totalLen;
      tokens.push({
        rect: {
          h: clamp01(frag.bbox.h),
          w: clamp01(Math.max(0.002, frag.bbox.w * widthRatio)),
          x: clamp01(frag.bbox.x + frag.bbox.w * startRatio),
          y: clamp01(frag.bbox.y),
        },
        text: word,
      });
    }
  }

  return tokens;
};

const isHyphenBreakBetween = (
  firstLine: VisualLine | undefined,
  secondLine: VisualLine | undefined
): boolean => {
  if (!firstLine || !secondLine) {
    return false;
  }
  const firstTrimmed = firstLine.text.trim();
  const secondTrimmed = secondLine.text.trim();
  return (
    TRAILING_HYPHEN_RE.test(firstTrimmed) &&
    !DOUBLE_HYPHEN_RE.test(firstTrimmed) &&
    LOWERCASE_START_RE.test(secondTrimmed)
  );
};

const summarizeLineStyles = (lines: VisualLine[]) => {
  let totalWeight = 0;
  let sizeSum = 0;
  let boldWeight = 0;
  let monoWeight = 0;
  let doclingBlockType: BlockType | undefined;
  let doclingHeadingLevel: number | undefined;

  for (const line of lines) {
    const w = Math.max(1, line.text.length);
    totalWeight += w;
    sizeSum += line.fontSize * w;
    if (line.isBold) {
      boldWeight += w;
    }
    if (line.isMonospace) {
      monoWeight += w;
    }
    doclingBlockType ??= line.doclingBlockType;
    doclingHeadingLevel ??= line.doclingHeadingLevel;
  }

  return {
    doclingBlockType,
    doclingHeadingLevel,
    fontSize: totalWeight > 0 ? sizeSum / totalWeight : 10,
    isBold: totalWeight > 0 && boldWeight / totalWeight >= 0.55,
    isMonospace: totalWeight > 0 && monoWeight / totalWeight >= 0.65,
  };
};

const assembleLinesIntoBlock = (
  pageNumber: number,
  columnIndex: number,
  lines: VisualLine[],
  forcedType?: BlockType
): AssembledBlock => {
  let text = "";
  const words: WordToken[] = [];

  for (const [lineIdx, line] of lines.entries()) {
    const lineTokens = extractLineWordTokens(line);
    if (lineTokens.length === 0) {
      continue;
    }

    const isHyphenBreak = isHyphenBreakBetween(line, lines[lineIdx + 1]);
    const prevWasHyphenBreak =
      lineIdx > 0 && isHyphenBreakBetween(lines[lineIdx - 1], line);

    for (const [tokIdx, tok] of lineTokens.entries()) {
      const isLastOnLine = tokIdx === lineTokens.length - 1;
      const isFirstOnLine = tokIdx === 0;
      const tokenText =
        isLastOnLine && isHyphenBreak ? tok.text.slice(0, -1) : tok.text;

      if (tokenText.length === 0) {
        continue;
      }

      const needsSpace =
        text.length > 0 && !(isFirstOnLine && prevWasHyphenBreak);
      if (needsSpace) {
        text += " ";
      }

      const startChar = text.length;
      text += tokenText;
      words.push({
        endChar: text.length,
        rect: tok.rect,
        startChar,
        text: tokenText,
      });
    }
  }

  const styles = summarizeLineStyles(lines);

  return {
    bbox: unionRects(lines.map((l) => l.bbox)),
    columnIndex,
    ...styles,
    forcedType,
    isTableCandidate: lines.some((l) => l.isTableRow),
    lines,
    pageNumber,
    text: text.trim(),
    words,
  };
};

const groupColumnLinesIntoBlocks = (
  pageNumber: number,
  lines: VisualLine[],
  bodyFontSize: number
): AssembledBlock[] => {
  if (lines.length === 0) {
    return [];
  }

  const colLeftX = Math.min(...lines.map((l) => l.bbox.x));
  const colRightX = Math.max(...lines.map((l) => l.bbox.x + l.bbox.w));
  const blocks: AssembledBlock[] = [];
  let current: VisualLine[] = [];

  for (const line of lines) {
    const prev = current.at(-1);
    if (!prev) {
      current = [line];
      continue;
    }

    if (shouldStartNewBlock(prev, line, bodyFontSize, colLeftX, colRightX)) {
      blocks.push(
        assembleLinesIntoBlock(pageNumber, prev.columnIndex, current)
      );
      current = [line];
    } else {
      current.push(line);
    }
  }

  if (current.length > 0) {
    const colIdx = current[0]?.columnIndex ?? 0;
    blocks.push(assembleLinesIntoBlock(pageNumber, colIdx, current));
  }

  return blocks;
};

const computeMathDensity = (text: string): number => {
  const nonSpace = text.replaceAll(MULTI_SPACE_RE, "");
  if (nonSpace.length === 0) {
    return 0;
  }
  const matches = nonSpace.match(MATH_SYMBOL_RE);
  return (matches?.length ?? 0) / nonSpace.length;
};

const isHeadingBlock = (blk: AssembledBlock, bodyFontSize: number): boolean => {
  const trimmed = blk.text.trim();
  if (
    trimmed.length > 220 ||
    blk.lines.length > 3 ||
    SENTENCE_END_PUNCT_RE.test(trimmed)
  ) {
    return false;
  }
  if (blk.fontSize >= bodyFontSize * 1.12) {
    return true;
  }
  return (
    blk.isBold &&
    (KNOWN_HEADING_RE.test(trimmed) ||
      NUMBERED_HEADING_L1_RE.test(trimmed) ||
      NUMBERED_HEADING_L2_RE.test(trimmed) ||
      NUMBERED_HEADING_L3_RE.test(trimmed) ||
      NUMBERED_HEADING_NO_DOT_RE.test(trimmed) ||
      trimmed.length <= 90)
  );
};

const isFootnoteBlock = (blk: AssembledBlock, bodyFontSize: number): boolean =>
  blk.bbox.y > 0.72 && blk.fontSize <= bodyFontSize * 0.88 && !blk.isMonospace;

const isMathBlock = (trimmed: string): boolean => {
  const mathDensity = computeMathDensity(trimmed);
  return (
    mathDensity >= 0.18 ||
    (EQUATION_TAG_RE.test(trimmed) && mathDensity >= 0.08)
  );
};

const isAppendixHeading = (
  blk: AssembledBlock,
  trimmed: string,
  bodyFontSize: number
): boolean =>
  trimmed.length <= 220 &&
  blk.lines.length <= 3 &&
  APPENDIX_HEADING_RE.test(trimmed) &&
  (blk.isBold || blk.fontSize >= bodyFontSize * 1.08);

const isReferencesHeading = (blk: AssembledBlock, trimmed: string): boolean =>
  trimmed.length <= 220 &&
  blk.lines.length <= 3 &&
  REFERENCES_HEADING_RE.test(trimmed);

const inferSingleBlockType = (
  blk: AssembledBlock,
  isTitle: boolean,
  bodyFontSize: number,
  inReferences: boolean
): { nextInReferences: boolean; type: BlockType } => {
  const trimmed = blk.text.trim();
  if (blk.forcedType) {
    return { nextInReferences: inReferences, type: blk.forcedType };
  }
  if (blk.doclingBlockType) {
    if (blk.doclingBlockType === "heading") {
      if (isReferencesHeading(blk, trimmed)) {
        return { nextInReferences: true, type: "heading" };
      }
      if (APPENDIX_HEADING_RE.test(trimmed)) {
        return { nextInReferences: false, type: "heading" };
      }
      return { nextInReferences: inReferences, type: "heading" };
    }
    if (
      inReferences &&
      (blk.doclingBlockType === "body" || blk.doclingBlockType === "list_item")
    ) {
      return { nextInReferences: true, type: "references" };
    }
    return { nextInReferences: inReferences, type: blk.doclingBlockType };
  }
  if (isTitle) {
    return { nextInReferences: inReferences, type: "title" };
  }
  if (blk.isTableCandidate) {
    return { nextInReferences: inReferences, type: "table" };
  }
  if (CAPTION_START_RE.test(trimmed)) {
    return { nextInReferences: inReferences, type: "caption" };
  }
  if (isFootnoteBlock(blk, bodyFontSize)) {
    return { nextInReferences: inReferences, type: "footnote" };
  }
  if (blk.isMonospace) {
    return { nextInReferences: inReferences, type: "code" };
  }
  if (isReferencesHeading(blk, trimmed)) {
    return { nextInReferences: true, type: "heading" };
  }
  if (isAppendixHeading(blk, trimmed, bodyFontSize)) {
    return { nextInReferences: false, type: "heading" };
  }
  if (inReferences) {
    return { nextInReferences: true, type: "references" };
  }
  if (isHeadingBlock(blk, bodyFontSize)) {
    return { nextInReferences: inReferences, type: "heading" };
  }
  if (isMathBlock(trimmed)) {
    return { nextInReferences: inReferences, type: "math" };
  }
  if (LIST_ITEM_START_RE.test(trimmed)) {
    return { nextInReferences: inReferences, type: "list_item" };
  }
  return { nextInReferences: inReferences, type: "body" };
};

const classifyBlocks = (
  assembled: AssembledBlock[],
  bodyFontSize: number
): { blocks: DocumentBlock[]; headingLevelByBlockId: Map<string, number> } => {
  const hasDoclingTitle = assembled.some(
    (blk) => blk.doclingBlockType === "title"
  );
  let titleBlockIdx = -1;
  let largestPage1Size = bodyFontSize * 1.2;

  if (!hasDoclingTitle) {
    for (const [idx, blk] of assembled.entries()) {
      if (
        blk.pageNumber === 1 &&
        !blk.forcedType &&
        !blk.doclingBlockType &&
        blk.bbox.y < 0.4 &&
        blk.fontSize >= largestPage1Size
      ) {
        largestPage1Size = blk.fontSize;
        titleBlockIdx = idx;
      }
    }
  }

  let inReferencesSection = false;
  const blocks: DocumentBlock[] = [];
  const headingLevelByBlockId = new Map<string, number>();
  const pageBlockCounters = new Map<number, number>();

  for (const [idx, blk] of assembled.entries()) {
    const classified = inferSingleBlockType(
      blk,
      idx === titleBlockIdx,
      bodyFontSize,
      inReferencesSection
    );
    inReferencesSection = classified.nextInReferences;

    const pageOrder = pageBlockCounters.get(blk.pageNumber) ?? 0;
    pageBlockCounters.set(blk.pageNumber, pageOrder + 1);
    const id = `b_p${blk.pageNumber}_${pageOrder}`;

    if (
      classified.type === "heading" &&
      blk.doclingHeadingLevel !== undefined
    ) {
      headingLevelByBlockId.set(id, blk.doclingHeadingLevel);
    }

    blocks.push({
      bbox: blk.bbox,
      columnIndex: blk.columnIndex,
      fontSize: Math.round(blk.fontSize * 10) / 10,
      id,
      isBold: blk.isBold,
      pageNumber: blk.pageNumber,
      readingOrderIndex: pageOrder,
      text: blk.text.trim(),
      type: classified.type,
    });
  }

  return { blocks, headingLevelByBlockId };
};

const segmentSentencesProtected = (
  text: string
): { endOffset: number; startOffset: number; text: string }[] => {
  const rawSegments: { end: number; segment: string; start: number }[] = [];

  for (const part of SENTENCE_SEGMENTER.segment(text)) {
    rawSegments.push({
      end: part.index + part.segment.length,
      segment: part.segment,
      start: part.index,
    });
  }

  if (rawSegments.length === 0) {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return [];
    }
    const lead = text.indexOf(trimmed);
    return [
      { endOffset: lead + trimmed.length, startOffset: lead, text: trimmed },
    ];
  }

  const merged: { end: number; start: number }[] = [];
  for (const seg of rawSegments) {
    const prev = merged.at(-1);
    if (!prev) {
      merged.push({ end: seg.end, start: seg.start });
      continue;
    }

    const prevText = text.slice(prev.start, prev.end).trimEnd();
    const currText = seg.segment.trimStart();
    const shouldMerge =
      PROTECTED_ABBREV_END_RE.test(prevText) ||
      LOWERCASE_START_RE.test(currText) ||
      currText.startsWith(")") ||
      currText.startsWith("]") ||
      currText.startsWith(",");

    if (shouldMerge) {
      prev.end = seg.end;
    } else {
      merged.push({ end: seg.end, start: seg.start });
    }
  }

  const results: { endOffset: number; startOffset: number; text: string }[] =
    [];
  for (const span of merged) {
    const slice = text.slice(span.start, span.end);
    const trimmed = slice.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const localLead = slice.indexOf(trimmed);
    const startOffset = span.start + localLead;
    results.push({
      endOffset: startOffset + trimmed.length,
      startOffset,
      text: trimmed,
    });
  }

  return results;
};

const groupWordRectsByLine = (words: WordToken[]): NormalizedRect[] => {
  if (words.length === 0) {
    return [];
  }

  const lineGroups: NormalizedRect[][] = [];
  for (const word of words) {
    const r = word.rect;
    const cy = r.y + r.h / 2;
    const lastGroup = lineGroups.at(-1);
    const lastRect = lastGroup?.at(-1);
    if (!lastGroup || !lastRect) {
      lineGroups.push([r]);
      continue;
    }
    const lastCy = lastRect.y + lastRect.h / 2;
    const tol = Math.max(Math.max(r.h, lastRect.h) * 0.55, 0.005);
    if (Math.abs(cy - lastCy) <= tol) {
      lastGroup.push(r);
    } else {
      lineGroups.push([r]);
    }
  }

  return lineGroups.map((group) => unionRects(group));
};

const buildSentencesForBlock = (
  block: DocumentBlock,
  assembled: AssembledBlock,
  startOrderIndex: number,
  dictionary?: PronunciationEntry[]
): SentenceSpan[] => {
  if (block.text.length === 0) {
    return [];
  }

  const keepWhole =
    block.type === "heading" ||
    block.type === "title" ||
    block.type === "page_number" ||
    block.type === "header_footer" ||
    block.type === "code" ||
    block.type === "math";

  const spans = keepWhole
    ? [{ endOffset: block.text.length, startOffset: 0, text: block.text }]
    : segmentSentencesProtected(block.text);

  const sentences: SentenceSpan[] = [];
  let orderIndex = startOrderIndex;

  for (const span of spans) {
    const sentenceWords: WordToken[] = [];
    for (const w of assembled.words) {
      if (w.endChar > span.startOffset && w.startChar < span.endOffset) {
        const clippedStart = Math.max(w.startChar, span.startOffset);
        const clippedEnd = Math.min(w.endChar, span.endOffset);
        sentenceWords.push({
          endChar: clippedEnd - span.startOffset,
          rect: w.rect,
          startChar: clippedStart - span.startOffset,
          text: block.text.slice(clippedStart, clippedEnd),
        });
      }
    }

    const rects =
      sentenceWords.length > 0
        ? groupWordRectsByLine(sentenceWords)
        : [block.bbox];

    const normalized = normalizeForSpeech(span.text, dictionary);

    for (const mapping of normalized.wordMap) {
      const idx = sentenceWords.findIndex(
        (w) =>
          w.endChar > mapping.sourceStartChar &&
          w.startChar < mapping.sourceEndChar
      );
      if (idx !== -1) {
        mapping.sourceWordIndex = idx;
      }
    }

    sentences.push({
      blockId: block.id,
      blockType: block.type,
      id: `s_${orderIndex}`,
      orderIndex,
      pageNumber: block.pageNumber,
      rawText: span.text,
      rects,
      sectionId: block.sectionId,
      speakableText: normalized.speakableText,
      wordMap: normalized.wordMap,
      words: sentenceWords.length > 0 ? sentenceWords : undefined,
    });

    orderIndex += 1;
  }

  return sentences;
};

const inferHeadingLevel = (
  block: DocumentBlock,
  rankedHeadingSizes: number[]
): number => {
  const title = block.text.trim();
  if (NUMBERED_HEADING_L3_RE.test(title)) {
    return 3;
  }
  if (NUMBERED_HEADING_L2_RE.test(title)) {
    return 2;
  }
  if (
    NUMBERED_HEADING_L1_RE.test(title) ||
    NUMBERED_HEADING_NO_DOT_RE.test(title) ||
    REFERENCES_HEADING_RE.test(title) ||
    APPENDIX_HEADING_RE.test(title)
  ) {
    return 1;
  }

  const rounded = Math.round((block.fontSize ?? 10) * 2) / 2;
  const sizeIdx = rankedHeadingSizes.indexOf(rounded);
  return sizeIdx === -1 ? 1 : Math.min(3, sizeIdx + 1);
};

const flattenPdfOutline = (
  items: OutlineItem[],
  maxPage: number
): SectionNode[] => {
  const nodes: SectionNode[] = [];

  const visit = (list: OutlineItem[], parentId?: string, depth = 1): void => {
    for (const item of list) {
      const id = item.id || `sec_${nodes.length}`;
      nodes.push({
        id,
        level: item.level || depth,
        pageEnd: maxPage,
        pageStart: Math.max(1, item.pageNumber),
        parentId,
        title: item.title.trim() || "Untitled Section",
        tokenCount: 0,
      });
      if (item.children.length > 0) {
        visit(item.children, id, depth + 1);
      }
    }
  };

  visit(items);

  for (const [i, node] of nodes.entries()) {
    let endPage = maxPage;
    for (let j = i + 1; j < nodes.length; j += 1) {
      const next = nodes[j];
      if (next && next.level <= node.level) {
        endPage = Math.max(node.pageStart, next.pageStart);
        break;
      }
    }
    node.pageEnd = endPage;
  }

  return nodes;
};

const popStackToLevel = <T extends { level: number }>(
  stack: T[],
  level: number
): T | undefined => {
  while (stack.length > 0 && (stack.at(-1)?.level ?? 1) >= level) {
    stack.pop();
  }
  return stack.at(-1);
};

const buildFallbackOutlineAndSections = (
  blocks: DocumentBlock[],
  maxPage: number,
  headingLevelByBlockId?: ReadonlyMap<string, number>
): {
  headingToSection: Map<string, string>;
  outline: OutlineItem[];
  sections: SectionNode[];
} => {
  const headingBlocks = blocks.filter((b) => b.type === "heading");
  const titleBlock = blocks.find((b) => b.type === "title");
  const headingToSection = new Map<string, string>();

  if (headingBlocks.length === 0) {
    const rootTitle = titleBlock?.text ?? "Document";
    const rootId = "sec_0";
    if (titleBlock) {
      headingToSection.set(titleBlock.id, rootId);
    }
    const outline: OutlineItem[] = titleBlock
      ? [
          {
            children: [],
            id: rootId,
            level: 1,
            pageNumber: titleBlock.pageNumber,
            title: rootTitle,
          },
        ]
      : [];
    const sections: SectionNode[] = [
      {
        id: rootId,
        level: 1,
        pageEnd: Math.max(1, maxPage),
        pageStart: 1,
        title: rootTitle,
        tokenCount: 0,
      },
    ];
    return { headingToSection, outline, sections };
  }

  const sizeSet = new Set<number>();
  for (const h of headingBlocks) {
    sizeSet.add(Math.round((h.fontSize ?? 10) * 2) / 2);
  }
  const rankedSizes = [...sizeSet].toSorted((a, b) => b - a);

  const outlineRoots: OutlineItem[] = [];
  const outlineStack: OutlineItem[] = [];
  const sections: SectionNode[] = [];
  const sectionStack: SectionNode[] = [];

  for (const h of headingBlocks) {
    const level =
      headingLevelByBlockId?.get(h.id) ?? inferHeadingLevel(h, rankedSizes);
    const secId = `sec_${sections.length}`;
    headingToSection.set(h.id, secId);

    const parentSection = popStackToLevel(sectionStack, level);
    const sectionNode: SectionNode = {
      id: secId,
      level,
      pageEnd: maxPage,
      pageStart: h.pageNumber,
      parentId: parentSection?.id,
      title: h.text,
      tokenCount: 0,
    };
    sections.push(sectionNode);
    sectionStack.push(sectionNode);

    const outlineItem: OutlineItem = {
      children: [],
      id: secId,
      level,
      pageNumber: h.pageNumber,
      title: h.text,
    };
    const parentOutline = popStackToLevel(outlineStack, level);
    if (parentOutline) {
      parentOutline.children.push(outlineItem);
    } else {
      outlineRoots.push(outlineItem);
    }
    outlineStack.push(outlineItem);
  }

  return { headingToSection, outline: outlineRoots, sections };
};

const assignBlocksToPdfOutlineSections = (
  blocks: DocumentBlock[],
  finalSections: SectionNode[]
): void => {
  let currentSectionId = finalSections[0]?.id ?? "sec_0";
  let nextSectionCursor = 0;

  for (const block of blocks) {
    while (nextSectionCursor < finalSections.length) {
      const candidate = finalSections[nextSectionCursor];
      if (!candidate) {
        break;
      }
      const titleMatches =
        (block.type === "heading" || block.type === "title") &&
        block.pageNumber === candidate.pageStart &&
        block.text
          .toLowerCase()
          .includes(candidate.title.toLowerCase().slice(0, 12));
      const pagePassed = block.pageNumber > candidate.pageStart;
      const isInitialPageStart =
        block.pageNumber === candidate.pageStart &&
        nextSectionCursor === 0 &&
        block.readingOrderIndex === 0;

      if (titleMatches || pagePassed || isInitialPageStart) {
        currentSectionId = candidate.id;
        nextSectionCursor += 1;
      } else {
        break;
      }
    }
    block.sectionId = currentSectionId;
  }
};

const assignBlocksToDerivedSections = (
  blocks: DocumentBlock[],
  finalSections: SectionNode[],
  sectionById: Map<string, SectionNode>,
  headingToSection: Map<string, string>
): void => {
  let activeSectionId: string | undefined;
  let preambleSection: SectionNode | undefined;

  for (const block of blocks) {
    const mapped = headingToSection.get(block.id);
    if (mapped) {
      activeSectionId = mapped;
      block.sectionId = mapped;
      continue;
    }

    if (activeSectionId) {
      block.sectionId = activeSectionId;
      continue;
    }

    if (!preambleSection) {
      const titleBlock = blocks.find((b) => b.type === "title");
      preambleSection = {
        id: "sec_front",
        level: 1,
        pageEnd: block.pageNumber,
        pageStart: 1,
        title: titleBlock?.text ?? "Front Matter",
        tokenCount: 0,
      };
      finalSections.unshift(preambleSection);
      sectionById.set(preambleSection.id, preambleSection);
    }
    block.sectionId = preambleSection.id;
  }
};

const assignSectionsAndTokenCounts = (
  blocks: DocumentBlock[],
  sections: SectionNode[],
  headingToSection: Map<string, string>,
  hasPdfOutline: boolean,
  maxPage: number
): SectionNode[] => {
  if (sections.length === 0) {
    const fallback: SectionNode = {
      id: "sec_0",
      level: 1,
      pageEnd: Math.max(1, maxPage),
      pageStart: 1,
      title: "Document",
      tokenCount: 0,
    };
    for (const block of blocks) {
      block.sectionId = fallback.id;
      if (block.type !== "header_footer" && block.type !== "page_number") {
        fallback.tokenCount += estimateTokenCount(block.text);
      }
    }
    return [fallback];
  }

  const finalSections = [...sections];
  const sectionById = new Map<string, SectionNode>();
  for (const s of finalSections) {
    sectionById.set(s.id, s);
  }

  if (hasPdfOutline) {
    assignBlocksToPdfOutlineSections(blocks, finalSections);
  } else {
    assignBlocksToDerivedSections(
      blocks,
      finalSections,
      sectionById,
      headingToSection
    );
  }

  const ownMaxPage = new Map<string, number>();
  for (const s of finalSections) {
    s.tokenCount = 0;
    ownMaxPage.set(s.id, s.pageStart);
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
      const prevMax = ownMaxPage.get(sec.id) ?? sec.pageStart;
      if (block.pageNumber > prevMax) {
        ownMaxPage.set(sec.id, block.pageNumber);
      }
      currId = sec.parentId;
    }
  }

  for (const s of finalSections) {
    s.pageEnd = Math.max(s.pageStart, ownMaxPage.get(s.id) ?? s.pageStart);
  }

  return finalSections;
};

const partitionPageChromeAndContent = (
  segments: VisualLine[],
  repeatingChromeKeys: Set<string>
): {
  bottomChrome: VisualLine[];
  contentSegments: VisualLine[];
  topChrome: VisualLine[];
} => {
  const topChrome: VisualLine[] = [];
  const bottomChrome: VisualLine[] = [];
  const contentSegments: VisualLine[] = [];

  for (const seg of segments) {
    if (
      seg.doclingBlockType === "header_footer" ||
      seg.doclingBlockType === "page_number"
    ) {
      const line: VisualLine = { ...seg, chromeType: seg.doclingBlockType };
      if (seg.bbox.y < 0.5) {
        topChrome.push(line);
      } else {
        bottomChrome.push(line);
      }
      continue;
    }

    const isExplicitNonChrome =
      seg.doclingBlockType !== undefined && seg.doclingBlockType !== "body";

    if (!isExplicitNonChrome && isStandalonePageNumber(seg)) {
      const line: VisualLine = { ...seg, chromeType: "page_number" };
      if (seg.bbox.y < 0.5) {
        topChrome.push(line);
      } else {
        bottomChrome.push(line);
      }
      continue;
    }

    const inTop = seg.bbox.y < 0.095;
    const inBottom = seg.bbox.y + seg.bbox.h > 0.905;
    if (!isExplicitNonChrome && (inTop || inBottom)) {
      const band = inTop ? "top" : "bottom";
      const yBucket = Math.round(seg.bbox.y * 25);
      const key = `${band}:${yBucket}:${normalizeChromeKey(seg.text)}`;
      if (repeatingChromeKeys.has(key)) {
        const line: VisualLine = { ...seg, chromeType: "header_footer" };
        if (inTop) {
          topChrome.push(line);
        } else {
          bottomChrome.push(line);
        }
        continue;
      }
    }

    contentSegments.push(seg);
  }

  return { bottomChrome, contentSegments, topChrome };
};

const assemblePageBlocks = (
  page: RawPageInput,
  segments: VisualLine[],
  useTaggedPath: boolean,
  repeatingChromeKeys: Set<string>,
  bodyFontSize: number
): AssembledBlock[] => {
  const { bottomChrome, contentSegments, topChrome } =
    partitionPageChromeAndContent(segments, repeatingChromeKeys);
  const pageAssembled: AssembledBlock[] = [];

  for (const line of topChrome) {
    pageAssembled.push(
      assembleLinesIntoBlock(page.pageNumber, 0, [line], line.chromeType)
    );
  }

  if (useTaggedPath) {
    const gutters = detectColumnGutters(contentSegments);
    const taggedWithCols = contentSegments.map((seg) => ({
      ...seg,
      columnIndex: crossesAnyGutter(seg.bbox, gutters)
        ? 0
        : assignColumnIndex(seg.bbox, gutters),
    }));
    pageAssembled.push(
      ...groupColumnLinesIntoBlocks(
        page.pageNumber,
        taggedWithCols,
        bodyFontSize
      )
    );
  } else {
    const tableLineSet = detectTableRows(contentSegments);
    const annotated = contentSegments.map((seg) =>
      tableLineSet.has(seg) ? { ...seg, isTableRow: true } : seg
    );
    const gutters = detectColumnGutters(annotated);
    const orderedGroups = orderSegmentsXYCut(annotated, gutters);

    for (const group of orderedGroups) {
      pageAssembled.push(
        ...groupColumnLinesIntoBlocks(page.pageNumber, group, bodyFontSize)
      );
    }
  }

  for (const line of bottomChrome) {
    pageAssembled.push(
      assembleLinesIntoBlock(page.pageNumber, 0, [line], line.chromeType)
    );
  }

  return pageAssembled;
};

/**
 * Converts a tier-1 `OcrResult` (line & word bounding boxes) into a
 * `RawPageInput` so scanned pages flow through the exact same §4.2
 * layout analysis, reading-order, and sentence-segmentation pipeline.
 */
export const ocrResultToRawPage = (
  pageNumber: number,
  width: number,
  height: number,
  rotation: number,
  ocr: OcrResult
): RawPageInput => {
  const fragments: RawTextFragment[] = [];

  for (const line of ocr.lines) {
    if (line.words.length > 0) {
      for (const word of line.words) {
        const trimmed = word.text.trim();
        if (trimmed.length === 0) {
          continue;
        }
        fragments.push({
          bbox: word.bbox,
          fontName: `ocr:${ocr.providerId}`,
          fontSize: Math.max(6, word.bbox.h * height * 0.85),
          isBold: false,
          isItalic: false,
          isMonospace: false,
          text: trimmed,
        });
      }
    } else if (line.text.trim().length > 0) {
      fragments.push({
        bbox: line.bbox,
        fontName: `ocr:${ocr.providerId}`,
        fontSize: Math.max(6, line.bbox.h * height * 0.85),
        isBold: false,
        isItalic: false,
        isMonospace: false,
        text: line.text.trim(),
      });
    }
  }

  return {
    fragments,
    height,
    pageNumber,
    rotation,
    sourceType: "ocr",
    width,
  };
};

/**
 * Full §4.2 document layout analyzer: tagged-PDF fast path, multi-column
 * XY-cut detection, cross-page repeating chrome detection, hyphenation &
 * ligature repair, block classification, protected sentence segmentation,
 * and fallback TOC / SectionNode hierarchy derivation.
 */
export const analyzeDocumentLayout = (
  rawPages: RawPageInput[],
  pdfOutline: OutlineItem[],
  dictionary?: PronunciationEntry[]
): LayoutAnalysisResult => {
  const sortedPages = [...rawPages].toSorted(
    (a, b) => a.pageNumber - b.pageNumber
  );
  const bodyFontSize = computeBodyFontSize(sortedPages);

  const pagePrepared = new Map<
    number,
    { page: RawPageInput; segments: VisualLine[]; useTaggedPath: boolean }
  >();
  const segmentsForChrome = new Map<number, VisualLine[]>();

  for (const page of sortedPages) {
    const { fragments, useTaggedPath } = resolveStructOrderForPage(page);
    const segments = groupFragmentsIntoHorizontalSegments(
      fragments,
      useTaggedPath
    );
    pagePrepared.set(page.pageNumber, { page, segments, useTaggedPath });
    segmentsForChrome.set(page.pageNumber, segments);
  }

  const repeatingChromeKeys = detectRepeatingChromeKeys(
    segmentsForChrome,
    sortedPages.length
  );

  const allAssembled: AssembledBlock[] = [];
  const pageRecords: PageRecord[] = [];

  for (const page of sortedPages) {
    const prep = pagePrepared.get(page.pageNumber);
    allAssembled.push(
      ...assemblePageBlocks(
        page,
        prep?.segments ?? [],
        prep?.useTaggedPath ?? false,
        repeatingChromeKeys,
        bodyFontSize
      )
    );

    pageRecords.push({
      height: page.height,
      needsOcr: false,
      ocrCompleted: page.sourceType === "ocr",
      pageNumber: page.pageNumber,
      rotation: page.rotation,
      sourceType: page.sourceType,
      width: page.width,
    });
  }

  const { blocks, headingLevelByBlockId } = classifyBlocks(
    allAssembled,
    bodyFontSize
  );
  const maxPage =
    sortedPages.at(-1)?.pageNumber ?? Math.max(1, sortedPages.length);

  const hasPdfOutline = pdfOutline.length > 0;
  let outline: OutlineItem[];
  let initialSections: SectionNode[];
  let headingToSection = new Map<string, string>();

  if (hasPdfOutline) {
    outline = pdfOutline;
    initialSections = flattenPdfOutline(pdfOutline, maxPage);
  } else {
    const derived = buildFallbackOutlineAndSections(
      blocks,
      maxPage,
      headingLevelByBlockId
    );
    ({ headingToSection, outline } = derived);
    initialSections = derived.sections;
  }

  const sections = assignSectionsAndTokenCounts(
    blocks,
    initialSections,
    headingToSection,
    hasPdfOutline,
    maxPage
  );

  const sentences: SentenceSpan[] = [];
  for (const [idx, block] of blocks.entries()) {
    const assembled = allAssembled[idx];
    if (!assembled) {
      continue;
    }
    sentences.push(
      ...buildSentencesForBlock(block, assembled, sentences.length, dictionary)
    );
  }

  return {
    blocks,
    outline,
    pages: pageRecords,
    sections,
    sentences,
  };
};
