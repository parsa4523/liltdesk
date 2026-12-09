CREATE TABLE IF NOT EXISTS `doc_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `pages` (
	`page_number` integer PRIMARY KEY NOT NULL,
	`width` real NOT NULL,
	`height` real NOT NULL,
	`rotation` integer DEFAULT 0 NOT NULL,
	`source_type` text NOT NULL,
	`needs_ocr` integer DEFAULT false NOT NULL,
	`ocr_completed` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sections` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`level` integer NOT NULL,
	`page_start` integer NOT NULL,
	`page_end` integer NOT NULL,
	`parent_id` text,
	`summary` text,
	`token_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`page_number` integer NOT NULL,
	`reading_order_index` integer NOT NULL,
	`column_index` integer DEFAULT 0 NOT NULL,
	`type` text NOT NULL,
	`bbox_json` text NOT NULL,
	`text` text NOT NULL,
	`section_id` text,
	`font_size` real,
	`is_bold` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_blocks_page_order` ON `blocks` (`page_number`, `reading_order_index`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sentences` (
	`id` text PRIMARY KEY NOT NULL,
	`block_id` text NOT NULL,
	`block_type` text NOT NULL,
	`page_number` integer NOT NULL,
	`order_index` integer NOT NULL,
	`raw_text` text NOT NULL,
	`speakable_text` text NOT NULL,
	`word_map_json` text NOT NULL,
	`rects_json` text NOT NULL,
	`words_json` text,
	`section_id` text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_sentences_page_order` ON `sentences` (`page_number`, `order_index`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_sentences_block_id` ON `sentences` (`block_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chunks` (
	`chunk_id` text PRIMARY KEY NOT NULL,
	`section_id` text NOT NULL,
	`section_path` text NOT NULL,
	`page_start` integer NOT NULL,
	`page_end` integer NOT NULL,
	`sentence_ids_json` text NOT NULL,
	`block_types_json` text NOT NULL,
	`text` text NOT NULL,
	`token_count` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_chunks_section_id` ON `chunks` (`section_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `annotations` (
	`id` text PRIMARY KEY NOT NULL,
	`page_number` integer NOT NULL,
	`sentence_ids_json` text NOT NULL,
	`rects_json` text NOT NULL,
	`color` text NOT NULL,
	`note` text,
	`quote` text,
	`author` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_annotations_page` ON `annotations` (`page_number`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`tool_calls_json` text NOT NULL,
	`context_summary_json` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `chat_threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_chat_messages_thread_created` ON `chat_messages` (`thread_id`, `created_at`);
