CREATE TABLE IF NOT EXISTS `recent_documents` (
	`document_hash` text PRIMARY KEY NOT NULL,
	`file_path` text NOT NULL,
	`file_name` text NOT NULL,
	`title` text NOT NULL,
	`author` text,
	`page_count` integer NOT NULL,
	`last_page` integer DEFAULT 1 NOT NULL,
	`last_sentence_id` text,
	`last_opened_at` integer NOT NULL,
	`rag_disabled` integer DEFAULT false NOT NULL,
	`skip_rules_json` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_recent_documents_last_opened_at` ON `recent_documents` (`last_opened_at`);
