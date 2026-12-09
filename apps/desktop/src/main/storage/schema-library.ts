import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";

export const recentDocuments = sqliteTable("recent_documents", {
  author: text("author"),
  createdAt: integer("created_at").notNull(),
  documentHash: text("document_hash").primaryKey(),
  fileName: text("file_name").notNull(),
  filePath: text("file_path").notNull(),
  lastOpenedAt: integer("last_opened_at").notNull(),
  lastPage: integer("last_page").notNull().default(1),
  lastSentenceId: text("last_sentence_id"),
  pageCount: integer("page_count").notNull(),
  ragDisabled: integer("rag_disabled", { mode: "boolean" })
    .notNull()
    .default(false),
  skipRulesJson: text("skip_rules_json"),
  title: text("title").notNull(),
});

export type RecentDocumentRow = typeof recentDocuments.$inferSelect;
export type NewRecentDocumentRow = typeof recentDocuments.$inferInsert;

export const recentDocumentSelectSchema: z.ZodType<RecentDocumentRow> =
  z.object({
    author: z.string().nullable(),
    createdAt: z.number().int(),
    documentHash: z.string().min(1),
    fileName: z.string().min(1),
    filePath: z.string().min(1),
    lastOpenedAt: z.number().int(),
    lastPage: z.number().int().min(1),
    lastSentenceId: z.string().nullable(),
    pageCount: z.number().int().min(0),
    ragDisabled: z.boolean(),
    skipRulesJson: z.string().nullable(),
    title: z.string(),
  });

export const recentDocumentInsertSchema: z.ZodType<NewRecentDocumentRow> =
  z.object({
    author: z.string().nullable().optional(),
    createdAt: z.number().int(),
    documentHash: z.string().min(1),
    fileName: z.string().min(1),
    filePath: z.string().min(1),
    lastOpenedAt: z.number().int(),
    lastPage: z.number().int().min(1).optional(),
    lastSentenceId: z.string().nullable().optional(),
    pageCount: z.number().int().min(0),
    ragDisabled: z.boolean().optional(),
    skipRulesJson: z.string().nullable().optional(),
    title: z.string(),
  });

export const librarySchema = {
  recentDocuments,
};
