import type {
  BlockType,
  SentenceSpan,
  SpokenWordMapping,
} from "../../shared/types/document";
import type { SkipRules } from "../../shared/types/tts";

export const MAX_TTS_CHUNK_CHARS = 300;
export const MIN_MERGE_SENTENCE_CHARS = 40;

const EQUATION_NUMBER_RE = /\(\s*(?<num>\d+(?:\.\d+)?)\s*\)\s*$/u;
const EQUATION_PREFIX_RE = /(?:eq(?:uation)?\.?\s*)(?<num>\d+(?:\.\d+)?)/iu;
const WHITESPACE_RE = /\s/u;
const SENTENCE_END_PUNCT_RE = /[.!?]/u;
const STRONG_CLAUSE_PUNCT_RE = /[;:—–]/u;
const DASH_PUNCT_RE = /[—–]/u;

const NON_MERGEABLE_BLOCK_TYPES = new Set<BlockType>([
  "code",
  "heading",
  "math",
  "title",
]);

export interface TtsChunkSegment {
  chunkRawEnd: number;
  chunkRawStart: number;
  chunkSpokenEnd: number;
  chunkSpokenStart: number;
  isPlaceholder: boolean;
  pageNumber: number;
  sentenceId: string;
  sourceRawLength: number;
  sourceRawStart: number;
}

export interface TtsChunk {
  blockType: BlockType;
  id: string;
  isPlaceholder: boolean;
  pageNumber: number;
  primarySentenceId: string;
  rawText: string;
  segments: TtsChunkSegment[];
  sentenceIds: string[];
  speakableText: string;
  wordMap: SpokenWordMapping[];
}

export interface BuildTtsChunksOptions {
  maxChunkChars?: number;
  minMergeChars?: number;
}

export interface ResolvedWordRange {
  pageNumber: number;
  sentenceId: string;
  wordRange: { endChar: number; startChar: number } | null;
}

/**
 * Determines whether a sentence should be skipped by TTS playback according to
 * the active SkipRules (SPEC §5.4).
 */
export const shouldSkipSentence = (
  sentence: SentenceSpan,
  rules: SkipRules
): boolean => {
  const effectiveText = (sentence.speakableText || sentence.rawText).trim();
  if (!effectiveText) {
    return true;
  }

  switch (sentence.blockType) {
    case "header_footer": {
      return rules.skipHeadersFooters;
    }
    case "page_number": {
      return rules.skipPageNumbers;
    }
    case "footnote": {
      return rules.skipFootnotes;
    }
    case "caption": {
      return rules.skipCaptions;
    }
    case "table": {
      return rules.skipTables;
    }
    case "references": {
      return rules.skipReferences;
    }
    case "code":
    case "math": {
      if (!rules.skipCodeAndMath) {
        return false;
      }
      return !rules.speakMathPlaceholder;
    }
    default: {
      return false;
    }
  }
};

/**
 * Returns true if the active skip rules replace this sentence with a short
 * placeholder ("Equation N" / "Code block") instead of reading its text.
 */
export const isPlaceholderSpeech = (
  sentence: SentenceSpan,
  rules: SkipRules
): boolean =>
  (sentence.blockType === "math" || sentence.blockType === "code") &&
  rules.speakMathPlaceholder;

/**
 * Computes the text sent to TTS synthesis for a sentence, substituting short
 * placeholders for math/code blocks when `speakMathPlaceholder` is active.
 */
export const getEffectiveSpeechText = (
  sentence: SentenceSpan,
  rules: SkipRules
): string => {
  if (sentence.blockType === "math" && rules.speakMathPlaceholder) {
    const raw = sentence.rawText.trim();
    const numMatch =
      EQUATION_NUMBER_RE.exec(raw) ?? EQUATION_PREFIX_RE.exec(raw);
    if (numMatch?.groups?.num) {
      return `Equation ${numMatch.groups.num}`;
    }
    return "Equation";
  }

  if (sentence.blockType === "code" && rules.speakMathPlaceholder) {
    return "Code block";
  }

  return (sentence.speakableText || sentence.rawText).trim();
};

const snapOutOfWordToken = (
  pos: number,
  start: number,
  windowEnd: number,
  wordMap: readonly SpokenWordMapping[]
): number => {
  for (const mapping of wordMap) {
    if (mapping.spokenStartChar < pos && pos < mapping.spokenEndChar) {
      if (mapping.spokenEndChar <= windowEnd && mapping.spokenEndChar > start) {
        return mapping.spokenEndChar;
      }
      if (mapping.spokenStartChar > start) {
        return mapping.spokenStartChar;
      }
    }
  }
  return pos;
};

const findLastMatchingBoundary = (
  minIndex: number,
  maxIndex: number,
  predicate: (index: number) => boolean
): number => {
  for (let i = maxIndex; i >= minIndex; i -= 1) {
    if (predicate(i)) {
      return i;
    }
  }
  return -1;
};

const findNextWhitespace = (text: string, fromIndex: number): number => {
  for (let i = fromIndex; i < text.length; i += 1) {
    if (WHITESPACE_RE.test(text[i] ?? "")) {
      return i;
    }
  }
  return text.length;
};

const findSplitPosition = (
  text: string,
  start: number,
  maxChunkChars: number,
  blockType: BlockType,
  wordMap: readonly SpokenWordMapping[]
): number => {
  const windowEnd = Math.min(text.length, start + maxChunkChars);
  const minPreferred = start + Math.max(1, Math.floor(maxChunkChars * 0.25));

  const isFollowedByWhitespace = (posAfter: number): boolean =>
    posAfter >= text.length || WHITESPACE_RE.test(text[posAfter] ?? "");

  const findInRange = (rangeMin: number): number => {
    if (rangeMin > windowEnd) {
      return -1;
    }

    if (blockType === "code" || blockType === "math") {
      const nlSplit = findLastMatchingBoundary(
        rangeMin,
        windowEnd,
        (pos) => text[pos - 1] === "\n"
      );
      if (nlSplit !== -1) {
        return nlSplit;
      }
    }

    const sentenceSplit = findLastMatchingBoundary(
      rangeMin,
      windowEnd,
      (pos) =>
        SENTENCE_END_PUNCT_RE.test(text[pos - 1] ?? "") &&
        isFollowedByWhitespace(pos)
    );
    if (sentenceSplit !== -1) {
      return sentenceSplit;
    }

    const strongClauseSplit = findLastMatchingBoundary(
      rangeMin,
      windowEnd,
      (pos) =>
        STRONG_CLAUSE_PUNCT_RE.test(text[pos - 1] ?? "") &&
        isFollowedByWhitespace(pos)
    );
    if (strongClauseSplit !== -1) {
      return strongClauseSplit;
    }

    const dashSplit = findLastMatchingBoundary(rangeMin, windowEnd, (pos) =>
      DASH_PUNCT_RE.test(text[pos - 1] ?? "")
    );
    if (dashSplit !== -1) {
      return snapOutOfWordToken(dashSplit, start, windowEnd, wordMap);
    }

    const commaSplit = findLastMatchingBoundary(
      rangeMin,
      windowEnd,
      (pos) => text[pos - 1] === "," && isFollowedByWhitespace(pos)
    );
    if (commaSplit !== -1) {
      return commaSplit;
    }

    return -1;
  };

  const preferred = findInRange(minPreferred);
  if (preferred > start) {
    return preferred;
  }

  const anyClause = findInRange(start + 1);
  if (anyClause > start) {
    return anyClause;
  }

  const spaceSplit = findLastMatchingBoundary(
    start + 1,
    windowEnd,
    (pos) => pos < text.length && WHITESPACE_RE.test(text[pos] ?? "")
  );
  if (spaceSplit > start) {
    return snapOutOfWordToken(spaceSplit, start, windowEnd, wordMap);
  }

  // Unbreakable single token longer than maxChunkChars: keep the whole token together
  return findNextWhitespace(text, windowEnd);
};

interface TextSliceRange {
  end: number;
  start: number;
}

const splitSpeakableSlices = (
  text: string,
  blockType: BlockType,
  maxChunkChars: number,
  wordMap: readonly SpokenWordMapping[]
): TextSliceRange[] => {
  if (text.length <= maxChunkChars) {
    return [{ end: text.length, start: 0 }];
  }

  const slices: TextSliceRange[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    while (cursor < text.length && WHITESPACE_RE.test(text[cursor] ?? "")) {
      cursor += 1;
    }
    if (cursor >= text.length) {
      break;
    }

    if (text.length - cursor <= maxChunkChars) {
      let end = text.length;
      while (end > cursor && WHITESPACE_RE.test(text[end - 1] ?? "")) {
        end -= 1;
      }
      if (end > cursor) {
        slices.push({ end, start: cursor });
      }
      break;
    }

    const splitPos = findSplitPosition(
      text,
      cursor,
      maxChunkChars,
      blockType,
      wordMap
    );
    let end = Math.max(cursor + 1, Math.min(text.length, splitPos));
    while (end > cursor && WHITESPACE_RE.test(text[end - 1] ?? "")) {
      end -= 1;
    }
    if (end > cursor) {
      slices.push({ end, start: cursor });
    }
    cursor = Math.max(cursor + 1, splitPos);
  }

  return slices;
};

const adjustWordMapForLeadingTrim = (
  wordMap: readonly SpokenWordMapping[],
  leadingTrim: number
): SpokenWordMapping[] => {
  if (leadingTrim === 0) {
    return [...wordMap];
  }
  return wordMap.map((entry) => ({
    ...entry,
    spokenEndChar: Math.max(0, entry.spokenEndChar - leadingTrim),
    spokenStartChar: Math.max(0, entry.spokenStartChar - leadingTrim),
  }));
};

const buildSentenceChunks = (
  sentence: SentenceSpan,
  rules: SkipRules,
  maxChunkChars: number
): TtsChunk[] => {
  const placeholder = isPlaceholderSpeech(sentence, rules);
  if (placeholder) {
    const speakableText = getEffectiveSpeechText(sentence, rules);
    return [
      {
        blockType: sentence.blockType,
        id: sentence.id,
        isPlaceholder: true,
        pageNumber: sentence.pageNumber,
        primarySentenceId: sentence.id,
        rawText: speakableText,
        segments: [
          {
            chunkRawEnd: speakableText.length,
            chunkRawStart: 0,
            chunkSpokenEnd: speakableText.length,
            chunkSpokenStart: 0,
            isPlaceholder: true,
            pageNumber: sentence.pageNumber,
            sentenceId: sentence.id,
            sourceRawLength: sentence.rawText.length,
            sourceRawStart: 0,
          },
        ],
        sentenceIds: [sentence.id],
        speakableText,
        wordMap: [],
      },
    ];
  }

  const baseSpeakable = sentence.speakableText || sentence.rawText;
  const leadingTrim = baseSpeakable.length - baseSpeakable.trimStart().length;
  const speakableText = baseSpeakable.trim();
  const normalizedWordMap = adjustWordMapForLeadingTrim(
    sentence.wordMap,
    leadingTrim
  );

  const slices = splitSpeakableSlices(
    speakableText,
    sentence.blockType,
    maxChunkChars,
    normalizedWordMap
  );

  if (slices.length <= 1) {
    return [
      {
        blockType: sentence.blockType,
        id: sentence.id,
        isPlaceholder: false,
        pageNumber: sentence.pageNumber,
        primarySentenceId: sentence.id,
        rawText: sentence.rawText,
        segments: [
          {
            chunkRawEnd: sentence.rawText.length,
            chunkRawStart: 0,
            chunkSpokenEnd: speakableText.length,
            chunkSpokenStart: 0,
            isPlaceholder: false,
            pageNumber: sentence.pageNumber,
            sentenceId: sentence.id,
            sourceRawLength: sentence.rawText.length,
            sourceRawStart: 0,
          },
        ],
        sentenceIds: [sentence.id],
        speakableText,
        wordMap: normalizedWordMap,
      },
    ];
  }

  const rawLeadingTrim =
    sentence.rawText.length - sentence.rawText.trimStart().length;
  const rawTrimmedMatchesSpeakable = sentence.rawText.trim() === speakableText;

  return slices.map((slice, partIndex) => {
    const partSpeakable = speakableText.slice(slice.start, slice.end);
    const matchingMappings = normalizedWordMap.filter(
      (entry) =>
        entry.spokenEndChar > slice.start && entry.spokenStartChar < slice.end
    );

    let sourceRawStart = 0;
    let sourceRawEnd = sentence.rawText.length;

    if (matchingMappings.length > 0) {
      const [firstMap] = matchingMappings;
      const lastMap = matchingMappings.at(-1);
      sourceRawStart = firstMap?.sourceStartChar ?? 0;
      sourceRawEnd = lastMap?.sourceEndChar ?? sentence.rawText.length;
      if (partIndex === slices.length - 1) {
        sourceRawEnd = Math.max(
          sourceRawEnd,
          sentence.rawText.trimEnd().length
        );
      }
    } else if (rawTrimmedMatchesSpeakable) {
      sourceRawStart = Math.min(
        sentence.rawText.length,
        rawLeadingTrim + slice.start
      );
      sourceRawEnd = Math.min(
        sentence.rawText.length,
        rawLeadingTrim + slice.end
      );
    } else {
      const totalSpeakable = Math.max(1, speakableText.length);
      sourceRawStart = Math.floor(
        (slice.start / totalSpeakable) * sentence.rawText.length
      );
      sourceRawEnd = Math.max(
        sourceRawStart,
        Math.ceil((slice.end / totalSpeakable) * sentence.rawText.length)
      );
    }

    const partRaw = sentence.rawText.slice(sourceRawStart, sourceRawEnd);
    const partWordMap: SpokenWordMapping[] = matchingMappings.map(
      (entry, spokenIndex) => ({
        sourceEndChar: Math.max(
          0,
          Math.min(partRaw.length, entry.sourceEndChar - sourceRawStart)
        ),
        sourceStartChar: Math.max(
          0,
          Math.min(partRaw.length, entry.sourceStartChar - sourceRawStart)
        ),
        sourceWordIndex: entry.sourceWordIndex,
        spokenEndChar: Math.max(
          0,
          Math.min(partSpeakable.length, entry.spokenEndChar - slice.start)
        ),
        spokenIndex,
        spokenStartChar: Math.max(
          0,
          Math.min(partSpeakable.length, entry.spokenStartChar - slice.start)
        ),
        spokenWord: entry.spokenWord,
      })
    );

    return {
      blockType: sentence.blockType,
      id: `${sentence.id}::part-${partIndex}`,
      isPlaceholder: false,
      pageNumber: sentence.pageNumber,
      primarySentenceId: sentence.id,
      rawText: partRaw,
      segments: [
        {
          chunkRawEnd: partRaw.length,
          chunkRawStart: 0,
          chunkSpokenEnd: partSpeakable.length,
          chunkSpokenStart: 0,
          isPlaceholder: false,
          pageNumber: sentence.pageNumber,
          sentenceId: sentence.id,
          sourceRawLength: partRaw.length,
          sourceRawStart,
        },
      ],
      sentenceIds: [sentence.id],
      speakableText: partSpeakable,
      wordMap: partWordMap,
    };
  });
};

const isChunkMergeable = (chunk: TtsChunk): boolean =>
  !chunk.isPlaceholder && !NON_MERGEABLE_BLOCK_TYPES.has(chunk.blockType);

const canMergeChunks = (
  left: TtsChunk,
  right: TtsChunk,
  maxChunkChars: number,
  minMergeChars: number
): boolean => {
  if (!(isChunkMergeable(left) && isChunkMergeable(right))) {
    return false;
  }
  if (left.pageNumber !== right.pageNumber) {
    return false;
  }
  if (
    left.speakableText.length >= minMergeChars &&
    right.speakableText.length >= minMergeChars
  ) {
    return false;
  }
  return (
    left.speakableText.length + 1 + right.speakableText.length <= maxChunkChars
  );
};

const mergeTwoChunks = (left: TtsChunk, right: TtsChunk): TtsChunk => {
  const spokenOffset = left.speakableText.length + 1;
  const rawOffset = left.rawText.length + 1;
  const baseWordIndex = left.wordMap.length;

  const shiftedRightWordMap: SpokenWordMapping[] = right.wordMap.map(
    (entry, idx) => ({
      ...entry,
      sourceEndChar: entry.sourceEndChar + rawOffset,
      sourceStartChar: entry.sourceStartChar + rawOffset,
      spokenEndChar: entry.spokenEndChar + spokenOffset,
      spokenIndex: baseWordIndex + idx,
      spokenStartChar: entry.spokenStartChar + spokenOffset,
    })
  );

  const shiftedRightSegments: TtsChunkSegment[] = right.segments.map((seg) => ({
    ...seg,
    chunkRawEnd: seg.chunkRawEnd + rawOffset,
    chunkRawStart: seg.chunkRawStart + rawOffset,
    chunkSpokenEnd: seg.chunkSpokenEnd + spokenOffset,
    chunkSpokenStart: seg.chunkSpokenStart + spokenOffset,
  }));

  const sentenceIds = [...left.sentenceIds];
  for (const id of right.sentenceIds) {
    if (!sentenceIds.includes(id)) {
      sentenceIds.push(id);
    }
  }

  return {
    blockType: left.blockType,
    id: `${left.primarySentenceId}__merged_${sentenceIds.length}`,
    isPlaceholder: false,
    pageNumber: left.pageNumber,
    primarySentenceId: left.primarySentenceId,
    rawText: `${left.rawText} ${right.rawText}`,
    segments: [...left.segments, ...shiftedRightSegments],
    sentenceIds,
    speakableText: `${left.speakableText} ${right.speakableText}`,
    wordMap: [...left.wordMap, ...shiftedRightWordMap],
  };
};

/**
 * Filters skipped sentences, substitutes placeholders, splits overly long
 * units at clause/word boundaries while preserving `wordMap` offsets, and
 * merges very short adjacent sentences within the same page.
 */
export const buildTtsChunks = (
  sentences: readonly SentenceSpan[],
  rules: SkipRules,
  options: BuildTtsChunksOptions = {}
): TtsChunk[] => {
  const maxChunkChars = Math.max(
    1,
    options.maxChunkChars ?? MAX_TTS_CHUNK_CHARS
  );
  const minMergeChars = Math.max(
    0,
    options.minMergeChars ?? MIN_MERGE_SENTENCE_CHARS
  );

  const preMerged: TtsChunk[] = [];
  for (const sentence of sentences) {
    if (shouldSkipSentence(sentence, rules)) {
      continue;
    }
    const parts = buildSentenceChunks(sentence, rules, maxChunkChars);
    for (const part of parts) {
      preMerged.push(part);
    }
  }

  const merged: TtsChunk[] = [];
  for (const current of preMerged) {
    const previous = merged.at(-1);
    if (
      previous &&
      canMergeChunks(previous, current, maxChunkChars, minMergeChars)
    ) {
      merged[merged.length - 1] = mergeTwoChunks(previous, current);
    } else {
      merged.push(current);
    }
  }

  return merged;
};

const findSegmentForRange = (
  chunk: TtsChunk,
  startChar: number,
  endChar: number,
  coordinateSpace: "raw" | "spoken"
): TtsChunkSegment | null => {
  let fallback: TtsChunkSegment | null = null;
  for (const segment of chunk.segments) {
    const segStart =
      coordinateSpace === "raw"
        ? segment.chunkRawStart
        : segment.chunkSpokenStart;
    const segEnd =
      coordinateSpace === "raw" ? segment.chunkRawEnd : segment.chunkSpokenEnd;

    if (endChar > segStart && startChar < segEnd) {
      return segment;
    }
    if (startChar >= segStart) {
      fallback = segment;
    }
  }
  return fallback ?? chunk.segments[0] ?? null;
};

const findWordMapEntry = (
  wordMap: readonly SpokenWordMapping[],
  startChar: number,
  endChar: number,
  minSpokenStart: number,
  maxSpokenEnd: number
): SpokenWordMapping | null => {
  for (const entry of wordMap) {
    if (
      entry.spokenStartChar >= minSpokenStart &&
      entry.spokenEndChar <= maxSpokenEnd &&
      entry.spokenEndChar > startChar &&
      entry.spokenStartChar < endChar
    ) {
      return entry;
    }
  }
  return null;
};

/**
 * Resolves a character range inside a `TtsChunk` (either in `raw` coordinates
 * from aligned/word timings or `spoken` coordinates from live range events)
 * back to the exact constituent `sentenceId` and `rawText` offsets.
 */
export const resolveChunkWordRange = (
  chunk: TtsChunk,
  range: { endChar: number; startChar: number },
  coordinateSpace: "raw" | "spoken"
): ResolvedWordRange | null => {
  const segment = findSegmentForRange(
    chunk,
    range.startChar,
    range.endChar,
    coordinateSpace
  );
  if (!segment) {
    return null;
  }

  if (segment.isPlaceholder) {
    return {
      pageNumber: segment.pageNumber,
      sentenceId: segment.sentenceId,
      wordRange: null,
    };
  }

  if (coordinateSpace === "spoken" && chunk.wordMap.length > 0) {
    const mapped = findWordMapEntry(
      chunk.wordMap,
      range.startChar,
      range.endChar,
      segment.chunkSpokenStart,
      segment.chunkSpokenEnd
    );
    if (mapped) {
      const segRawLen = segment.chunkRawEnd - segment.chunkRawStart;
      const localStart =
        Math.max(0, mapped.sourceStartChar - segment.chunkRawStart) +
        segment.sourceRawStart;
      const localEnd =
        Math.min(
          segRawLen,
          Math.max(0, mapped.sourceEndChar - segment.chunkRawStart)
        ) + segment.sourceRawStart;
      return {
        pageNumber: segment.pageNumber,
        sentenceId: segment.sentenceId,
        wordRange:
          localEnd > localStart
            ? { endChar: localEnd, startChar: localStart }
            : null,
      };
    }
  }

  const segBase =
    coordinateSpace === "raw"
      ? segment.chunkRawStart
      : segment.chunkSpokenStart;
  const segLen =
    coordinateSpace === "raw"
      ? segment.chunkRawEnd - segment.chunkRawStart
      : segment.chunkSpokenEnd - segment.chunkSpokenStart;

  const localStart =
    Math.max(0, Math.min(segLen, range.startChar - segBase)) +
    segment.sourceRawStart;
  const localEnd =
    Math.max(0, Math.min(segLen, range.endChar - segBase)) +
    segment.sourceRawStart;

  return {
    pageNumber: segment.pageNumber,
    sentenceId: segment.sentenceId,
    wordRange:
      localEnd > localStart
        ? { endChar: localEnd, startChar: localStart }
        : null,
  };
};
