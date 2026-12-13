import crypto from "node:crypto";
import fs from "node:fs";

import Database from "better-sqlite3";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { SPEECH_NORMALIZATION_VERSION } from "../../core/ingestion/text-normalizer";
import type {
  ChatMessagePart,
  ChatMessageRecord,
  ChatThreadRecord,
  ChatToolCallState,
} from "../../shared/types/ai";
import type {
  AnnotationColor,
  BlockType,
  DocumentBlock,
  DocumentChunk,
  DocumentMetadata,
  NormalizedRect,
  OutlineItem,
  PageRecord,
  PageSourceType,
  ParsedDocument,
  PdfAnnotation,
  RecentDocument,
  SectionNode,
  SentenceSpan,
  SpokenWordMapping,
  WordToken,
} from "../../shared/types/document";
import { DEFAULT_SKIP_RULES } from "../../shared/types/settings";
import type { SkipRules } from "../../shared/types/tts";
import type { AppPaths } from "./paths";
import {
  annotations,
  blocks,
  chatMessages,
  chatThreads,
  chunks,
  docMeta,
  docSchema,
  pages,
  sections,
  sentences,
} from "./schema-doc";
import type {
  AnnotationRow,
  BlockRow,
  ChatMessageRow,
  ChatThreadRow,
  ChunkRow,
  PageRow,
  SectionRow,
  SentenceRow,
} from "./schema-doc";
import { librarySchema, recentDocuments } from "./schema-library";
import type { RecentDocumentRow } from "./schema-library";

const INSERT_BATCH_SIZE = 250;

export interface DatabaseManagerOptions {
  isPackaged?: boolean;
  resourcesPath?: string;
}

interface DocDbHandle {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof docSchema>;
}

export interface UpsertRecentDocumentInput {
  documentHash: string;
  filePath: string;
  fileName: string;
  title: string;
  author?: string;
  pageCount: number;
  lastPage?: number;
  lastSentenceId?: string;
  lastOpenedAt?: number;
  ragDisabled?: boolean;
  createdAt?: number;
}

export interface CreateAnnotationInput {
  id?: string;
  documentHash: string;
  pageNumber: number;
  sentenceIds: string[];
  rects: NormalizedRect[];
  color: AnnotationColor;
  note?: string;
  quote?: string;
  author: "user" | "agent";
}

export interface AppendChatMessageInput {
  id?: string;
  documentHash: string;
  threadId: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning?: string;
  parts?: ChatMessagePart[];
  toolCalls?: ChatToolCallState[];
  contextSummary?: ChatMessageRecord["contextSummary"];
  createdAt?: number;
}

export interface UpdateChatMessagePatch {
  content?: string;
  reasoning?: string;
  parts?: ChatMessagePart[];
  toolCalls?: ChatToolCallState[];
}

export interface PagesRangeResult {
  pages: PageRecord[];
  blocks: DocumentBlock[];
  sentences: SentenceSpan[];
}

const splitIntoBatches = <T>(items: readonly T[], batchSize: number): T[][] => {
  const batches: T[][] = [];
  let offset = 0;
  while (offset < items.length) {
    batches.push(items.slice(offset, offset + batchSize));
    offset += batchSize;
  }
  return batches;
};

const parseJsonSafe = <T>(raw: string, fallback: T): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const mapRecentDocumentRow = (row: RecentDocumentRow): RecentDocument => ({
  author: row.author ?? undefined,
  documentHash: row.documentHash,
  fileName: row.fileName,
  filePath: row.filePath,
  lastOpenedAt: row.lastOpenedAt,
  lastPage: row.lastPage,
  lastSentenceId: row.lastSentenceId ?? undefined,
  pageCount: row.pageCount,
  ragDisabled: row.ragDisabled,
  title: row.title,
});

const mapPageRow = (row: PageRow): PageRecord => ({
  height: row.height,
  needsOcr: row.needsOcr,
  ocrCompleted: row.ocrCompleted,
  pageNumber: row.pageNumber,
  rotation: row.rotation,
  sourceType: row.sourceType as PageSourceType,
  width: row.width,
});

const mapSectionRow = (row: SectionRow): SectionNode => ({
  id: row.id,
  level: row.level,
  pageEnd: row.pageEnd,
  pageStart: row.pageStart,
  parentId: row.parentId ?? undefined,
  summary: row.summary ?? undefined,
  title: row.title,
  tokenCount: row.tokenCount,
});

const mapBlockRow = (row: BlockRow): DocumentBlock => ({
  bbox: parseJsonSafe<NormalizedRect>(row.bboxJson, {
    h: 0,
    w: 0,
    x: 0,
    y: 0,
  }),
  columnIndex: row.columnIndex,
  fontSize: row.fontSize ?? undefined,
  id: row.id,
  isBold: row.isBold ?? undefined,
  pageNumber: row.pageNumber,
  readingOrderIndex: row.readingOrderIndex,
  sectionId: row.sectionId ?? undefined,
  text: row.text,
  type: row.type as BlockType,
});

const mapSentenceRow = (row: SentenceRow): SentenceSpan => ({
  blockId: row.blockId,
  blockType: row.blockType as BlockType,
  id: row.id,
  orderIndex: row.orderIndex,
  pageNumber: row.pageNumber,
  rawText: row.rawText,
  rects: parseJsonSafe<NormalizedRect[]>(row.rectsJson, []),
  sectionId: row.sectionId ?? undefined,
  speakableText: row.speakableText,
  wordMap: parseJsonSafe<SpokenWordMapping[]>(row.wordMapJson, []),
  words: row.wordsJson
    ? parseJsonSafe<WordToken[]>(row.wordsJson, [])
    : undefined,
});

const mapChunkRow = (row: ChunkRow): DocumentChunk => ({
  blockTypes: parseJsonSafe<BlockType[]>(row.blockTypesJson, []),
  chunkId: row.chunkId,
  pageEnd: row.pageEnd,
  pageStart: row.pageStart,
  sectionId: row.sectionId,
  sectionPath: row.sectionPath,
  sentenceIds: parseJsonSafe<string[]>(row.sentenceIdsJson, []),
  text: row.text,
  tokenCount: row.tokenCount,
});

const mapAnnotationRow = (
  documentHash: string,
  row: AnnotationRow
): PdfAnnotation => ({
  author: row.author as "user" | "agent",
  color: row.color as AnnotationColor,
  createdAt: row.createdAt,
  documentHash,
  id: row.id,
  note: row.note ?? undefined,
  pageNumber: row.pageNumber,
  quote: row.quote ?? undefined,
  rects: parseJsonSafe<NormalizedRect[]>(row.rectsJson, []),
  sentenceIds: parseJsonSafe<string[]>(row.sentenceIdsJson, []),
  updatedAt: row.updatedAt,
});

const mapChatThreadRow = (
  documentHash: string,
  row: ChatThreadRow
): ChatThreadRecord => ({
  createdAt: row.createdAt,
  documentHash,
  id: row.id,
  title: row.title,
  updatedAt: row.updatedAt,
});

const mapChatMessageRow = (
  documentHash: string,
  row: ChatMessageRow
): ChatMessageRecord => {
  const parsedContext = row.contextSummaryJson
    ? parseJsonSafe<ChatMessageRecord["contextSummary"] | null>(
        row.contextSummaryJson,
        null
      )
    : null;
  const parsedParts = row.partsJson
    ? parseJsonSafe<ChatMessagePart[] | null>(row.partsJson, null)
    : null;

  return {
    content: row.content,
    contextSummary: parsedContext ?? undefined,
    createdAt: row.createdAt,
    documentHash,
    id: row.id,
    parts: parsedParts ?? undefined,
    reasoning: row.reasoning ?? undefined,
    role: row.role as ChatMessageRecord["role"],
    threadId: row.threadId,
    toolCalls: parseJsonSafe<ChatToolCallState[]>(row.toolCallsJson, []),
  };
};

const DEFAULT_THREAD_TITLE_RE =
  /^(?:reading session|new conversation|session \d+)$/iu;
const WHITESPACE_COLLAPSE_RE = /\s+/gu;

const deriveThreadTitleFromPrompt = (prompt: string): string => {
  const cleaned = prompt.replaceAll(WHITESPACE_COLLAPSE_RE, " ").trim();
  if (!cleaned) {
    return "Reading Session";
  }
  if (cleaned.length <= 56) {
    return cleaned;
  }
  return `${cleaned.slice(0, 55).trimEnd()}…`;
};

export class DatabaseManager {
  private readonly paths: AppPaths;
  private readonly isPackaged: boolean;
  private readonly resourcesPath?: string;
  private librarySqlite: Database.Database | null = null;
  private libraryDb: BetterSQLite3Database<typeof librarySchema> | null = null;
  private readonly docHandles = new Map<string, DocDbHandle>();

  constructor(paths: AppPaths, options?: DatabaseManagerOptions) {
    this.paths = paths;
    this.isPackaged = options?.isPackaged ?? false;
    this.resourcesPath = options?.resourcesPath;
    this.paths.ensureBaseDirs();
  }

  private getLibraryHandle(): {
    db: BetterSQLite3Database<typeof librarySchema>;
    sqlite: Database.Database;
  } {
    if (this.librarySqlite && this.libraryDb) {
      return { db: this.libraryDb, sqlite: this.librarySqlite };
    }

    this.paths.ensureBaseDirs();
    const sqlite = new Database(this.paths.libraryDbFile);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");

    const db = drizzle(sqlite, { schema: librarySchema });
    const migrationsFolder = this.paths.getLibraryMigrationsDir(
      this.isPackaged,
      this.resourcesPath
    );
    migrate(db, { migrationsFolder });

    this.librarySqlite = sqlite;
    this.libraryDb = db;
    return { db, sqlite };
  }

  private getDocHandle(documentHash: string): DocDbHandle {
    const existing = this.docHandles.get(documentHash);
    if (existing) {
      return existing;
    }

    this.paths.ensureDocumentDirs(documentHash);
    const dbFile = this.paths.getDocumentIndexDbFile(documentHash);
    const sqlite = new Database(dbFile);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");

    const db = drizzle(sqlite, { schema: docSchema });
    const migrationsFolder = this.paths.getDocMigrationsDir(
      this.isPackaged,
      this.resourcesPath
    );
    migrate(db, { migrationsFolder });

    const handle: DocDbHandle = { db, sqlite };
    this.docHandles.set(documentHash, handle);
    return handle;
  }

  getJournalMode(documentHash?: string): string {
    const sqlite = documentHash
      ? this.getDocHandle(documentHash).sqlite
      : this.getLibraryHandle().sqlite;
    const mode = sqlite.pragma("journal_mode", { simple: true });
    return typeof mode === "string" ? mode : String(mode);
  }

  closeDocument(documentHash: string): void {
    const handle = this.docHandles.get(documentHash);
    if (handle) {
      handle.sqlite.close();
      this.docHandles.delete(documentHash);
    }
  }

  closeAll(): void {
    for (const handle of this.docHandles.values()) {
      handle.sqlite.close();
    }
    this.docHandles.clear();

    if (this.librarySqlite) {
      this.librarySqlite.close();
      this.librarySqlite = null;
      this.libraryDb = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Document Persistence (Batched Transactions of 250 Rows)
  // ---------------------------------------------------------------------------

  saveParsedDocument(doc: ParsedDocument): void {
    const { documentHash } = doc.metadata;
    const { db } = this.getDocHandle(documentHash);

    db.transaction((tx) => {
      tx.delete(pages).run();
      tx.delete(sections).run();
      tx.delete(blocks).run();
      tx.delete(sentences).run();
      tx.delete(chunks).run();

      tx.insert(docMeta)
        .values({
          key: "metadata",
          valueJson: JSON.stringify(doc.metadata),
        })
        .onConflictDoUpdate({
          set: { valueJson: JSON.stringify(doc.metadata) },
          target: docMeta.key,
        })
        .run();

      tx.insert(docMeta)
        .values({
          key: "outline",
          valueJson: JSON.stringify(doc.outline),
        })
        .onConflictDoUpdate({
          set: { valueJson: JSON.stringify(doc.outline) },
          target: docMeta.key,
        })
        .run();

      tx.insert(docMeta)
        .values({
          key: "speechNormalizationVersion",
          valueJson: JSON.stringify(SPEECH_NORMALIZATION_VERSION),
        })
        .onConflictDoUpdate({
          set: { valueJson: JSON.stringify(SPEECH_NORMALIZATION_VERSION) },
          target: docMeta.key,
        })
        .run();

      const pageRows = doc.pages.map((page) => ({
        height: page.height,
        needsOcr: page.needsOcr,
        ocrCompleted: page.ocrCompleted,
        pageNumber: page.pageNumber,
        rotation: page.rotation,
        sourceType: page.sourceType,
        width: page.width,
      }));
      for (const batch of splitIntoBatches(pageRows, INSERT_BATCH_SIZE)) {
        tx.insert(pages).values(batch).run();
      }

      const sectionRows = doc.sections.map((section) => ({
        id: section.id,
        level: section.level,
        pageEnd: section.pageEnd,
        pageStart: section.pageStart,
        parentId: section.parentId ?? null,
        summary: section.summary ?? null,
        title: section.title,
        tokenCount: section.tokenCount,
      }));
      for (const batch of splitIntoBatches(sectionRows, INSERT_BATCH_SIZE)) {
        tx.insert(sections).values(batch).run();
      }

      const blockRows = doc.blocks.map((block) => ({
        bboxJson: JSON.stringify(block.bbox),
        columnIndex: block.columnIndex,
        fontSize: block.fontSize ?? null,
        id: block.id,
        isBold: block.isBold ?? null,
        pageNumber: block.pageNumber,
        readingOrderIndex: block.readingOrderIndex,
        sectionId: block.sectionId ?? null,
        text: block.text,
        type: block.type,
      }));
      for (const batch of splitIntoBatches(blockRows, INSERT_BATCH_SIZE)) {
        tx.insert(blocks).values(batch).run();
      }

      const sentenceRows = doc.sentences.map((sentence) => ({
        blockId: sentence.blockId,
        blockType: sentence.blockType,
        id: sentence.id,
        orderIndex: sentence.orderIndex,
        pageNumber: sentence.pageNumber,
        rawText: sentence.rawText,
        rectsJson: JSON.stringify(sentence.rects),
        sectionId: sentence.sectionId ?? null,
        speakableText: sentence.speakableText,
        wordMapJson: JSON.stringify(sentence.wordMap),
        wordsJson: sentence.words ? JSON.stringify(sentence.words) : null,
      }));
      for (const batch of splitIntoBatches(sentenceRows, INSERT_BATCH_SIZE)) {
        tx.insert(sentences).values(batch).run();
      }

      const chunkRows = doc.chunks.map((chunk) => ({
        blockTypesJson: JSON.stringify(chunk.blockTypes),
        chunkId: chunk.chunkId,
        pageEnd: chunk.pageEnd,
        pageStart: chunk.pageStart,
        sectionId: chunk.sectionId,
        sectionPath: chunk.sectionPath,
        sentenceIdsJson: JSON.stringify(chunk.sentenceIds),
        text: chunk.text,
        tokenCount: chunk.tokenCount,
      }));
      for (const batch of splitIntoBatches(chunkRows, INSERT_BATCH_SIZE)) {
        tx.insert(chunks).values(batch).run();
      }
    });

    this.upsertRecentDocument({
      author: doc.metadata.author,
      createdAt: doc.metadata.createdAt,
      documentHash: doc.metadata.documentHash,
      fileName: doc.metadata.fileName,
      filePath: doc.metadata.filePath,
      lastOpenedAt: doc.metadata.lastOpenedAt,
      pageCount: doc.metadata.pageCount,
      title: doc.metadata.title,
    });
  }

  loadParsedDocument(documentHash: string): ParsedDocument | null {
    const dbFile = this.paths.getDocumentIndexDbFile(documentHash);
    if (!this.docHandles.has(documentHash) && !fs.existsSync(dbFile)) {
      return null;
    }

    const { db } = this.getDocHandle(documentHash);
    const metaRows = db.select().from(docMeta).all();
    const metaMap = new Map<string, string>();
    for (const row of metaRows) {
      metaMap.set(row.key, row.valueJson);
    }

    const rawMetadata = metaMap.get("metadata");
    if (!rawMetadata) {
      return null;
    }

    const metadata = parseJsonSafe<DocumentMetadata | null>(rawMetadata, null);
    if (!metadata) {
      return null;
    }

    const rawOutline = metaMap.get("outline");
    const outline = rawOutline
      ? parseJsonSafe<OutlineItem[]>(rawOutline, [])
      : [];

    const pageRows = db
      .select()
      .from(pages)
      .orderBy(asc(pages.pageNumber))
      .all();
    const sectionRows = db
      .select()
      .from(sections)
      .orderBy(asc(sections.pageStart), asc(sections.level), asc(sections.id))
      .all();
    const blockRows = db
      .select()
      .from(blocks)
      .orderBy(asc(blocks.pageNumber), asc(blocks.readingOrderIndex))
      .all();
    const sentenceRows = db
      .select()
      .from(sentences)
      .orderBy(asc(sentences.orderIndex))
      .all();
    const chunkRows = db
      .select()
      .from(chunks)
      .orderBy(asc(chunks.pageStart), asc(chunks.chunkId))
      .all();

    return {
      blocks: blockRows.map(mapBlockRow),
      chunks: chunkRows.map(mapChunkRow),
      metadata,
      outline,
      pages: pageRows.map(mapPageRow),
      sections: sectionRows.map(mapSectionRow),
      sentences: sentenceRows.map(mapSentenceRow),
    };
  }

  updateSentenceSpeechData(
    documentHash: string,
    updatedSentences: readonly SentenceSpan[],
    normalizationVersion: number
  ): void {
    const { db } = this.getDocHandle(documentHash);
    const serializedVersion = JSON.stringify(normalizationVersion);

    db.transaction((tx) => {
      for (const sentence of updatedSentences) {
        tx.update(sentences)
          .set({
            speakableText: sentence.speakableText,
            wordMapJson: JSON.stringify(sentence.wordMap),
          })
          .where(eq(sentences.id, sentence.id))
          .run();
      }

      tx.insert(docMeta)
        .values({
          key: "speechNormalizationVersion",
          valueJson: serializedVersion,
        })
        .onConflictDoUpdate({
          set: { valueJson: serializedVersion },
          target: docMeta.key,
        })
        .run();
    });
  }

  getDocMeta<T>(documentHash: string, key: string): T | null {
    const { db } = this.getDocHandle(documentHash);
    const row = db.select().from(docMeta).where(eq(docMeta.key, key)).get();
    if (!row) {
      return null;
    }
    return parseJsonSafe<T | null>(row.valueJson, null);
  }

  setDocMeta(documentHash: string, key: string, value: unknown): void {
    const { db } = this.getDocHandle(documentHash);
    const serialized = JSON.stringify(value);
    db.insert(docMeta)
      .values({ key, valueJson: serialized })
      .onConflictDoUpdate({
        set: { valueJson: serialized },
        target: docMeta.key,
      })
      .run();
  }

  // ---------------------------------------------------------------------------
  // Recent Documents (library.sqlite)
  // ---------------------------------------------------------------------------

  upsertRecentDocument(input: UpsertRecentDocumentInput): RecentDocument {
    const { db } = this.getLibraryHandle();
    const now = Date.now();
    const existing = db
      .select()
      .from(recentDocuments)
      .where(eq(recentDocuments.documentHash, input.documentHash))
      .get();

    const lastOpenedAt = input.lastOpenedAt ?? now;

    if (existing) {
      const nextLastPage = input.lastPage ?? existing.lastPage;
      const nextLastSentenceId =
        input.lastSentenceId === undefined
          ? existing.lastSentenceId
          : input.lastSentenceId;
      const nextRagDisabled = input.ragDisabled ?? existing.ragDisabled;

      db.update(recentDocuments)
        .set({
          author: input.author ?? null,
          fileName: input.fileName,
          filePath: input.filePath,
          lastOpenedAt,
          lastPage: nextLastPage,
          lastSentenceId: nextLastSentenceId,
          pageCount: input.pageCount,
          ragDisabled: nextRagDisabled,
          title: input.title,
        })
        .where(eq(recentDocuments.documentHash, input.documentHash))
        .run();
    } else {
      db.insert(recentDocuments)
        .values({
          author: input.author ?? null,
          createdAt: input.createdAt ?? now,
          documentHash: input.documentHash,
          fileName: input.fileName,
          filePath: input.filePath,
          lastOpenedAt,
          lastPage: input.lastPage ?? 1,
          lastSentenceId: input.lastSentenceId ?? null,
          pageCount: input.pageCount,
          ragDisabled: input.ragDisabled ?? false,
          skipRulesJson: null,
          title: input.title,
        })
        .run();
    }

    const updated = this.getRecentDocument(input.documentHash);
    if (!updated) {
      throw new Error(
        `Failed to upsert recent document "${input.documentHash}"`
      );
    }
    return updated;
  }

  listRecentDocuments(limit = 50): RecentDocument[] {
    const { db } = this.getLibraryHandle();
    const rows = db
      .select()
      .from(recentDocuments)
      .orderBy(desc(recentDocuments.lastOpenedAt))
      .limit(limit)
      .all();
    return rows.map(mapRecentDocumentRow);
  }

  getRecentDocument(documentHash: string): RecentDocument | null {
    const { db } = this.getLibraryHandle();
    const row = db
      .select()
      .from(recentDocuments)
      .where(eq(recentDocuments.documentHash, documentHash))
      .get();
    return row ? mapRecentDocumentRow(row) : null;
  }

  updateReadingProgress(
    documentHash: string,
    lastPage: number,
    lastSentenceId?: string
  ): void {
    const { db } = this.getLibraryHandle();
    db.update(recentDocuments)
      .set({
        lastOpenedAt: Date.now(),
        lastPage,
        lastSentenceId: lastSentenceId ?? null,
      })
      .where(eq(recentDocuments.documentHash, documentHash))
      .run();
  }

  getDocumentSkipRules(
    documentHash: string,
    fallbackRules: SkipRules = DEFAULT_SKIP_RULES
  ): SkipRules {
    const { db } = this.getLibraryHandle();
    const row = db
      .select({ skipRulesJson: recentDocuments.skipRulesJson })
      .from(recentDocuments)
      .where(eq(recentDocuments.documentHash, documentHash))
      .get();

    if (!row?.skipRulesJson) {
      return { ...fallbackRules };
    }

    const parsed = parseJsonSafe<Partial<SkipRules>>(row.skipRulesJson, {});
    return { ...fallbackRules, ...parsed };
  }

  setDocumentSkipRules(documentHash: string, rules: SkipRules): SkipRules {
    const { db } = this.getLibraryHandle();
    db.update(recentDocuments)
      .set({ skipRulesJson: JSON.stringify(rules) })
      .where(eq(recentDocuments.documentHash, documentHash))
      .run();
    return { ...rules };
  }

  setRagDisabled(documentHash: string, disabled: boolean): void {
    const { db } = this.getLibraryHandle();
    db.update(recentDocuments)
      .set({ ragDisabled: disabled })
      .where(eq(recentDocuments.documentHash, documentHash))
      .run();
  }

  // ---------------------------------------------------------------------------
  // Structural Queries (Pages, Sections, Chunks)
  // ---------------------------------------------------------------------------

  getPagesRange(
    documentHash: string,
    startPage: number,
    endPage: number
  ): PagesRangeResult {
    const { db } = this.getDocHandle(documentHash);
    const minPage = Math.min(startPage, endPage);
    const maxPage = Math.max(startPage, endPage);

    const pageRows = db
      .select()
      .from(pages)
      .where(
        and(gte(pages.pageNumber, minPage), lte(pages.pageNumber, maxPage))
      )
      .orderBy(asc(pages.pageNumber))
      .all();

    const blockRows = db
      .select()
      .from(blocks)
      .where(
        and(gte(blocks.pageNumber, minPage), lte(blocks.pageNumber, maxPage))
      )
      .orderBy(asc(blocks.pageNumber), asc(blocks.readingOrderIndex))
      .all();

    const sentenceRows = db
      .select()
      .from(sentences)
      .where(
        and(
          gte(sentences.pageNumber, minPage),
          lte(sentences.pageNumber, maxPage)
        )
      )
      .orderBy(asc(sentences.orderIndex))
      .all();

    return {
      blocks: blockRows.map(mapBlockRow),
      pages: pageRows.map(mapPageRow),
      sentences: sentenceRows.map(mapSentenceRow),
    };
  }

  getSectionChunks(documentHash: string, sectionId: string): DocumentChunk[] {
    const { db } = this.getDocHandle(documentHash);
    const allSections = db.select().from(sections).all();

    // Collect the target section and all nested descendant subsections
    const targetIds = new Set<string>([sectionId]);
    let added = true;
    while (added) {
      added = false;
      for (const section of allSections) {
        if (
          section.parentId &&
          targetIds.has(section.parentId) &&
          !targetIds.has(section.id)
        ) {
          targetIds.add(section.id);
          added = true;
        }
      }
    }

    const rows = db
      .select()
      .from(chunks)
      .where(inArray(chunks.sectionId, [...targetIds]))
      .orderBy(asc(chunks.pageStart), asc(chunks.chunkId))
      .all();

    return rows.map(mapChunkRow);
  }

  getAllChunks(documentHash: string): DocumentChunk[] {
    const { db } = this.getDocHandle(documentHash);
    const rows = db
      .select()
      .from(chunks)
      .orderBy(asc(chunks.pageStart), asc(chunks.chunkId))
      .all();
    return rows.map(mapChunkRow);
  }

  getOutlineAndSections(documentHash: string): {
    outline: OutlineItem[];
    sections: SectionNode[];
  } {
    const { db } = this.getDocHandle(documentHash);
    const outline =
      this.getDocMeta<OutlineItem[]>(documentHash, "outline") ?? [];
    const sectionRows = db
      .select()
      .from(sections)
      .orderBy(asc(sections.pageStart), asc(sections.level), asc(sections.id))
      .all();

    return {
      outline,
      sections: sectionRows.map(mapSectionRow),
    };
  }

  // ---------------------------------------------------------------------------
  // Annotations
  // ---------------------------------------------------------------------------

  listAnnotations(documentHash: string): PdfAnnotation[] {
    const { db } = this.getDocHandle(documentHash);
    const rows = db
      .select()
      .from(annotations)
      .orderBy(asc(annotations.pageNumber), asc(annotations.createdAt))
      .all();
    return rows.map((row) => mapAnnotationRow(documentHash, row));
  }

  createAnnotation(input: CreateAnnotationInput): PdfAnnotation {
    const { db } = this.getDocHandle(input.documentHash);
    const now = Date.now();
    const id = input.id ?? `ann_${crypto.randomUUID()}`;

    const record: AnnotationRow = {
      author: input.author,
      color: input.color,
      createdAt: now,
      id,
      note: input.note ?? null,
      pageNumber: input.pageNumber,
      quote: input.quote ?? null,
      rectsJson: JSON.stringify(input.rects),
      sentenceIdsJson: JSON.stringify(input.sentenceIds),
      updatedAt: now,
    };

    db.insert(annotations).values(record).run();
    return mapAnnotationRow(input.documentHash, record);
  }

  deleteAnnotation(documentHash: string, annotationId: string): void {
    const { db } = this.getDocHandle(documentHash);
    db.delete(annotations).where(eq(annotations.id, annotationId)).run();
  }

  // ---------------------------------------------------------------------------
  // Chat Threads & Messages
  // ---------------------------------------------------------------------------

  listChatThreads(documentHash: string): ChatThreadRecord[] {
    const { db } = this.getDocHandle(documentHash);
    const rows = db
      .select()
      .from(chatThreads)
      .orderBy(desc(chatThreads.updatedAt))
      .all();

    if (rows.length === 0) {
      return [];
    }

    const messageRows = db
      .select({
        content: chatMessages.content,
        createdAt: chatMessages.createdAt,
        role: chatMessages.role,
        threadId: chatMessages.threadId,
      })
      .from(chatMessages)
      .orderBy(desc(chatMessages.createdAt), desc(sql`rowid`))
      .all();

    const statsByThread = new Map<
      string,
      { count: number; lastPreview?: string }
    >();
    for (const msg of messageRows) {
      const existing = statsByThread.get(msg.threadId) ?? { count: 0 };
      existing.count += 1;
      if (!existing.lastPreview && msg.content.trim().length > 0) {
        const compact = msg.content
          .replaceAll(WHITESPACE_COLLAPSE_RE, " ")
          .trim();
        existing.lastPreview =
          compact.length > 96 ? `${compact.slice(0, 95).trimEnd()}…` : compact;
      }
      statsByThread.set(msg.threadId, existing);
    }

    return rows.map((row) => {
      const stats = statsByThread.get(row.id);
      return {
        ...mapChatThreadRow(documentHash, row),
        lastMessagePreview: stats?.lastPreview,
        messageCount: stats?.count ?? 0,
      };
    });
  }

  listRecentChatThreads(limit = 30): ChatThreadRecord[] {
    const recentDocs = this.listRecentDocuments(25);
    const aggregated: ChatThreadRecord[] = [];

    for (const doc of recentDocs) {
      const dbFile = this.paths.getDocumentIndexDbFile(doc.documentHash);
      if (!this.docHandles.has(doc.documentHash) && !fs.existsSync(dbFile)) {
        continue;
      }
      try {
        const docThreads = this.listChatThreads(doc.documentHash);
        for (const thread of docThreads) {
          if ((thread.messageCount ?? 0) === 0) {
            continue;
          }
          aggregated.push({
            ...thread,
            documentTitle: doc.title,
            filePath: doc.filePath,
          });
        }
      } catch {
        // Ignore unreadable/corrupt per-doc DBs during cross-doc scan
      }
    }

    aggregated.sort((a, b) => b.updatedAt - a.updatedAt);
    return aggregated.slice(0, limit);
  }

  createChatThread(
    documentHash: string,
    title = "New Conversation",
    id?: string
  ): ChatThreadRecord {
    const { db } = this.getDocHandle(documentHash);
    const now = Date.now();
    const threadId = id ?? `thread_${crypto.randomUUID()}`;

    const row: ChatThreadRow = {
      createdAt: now,
      id: threadId,
      title,
      updatedAt: now,
    };

    db.insert(chatThreads).values(row).run();
    return {
      ...mapChatThreadRow(documentHash, row),
      messageCount: 0,
    };
  }

  renameChatThread(
    documentHash: string,
    threadId: string,
    title: string
  ): ChatThreadRecord | null {
    const trimmed = title.replaceAll(WHITESPACE_COLLAPSE_RE, " ").trim();
    if (!trimmed) {
      return null;
    }
    const { db } = this.getDocHandle(documentHash);
    const existing = db
      .select()
      .from(chatThreads)
      .where(eq(chatThreads.id, threadId))
      .get();
    if (!existing) {
      return null;
    }
    const updatedAt = Date.now();
    db.update(chatThreads)
      .set({ title: trimmed, updatedAt })
      .where(eq(chatThreads.id, threadId))
      .run();

    const refreshed = this.listChatThreads(documentHash).find(
      (item) => item.id === threadId
    );
    return (
      refreshed ?? {
        ...mapChatThreadRow(documentHash, existing),
        title: trimmed,
        updatedAt,
      }
    );
  }

  autoTitleChatThreadIfDefault(
    documentHash: string,
    threadId: string,
    prompt: string
  ): ChatThreadRecord | null {
    const { db } = this.getDocHandle(documentHash);
    const existing = db
      .select()
      .from(chatThreads)
      .where(eq(chatThreads.id, threadId))
      .get();
    if (!existing || !DEFAULT_THREAD_TITLE_RE.test(existing.title.trim())) {
      return null;
    }
    const derived = deriveThreadTitleFromPrompt(prompt);
    return this.renameChatThread(documentHash, threadId, derived);
  }

  deleteChatThread(documentHash: string, threadId: string): void {
    const { db } = this.getDocHandle(documentHash);
    db.delete(chatThreads).where(eq(chatThreads.id, threadId)).run();
  }

  listChatMessages(
    documentHash: string,
    threadId: string
  ): ChatMessageRecord[] {
    const { db } = this.getDocHandle(documentHash);
    const rows = db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.threadId, threadId))
      .orderBy(asc(chatMessages.createdAt), asc(sql`rowid`))
      .all();
    return rows.map((row) => mapChatMessageRow(documentHash, row));
  }

  appendChatMessage(input: AppendChatMessageInput): ChatMessageRecord {
    const { db } = this.getDocHandle(input.documentHash);
    const now = input.createdAt ?? Date.now();
    const id = input.id ?? `msg_${crypto.randomUUID()}`;

    const row: ChatMessageRow = {
      content: input.content,
      contextSummaryJson: input.contextSummary
        ? JSON.stringify(input.contextSummary)
        : null,
      createdAt: now,
      id,
      partsJson: input.parts ? JSON.stringify(input.parts) : null,
      reasoning: input.reasoning ?? null,
      role: input.role,
      threadId: input.threadId,
      toolCallsJson: JSON.stringify(input.toolCalls ?? []),
    };

    db.transaction((tx) => {
      tx.insert(chatMessages).values(row).run();
      tx.update(chatThreads)
        .set({ updatedAt: now })
        .where(eq(chatThreads.id, input.threadId))
        .run();
    });

    return mapChatMessageRow(input.documentHash, row);
  }

  updateChatMessage(
    documentHash: string,
    messageId: string,
    patch: UpdateChatMessagePatch
  ): ChatMessageRecord | null {
    const { db } = this.getDocHandle(documentHash);
    const existing = db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, messageId))
      .get();

    if (!existing) {
      return null;
    }

    const nextContent =
      patch.content === undefined ? existing.content : patch.content;
    const nextReasoning =
      patch.reasoning === undefined ? existing.reasoning : patch.reasoning;
    const nextPartsJson =
      patch.parts === undefined
        ? existing.partsJson
        : JSON.stringify(patch.parts);
    const nextToolCallsJson =
      patch.toolCalls === undefined
        ? existing.toolCallsJson
        : JSON.stringify(patch.toolCalls);

    db.transaction((tx) => {
      tx.update(chatMessages)
        .set({
          content: nextContent,
          partsJson: nextPartsJson,
          reasoning: nextReasoning,
          toolCallsJson: nextToolCallsJson,
        })
        .where(eq(chatMessages.id, messageId))
        .run();

      tx.update(chatThreads)
        .set({ updatedAt: Date.now() })
        .where(eq(chatThreads.id, existing.threadId))
        .run();
    });

    const updated = db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, messageId))
      .get();
    return updated ? mapChatMessageRow(documentHash, updated) : null;
  }
}
