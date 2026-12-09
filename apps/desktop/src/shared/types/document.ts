export interface NormalizedRect {
  /** Normalized left coordinate [0..1] in page space (top-left origin). */
  x: number;
  /** Normalized top coordinate [0..1] in page space (top-left origin). */
  y: number;
  /** Normalized width [0..1]. */
  w: number;
  /** Normalized height [0..1]. */
  h: number;
}

export type PageSourceType = "native_text" | "ocr" | "hybrid";

export type BlockType =
  | "title"
  | "heading"
  | "body"
  | "list_item"
  | "caption"
  | "footnote"
  | "table"
  | "code"
  | "math"
  | "header_footer"
  | "page_number"
  | "references";

export interface PageRecord {
  pageNumber: number;
  width: number;
  height: number;
  rotation: number;
  sourceType: PageSourceType;
  needsOcr: boolean;
  ocrCompleted: boolean;
}

export interface DocumentBlock {
  id: string;
  pageNumber: number;
  readingOrderIndex: number;
  columnIndex: number;
  type: BlockType;
  bbox: NormalizedRect;
  text: string;
  sectionId?: string;
  fontSize?: number;
  isBold?: boolean;
}

export interface WordToken {
  text: string;
  startChar: number;
  endChar: number;
  rect: NormalizedRect;
}

export interface SpokenWordMapping {
  /** Index of the spoken word in speakableText (0-based). */
  spokenIndex: number;
  /** Spoken token text. */
  spokenWord: string;
  /** Character span in speakableText. */
  spokenStartChar: number;
  spokenEndChar: number;
  /** Character span in rawText (original PDF sentence). */
  sourceStartChar: number;
  sourceEndChar: number;
  /** Optional index into SentenceSpan.words. */
  sourceWordIndex?: number;
}

export interface NormalizedTextResult {
  rawText: string;
  speakableText: string;
  wordMap: SpokenWordMapping[];
}

export interface SentenceSpan {
  id: string;
  blockId: string;
  blockType: BlockType;
  pageNumber: number;
  orderIndex: number;
  rawText: string;
  speakableText: string;
  wordMap: SpokenWordMapping[];
  rects: NormalizedRect[];
  words?: WordToken[];
  sectionId?: string;
}

export interface SectionNode {
  id: string;
  title: string;
  level: number;
  pageStart: number;
  pageEnd: number;
  parentId?: string;
  summary?: string;
  tokenCount: number;
}

export interface OutlineItem {
  id: string;
  title: string;
  pageNumber: number;
  level: number;
  children: OutlineItem[];
}

export type AnnotationColor = "amber" | "sky" | "emerald" | "rose" | "violet";

export interface PdfAnnotation {
  id: string;
  documentHash: string;
  pageNumber: number;
  sentenceIds: string[];
  rects: NormalizedRect[];
  color: AnnotationColor;
  note?: string;
  quote?: string;
  author: "user" | "agent";
  createdAt: number;
  updatedAt: number;
}

export interface DocumentChunk {
  chunkId: string;
  sectionId: string;
  sectionPath: string;
  pageStart: number;
  pageEnd: number;
  sentenceIds: string[];
  blockTypes: BlockType[];
  text: string;
  tokenCount: number;
}

export interface DocumentMetadata {
  documentHash: string;
  filePath: string;
  fileName: string;
  title: string;
  author?: string;
  pageCount: number;
  createdAt: number;
  lastOpenedAt: number;
}

export interface RecentDocument {
  documentHash: string;
  filePath: string;
  fileName: string;
  title: string;
  author?: string;
  pageCount: number;
  lastPage: number;
  lastSentenceId?: string;
  lastOpenedAt: number;
  ragDisabled: boolean;
}

export interface ParsedDocument {
  metadata: DocumentMetadata;
  outline: OutlineItem[];
  sections: SectionNode[];
  pages: PageRecord[];
  blocks: DocumentBlock[];
  sentences: SentenceSpan[];
  chunks: DocumentChunk[];
}

export interface IngestionProgressEvent {
  documentHash: string;
  stage:
    | "hashing"
    | "parsing_pages"
    | "ocr"
    | "layout_analysis"
    | "saving"
    | "complete"
    | "error";
  currentPage?: number;
  totalPages?: number;
  message: string;
}
