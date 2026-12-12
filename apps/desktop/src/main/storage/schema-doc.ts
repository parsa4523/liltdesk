import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";

export const docMeta = sqliteTable("doc_meta", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
});

export const pages = sqliteTable("pages", {
  height: real("height").notNull(),
  needsOcr: integer("needs_ocr", { mode: "boolean" }).notNull().default(false),
  ocrCompleted: integer("ocr_completed", { mode: "boolean" })
    .notNull()
    .default(false),
  pageNumber: integer("page_number").primaryKey(),
  rotation: integer("rotation").notNull().default(0),
  sourceType: text("source_type").notNull(),
  width: real("width").notNull(),
});

export const sections = sqliteTable("sections", {
  id: text("id").primaryKey(),
  level: integer("level").notNull(),
  pageEnd: integer("page_end").notNull(),
  pageStart: integer("page_start").notNull(),
  parentId: text("parent_id"),
  summary: text("summary"),
  title: text("title").notNull(),
  tokenCount: integer("token_count").notNull().default(0),
});

export const blocks = sqliteTable("blocks", {
  bboxJson: text("bbox_json").notNull(),
  columnIndex: integer("column_index").notNull().default(0),
  fontSize: real("font_size"),
  id: text("id").primaryKey(),
  isBold: integer("is_bold", { mode: "boolean" }),
  pageNumber: integer("page_number").notNull(),
  readingOrderIndex: integer("reading_order_index").notNull(),
  sectionId: text("section_id"),
  text: text("text").notNull(),
  type: text("type").notNull(),
});

export const sentences = sqliteTable("sentences", {
  blockId: text("block_id").notNull(),
  blockType: text("block_type").notNull(),
  id: text("id").primaryKey(),
  orderIndex: integer("order_index").notNull(),
  pageNumber: integer("page_number").notNull(),
  rawText: text("raw_text").notNull(),
  rectsJson: text("rects_json").notNull(),
  sectionId: text("section_id"),
  speakableText: text("speakable_text").notNull(),
  wordMapJson: text("word_map_json").notNull(),
  wordsJson: text("words_json"),
});

export const chunks = sqliteTable("chunks", {
  blockTypesJson: text("block_types_json").notNull(),
  chunkId: text("chunk_id").primaryKey(),
  pageEnd: integer("page_end").notNull(),
  pageStart: integer("page_start").notNull(),
  sectionId: text("section_id").notNull(),
  sectionPath: text("section_path").notNull(),
  sentenceIdsJson: text("sentence_ids_json").notNull(),
  text: text("text").notNull(),
  tokenCount: integer("token_count").notNull(),
});

export const annotations = sqliteTable("annotations", {
  author: text("author").notNull(),
  color: text("color").notNull(),
  createdAt: integer("created_at").notNull(),
  id: text("id").primaryKey(),
  note: text("note"),
  pageNumber: integer("page_number").notNull(),
  quote: text("quote"),
  rectsJson: text("rects_json").notNull(),
  sentenceIdsJson: text("sentence_ids_json").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const chatThreads = sqliteTable("chat_threads", {
  createdAt: integer("created_at").notNull(),
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const chatMessages = sqliteTable("chat_messages", {
  content: text("content").notNull(),
  contextSummaryJson: text("context_summary_json"),
  createdAt: integer("created_at").notNull(),
  id: text("id").primaryKey(),
  partsJson: text("parts_json"),
  reasoning: text("reasoning"),
  role: text("role").notNull(),
  threadId: text("thread_id")
    .notNull()
    .references(() => chatThreads.id, { onDelete: "cascade" }),
  toolCallsJson: text("tool_calls_json").notNull(),
});

export type DocMetaRow = typeof docMeta.$inferSelect;
export type NewDocMetaRow = typeof docMeta.$inferInsert;
export type PageRow = typeof pages.$inferSelect;
export type NewPageRow = typeof pages.$inferInsert;
export type SectionRow = typeof sections.$inferSelect;
export type NewSectionRow = typeof sections.$inferInsert;
export type BlockRow = typeof blocks.$inferSelect;
export type NewBlockRow = typeof blocks.$inferInsert;
export type SentenceRow = typeof sentences.$inferSelect;
export type NewSentenceRow = typeof sentences.$inferInsert;
export type ChunkRow = typeof chunks.$inferSelect;
export type NewChunkRow = typeof chunks.$inferInsert;
export type AnnotationRow = typeof annotations.$inferSelect;
export type NewAnnotationRow = typeof annotations.$inferInsert;
export type ChatThreadRow = typeof chatThreads.$inferSelect;
export type NewChatThreadRow = typeof chatThreads.$inferInsert;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
export type NewChatMessageRow = typeof chatMessages.$inferInsert;

// Zod v4 select and insert schemas aligned with Drizzle inferred types
export const docMetaSelectSchema: z.ZodType<DocMetaRow> = z.object({
  key: z.string().min(1),
  valueJson: z.string(),
});

export const docMetaInsertSchema: z.ZodType<NewDocMetaRow> =
  docMetaSelectSchema;

export const pageSelectSchema: z.ZodType<PageRow> = z.object({
  height: z.number(),
  needsOcr: z.boolean(),
  ocrCompleted: z.boolean(),
  pageNumber: z.number().int().min(1),
  rotation: z.number().int(),
  sourceType: z.string(),
  width: z.number(),
});

export const pageInsertSchema: z.ZodType<NewPageRow> = z.object({
  height: z.number(),
  needsOcr: z.boolean().optional(),
  ocrCompleted: z.boolean().optional(),
  pageNumber: z.number().int().min(1),
  rotation: z.number().int().optional(),
  sourceType: z.string(),
  width: z.number(),
});

export const sectionSelectSchema: z.ZodType<SectionRow> = z.object({
  id: z.string().min(1),
  level: z.number().int(),
  pageEnd: z.number().int(),
  pageStart: z.number().int(),
  parentId: z.string().nullable(),
  summary: z.string().nullable(),
  title: z.string(),
  tokenCount: z.number().int(),
});

export const sectionInsertSchema: z.ZodType<NewSectionRow> = z.object({
  id: z.string().min(1),
  level: z.number().int(),
  pageEnd: z.number().int(),
  pageStart: z.number().int(),
  parentId: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  title: z.string(),
  tokenCount: z.number().int().optional(),
});

export const blockSelectSchema: z.ZodType<BlockRow> = z.object({
  bboxJson: z.string(),
  columnIndex: z.number().int(),
  fontSize: z.number().nullable(),
  id: z.string().min(1),
  isBold: z.boolean().nullable(),
  pageNumber: z.number().int(),
  readingOrderIndex: z.number().int(),
  sectionId: z.string().nullable(),
  text: z.string(),
  type: z.string(),
});

export const blockInsertSchema: z.ZodType<NewBlockRow> = z.object({
  bboxJson: z.string(),
  columnIndex: z.number().int().optional(),
  fontSize: z.number().nullable().optional(),
  id: z.string().min(1),
  isBold: z.boolean().nullable().optional(),
  pageNumber: z.number().int(),
  readingOrderIndex: z.number().int(),
  sectionId: z.string().nullable().optional(),
  text: z.string(),
  type: z.string(),
});

export const sentenceSelectSchema: z.ZodType<SentenceRow> = z.object({
  blockId: z.string().min(1),
  blockType: z.string(),
  id: z.string().min(1),
  orderIndex: z.number().int(),
  pageNumber: z.number().int(),
  rawText: z.string(),
  rectsJson: z.string(),
  sectionId: z.string().nullable(),
  speakableText: z.string(),
  wordMapJson: z.string(),
  wordsJson: z.string().nullable(),
});

export const sentenceInsertSchema: z.ZodType<NewSentenceRow> = z.object({
  blockId: z.string().min(1),
  blockType: z.string(),
  id: z.string().min(1),
  orderIndex: z.number().int(),
  pageNumber: z.number().int(),
  rawText: z.string(),
  rectsJson: z.string(),
  sectionId: z.string().nullable().optional(),
  speakableText: z.string(),
  wordMapJson: z.string(),
  wordsJson: z.string().nullable().optional(),
});

export const chunkSelectSchema: z.ZodType<ChunkRow> = z.object({
  blockTypesJson: z.string(),
  chunkId: z.string().min(1),
  pageEnd: z.number().int(),
  pageStart: z.number().int(),
  sectionId: z.string(),
  sectionPath: z.string(),
  sentenceIdsJson: z.string(),
  text: z.string(),
  tokenCount: z.number().int(),
});

export const chunkInsertSchema: z.ZodType<NewChunkRow> = chunkSelectSchema;

export const annotationSelectSchema: z.ZodType<AnnotationRow> = z.object({
  author: z.string(),
  color: z.string(),
  createdAt: z.number().int(),
  id: z.string().min(1),
  note: z.string().nullable(),
  pageNumber: z.number().int().min(1),
  quote: z.string().nullable(),
  rectsJson: z.string(),
  sentenceIdsJson: z.string(),
  updatedAt: z.number().int(),
});

export const annotationInsertSchema: z.ZodType<NewAnnotationRow> = z.object({
  author: z.string(),
  color: z.string(),
  createdAt: z.number().int(),
  id: z.string().min(1),
  note: z.string().nullable().optional(),
  pageNumber: z.number().int().min(1),
  quote: z.string().nullable().optional(),
  rectsJson: z.string(),
  sentenceIdsJson: z.string(),
  updatedAt: z.number().int(),
});

export const chatThreadSelectSchema: z.ZodType<ChatThreadRow> = z.object({
  createdAt: z.number().int(),
  id: z.string().min(1),
  title: z.string(),
  updatedAt: z.number().int(),
});

export const chatThreadInsertSchema: z.ZodType<NewChatThreadRow> =
  chatThreadSelectSchema;

export const chatMessageSelectSchema: z.ZodType<ChatMessageRow> = z.object({
  content: z.string(),
  contextSummaryJson: z.string().nullable(),
  createdAt: z.number().int(),
  id: z.string().min(1),
  partsJson: z.string().nullable(),
  reasoning: z.string().nullable(),
  role: z.string(),
  threadId: z.string().min(1),
  toolCallsJson: z.string(),
});

export const chatMessageInsertSchema: z.ZodType<NewChatMessageRow> = z.object({
  content: z.string(),
  contextSummaryJson: z.string().nullable().optional(),
  createdAt: z.number().int(),
  id: z.string().min(1),
  partsJson: z.string().nullable().optional(),
  reasoning: z.string().nullable().optional(),
  role: z.string(),
  threadId: z.string().min(1),
  toolCallsJson: z.string(),
});

export const docSchema = {
  annotations,
  blocks,
  chatMessages,
  chatThreads,
  chunks,
  docMeta,
  pages,
  sections,
  sentences,
};
