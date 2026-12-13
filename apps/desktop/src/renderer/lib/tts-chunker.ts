import type {
  BlockType,
  SentenceSpan,
  SpokenWordMapping,
} from "../../shared/types/document";
import type { SkipRules, TtsProviderId } from "../../shared/types/tts";

export const MAX_TTS_CHUNK_CHARS = 300;
export const MIN_MERGE_SENTENCE_CHARS = 40;

export const PROVIDER_CHUNK_OPTIONS: Record<
  TtsProviderId,
  Required<BuildTtsChunksOptions>
> = {
  // Kokoro 82M has a ~510-phoneme hard cap (~380-450 English chars depending on numbers/acronyms)
  "audio-cpp": { maxChunkChars: 380, minMergeChars: 40 },
  cartesia: { maxChunkChars: 600, minMergeChars: 40 },
  "edge-tts": { maxChunkChars: 600, minMergeChars: 40 },
  elevenlabs: { maxChunkChars: 600, minMergeChars: 40 },
  "macos-native": { maxChunkChars: 500, minMergeChars: 40 },
  openai: { maxChunkChars: 600, minMergeChars: 40 },
  "openai-compatible": { maxChunkChars: 450, minMergeChars: 40 },
};

export const getProviderChunkOptions = (
  providerId: TtsProviderId
): Required<BuildTtsChunksOptions> => PROVIDER_CHUNK_OPTIONS[providerId];

const EQUATION_NUMBER_RE = /\(\s*(?<num>\d+(?:\.\d+)?)\s*\)\s*$/u;
const EQUATION_PREFIX_RE = /(?:eq(?:uation)?\.?\s*)(?<num>\d+(?:\.\d+)?)/iu;
const WHITESPACE_RE = /\s/u;
const SENTENCE_END_PUNCT_RE = /[.!?…]/u;
const STRONG_CLAUSE_PUNCT_RE = /[;:—–]/u;
const DASH_PUNCT_RE = /[—–]/u;
const TERMINAL_PUNCT_END_RE = /[.!?…:]["')\]»”’]*$/u;
const CLAUSE_PUNCT_END_RE = /[,;—–-]\s*$/u;
const CONTINUATION_START_RE = /^[\p{Ll},;)\]]/u;
const CONTINUATION_END_WORD_RE =
  /\b(?:the|a|an|of|in|on|at|to|for|with|by|from|as|and|or|but|that|which|who|where|when|while|into|over|under|between|through|during|without|within|than|its|their|our|his|her|this|these|those)$/iu;
const CLAUSE_CONJUNCTIONS = new Set([
  "although",
  "and",
  "because",
  "but",
  "furthermore",
  "however",
  "instead",
  "moreover",
  "nor",
  "or",
  "otherwise",
  "since",
  "so",
  "that",
  "therefore",
  "though",
  "unless",
  "until",
  "when",
  "where",
  "whereas",
  "which",
  "while",
  "yet",
]);
const AVOID_TRAILING_FUNCTION_WORDS = new Set([
  "a",
  "an",
  "are",
  "as",
  "at",
  "be",
  "been",
  "by",
  "can",
  "could",
  "for",
  "from",
  "had",
  "has",
  "have",
  "her",
  "his",
  "in",
  "into",
  "is",
  "its",
  "may",
  "no",
  "not",
  "of",
  "on",
  "onto",
  "our",
  "per",
  "should",
  "than",
  "that",
  "the",
  "their",
  "these",
  "this",
  "those",
  "to",
  "upon",
  "via",
  "was",
  "were",
  "will",
  "with",
  "would",
]);
const WORD_TAIL_STRIP_RE = /[^\p{L}']+$/gu;
const WORD_HEAD_STRIP_RE = /^[^\p{L}']+/gu;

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

const findClosestMatchingBoundary = (
  minIndex: number,
  maxIndex: number,
  targetPos: number,
  predicate: (index: number) => boolean
): number => {
  let best = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = minIndex; i <= maxIndex; i += 1) {
    if (!predicate(i)) {
      continue;
    }
    const dist = Math.abs(i - targetPos);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return best;
};

const extractWordAfterSpace = (text: string, spacePos: number): string => {
  let cursor = spacePos;
  while (cursor < text.length && WHITESPACE_RE.test(text[cursor] ?? "")) {
    cursor += 1;
  }
  let end = cursor;
  while (end < text.length && !WHITESPACE_RE.test(text[end] ?? "")) {
    end += 1;
  }
  return text
    .slice(cursor, end)
    .replaceAll(WORD_HEAD_STRIP_RE, "")
    .replaceAll(WORD_TAIL_STRIP_RE, "")
    .toLowerCase();
};

const extractWordBeforeSpace = (text: string, spacePos: number): string => {
  let end = spacePos;
  while (end > 0 && WHITESPACE_RE.test(text[end - 1] ?? "")) {
    end -= 1;
  }
  let start = end;
  while (start > 0 && !WHITESPACE_RE.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  return text
    .slice(start, end)
    .replaceAll(WORD_HEAD_STRIP_RE, "")
    .replaceAll(WORD_TAIL_STRIP_RE, "")
    .toLowerCase();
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
  const remaining = text.length - start;
  const windowEnd = Math.min(text.length, start + maxChunkChars);
  const partsCount = Math.max(2, Math.ceil(remaining / maxChunkChars));
  const targetLen = Math.round(remaining / partsCount);
  const targetPos = start + targetLen;
  const minForParts =
    start + Math.max(1, remaining - (partsCount - 1) * maxChunkChars);
  const balancedMin = Math.max(
    minForParts,
    start + Math.max(1, Math.floor(targetLen * 0.5))
  );
  const balancedMax = Math.min(windowEnd, start + Math.ceil(targetLen * 1.5));

  const isFollowedByWhitespace = (posAfter: number): boolean =>
    posAfter >= text.length || WHITESPACE_RE.test(text[posAfter] ?? "");

  const findPunctInRange = (rangeMin: number, rangeMax: number): number => {
    if (rangeMin > rangeMax) {
      return -1;
    }

    if (blockType === "code" || blockType === "math") {
      const nlSplit = findClosestMatchingBoundary(
        rangeMin,
        rangeMax,
        targetPos,
        (pos) => text[pos - 1] === "\n"
      );
      if (nlSplit !== -1) {
        return nlSplit;
      }
    }

    const sentenceSplit = findClosestMatchingBoundary(
      rangeMin,
      rangeMax,
      targetPos,
      (pos) =>
        SENTENCE_END_PUNCT_RE.test(text[pos - 1] ?? "") &&
        isFollowedByWhitespace(pos)
    );
    if (sentenceSplit !== -1) {
      return sentenceSplit;
    }

    const strongClauseSplit = findClosestMatchingBoundary(
      rangeMin,
      rangeMax,
      targetPos,
      (pos) =>
        STRONG_CLAUSE_PUNCT_RE.test(text[pos - 1] ?? "") &&
        isFollowedByWhitespace(pos)
    );
    if (strongClauseSplit !== -1) {
      return strongClauseSplit;
    }

    const dashSplit = findClosestMatchingBoundary(
      rangeMin,
      rangeMax,
      targetPos,
      (pos) => DASH_PUNCT_RE.test(text[pos - 1] ?? "")
    );
    if (dashSplit !== -1) {
      return snapOutOfWordToken(dashSplit, start, windowEnd, wordMap);
    }

    const commaSplit = findClosestMatchingBoundary(
      rangeMin,
      rangeMax,
      targetPos,
      (pos) => text[pos - 1] === "," && isFollowedByWhitespace(pos)
    );
    if (commaSplit !== -1) {
      return commaSplit;
    }

    return -1;
  };

  const findConjunctionInRange = (
    rangeMin: number,
    rangeMax: number
  ): number => {
    if (rangeMin > rangeMax) {
      return -1;
    }
    const conjSplit = findClosestMatchingBoundary(
      rangeMin,
      rangeMax,
      targetPos,
      (pos) => {
        if (
          pos <= start ||
          pos >= text.length ||
          !WHITESPACE_RE.test(text[pos] ?? "")
        ) {
          return false;
        }
        const nextWord = extractWordAfterSpace(text, pos);
        return CLAUSE_CONJUNCTIONS.has(nextWord);
      }
    );
    return conjSplit > start
      ? snapOutOfWordToken(conjSplit, start, windowEnd, wordMap)
      : -1;
  };

  // 1. Prefer balanced prosodic punctuation splits near the midpoint
  const balancedPunct = findPunctInRange(balancedMin, balancedMax);
  if (balancedPunct > start) {
    return balancedPunct;
  }

  // 2. Prefer balanced clause conjunction splits (keeping the conjunction on the next clause)
  const balancedConj = findConjunctionInRange(balancedMin, balancedMax);
  if (balancedConj > start) {
    return balancedConj;
  }

  // 3. Fall back to punctuation anywhere in the valid part-preserving band
  const validPunct = findPunctInRange(minForParts, windowEnd);
  if (validPunct > start) {
    return validPunct;
  }

  // 4. Fall back to conjunctions anywhere in the valid part-preserving band
  const validConj = findConjunctionInRange(minForParts, windowEnd);
  if (validConj > start) {
    return validConj;
  }

  // 5. Balanced whitespace that does not strand a trailing determiner/preposition
  const cleanSpaceSplit = findClosestMatchingBoundary(
    balancedMin,
    balancedMax,
    targetPos,
    (pos) => {
      if (pos >= text.length || !WHITESPACE_RE.test(text[pos] ?? "")) {
        return false;
      }
      const prevWord = extractWordBeforeSpace(text, pos);
      return !AVOID_TRAILING_FUNCTION_WORDS.has(prevWord);
    }
  );
  if (cleanSpaceSplit > start) {
    return snapOutOfWordToken(cleanSpaceSplit, start, windowEnd, wordMap);
  }

  // 6. Closest whitespace in the valid part-preserving band, then anywhere in window
  const balancedSpace = findClosestMatchingBoundary(
    minForParts,
    windowEnd,
    targetPos,
    (pos) => pos < text.length && WHITESPACE_RE.test(text[pos] ?? "")
  );
  if (balancedSpace > start) {
    return snapOutOfWordToken(balancedSpace, start, windowEnd, wordMap);
  }

  const anySpace = findClosestMatchingBoundary(
    start + 1,
    windowEnd,
    targetPos,
    (pos) => pos < text.length && WHITESPACE_RE.test(text[pos] ?? "")
  );
  if (anySpace > start) {
    return snapOutOfWordToken(anySpace, start, windowEnd, wordMap);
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

interface ChunkCandidate {
  blockId: string;
  chunk: TtsChunk;
  endsWithTerminalPunct: boolean;
  isSplitPart: boolean;
}

const buildSentenceCandidates = (
  sentence: SentenceSpan,
  rules: SkipRules,
  maxChunkChars: number
): ChunkCandidate[] => {
  const chunks = buildSentenceChunks(sentence, rules, maxChunkChars);
  const endsWithTerminalPunct = TERMINAL_PUNCT_END_RE.test(
    sentence.rawText.trimEnd()
  );
  const isSplitPart = chunks.length > 1;
  return chunks.map((chunk) => ({
    blockId: sentence.blockId,
    chunk,
    endsWithTerminalPunct,
    isSplitPart,
  }));
};

const isChunkMergeable = (chunk: TtsChunk): boolean =>
  !chunk.isPlaceholder && !NON_MERGEABLE_BLOCK_TYPES.has(chunk.blockType);

const startsLikeContinuation = (rawText: string): boolean =>
  CONTINUATION_START_RE.test(rawText.trimStart());

const endsLikeContinuation = (rawText: string): boolean => {
  const trimmed = rawText.trimEnd();
  return (
    CLAUSE_PUNCT_END_RE.test(trimmed) || CONTINUATION_END_WORD_RE.test(trimmed)
  );
};

const getMergedSpokenSeparator = (
  left: ChunkCandidate,
  mode: "continuation" | "short"
): string => {
  if (
    mode === "short" &&
    left.endsWithTerminalPunct &&
    !TERMINAL_PUNCT_END_RE.test(left.chunk.speakableText.trimEnd())
  ) {
    return ". ";
  }
  return " ";
};

const classifyMergeMode = (
  left: ChunkCandidate,
  right: ChunkCandidate,
  maxChunkChars: number,
  minMergeChars: number
): "continuation" | "short" | null => {
  if (!(isChunkMergeable(left.chunk) && isChunkMergeable(right.chunk))) {
    return null;
  }
  // Never glue split sub-parts of an overly long sentence onto an adjacent sentence
  if (left.isSplitPart || right.isSplitPart) {
    return null;
  }

  // 1. Stitch incomplete body sentences broken across blocks, columns, or page turns
  const isAdjacentPage =
    right.chunk.pageNumber === left.chunk.pageNumber ||
    right.chunk.pageNumber === left.chunk.pageNumber + 1;
  if (
    left.chunk.blockType === "body" &&
    right.chunk.blockType === "body" &&
    isAdjacentPage &&
    !left.endsWithTerminalPunct &&
    (left.blockId === right.blockId ||
      startsLikeContinuation(right.chunk.rawText) ||
      endsLikeContinuation(left.chunk.rawText))
  ) {
    if (
      left.chunk.speakableText.length + 1 + right.chunk.speakableText.length <=
      maxChunkChars
    ) {
      return "continuation";
    }
    return null;
  }

  // 2. Merge very short adjacent sentences strictly within the same paragraph/block
  if (
    left.chunk.pageNumber !== right.chunk.pageNumber ||
    left.blockId !== right.blockId ||
    left.chunk.blockType !== right.chunk.blockType
  ) {
    return null;
  }
  if (
    left.chunk.speakableText.length >= minMergeChars &&
    right.chunk.speakableText.length >= minMergeChars
  ) {
    return null;
  }

  const separator = getMergedSpokenSeparator(left, "short");
  return left.chunk.speakableText.length +
    separator.length +
    right.chunk.speakableText.length <=
    maxChunkChars
    ? "short"
    : null;
};

const mergeTwoCandidates = (
  left: ChunkCandidate,
  right: ChunkCandidate,
  mode: "continuation" | "short"
): ChunkCandidate => {
  const spokenSep = getMergedSpokenSeparator(left, mode);
  const spokenOffset = left.chunk.speakableText.length + spokenSep.length;
  const rawOffset = left.chunk.rawText.length + 1;
  const baseWordIndex = left.chunk.wordMap.length;

  const shiftedRightWordMap: SpokenWordMapping[] = right.chunk.wordMap.map(
    (entry, idx) => ({
      ...entry,
      sourceEndChar: entry.sourceEndChar + rawOffset,
      sourceStartChar: entry.sourceStartChar + rawOffset,
      spokenEndChar: entry.spokenEndChar + spokenOffset,
      spokenIndex: baseWordIndex + idx,
      spokenStartChar: entry.spokenStartChar + spokenOffset,
    })
  );

  const shiftedRightSegments: TtsChunkSegment[] = right.chunk.segments.map(
    (seg) => ({
      ...seg,
      chunkRawEnd: seg.chunkRawEnd + rawOffset,
      chunkRawStart: seg.chunkRawStart + rawOffset,
      chunkSpokenEnd: seg.chunkSpokenEnd + spokenOffset,
      chunkSpokenStart: seg.chunkSpokenStart + spokenOffset,
    })
  );

  const sentenceIds = [...left.chunk.sentenceIds];
  for (const id of right.chunk.sentenceIds) {
    if (!sentenceIds.includes(id)) {
      sentenceIds.push(id);
    }
  }

  return {
    blockId: right.blockId,
    chunk: {
      blockType: left.chunk.blockType,
      id: `${left.chunk.primarySentenceId}__merged_${sentenceIds.length}`,
      isPlaceholder: false,
      pageNumber: left.chunk.pageNumber,
      primarySentenceId: left.chunk.primarySentenceId,
      rawText: `${left.chunk.rawText} ${right.chunk.rawText}`,
      segments: [...left.chunk.segments, ...shiftedRightSegments],
      sentenceIds,
      speakableText: `${left.chunk.speakableText}${spokenSep}${right.chunk.speakableText}`,
      wordMap: [...left.chunk.wordMap, ...shiftedRightWordMap],
    },
    endsWithTerminalPunct: right.endsWithTerminalPunct,
    isSplitPart: false,
  };
};

/**
 * Filters skipped sentences, substitutes placeholders, splits overly long
 * units at balanced clause/conjunction/word boundaries while preserving
 * `wordMap` offsets, stitches incomplete sentences across blocks/pages, and
 * merges very short adjacent sentences within the same paragraph block.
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

  const preMerged: ChunkCandidate[] = [];
  for (const sentence of sentences) {
    if (shouldSkipSentence(sentence, rules)) {
      continue;
    }
    const parts = buildSentenceCandidates(sentence, rules, maxChunkChars);
    for (const part of parts) {
      preMerged.push(part);
    }
  }

  const merged: ChunkCandidate[] = [];
  for (const current of preMerged) {
    const previous = merged.at(-1);
    const mergeMode = previous
      ? classifyMergeMode(previous, current, maxChunkChars, minMergeChars)
      : null;
    if (previous && mergeMode) {
      merged[merged.length - 1] = mergeTwoCandidates(
        previous,
        current,
        mergeMode
      );
    } else {
      merged.push(current);
    }
  }

  return merged.map((candidate) => candidate.chunk);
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
