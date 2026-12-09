import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { MastraLanguageModel } from "@mastra/core/agent";
import type { QueryResult } from "@mastra/core/vector";
import { rerank } from "@mastra/rag";
import type { AnyOrama } from "@orama/orama";
import { create, insertMultiple, search } from "@orama/orama";
import {
  persistToFile,
  restoreFromFile,
} from "@orama/plugin-data-persistence/server";

import type {
  EmbeddingProfileConfig,
  RagIndexStatus,
  SearchMode,
  SearchResultChunk,
} from "../../shared/types/ai";
import type { BlockType, DocumentChunk } from "../../shared/types/document";
import type { EmbeddingClient } from "./embeddings";
import type { AppLanguageModel } from "./model-factory";

const ORAMA_INDEX_FILENAME = "rag-orama.json";
const ORAMA_META_FILENAME = "rag-orama.meta.json";
const EMBED_PROGRESS_BATCH_SIZE = 32;
const DEFAULT_SEARCH_LIMIT = 8;
const RERANK_CANDIDATE_MULTIPLIER = 3;
const MAX_RERANK_CANDIDATES = 24;
const PROXIMITY_BOOST_MAX = 0.08;
const SECTION_MATCH_BOOST = 0.05;

interface OramaChunkDocument {
  chunkId: string;
  sectionId: string;
  sectionPath: string;
  pageStart: number;
  pageEnd: number;
  sentenceIdsJson: string;
  blockTypesJson: string;
  text: string;
  embedding: number[];
}

export interface RagIndexMeta {
  embeddingModelId: string;
  dimensions: number;
  indexedChunks: number;
  totalChunks: number;
  updatedAt: number;
}

interface LoadedRagIndex {
  db: AnyOrama;
  meta: RagIndexMeta;
}

export interface RagIndexManagerOptions {
  getDocumentDir: (documentHash: string) => string;
  embeddings: EmbeddingClient;
}

export interface RagSearchParams {
  documentHash: string;
  query: string;
  mode: SearchMode;
  sectionId?: string;
  currentPage?: number;
  limit?: number;
  enableRerank?: boolean;
  rerankModel?: AppLanguageModel | MastraLanguageModel;
  profile: EmbeddingProfileConfig;
  apiKey?: string;
  chunks?: DocumentChunk[];
  onStatus?: (status: RagIndexStatus) => void;
}

const fileExists = async (filePath: string): Promise<boolean> => {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
};

const readMetaFile = async (metaPath: string): Promise<RagIndexMeta | null> => {
  try {
    const raw = await readFile(metaPath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<RagIndexMeta>;
    if (
      typeof parsed.embeddingModelId === "string" &&
      typeof parsed.dimensions === "number" &&
      typeof parsed.indexedChunks === "number" &&
      typeof parsed.totalChunks === "number"
    ) {
      return {
        dimensions: parsed.dimensions,
        embeddingModelId: parsed.embeddingModelId,
        indexedChunks: parsed.indexedChunks,
        totalChunks: parsed.totalChunks,
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
      };
    }
    return null;
  } catch {
    return null;
  }
};

const parseJsonStringArray = (raw: unknown): string[] => {
  if (typeof raw !== "string") {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
};

const computeProximityBoost = (
  pageStart: number,
  pageEnd: number,
  currentPage: number | undefined,
  requestedSectionId: string | undefined,
  chunkSectionId: string
): number => {
  let boost = 0;

  if (requestedSectionId && chunkSectionId === requestedSectionId) {
    boost += SECTION_MATCH_BOOST;
  }

  if (currentPage !== undefined) {
    let pageDistance = 0;
    if (currentPage < pageStart) {
      pageDistance = pageStart - currentPage;
    } else if (currentPage > pageEnd) {
      pageDistance = currentPage - pageEnd;
    }
    boost += PROXIMITY_BOOST_MAX / (1 + pageDistance * 0.5);
  }

  return boost;
};

const buildOramaSchema = (
  dimensions: number
): {
  blockTypesJson: "string";
  chunkId: "string";
  embedding: `vector[${number}]`;
  pageEnd: "number";
  pageStart: "number";
  sectionId: "enum";
  sectionPath: "string";
  sentenceIdsJson: "string";
  text: "string";
} => ({
  blockTypesJson: "string",
  chunkId: "string",
  embedding: `vector[${dimensions}]`,
  pageEnd: "number",
  pageStart: "number",
  sectionId: "enum",
  sectionPath: "string",
  sentenceIdsJson: "string",
  text: "string",
});

const toSearchResultChunk = (
  doc: OramaChunkDocument,
  score: number,
  rerankScore?: number
): SearchResultChunk => ({
  blockTypes: parseJsonStringArray(doc.blockTypesJson) as BlockType[],
  chunkId: doc.chunkId,
  pageEnd: doc.pageEnd,
  pageStart: doc.pageStart,
  rerankScore,
  score,
  sectionId: doc.sectionId,
  sectionPath: doc.sectionPath,
  sentenceIds: parseJsonStringArray(doc.sentenceIdsJson),
  text: doc.text,
});

const executeOramaSearch = async (
  db: AnyOrama,
  mode: SearchMode,
  term: string,
  queryEmbedding: number[] | undefined,
  whereClause: { sectionId: { eq: string } } | undefined,
  limit: number
): Promise<{ score: number; document: OramaChunkDocument }[]> => {
  if (mode === "lexical") {
    const response = await search(db, {
      limit,
      mode: "fulltext",
      properties: ["text", "sectionPath"],
      term,
      where: whereClause,
    });
    return response.hits.map((hit) => ({
      document: hit.document as unknown as OramaChunkDocument,
      score: hit.score,
    }));
  }

  if (mode === "semantic") {
    if (!queryEmbedding) {
      return [];
    }
    const response = await search(db, {
      limit,
      mode: "vector",
      similarity: 0.05,
      vector: {
        property: "embedding",
        value: queryEmbedding,
      },
      where: whereClause,
    });
    return response.hits.map((hit) => ({
      document: hit.document as unknown as OramaChunkDocument,
      score: hit.score,
    }));
  }

  if (!queryEmbedding) {
    return [];
  }
  const response = await search(db, {
    limit,
    mode: "hybrid",
    properties: ["text", "sectionPath"],
    similarity: 0.1,
    term,
    vector: {
      property: "embedding",
      value: queryEmbedding,
    },
    where: whereClause,
  });
  return response.hits.map((hit) => ({
    document: hit.document as unknown as OramaChunkDocument,
    score: hit.score,
  }));
};

const embedChunksInBatches = async (params: {
  chunks: DocumentChunk[];
  documentHash: string;
  embeddings: EmbeddingClient;
  profile: EmbeddingProfileConfig;
  apiKey?: string;
  onStatus?: (status: RagIndexStatus) => void;
}): Promise<{ docs: OramaChunkDocument[]; dimensions: number }> => {
  const batches: DocumentChunk[][] = [];
  for (
    let offset = 0;
    offset < params.chunks.length;
    offset += EMBED_PROGRESS_BATCH_SIZE
  ) {
    batches.push(
      params.chunks.slice(offset, offset + EMBED_PROGRESS_BATCH_SIZE)
    );
  }

  const docs: OramaChunkDocument[] = [];
  let detectedDimensions = params.profile.dimensions;

  const processBatchAt = async (batchIndex: number): Promise<void> => {
    const batch = batches[batchIndex];
    if (!batch) {
      return;
    }

    const batchTexts = batch.map((chunk) =>
      chunk.sectionPath ? `${chunk.sectionPath}\n${chunk.text}` : chunk.text
    );
    const vectors = await params.embeddings.embedTexts(
      batchTexts,
      params.profile,
      params.apiKey
    );

    if (vectors.length !== batch.length) {
      throw new Error(
        `Embedding count mismatch: expected ${batch.length}, got ${vectors.length}.`
      );
    }

    const [firstVector] = vectors;
    if (firstVector && firstVector.length > 0) {
      detectedDimensions = firstVector.length;
    }

    for (let i = 0; i < batch.length; i += 1) {
      const chunk = batch[i];
      const vector = vectors[i];
      if (!(chunk && vector)) {
        continue;
      }
      docs.push({
        blockTypesJson: JSON.stringify(chunk.blockTypes),
        chunkId: chunk.chunkId,
        embedding: vector,
        pageEnd: chunk.pageEnd,
        pageStart: chunk.pageStart,
        sectionId: chunk.sectionId,
        sectionPath: chunk.sectionPath,
        sentenceIdsJson: JSON.stringify(chunk.sentenceIds),
        text: chunk.text,
      });
    }

    params.onStatus?.({
      documentHash: params.documentHash,
      embeddingModelId: params.profile.modelId,
      indexedChunks: docs.length,
      state: "indexing",
      totalChunks: params.chunks.length,
    });

    await processBatchAt(batchIndex + 1);
  };

  await processBatchAt(0);
  return { dimensions: detectedDimensions, docs };
};

const computeCandidateLimit = (
  limit: number,
  enableRerank: boolean | undefined,
  hasRerankModel: boolean
): number =>
  enableRerank && hasRerankModel
    ? Math.min(MAX_RERANK_CANDIDATES, limit * RERANK_CANDIDATE_MULTIPLIER)
    : Math.min(MAX_RERANK_CANDIDATES, limit * 2);

const searchChunksLexically = async (params: {
  chunks: DocumentChunk[];
  term: string;
  sectionId?: string;
  currentPage?: number;
  limit: number;
}): Promise<SearchResultChunk[]> => {
  const lexicalDb = create({
    schema: {
      blockTypesJson: "string",
      chunkId: "string",
      pageEnd: "number",
      pageStart: "number",
      sectionId: "enum",
      sectionPath: "string",
      sentenceIdsJson: "string",
      text: "string",
    } as const,
  });

  await insertMultiple(
    lexicalDb,
    params.chunks.map((chunk) => ({
      blockTypesJson: JSON.stringify(chunk.blockTypes),
      chunkId: chunk.chunkId,
      pageEnd: chunk.pageEnd,
      pageStart: chunk.pageStart,
      sectionId: chunk.sectionId,
      sectionPath: chunk.sectionPath,
      sentenceIdsJson: JSON.stringify(chunk.sentenceIds),
      text: chunk.text,
    }))
  );

  const lexicalRes = await search(lexicalDb, {
    limit: params.limit,
    mode: "fulltext",
    properties: ["text", "sectionPath"],
    term: params.term,
    where: params.sectionId
      ? { sectionId: { eq: params.sectionId } }
      : undefined,
  });

  return lexicalRes.hits.map((hit) => {
    const doc = hit.document as unknown as OramaChunkDocument;
    return toSearchResultChunk(
      doc,
      hit.score +
        computeProximityBoost(
          doc.pageStart,
          doc.pageEnd,
          params.currentPage,
          params.sectionId,
          doc.sectionId
        )
    );
  });
};

export class RagIndexManager {
  private readonly getDocumentDir: (documentHash: string) => string;
  private readonly embeddings: EmbeddingClient;
  private readonly loaded = new Map<string, LoadedRagIndex>();
  private readonly inflight = new Map<string, Promise<RagIndexStatus>>();

  constructor(options: RagIndexManagerOptions) {
    this.getDocumentDir = options.getDocumentDir;
    this.embeddings = options.embeddings;
  }

  private getPaths(documentHash: string): {
    docDir: string;
    oramaPath: string;
    metaPath: string;
  } {
    const docDir = this.getDocumentDir(documentHash);
    return {
      docDir,
      metaPath: path.join(docDir, ORAMA_META_FILENAME),
      oramaPath: path.join(docDir, ORAMA_INDEX_FILENAME),
    };
  }

  invalidate(documentHash: string): void {
    this.loaded.delete(documentHash);
  }

  async getStatus(
    documentHash: string,
    totalChunks = 0
  ): Promise<RagIndexStatus> {
    if (this.inflight.has(documentHash)) {
      return {
        documentHash,
        indexedChunks: 0,
        state: "indexing",
        totalChunks,
      };
    }

    const cached = this.loaded.get(documentHash);
    if (cached) {
      return {
        documentHash,
        embeddingModelId: cached.meta.embeddingModelId,
        indexedChunks: cached.meta.indexedChunks,
        state: "ready",
        totalChunks: totalChunks || cached.meta.totalChunks,
      };
    }

    const { oramaPath, metaPath } = this.getPaths(documentHash);
    const [hasIndex, meta] = await Promise.all([
      fileExists(oramaPath),
      readMetaFile(metaPath),
    ]);

    if (hasIndex && meta) {
      return {
        documentHash,
        embeddingModelId: meta.embeddingModelId,
        indexedChunks: meta.indexedChunks,
        state: "ready",
        totalChunks: totalChunks || meta.totalChunks,
      };
    }

    return {
      documentHash,
      indexedChunks: 0,
      state: "idle",
      totalChunks,
    };
  }

  async ensureIndexed(
    documentHash: string,
    chunks: DocumentChunk[],
    profile: EmbeddingProfileConfig,
    apiKey?: string,
    onStatus?: (status: RagIndexStatus) => void,
    forceReindex = false
  ): Promise<RagIndexStatus> {
    const existingInflight = this.inflight.get(documentHash);
    if (existingInflight && !forceReindex) {
      return await existingInflight;
    }

    const task = this.runEnsureIndexed(
      documentHash,
      chunks,
      profile,
      apiKey,
      onStatus,
      forceReindex
    );
    this.inflight.set(documentHash, task);

    try {
      return await task;
    } finally {
      if (this.inflight.get(documentHash) === task) {
        this.inflight.delete(documentHash);
      }
    }
  }

  private async runEnsureIndexed(
    documentHash: string,
    chunks: DocumentChunk[],
    profile: EmbeddingProfileConfig,
    apiKey: string | undefined,
    onStatus: ((status: RagIndexStatus) => void) | undefined,
    forceReindex: boolean
  ): Promise<RagIndexStatus> {
    const { docDir, oramaPath, metaPath } = this.getPaths(documentHash);

    if (!forceReindex) {
      const warmStatus = await this.tryWarmIndexStatus(
        documentHash,
        oramaPath,
        metaPath,
        profile.modelId,
        chunks.length
      );
      if (warmStatus) {
        onStatus?.(warmStatus);
        return warmStatus;
      }
    }

    onStatus?.({
      documentHash,
      embeddingModelId: profile.modelId,
      indexedChunks: 0,
      state: "indexing",
      totalChunks: chunks.length,
    });

    try {
      const readyStatus = await this.buildAndPersistIndex({
        apiKey,
        chunks,
        docDir,
        documentHash,
        metaPath,
        onStatus,
        oramaPath,
        profile,
      });
      onStatus?.(readyStatus);
      return readyStatus;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to build RAG index.";
      onStatus?.({
        documentHash,
        embeddingModelId: profile.modelId,
        error: message,
        indexedChunks: 0,
        state: "error",
        totalChunks: chunks.length,
      });
      throw error;
    }
  }

  private async tryWarmIndexStatus(
    documentHash: string,
    oramaPath: string,
    metaPath: string,
    modelId: string,
    chunkCount: number
  ): Promise<RagIndexStatus | null> {
    const cached = this.loaded.get(documentHash);
    if (
      cached &&
      cached.meta.embeddingModelId === modelId &&
      cached.meta.totalChunks === chunkCount
    ) {
      return {
        documentHash,
        embeddingModelId: cached.meta.embeddingModelId,
        indexedChunks: cached.meta.indexedChunks,
        state: "ready",
        totalChunks: cached.meta.totalChunks,
      };
    }

    const restored = await this.tryRestoreFromDisk(
      documentHash,
      oramaPath,
      metaPath,
      modelId,
      chunkCount
    );
    if (!restored) {
      return null;
    }

    return {
      documentHash,
      embeddingModelId: restored.meta.embeddingModelId,
      indexedChunks: restored.meta.indexedChunks,
      state: "ready",
      totalChunks: restored.meta.totalChunks,
    };
  }

  private async buildAndPersistIndex(params: {
    documentHash: string;
    chunks: DocumentChunk[];
    profile: EmbeddingProfileConfig;
    apiKey?: string;
    docDir: string;
    oramaPath: string;
    metaPath: string;
    onStatus?: (status: RagIndexStatus) => void;
  }): Promise<RagIndexStatus> {
    await mkdir(params.docDir, { recursive: true });

    let dimensions = Math.max(1, params.profile.dimensions);
    let docsToInsert: OramaChunkDocument[] = [];

    if (params.chunks.length > 0) {
      const { dimensions: embeddedDimensions, docs } =
        await embedChunksInBatches({
          apiKey: params.apiKey,
          chunks: params.chunks,
          documentHash: params.documentHash,
          embeddings: this.embeddings,
          onStatus: params.onStatus,
          profile: params.profile,
        });
      dimensions = embeddedDimensions;
      docsToInsert = docs;
    }

    const db = create({ schema: buildOramaSchema(dimensions) });
    if (docsToInsert.length > 0) {
      await insertMultiple(db, docsToInsert);
    }

    const meta: RagIndexMeta = {
      dimensions,
      embeddingModelId: params.profile.modelId,
      indexedChunks: docsToInsert.length,
      totalChunks: params.chunks.length,
      updatedAt: Date.now(),
    };

    await persistToFile(db, "json", params.oramaPath);
    await writeFile(params.metaPath, JSON.stringify(meta, null, 2), "utf-8");
    this.loaded.set(params.documentHash, { db, meta });

    return {
      documentHash: params.documentHash,
      embeddingModelId: meta.embeddingModelId,
      indexedChunks: meta.indexedChunks,
      state: "ready",
      totalChunks: meta.totalChunks,
    };
  }

  private async tryRestoreFromDisk(
    documentHash: string,
    oramaPath: string,
    metaPath: string,
    expectedModelId: string,
    expectedChunkCount?: number
  ): Promise<LoadedRagIndex | null> {
    const [hasIndex, meta] = await Promise.all([
      fileExists(oramaPath),
      readMetaFile(metaPath),
    ]);

    if (!(hasIndex && meta)) {
      return null;
    }

    if (meta.embeddingModelId !== expectedModelId) {
      return null;
    }

    if (
      expectedChunkCount !== undefined &&
      meta.totalChunks !== expectedChunkCount
    ) {
      return null;
    }

    try {
      const db = await restoreFromFile("json", oramaPath);
      const entry: LoadedRagIndex = { db, meta };
      this.loaded.set(documentHash, entry);
      return entry;
    } catch {
      return null;
    }
  }

  private async ensureLoadedForSearch(
    params: RagSearchParams
  ): Promise<LoadedRagIndex> {
    const cached = this.loaded.get(params.documentHash);
    if (cached && cached.meta.embeddingModelId === params.profile.modelId) {
      return cached;
    }

    const { oramaPath, metaPath } = this.getPaths(params.documentHash);
    const restored = await this.tryRestoreFromDisk(
      params.documentHash,
      oramaPath,
      metaPath,
      params.profile.modelId,
      params.chunks?.length
    );
    if (restored) {
      return restored;
    }

    if (params.chunks) {
      await this.ensureIndexed(
        params.documentHash,
        params.chunks,
        params.profile,
        params.apiKey,
        params.onStatus
      );
      const loadedAfterIndex = this.loaded.get(params.documentHash);
      if (loadedAfterIndex) {
        return loadedAfterIndex;
      }
    }

    throw new Error(
      `RAG index is not ready for document "${params.documentHash}".`
    );
  }

  private tryFastLexicalSearch(
    params: RagSearchParams,
    trimmedQuery: string,
    limit: number
  ): Promise<SearchResultChunk[]> | null {
    if (
      params.mode !== "lexical" ||
      this.loaded.has(params.documentHash) ||
      !params.chunks ||
      params.chunks.length === 0
    ) {
      return null;
    }
    return searchChunksLexically({
      chunks: params.chunks,
      currentPage: params.currentPage,
      limit,
      sectionId: params.sectionId,
      term: trimmedQuery,
    });
  }

  async search(params: RagSearchParams): Promise<SearchResultChunk[]> {
    const trimmedQuery = params.query.trim();
    if (!trimmedQuery) {
      return [];
    }

    const limit = Math.max(1, params.limit ?? DEFAULT_SEARCH_LIMIT);

    const fastLexical = this.tryFastLexicalSearch(params, trimmedQuery, limit);
    if (fastLexical) {
      return fastLexical;
    }

    const loadedIndex = await this.ensureLoadedForSearch(params);
    if (loadedIndex.meta.indexedChunks === 0) {
      return [];
    }

    const candidateLimit = computeCandidateLimit(
      limit,
      params.enableRerank,
      Boolean(params.rerankModel)
    );

    const whereClause = params.sectionId
      ? { sectionId: { eq: params.sectionId } }
      : undefined;

    let queryEmbedding: number[] | undefined;
    if (params.mode === "hybrid" || params.mode === "semantic") {
      queryEmbedding = await this.embeddings.embedQuery(
        trimmedQuery,
        params.profile,
        params.apiKey
      );
    }

    let hits = await executeOramaSearch(
      loadedIndex.db,
      params.mode,
      trimmedQuery,
      queryEmbedding,
      whereClause,
      candidateLimit
    );

    if (hits.length === 0 && params.mode === "hybrid" && queryEmbedding) {
      const relaxed = await search(loadedIndex.db, {
        limit: candidateLimit,
        mode: "hybrid",
        properties: ["text", "sectionPath"],
        similarity: 0,
        term: trimmedQuery,
        vector: {
          property: "embedding",
          value: queryEmbedding,
        },
        where: whereClause,
      });
      hits = relaxed.hits.map((hit) => ({
        document: hit.document as unknown as OramaChunkDocument,
        score: hit.score,
      }));
    }

    if (hits.length === 0) {
      return [];
    }

    const queryResults: QueryResult[] = hits.map((hit) => ({
      id: hit.document.chunkId,
      metadata: {
        blockTypesJson: hit.document.blockTypesJson,
        chunkId: hit.document.chunkId,
        pageEnd: hit.document.pageEnd,
        pageStart: hit.document.pageStart,
        sectionId: hit.document.sectionId,
        sectionPath: hit.document.sectionPath,
        sentenceIdsJson: hit.document.sentenceIdsJson,
        text: hit.document.text,
      },
      score: hit.score,
      vector: hit.document.embedding,
    }));

    const docById = new Map<string, OramaChunkDocument>();
    for (const hit of hits) {
      docById.set(hit.document.chunkId, hit.document);
    }

    if (params.enableRerank && params.rerankModel && queryResults.length > 1) {
      try {
        const reranked = await rerank(
          queryResults,
          trimmedQuery,
          params.rerankModel as unknown as MastraLanguageModel,
          {
            queryEmbedding,
            topK: limit,
          }
        );

        const mapped: SearchResultChunk[] = [];
        for (const item of reranked) {
          const doc = docById.get(item.result.id);
          if (!doc) {
            continue;
          }
          const proximityBoost = computeProximityBoost(
            doc.pageStart,
            doc.pageEnd,
            params.currentPage,
            params.sectionId,
            doc.sectionId
          );
          mapped.push(
            toSearchResultChunk(
              doc,
              item.result.score,
              item.score + proximityBoost * 0.25
            )
          );
        }

        mapped.sort(
          (a, b) => (b.rerankScore ?? b.score) - (a.rerankScore ?? a.score)
        );
        return mapped.slice(0, limit);
      } catch {
        // Graceful fallback to score ordering + subtle proximity boost
      }
    }

    const scored = hits.map((hit) => {
      const proximityBoost = computeProximityBoost(
        hit.document.pageStart,
        hit.document.pageEnd,
        params.currentPage,
        params.sectionId,
        hit.document.sectionId
      );
      return {
        chunk: toSearchResultChunk(hit.document, hit.score),
        sortScore: hit.score + proximityBoost,
      };
    });

    scored.sort((a, b) => b.sortScore - a.sortScore);
    return scored.slice(0, limit).map((item) => item.chunk);
  }
}
