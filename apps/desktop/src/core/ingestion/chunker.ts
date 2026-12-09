import type {
  BlockType,
  DocumentBlock,
  DocumentChunk,
  SectionNode,
  SentenceSpan,
} from "../../shared/types/document";

export interface ChunkerOptions {
  targetTokens?: number;
  maxTokens?: number;
  overlapRatio?: number;
}

interface ChunkSentenceUnit {
  blockId: string;
  blockType: BlockType;
  pageNumber: number;
  sentenceId: string;
  text: string;
  tokens: number;
}

interface SectionRun {
  blocks: DocumentBlock[];
  sectionId: string;
}

interface ChunkRunConfig {
  maxTokens: number;
  overlapBudget: number;
  sectionPath: string;
  targetTokens: number;
}

const DEFAULT_TARGET_TOKENS = 420;
const DEFAULT_MAX_TOKENS = 500;
const DEFAULT_OVERLAP_RATIO = 0.15;
const WHITESPACE_SPLIT_RE = /\s+/u;
const SKIPPED_RAG_BLOCK_TYPES = new Set<BlockType>([
  "header_footer",
  "page_number",
]);

/**
 * Estimates LLM token count for English/technical prose (~1.3 tokens per word
 * blended with ~4 chars per token for dense symbols/equations).
 */
export const estimateTokenCount = (text: string): number => {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  const wordEstimate = Math.ceil(
    trimmed.split(WHITESPACE_SPLIT_RE).length * 1.3
  );
  const charEstimate = Math.ceil(trimmed.length / 4);
  return Math.max(1, Math.round((wordEstimate + charEstimate) / 2));
};

const buildSectionPathMap = (sections: SectionNode[]): Map<string, string> => {
  const byId = new Map<string, SectionNode>();
  for (const section of sections) {
    byId.set(section.id, section);
  }

  const pathMap = new Map<string, string>();
  for (const section of sections) {
    const parts: string[] = [];
    const visited = new Set<string>();
    let current: SectionNode | undefined = section;

    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      parts.unshift(current.title.trim());
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }

    pathMap.set(section.id, parts.join(" > "));
  }

  return pathMap;
};

const renderUnitsText = (units: ChunkSentenceUnit[]): string => {
  const paragraphs: string[] = [];
  let currentBlockId = "";
  let currentParts: string[] = [];

  for (const unit of units) {
    if (unit.blockId === currentBlockId) {
      currentParts.push(unit.text);
    } else {
      if (currentParts.length > 0) {
        paragraphs.push(currentParts.join(" "));
      }
      currentBlockId = unit.blockId;
      currentParts = [unit.text];
    }
  }

  if (currentParts.length > 0) {
    paragraphs.push(currentParts.join(" "));
  }

  return paragraphs.join("\n\n");
};

const selectOverlapTail = (
  units: ChunkSentenceUnit[],
  overlapBudget: number
): ChunkSentenceUnit[] => {
  if (overlapBudget <= 0 || units.length <= 1) {
    return [];
  }

  const tail: ChunkSentenceUnit[] = [];
  let tokens = 0;

  for (let i = units.length - 1; i >= 1; i -= 1) {
    const unit = units[i];
    if (!unit) {
      continue;
    }
    if (tail.length > 0 && tokens + unit.tokens > overlapBudget) {
      break;
    }
    tail.unshift(unit);
    tokens += unit.tokens;
    if (tokens >= overlapBudget) {
      break;
    }
  }

  return tail;
};

const finalizeChunk = (
  chunkIndex: number,
  sectionId: string,
  sectionPath: string,
  units: ChunkSentenceUnit[]
): DocumentChunk => {
  const text = renderUnitsText(units);
  let pageStart = Number.POSITIVE_INFINITY;
  let pageEnd = 0;
  const sentenceIds: string[] = [];
  const blockTypeSet = new Set<BlockType>();

  for (const unit of units) {
    if (unit.pageNumber < pageStart) {
      pageStart = unit.pageNumber;
    }
    if (unit.pageNumber > pageEnd) {
      pageEnd = unit.pageNumber;
    }
    if (unit.sentenceId.length > 0) {
      sentenceIds.push(unit.sentenceId);
    }
    blockTypeSet.add(unit.blockType);
  }

  return {
    blockTypes: [...blockTypeSet],
    chunkId: `chunk_${chunkIndex}`,
    pageEnd: pageEnd > 0 ? pageEnd : 1,
    pageStart: Number.isFinite(pageStart) ? pageStart : 1,
    sectionId,
    sectionPath,
    sentenceIds,
    text,
    tokenCount: estimateTokenCount(text),
  };
};

const buildBlockUnits = (
  block: DocumentBlock,
  sentencesByBlock: Map<string, SentenceSpan[]>
): ChunkSentenceUnit[] => {
  const blockSentences = sentencesByBlock.get(block.id);
  if (blockSentences && blockSentences.length > 0) {
    const units: ChunkSentenceUnit[] = [];
    for (const sentence of blockSentences) {
      const trimmed = sentence.rawText.trim();
      if (trimmed.length === 0) {
        continue;
      }
      units.push({
        blockId: block.id,
        blockType: block.type,
        pageNumber: sentence.pageNumber,
        sentenceId: sentence.id,
        text: trimmed,
        tokens: estimateTokenCount(trimmed),
      });
    }
    return units;
  }

  const trimmedBlock = block.text.trim();
  if (trimmedBlock.length === 0) {
    return [];
  }
  return [
    {
      blockId: block.id,
      blockType: block.type,
      pageNumber: block.pageNumber,
      sentenceId: "",
      text: trimmedBlock,
      tokens: estimateTokenCount(trimmedBlock),
    },
  ];
};

const groupSentencesByBlock = (
  sentences: SentenceSpan[]
): Map<string, SentenceSpan[]> => {
  const sentencesByBlock = new Map<string, SentenceSpan[]>();
  const sortedSentences = [...sentences].toSorted(
    (a, b) => a.orderIndex - b.orderIndex
  );
  for (const sentence of sortedSentences) {
    const existing = sentencesByBlock.get(sentence.blockId);
    if (existing) {
      existing.push(sentence);
    } else {
      sentencesByBlock.set(sentence.blockId, [sentence]);
    }
  }
  return sentencesByBlock;
};

const groupBlocksIntoSectionRuns = (
  blocks: DocumentBlock[],
  fallbackSectionId: string
): SectionRun[] => {
  const sortedBlocks = [...blocks]
    .filter((block) => !SKIPPED_RAG_BLOCK_TYPES.has(block.type))
    .toSorted((a, b) => {
      if (a.pageNumber !== b.pageNumber) {
        return a.pageNumber - b.pageNumber;
      }
      return a.readingOrderIndex - b.readingOrderIndex;
    });

  const sectionRuns: SectionRun[] = [];
  for (const block of sortedBlocks) {
    const secId = block.sectionId ?? fallbackSectionId;
    const lastRun = sectionRuns.at(-1);
    if (lastRun && lastRun.sectionId === secId) {
      lastRun.blocks.push(block);
    } else {
      sectionRuns.push({ blocks: [block], sectionId: secId });
    }
  }
  return sectionRuns;
};

const chunkSectionRun = (
  run: SectionRun,
  sentencesByBlock: Map<string, SentenceSpan[]>,
  config: ChunkRunConfig,
  chunks: DocumentChunk[]
): void => {
  let buffer: ChunkSentenceUnit[] = [];
  let bufferTokens = 0;
  let hasFreshContent = false;

  const flushBuffer = (): void => {
    if (!hasFreshContent || buffer.length === 0) {
      return;
    }
    chunks.push(
      finalizeChunk(chunks.length, run.sectionId, config.sectionPath, buffer)
    );
    const overlap = selectOverlapTail(buffer, config.overlapBudget);
    buffer = overlap;
    bufferTokens = overlap.reduce((sum, item) => sum + item.tokens, 0);
    hasFreshContent = false;
  };

  for (const block of run.blocks) {
    const units = buildBlockUnits(block, sentencesByBlock);
    if (units.length === 0) {
      continue;
    }

    const blockTokens = units.reduce((sum, item) => sum + item.tokens, 0);
    const shouldPreFlush =
      hasFreshContent &&
      bufferTokens + blockTokens > config.targetTokens &&
      bufferTokens >= config.targetTokens * 0.55;
    if (shouldPreFlush) {
      flushBuffer();
    }

    if (bufferTokens + blockTokens <= config.maxTokens) {
      buffer.push(...units);
      bufferTokens += blockTokens;
      hasFreshContent = true;
      if (bufferTokens >= config.targetTokens) {
        flushBuffer();
      }
      continue;
    }

    for (const unit of units) {
      if (
        hasFreshContent &&
        bufferTokens > 0 &&
        bufferTokens + unit.tokens > config.maxTokens
      ) {
        flushBuffer();
      }
      buffer.push(unit);
      bufferTokens += unit.tokens;
      hasFreshContent = true;
      if (bufferTokens >= config.targetTokens) {
        flushBuffer();
      }
    }
  }

  flushBuffer();
};

/**
 * Builds section-aware RAG chunks (~350-500 tokens target) respecting
 * paragraph/block boundaries and applying ~15% sentence overlap within the
 * same section. Skips `header_footer` and `page_number` blocks.
 */
export const buildDocumentChunks = (
  blocks: DocumentBlock[],
  sentences: SentenceSpan[],
  sections: SectionNode[],
  options: ChunkerOptions = {}
): DocumentChunk[] => {
  const targetTokens = options.targetTokens ?? DEFAULT_TARGET_TOKENS;
  const maxTokens = Math.max(
    targetTokens,
    options.maxTokens ?? DEFAULT_MAX_TOKENS
  );
  const overlapRatio = Math.max(
    0,
    Math.min(0.5, options.overlapRatio ?? DEFAULT_OVERLAP_RATIO)
  );
  const overlapBudget = Math.round(targetTokens * overlapRatio);

  const sectionPaths = buildSectionPathMap(sections);
  const sentencesByBlock = groupSentencesByBlock(sentences);
  const fallbackSectionId = sections[0]?.id ?? "sec_0";
  const sectionRuns = groupBlocksIntoSectionRuns(blocks, fallbackSectionId);

  const chunks: DocumentChunk[] = [];
  for (const run of sectionRuns) {
    chunkSectionRun(
      run,
      sentencesByBlock,
      {
        maxTokens,
        overlapBudget,
        sectionPath: sectionPaths.get(run.sectionId) ?? "Document",
        targetTokens,
      },
      chunks
    );
  }

  return chunks;
};
