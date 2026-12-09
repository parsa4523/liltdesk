# Product & Technical Specification: AI-Native PDF Reader

> **Status:** Draft v1.0 (Full Vision + Phased Architecture)  
> **Primary Target:** macOS (Apple Silicon) — architected for cross-platform expansion (Windows / Linux)  
> **Workspace:** `apps/desktop` (Electron + Vite + Electron Forge + TypeScript + React)

---

## 1. Vision & Product Principles

An **AI-native, local-first desktop study environment** for deeply reading and understanding complex PDFs—especially **technical and academic papers**, while remaining fluid for non-fiction and general books.

### Core Pillars

1. **Focused Single-Document Workspace:** Open one PDF at a time in a distraction-free environment with fast switching via a recent documents list. All notes, highlights, RAG indexes, TTS caches, and canvases are scoped to that document.
2. **Synchronized Audio Reading (TTS + Auto-Follow):** Select any local or cloud TTS voice, click any sentence to start reading, watch the active sentence (and word, when supported) highlight live on the PDF, and stay oriented with smart auto-scrolling and a non-intrusive _Follow Audio_ control.
3. **Context-Aware AI Reading Companion:** Chat with local or cloud LLMs backed by structural + hybrid RAG, visual page inspection (for equations, plots, and diagrams), reading-position awareness, and tools to navigate or annotate the PDF directly.
4. **Bidirectional Hybrid Canvas:** A book-anchored freeform whiteboard (split pane, floating overlay, or popped-out window) where both the **user** and the **AI agent** can draw, organize concepts, link nodes back to exact PDF pages, and visually reason over user sketches.

---

## 2. Target Platform & Tech Stack

### Existing Foundation (Observed in Repo)

- **Runtime / Shell:** Electron (`apps/desktop`), Electron Forge + Vite (`vite.main.config.mts`, `vite.preload.config.mts`, `vite.renderer.config.mts`).
- **Monorepo / Tooling:** Bun workspaces, Turborepo, TypeScript, Ultracite (`oxlint` + `oxfmt`).

### Application Stack

- **Renderer UI:** React 19 + TypeScript + Tailwind CSS v4 + **shadcn/ui (Base UI style via `@base-ui/react`)** + Zustand for reactive workspace state.
- **Agent Orchestration:** **Mastra (`@mastra/core`)** embedded directly in the Electron Main/Utility process (bridged over typed IPC) using Vercel AI SDK model providers (`@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai-compatible` for Ollama/LM Studio/llama.cpp).
- **PDF Rendering:** `pdfjs-dist` (PDF.js) with custom high-DPI canvas layer, aligned text layer, custom SVG/DOM highlight & annotation overlay, and outline/destination navigation.
- **Canvas Engine:** **Excalidraw** (MIT-licensed, freehand + shapes + text + arrows + native `mermaid-to-excalidraw` support + clean JSON scene model) wrapped behind a `CanvasAdapter` interface so custom PDF-citation overlays and multi-window sync remain decoupled. _(Alternative option: tldraw if custom interactive React shapes are prioritized and its licensing terms fit distribution goals.)_
- **Local Persistence & Search:**
  - **SQLite (`better-sqlite3` + `drizzle-orm`):** Main-process relational store (`drizzle-orm/better-sqlite3` with WAL mode and `drizzle-kit` versioned migrations) for parsed `DocumentBlock` / `SentenceSpan` records, annotations, chat history, and app-level recent documents. Derived Zod v4 schemas via `drizzle-orm/zod`.
  - **Hybrid RAG Index (`@mastra/rag` + `@orama/orama`):** In-house section-aware chunking + `@mastra/rag` (`rerank`) + `@huggingface/transformers` / `embedMany` embeddings, indexed in **`@orama/orama`** for pure-TypeScript per-book **hybrid (BM25 + vector)** search persisted alongside the document.
  - **Filesystem Cache:** App data directory (`app.getPath("userData")`) storing normalized document JSON, Orama search snapshots, OCR page caches, synthesized TTS audio chunks, and downloaded local models.
  - **Secrets:** Electron `safeStorage` (macOS Keychain under the hood, DPAPI/libsecret cross-platform) for cloud API keys.

### Cross-Platform Guardrails (macOS First, Win/Linux Ready)

- Isolate OS-specific adapters behind interfaces:
  - `KeychainService` (`safeStorage`)
  - `LocalOcrAdapter` (Apple `Vision` on `darwin`, `ppu-paddle-ocr` ONNX fallback on `win32`/`linux`)
  - `SystemTtsAdapter` (`AVSpeechSynthesizer` / `say` on `darwin`, SAPI / `speech-dispatcher` later)
- Abstract keyboard shortcuts (`Cmd` vs `Ctrl`) and filesystem paths (`path.join`, no hardcoded `/Users` or POSIX assumptions).

---

## 3. Workspace UX & Layout Architecture

The app centers around **one active PDF** with a distraction-free default layout (PDF + collapsible AI Companion), plus an **on-demand Concept Canvas** that stays hidden until invoked by the model or user:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Top Bar: [Open PDF] [TOC]  [Page 14/38]  [Search] [Canvas • 7] [Settings]│
├────────────────────────────────────────┬─────────────────────────────────┤
│                                        │  Right Panel (Collapsible)      │
│            PDF Viewport                │  ┌───────────────────────────┐  │
│                                        │  │ AI Agent Chat (Full Ht)   │  │
│   - High-DPI rendered pages            │  │ - Context pills (p.14,    │  │
│   - Sentence / Word TTS highlights     │  │   TTS active, selection)  │  │
│   - User & Agent color highlights      │  │ - Clickable [p.14] refs   │  │
│   - Hover "Play from here" button      │  │ - Tool cards w/ inline    │  │
│                                        │  │   [Open Canvas ↗] button  │  │
│   ┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐   │  │                           │  │
│   │ On-Demand Canvas (Hidden by    │   │  │                           │  │
│   │ default; auto-surfaces on AI   │   │  │                           │  │
│   │ tool call or ⌘⇧C — [Hide ✕])   │   │  │                           │  │
│   └ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘   │  └───────────────────────────┘  │
│        ┌──────────────────────┐        │                                 │
│        │   Follow Audio ▾     │        │                                 │
│        └──────────────────────┘        │                                 │
├────────────────────────────────────────┴─────────────────────────────────┤
│ Bottom TTS Transport Bar:                                                │
│ [▶/❚❚] [⏮] [⏭]  [1.25x]  [Voice: Kokoro-af_heart ▾]  [Skip Rules ▾]     │
│ Now reading: p.14 §3.2 — "Attention weights are scaled by 1/√d_k..."     │
└──────────────────────────────────────────────────────────────────────────┘
```

### On-Demand Canvas Lifecycle & Display Modes

- **Hidden by Default:** Opening a PDF keeps the canvas closed so the PDF viewport and full-height AI Companion remain clutter-free. A compact top-bar button (`Canvas` / `Canvas • N`) shows item count when the document has saved diagrams.
- **Model-Invoked Reveal:** When the agent executes a canvas write tool (`canvas_create_from_mermaid` or `canvas_upsert_elements`), the canvas automatically surfaces in the user's preferred reveal mode (default: **Floating Overlay**) with an `"Updated by AI"` indicator and a one-click **`Hide`** button (`Esc` / `Cmd+Shift+C`).
- **Dismiss Without Data Loss:** Hiding the canvas immediately returns to the clean reading layout while persisting the Excalidraw scene in `canvases.json`. Users can reopen it anytime via `Cmd+Shift+C`, the top-bar `Canvas` toggle, or the inline **`Open Canvas ↗`** button on any AI canvas tool card in chat.
- **Presentation Modes (When Open):**
  1. **Floating Overlay _(Default on Reveal, `Cmd+Shift+C`)_:** Draggable, resizable translucent-bordered panel hovering over the PDF with a one-click **`Hide ✕`** button (plus quick switches to Dock or Pop Out).
  2. **Docked Split Mode _(Optional)_:** Docks the canvas into a resizable split pane beside the PDF or beneath chat when the user wants side-by-side study without occlusion; still dismissible with **`Hide ✕`**.
  3. **Detached Window Mode _(Optional)_:** Pop-out opens a second Electron `BrowserWindow` (ideal for dual monitors), synchronized in real time via Main-process IPC to the same canvas state.

---

## 4. Document Ingestion, Layout Parsing & OCR Pipeline

Academic/technical PDFs break naive text extractors. Every opened PDF passes through an idempotent, background-indexed **Document Ingestion Pipeline** (with instant first-page rendering while background indexing completes).

### 4.1 Normalized Document Model

Each document (keyed by SHA-256 `documentHash`) is parsed into:

- **Outline / TOC:** Extracted PDF bookmarks + fallback heading heuristic (`h1`–`h3` via font size/weight clustering).
- **Pages (`PageRecord`):** Dimensions, rotation, source type (`native_text` | `ocr` | `hybrid`).
- **Reading Blocks (`DocumentBlock`):**
  - `id`, `pageNumber`, `readingOrderIndex`, `columnIndex`
  - `type`: `title` | `heading` | `body` | `list_item` | `caption` | `footnote` | `table` | `code` | `math` | `header_footer` | `page_number` | `references`
  - `bbox`: normalized `[x, y, w, h]` in PDF page space (0..1)
- **Sentences (`SentenceSpan`):**
  - `id`, `blockId`, `pageNumber`, `orderIndex`
  - `rawText`, `speakableText` (de-hyphenated, ligatures normalized, numbers, symbols and abbreviations expanded to the words actually spoken) plus a map from each spoken word back to its source word; the TTS engine is given `speakableText` and it is also the transcript used for forced alignment
  - `rects`: array of bounding boxes (handles sentences wrapping across lines or columns)
  - `words` _(optional)_: token offsets + bounding boxes for word-level highlighting.

### 4.2 Technical Paper Reading-Order & Cleanup

Reading order is a document property that PDF.js does not recover: `getTextContent()` returns items in the order the text operators appear in the file, so footers and second columns can arrive first. `getStructTree()` gives the true order but exists only for tagged PDFs. The app therefore needs its own layout-analysis layer, and its accuracy determines the quality of TTS highlighting, click-to-read, and RAG. Build and validate this layer against a representative set of real papers (multi-column IEEE/ACM/arXiv, sidebars, floating figures, footnotes, tables spanning columns) before building on top of it.

1. **Tagged-PDF fast path:** When `getStructTree()` is available, use it together with `getTextContent({ includeMarkedContent: true })` to place text in the document's own reading order, falling back to geometric analysis for pages it does not cover.
2. **Multi-column detection:** Geometric XY-cut / horizontal gap clustering per page so 2-column and 3-column IEEE/ACM/arXiv papers order Column 1 top-to-bottom before Column 2.
3. **Repeating chrome detection:** Cross-page comparison identifies repeating top/bottom header/footer bands and standalone page numbers.
4. **Hyphenation & Ligature repair:** Join trailing line-break hyphens (`repre-\nsentation` → `representation`) while mapping character ranges back to both line rects so PDF highlighting never drifts.
5. **Figure/Table isolation:** Group captions (`Figure 2:`, `Table 1:`) and tabular grids separately so TTS doesn't read raw table cells mid-paragraph unless enabled.

### 4.3 OCR Pipeline (Tier 1 Fast Local Bounding-Box OCR)

- **Detection:** On page parse, if selectable text density is below threshold or contains garbled font encodings (ToUnicode CMap failure), flag the page for OCR.
- **Provider Contract:** Each backend implements a single `OcrProvider` interface — `recognize(image: Uint8Array, options?: OcrOptions): Promise<OcrResult>` — so implementations can be swapped without touching the rest of ingestion.
- **Provider Options (Tier 1 Local):**
  1. **Local macOS Apple Vision (Default on Mac):** Fast, offline Swift/native helper using `VNRecognizeTextRequest` (accurate recognition level, returns normalized line bounding boxes plus sub-range boxes via `boundingBox(for:)`). Apple does not document which processor it uses; the helper reports `supportedComputeStageDevices()` at runtime rather than assuming Neural Engine acceleration.
  2. **Cross-Platform Local ONNX OCR (`ppu-paddle-ocr`):** PaddleOCR DBNet + recognition running via `onnxruntime-node` in a worker for Windows/Linux (zero Python runtime, clean multi-column bounding boxes).
- **Shared Layout Analysis:** Neither provider returns reading order, so OCR output feeds the same §4.2 layout-analysis layer as native text.
- **Unified Output:** OCR produces the exact same `DocumentBlock` and `SentenceSpan` records with normalized `rects`, making scanned PDFs indistinguishable from native PDFs for TTS highlighting, click-to-read, and RAG. _(For dense scanned equations or plots, the AI agent's `inspect_page_visual` tool already lets vision models read the cropped page image directly.)_

---

## 5. Text-to-Speech (TTS) & Synchronized Reading Engine

### 5.1 Provider Abstraction (`SyncedTTSProvider`)

All local, OS, and cloud TTS backends implement a single, lightweight app-level **`SyncedTTSProvider`** interface with **`AbortSignal` cancellation** (avoiding audio-only voice wrappers like `MastraVoice`). It is built around **sentence-level synchronization as the universal baseline**; word-level synchronization is an opt-in capability that each backend reports, and no part of the engine depends on it.

- `listVoices(): Promise<VoiceProfile[]>`
- `synthesize(input: { text: string; voiceId: string; speed: number; signal: AbortSignal }): Promise<SynthesizedAudio>`
- `capabilities`: `{ timestampSupport: TimestampSupport; isLocal: boolean; supportsStreaming: boolean }`

```ts
type TimestampSupport =
  "word" | "aligned" | "predicted" | "live-range" | "none";
```

| Value | Meaning | Example backends |
| :-- | :-- | :-- |
| `"word"` | Provider-aligned timings for the whole utterance, available before playback | Cartesia, ElevenLabs, Edge TTS |
| `"predicted"` | Model-estimated durations that may drift from the audio | Not used by a bundled backend; kept for engines that report predicted durations |
| `"aligned"` | Word timings measured from the finished audio by a forced aligner | Local audio.cpp voices via Meta MMS-300M Forced Aligner |
| `"live-range"` | Ranges reported while speaking, not a precomputed timing map | `AVSpeechSynthesizer` |
| `"none"` | Sentence-level highlighting only | OpenAI via `generateSpeech`, `say`, third-party local OpenAI-compatible servers |

`SynthesizedAudio` returns:

- Audio buffer / stream (PCM / WAV / MP3 / Opus)
- `durationMs`
- `wordTimings?: Array<{ word: string; startChar: number; endChar: number; startMs: number; endMs: number }>`

**Word highlighting policy:** Render word highlights when `timestampSupport` is `"word"` or `"aligned"`, or `"predicted"` after that backend passes a local accuracy check. A wrong word highlight is worse than none, so everything else stays at the sentence level. `"live-range"` providers drive highlighting from their callbacks instead of `wordTimings`. Cloud timings are aligned to either the original text or the provider's normalized text (ElevenLabs returns both; Cartesia via `use_normalized_timestamps`) — always request the original text so `startChar`/`endChar` map onto the PDF sentence.

### 5.2 Supported Local & Cloud Backends

1. **Local — In-App Managed Runtime (`audio.cpp`):**
   - **Engine:** [`0xShug0/audio.cpp`](https://github.com/0xShug0/audio.cpp) (Apache-2.0), a ggml-based C++ engine that ships as a single native binary with a Metal build for Apple Silicon and an OpenAI-compatible HTTP API. The app bundles `audiocpp_server` and runs it as a managed sidecar process on localhost, so synthesis never blocks Electron's main or UI threads and no ONNX runtime is needed in-process.
   - **Model:** Kokoro 82M (`kokoro_tts` family, GGUF), which covers English, Spanish, French, Hindi, Italian, Portuguese and Chinese out of the box. Japanese needs a large extra dictionary that the standard model download does not include, so it is not offered at first. Other audio.cpp families can be added later without changing the adapter.
   - Built-in **Model Manager** UI (download, verify checksum, delete, select voice/language) storing models locally. Two models are downloaded for synced reading: the Kokoro voice model and the forced aligner. The MMS aligner has no published audio.cpp model file, so the Model Manager fetches the original checkpoint and converts it locally on first download.
   - **Offline word timings (forced alignment):** Word timings are measured from the finished audio rather than taken from the engine. After Kokoro synthesizes a sentence, the app sends the audio and the text that was spoken to audio.cpp's **Meta MMS-300M Forced Aligner** (`mms_forced_aligner`, 315M parameters, about 356 MB as an 8-bit file) through `POST /v1/audio/alignments`, which returns each word's start and end in the source audio's sample rate (`"aligned"`). It works on a 20 ms frame, and audio.cpp's conversion is documented as reproducing the reference implementation's timings exactly. Standalone alignment does not chunk audio, so each request is one sentence, which matches the playback queue.
   - **MMS constraints:** The aligner's built-in text handling covers Dutch and English only, and it treats digits and punctuation as separators, so **every number must already be spelled out** in the transcript. That is the job of the text normalizer below, and it makes it a requirement for highlighting rather than a convenience.
   - **MMS license:** The aligner checkpoint is **CC-BY-NC-4.0**, which does not permit commercial use, and audio.cpp publishes no model file for it, so the app converts it locally on first download. Choosing this aligner means the app must stay non-commercial, or the aligner must be replaced (and every cached timing regenerated) before any commercial release. Qwen3-ForcedAligner-0.6B (Apache-2.0, about 0.6 GB) is the drop-in alternative if that changes; it uses the same endpoint and request fields.
   - **Text normalizer (in-house):** The aligner needs the transcript that was actually spoken, and papers are full of text that is not spoken as written ("3.5" is said as "three point five", "10⁻³" as "ten to the minus three"). The normalizer turns a sentence into `speakableText` and keeps a map from each spoken word back to its source word, so aligner timings can be highlighted on the page. It must spell out every number, and it also covers units, common symbols and abbreviations. It ships with a user-editable dictionary for jargon, homographs and acronyms.
   - **Synthesis input:** Kokoro is sent the same `speakableText` it is later aligned against, so the two never diverge.
   - **eSpeak licensing:** Kokoro's own text-to-phoneme step in audio.cpp uses eSpeak-ng (GPL-3.0-or-later). Audio.cpp's `phonemes` request option bypasses it, but requires phonemes in Kokoro's private alphabet, which would mean writing a letter-to-sound phonemizer. The decision whether to ship a GPL eSpeak component or build that phonemizer is **open**; forced alignment gives correct word timings either way, because it measures the audio.
2. **Local — External Server & OS Voices:**
   - Generic OpenAI-compatible `/v1/audio/speech` adapter (`fetch`) to connect to any user-hosted local TTS server (`http://localhost:...`, e.g., Kokoro-FastAPI, Speaches, Chatterbox, AllTalk).
   - Native OS adapter: macOS `AVSpeechSynthesizer` reports the character range of each word as it is about to be spoken (`"live-range"`). The `say` command has no word-boundary callbacks and supports sentence-level highlighting only.
3. **Cloud & Online Providers (Timestamp-First Adapters):**
   - **Word-timestamp cloud adapters:** Direct adapters for **ElevenLabs** (`@elevenlabs/elevenlabs-js` `/with-timestamps`, character-level timings aggregated into word boundaries), **Cartesia Sonic** (`@cartesia/cartesia-js` streaming with the `add_timestamps` option, which emits `word_timestamps` events), and optionally **Edge TTS** (`@andresaya/edge-tts` for free neural voices with word boundaries as a personal/community option).
   - **Audio-only cloud fallback:** Vercel AI SDK **`generateSpeech`** (`ai`, already in stack) for OpenAI and other standard speech providers. These run at sentence-level highlighting by default; because cloud text is normalized by the provider, word timings for them would need the text that was actually spoken, which those APIs do not return.

### 5.3 Playback Queue, Caching & Synchronization

- **Lookahead Pipeline:** While Sentence `N` is playing, the engine pre-synthesizes Sentences `N+1` through `N+3` concurrently.
- **Audio Cache:** Keyed by `(documentHash, sentenceId, providerId, voiceId, speedBucket)` on disk with LRU size cap (configurable, e.g., 1 GB), making re-reading and scrubbing instantaneous and free. For `"aligned"` backends the forced-alignment result is cached with the audio, so the aligner runs once per sentence.
- **Dual-Tier Highlighting:**
  - **Sentence Highlight (Always On):** Renders a crisp translucent highlight over `SentenceSpan.rects` for the active sentence.
  - **Word Highlight (When Timestamp Quality Allows):** For `"word"` and `"aligned"` providers, and for `"predicted"` providers that passed the accuracy check, renders an accented word pill/underline over the current word inside the active sentence using `requestAnimationFrame` synced to `AudioContext.currentTime`.
- **Click-to-Read:**
  - Hovering any sentence shows a subtle inline play icon in the margin, or `Option/Alt + Click` (configurable single-click mode in "Listen Mode") starts playback immediately from that `sentenceId`.

### 5.4 Smart Auto-Scroll & Skip Rules

- **Smart Auto-Scroll + "Follow Audio" Pill:**
  - When `autoFollow === true`, smoothly scroll whenever the active sentence exits the target comfort band (25%–55% of viewport height).
  - Any user-initiated scroll (`wheel`, touch, scrollbar drag, `PageUp`/`PageDown`, TOC click) immediately sets `autoFollow = false` without interrupting audio.
  - A floating **"Follow Audio (p. 14)"** pill appears at the bottom of the PDF viewport; clicking it (or pressing `Space`/`F` shortcut) smoothly scrolls back to the active sentence and restores `autoFollow = true`.
- **Toggleable Skip Rules (per-document override + global defaults):**
  - `[x]` Skip repeating headers & footers
  - `[x]` Skip standalone page numbers
  - `[x]` Skip footnotes
  - `[ ]` Skip figure & table captions
  - `[ ]` Skip tables
  - `[ ]` Skip references / bibliography section
  - `[ ]` Skip code blocks / raw equations _(or speak summary placeholder like "Equation 4")_

---

## 6. AI Agent, RAG & PDF Tooling

### 6.1 Model & Embedding Configuration

Users can configure profiles independently for **Chat/Reasoning**, **Vision (PDF figures & Canvas)**, and **Embeddings**:

- **LLM Providers:**
  - Cloud: Anthropic, OpenAI, Google Gemini, OpenRouter, custom OpenAI-compatible.
  - Local: Ollama, LM Studio, llama.cpp server, vLLM (any local OpenAI/Anthropic-compatible endpoint, auto-discovering local models when running).
- **Embedding Providers (100% Local-Capable RAG):**
  - In-App Zero-Setup Local: Embedded ONNX / `transformers.js` model (e.g., `BAAI/bge-small-en-v1.5` or `nomic-embed-text-v1.5`) downloaded once via Model Manager.
  - Local Server: Ollama embeddings (`nomic-embed-text`, `mxbai-embed-large`, `bge-m3`).
  - Cloud: OpenAI, Google Gemini embeddings.
  - _(Note: Re-indexing triggers cleanly if the user changes embedding model for a document, stored per `(documentHash, embeddingModelId)`.)_

### 6.2 Structural + Hybrid RAG Architecture (`@mastra/rag` + `@orama/orama`)

Pure fixed-window chunking fails on books and papers. Instead, ingestion builds a **multi-granularity structural index**. Indexing is **lazy or configurable**: documents open and render without it, it runs in the background on first use of an AI feature, and users can disable it per document (recommended as the default for very long books).

1. **Document Skeleton:** Full TOC + section hierarchy (`SectionNode`) + optional generated section summaries.
2. **Semantic Chunks:** Section-aware chunks (~350–500 tokens, respecting paragraph/block boundaries, ~15% overlap) built from the app's own `DocumentBlock` / `SentenceSpan` records, embedded via `embedMany` (`@huggingface/transformers` local ONNX, Ollama, or cloud) and storing:
   - `chunkId`, `sectionId`, `sectionPath` (e.g., `"3. Method > 3.2 Scaled Dot-Product Attention"`), `pageStart`, `pageEnd`, `sentenceIds[]`, `blockTypes[]`.
   - Chunking stays in-house because `@mastra/rag` `MDocument.chunk()` does not fit this source: it splits text, not the already-structured block model, its sizes default to characters rather than tokens, and its markdown `headers` mode ignores the general size and overlap options.
3. **Hybrid Retrieval & Reranking (`@orama/orama` + `@mastra/rag` `rerank`):**
   - Pure-TypeScript **`@orama/orama`** per-book index executing native `mode: 'hybrid'` search (BM25 lexical matching for exact symbols/equations/acronyms like `RLHF`, `Eq. (4)` + vector cosine similarity).
   - Post-retrieval reranking via **`@mastra/rag` `rerank()`** (or `rerankWithScorer()`), plus optional section-scope boosting (e.g., boost chunks near current reading position when query is ambiguous). Each result carries its text in `metadata.text`, which `rerank()` requires.
   - Serialized per document alongside `index.sqlite` for millisecond warm loads, using Orama's data-persistence plugin (`persistToFile` / `restoreFromFile` from `@orama/plugin-data-persistence/server`).
4. **Hierarchical Retrieval:** Chunk retrieval is the entry point, not the whole answer. The agent can expand from a hit to its parent subsection, section, or document skeleton when a question needs an entire section rather than an isolated paragraph:

   ```text
   Document skeleton (TOC, section summaries)
     ↓
   Section (heading + summary + page range)
     ↓
   Subsection
     ↓
   Relevant chunks
     ↓
   Exact sentences / PDF regions
   ```

   The `read_section(sectionId)` tool performs the expansion by reading every chunk under a section from `index.sqlite`, so it needs no second index; `sectionId` is already stored on each chunk.

### 6.3 Automatic Reading-Context Awareness

Every agent message automatically attaches a lightweight, structured `ReadingContextSnapshot`:

- Document title, author, total pages
- Current viewport visible page range (`visiblePages: [14, 15]`)
- Current active TTS state (`isPlaying`, `activeSentenceId`, `activeSentenceText`, +/- 2 surrounding sentences)
- Current user text selection (`selectedText`, `pageNumber`, `rects`)
- Active Canvas summary (board name, selected element IDs/labels)

This enables natural interruptions like: _"Wait, pause and explain what it just said"_ or _"Why does that formula have a $\sqrt{d_k}$ here?"_

### 6.4 Agent Tool Suite

All tool calls are visible, inspectable, and cancellable in the chat UI.

| Category | Tool | Purpose & Behavior |
| :-- | :-- | :-- |
| **Context** | `get_reading_context()` | Fetch live viewport, TTS sentence, user selection, and canvas selection. |
| **Navigation & Read** | `get_document_outline()` | Return full TOC/heading tree with page numbers and token counts. |
| **Navigation & Read** | `read_pages(startPage, endPage)` | Read exact verbatim text & block types (including equations/captions) for sequential comprehension. |
| **Navigation & Read** | `read_section(sectionId)` | Hierarchical retrieval step: return every chunk of a section or subsection, for questions that need a whole section rather than one paragraph. |
| **Search (RAG)** | `search_document(query, mode, sectionId?)` | Hybrid (BM25 + Vector via `@orama/orama`, reranked by `@mastra/rag` `rerank()`), lexical-only, or semantic search returning chunks with `pageNumber`, `sentenceIds`, and scores. |
| **Visual Inspection** | `inspect_page_visual(pageNumber, regionBbox?)` | Renders the PDF page (or cropped figure/equation region) as PNG and feeds it to a vision-capable model. Essential for plots, architecture diagrams, and complex LaTeX! |
| **PDF Mutation** | `navigate_to_location(pageNumber, sentenceId?, flashHighlight?)` | Scrolls PDF viewport to target location and briefly pulses the target sentence. |
| **PDF Mutation** | `create_pdf_annotation(pageNumber, sentenceIds, color, note?)` | Adds persistent user-visible highlights or margin notes in the PDF overlay. |
| **TTS Control** | `control_tts(action, sentenceId?, text?)` | Pause/resume reading, jump TTS to a citation/section, or optionally read an explanation aloud ("Ask & Resume" mode). |
| **Canvas** | `canvas_get_scene(includeSnapshot)` | Reads structured elements + optional PNG render of the active canvas (see Section 7). Does not force-open a hidden canvas. |
| **Canvas** | `canvas_upsert_elements(elements, layoutHint?, reveal?)` | Adds or updates concept nodes, arrows, groups, or sticky notes, and auto-reveals the canvas on demand (`reveal: true` by default) with a one-click `Hide` control. |
| **Canvas** | `canvas_create_from_mermaid(mermaidCode, title?, anchorPage?, reveal?)` | Converts Mermaid flowchart/sequence/mindmap/ER syntax cleanly into native editable canvas elements, auto-reveals the canvas on demand, and attaches an inline `Open Canvas ↗` chip to the chat tool card. |

### 6.5 Clickable Citations

Agent responses emit structured citation chips—e.g., `[p. 14 · §3.2](pdf://doc/page/14?sentence=s_418)`—rendered as interactive badges. Clicking a badge jumps the PDF to page 14, highlights sentence `s_418`, and offers a one-click **"Read from here"** action.

---

## 7. Bidirectional Floating Concept Canvas

### 7.1 Book Anchoring & Organization

- Every PDF has **one or more named canvases** stored in its document workspace (default: _"Main Concept Map"_ + ability to create per-chapter or topic boards).
- Every element or group created from/for the PDF can carry optional **`pdfAnchor` metadata**:
  ```ts
  type PdfAnchor = {
    pageNumber: number;
    sentenceIds?: string[];
    sectionTitle?: string;
    excerpt?: string;
  };
  ```
- Elements with a `pdfAnchor` display a subtle clickable badge (e.g., `p. 14 ↗`). Clicking it navigates the PDF directly to that passage (and optionally pops a preview tooltip).

### 7.2 AI Drawing onto the Canvas

- **Placement Strategy:** Before inserting elements, the canvas controller computes the bounding box of existing user/AI shapes and places new diagrams in non-overlapping open space (or inside a named Frame/Container if updating an existing diagram).
- **Capabilities:**
  - **Structured Concept Diagrams:** Flowcharts, system architectures, causal loops, timelines, mind maps via `canvas_create_from_mermaid`.
  - **Annotated Cards & Sticky Notes:** Concept summaries with attached `pdfAnchor` links (`p. 14 ↗`).
  - **Incremental Editing:** Agent can add a node and connect an arrow to an existing element by ID without wiping the user's manual drawings.

### 7.3 AI Reading / Seeing What the User Drew

When the user asks a canvas-related question (or toggles _"Include Canvas Context"_ / selects shapes and clicks _"Ask AI about selection"_):

1. **Structured Scene Extraction:** Send simplified JSON of the board (or selected frame/elements): shapes, text labels, arrow `from -> to` connections, spatial grouping, and `pdfAnchor` links.
2. **Visual Snapshot (Multimodal):** Export an offscreen PNG of the relevant canvas viewport (or selection bounding box) so vision-capable LLMs can interpret **freehand sketches, circled terms, handwritten/drawn arrows, and spatial clusters** that have no structured text labels.

---

## 8. Persistence, Privacy & Data Schema

All state lives locally in the user's app data directory (no cloud dependency required unless the user selects cloud APIs):

```text
<userData>/
├── config/
│   ├── settings.json           # Provider configs, shortcuts, TTS skip defaults
│   └── secrets.enc             # API keys encrypted via Electron safeStorage
├── models/
│   ├── tts/                    # Downloaded audio.cpp models (Kokoro 82M GGUF + MMS-300M Forced Aligner)
│   ├── embeddings/             # Local ONNX embedding models
│   └── ocr/                    # Cross-platform OCR models (if needed)
├── library.sqlite              # Recent docs, per-doc settings, reading progress
└── docs/<documentHash>/
    ├── source.pdf              # Optional copy or bookmark reference + file hash
    ├── index.sqlite            # Blocks, sentences, annotations, chat history
    ├── rag-orama.json          # Serialized per-book Orama hybrid (BM25 + vector) index
    ├── canvases.json           # Book-anchored Excalidraw scenes + pdfAnchors
    └── tts-cache/              # Cached audio segments + timing JSON
```

---

## 9. Security & Reliability Guardrails

- **Electron Security:** `contextIsolation: true`, `nodeIntegration: false`, strict typed `preload.ts` IPC bridge (`zod`-validated payloads), CSP blocking arbitrary remote scripts in renderer.
- **Process Isolation:**
  - **Renderer:** React UI, PDF.js canvas, Excalidraw, WebAudio playback.
  - **Main Process:** Window management (main + detached canvas window), file/keychain access, OS adapters, SQLite & Orama queries, LLM & TTS orchestration.
  - **Utility Process / Worker:** Heavy PDF parsing, local OCR, local ONNX TTS synthesis, and local embedding generation—so UI scrolling and audio playback never stutter.
- **Graceful Degradation:**
  - If a TTS backend's `timestampSupport` is `"none"`, or `"predicted"` and it has not passed the accuracy check → cleanly fall back to sentence-level highlighting. If forced alignment fails for a sentence (for example, the spoken text does not match the audio) → keep the audio and highlight that sentence at sentence level only.
  - If an LLM lacks vision → still pass structured canvas JSON & extracted PDF text/captions, and warn clearly if `inspect_page_visual` is called.
  - If user offline → local LLM + local embeddings + local TTS + local OCR continue working seamlessly.

---

## 10. Phased Delivery Roadmap

### Phase 1 — Foundation & Core Reader + Synced TTS

Built in this order: the layout-analysis layer comes first because sentence highlighting, click-to-read, and RAG all read from the `DocumentBlock` / `SentenceSpan` records it produces.

- Wire React + Tailwind + layout shell in `apps/desktop` (following Ultracite rules).
- PDF.js viewer with high-DPI rendering and TOC sidebar.
- Layout-analysis layer: tagged-PDF fast path, reading-order extraction (multi-column + de-hyphenation + block classification), validated against a representative set of real academic papers before the next step.
- `SyncedTTSProvider` abstraction (with graded `TimestampSupport` & `AbortSignal`; sentence highlighting is the baseline) supporting:
  - Direct cloud adapters (ElevenLabs `/with-timestamps`, Cartesia Sonic `add_timestamps`, and `ai` `generateSpeech` for OpenAI/audio-only fallback),
  - Local external OpenAI-compatible `/v1/audio/speech` endpoint + macOS native `AVSpeechSynthesizer` TTS (plus optional `@andresaya/edge-tts`),
  - Lookahead sentence queue, sentence highlighting with word highlighting where quality allows, click-to-read, smart auto-scroll + _Follow Audio_ pill, and toggleable skip rules.

### Phase 2 — Local Models, OCR & Hybrid RAG Agent

- Built-in Model Manager + local TTS runtime (`audio.cpp` sidecar running Kokoro 82M, with word timings from the Meta MMS-300M forced aligner and the in-house text normalizer) + local ONNX embeddings (`@huggingface/transformers` / Ollama).
- Tier 1 OCR pipeline (Apple `Vision` on macOS + `ppu-paddle-ocr` ONNX fallback) behind a shared `OcrProvider` interface, feeding into the unified `SentenceSpan` model.
- Structural + Hybrid RAG (in-house section-aware chunking + `@mastra/rag` `rerank()` + `@orama/orama` BM25/vector hybrid search) with lazy indexing and hierarchical retrieval (`read_section`), reading-context awareness, clickable `[p. X]` citations, `inspect_page_visual`, and PDF mutation tools (navigate, highlight, TTS control).

### Phase 3 — Bidirectional Floating & Pop-Out Canvas

- Excalidraw integration with **Split**, **Floating Overlay (`Cmd+Shift+C`)**, and **Detached Window** modes.
- Book-anchored multi-board persistence + clickable `pdfAnchor` badges (`p. 14 ↗`).
- Agent canvas tools (`canvas_create_from_mermaid`, `canvas_upsert_elements`) with collision-free placement + bidirectional scene JSON & PNG snapshot inspection for user sketches.

### Phase 4 — Polish & Cross-Platform Expansion

- "Ask & Resume" voice/chat interruption flow.
- Export notes + canvas + highlights to Markdown/Obsidian/PNG/SVG.
- Windows & Linux packaging (`electron-forge` makers), cross-platform shortcut & OS TTS/OCR parity.

---

## 11. Decided Library & Dependency Stack

All libraries below are selected for **React 19 + Electron + Vite + TypeScript + Ultracite** compatibility, permissive licensing, and clean local-first execution.

| Domain | Decided Packages | Role & Rationale |
| :-- | :-- | :-- |
| **UI & Styling** | `react`, `react-dom`, `tailwindcss`, `@tailwindcss/vite`, `lucide-react` | React 19 UI with Tailwind CSS v4 Vite plugin and crisp vector icons. |
| **Primitives & Layout** | `shadcn` (`@base-ui/react`), `react-resizable-panels`, `react-rnd`, `cmdk`, `sonner`, `tinykeys` | `shadcn/ui` built on Base UI (`@base-ui/react`) for accessible dialogs/popovers/sliders/tabs, smooth PDF/Chat/Canvas split panes, draggable/resizable floating canvas overlay, fast `⌘K` command/search palette (`cmdk`), lightweight toasts (`sonner`), and ~1 KB cross-platform `$mod` keyboard shortcuts (`tinykeys`). |
| **Virtualization & Spatial Indexing** | `@tanstack/react-virtual`, `rbush` | Variable-height virtualization for 200–1,000+ page PDF viewports, TOC trees, and long chat threads (`@tanstack/react-virtual`), paired with a zero-dependency 2D R-tree (`rbush`) for instant hover/click-to-read `SentenceSpan.rects` hit-testing and non-overlapping AI diagram placement on the canvas. |
| **State Management** | `zustand` | Lightweight reactive store in Renderer with clean IPC hydration for multi-window (detached canvas) sync. |
| **AI Chat UI** | `@assistant-ui/react` _(headless primitives + Base UI `shadcn` registry)_; optional cherry-picked MIT copy-paste blocks from **Beautiful UI** (`beautifului.dev`) & **TUFFUI** (`tuffui.com`) | Headless chat primitives (`ThreadPrimitive`, `ComposerPrimitive`, `MessagePrimitive` — supporting Base UI's `render` prop) plus Base UI–flavored registry components via `https://r.assistant-ui.com/styles/{style}/{name}.json` (`base-*` style in `components.json`), wired with `useExternalStoreRuntime` (bound directly to Zustand + SQLite/Mastra over Electron IPC, no localhost server) and `makeAssistantToolUI` for inline tool cards (`Open Canvas ↗`, cropped visual inspection, search hits). Optionally cherry-pick lightweight chat/tool primitives (Beautiful UI) or Model Picker / RAG Retrieval Inspector blocks (TUFFUI) remapped to the app's Tailwind v4 tokens and `lucide-react`. |
| **Markdown & Math Rendering** | `streamdown`, `@streamdown/math`, `@streamdown/code`, `katex` | Streaming-optimized React Markdown renderer (Vercel) that heals incomplete Markdown and LaTeX `$$...` blocks mid-stream without flicker, with built-in KaTeX math, Shiki syntax highlighting, and Tailwind v4 support. |
| **PDF Rendering & Parsing** | `pdfjs-dist` | High-DPI page canvas rendering, text layer, outline/TOC extraction, and cropped PNG exports for `inspect_page_visual`. Paired with built-in `Intl.Segmenter` for locale-aware sentence/word segmentation. |
| **Queues, Caching & Diagnostics** | `p-queue`, `lru-cache`, `electron-log` | Concurrency-limited priority queues with `AbortSignal` cancellation (`p-queue`) for TTS lookahead (`N+1..N+3`) and background OCR/embedding jobs; byte-size-aware LRU (`lru-cache`) for decoded `AudioBuffer`s and the configurable `1 GB` disk TTS cache; rotating multi-process logging (`electron-log`) across Main, Renderer, and `utilityProcess` workers. |
| **OCR (Scanned PDFs)** | Native Swift `Vision` helper (`darwin`) + `ppu-paddle-ocr` (cross-platform ONNX fallback), behind a shared `OcrProvider` interface | Tier 1 local bounding-box OCR on macOS (`VNRecognizeTextRequest`, with `boundingBox(for:)` for sub-range boxes) and ONNX-based PaddleOCR (`onnxruntime-node`) for Windows/Linux—clean line/word bounding boxes without Python. Reading order comes from the shared §4.2 layout-analysis layer, not from either provider. |
| **Local Neural TTS** | `0xShug0/audio.cpp` (Apache-2.0): bundled `audiocpp_server` sidecar + Kokoro 82M GGUF (`kokoro_tts` family) + Meta MMS-300M Forced Aligner (`mms_forced_aligner` family, CC-BY-NC-4.0); in-house text normalizer | Single native ggml-based binary with a Metal build for Apple Silicon, driven over its OpenAI-compatible HTTP API, so no ONNX runtime runs in-process. Kokoro covers 7 languages out of the box. Word timings are measured from the finished audio by the forced aligner over `POST /v1/audio/alignments` (`"aligned"` quality, 20 ms frame), and mapped to the page by the text normalizer, which must spell out every number before alignment. The MMS checkpoint is non-commercial only and is converted locally. Whether to ship eSpeak-ng (GPL-3.0-or-later), which Kokoro's phonemization in audio.cpp depends on, is an open decision. |
| **Cloud, Server & OS TTS** | Direct `SyncedTTSProvider` adapters: `@elevenlabs/elevenlabs-js` (`/with-timestamps`), `@cartesia/cartesia-js` (`add_timestamps`), `ai` `generateSpeech`, native `fetch` (`/v1/audio/speech`), OS bridge (`AVSpeechSynthesizer` on macOS), optional `@andresaya/edge-tts` | Replaces `@mastra/voice-*` with graded `TimestampSupport` and `AbortSignal` support: Cartesia Sonic and ElevenLabs deliver provider-aligned timings, Edge TTS returns word boundaries, `ai` `generateSpeech` + `fetch` handle OpenAI and local OpenAI-compatible servers (audio only) with zero extra wrapper bloat, and macOS `AVSpeechSynthesizer` reports live word ranges at no cost. |
| **AI Agent, RAG & Embeddings** | `@mastra/core`, `@mastra/rag` (`rerank`, `rerankWithScorer`), `@mastra/memory` _(optional)_, `@mastra/mcp` _(optional)_, `ai`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/openai-compatible`, `@huggingface/transformers`, `zod` _(already installed)_ | Embedded Mastra `Agent` + tools + workflows running in Electron Main/Utility process over IPC, powered by `@ai-sdk/*` providers for cloud APIs and local Ollama/LM Studio/llama.cpp. `@mastra/rag` supplies reranking; section-aware chunking is built in-house from the block model (§6.2). `@huggingface/transformers` + `embedMany` handle local ONNX (`bge-small-en-v1.5` / `nomic-embed-text-v1.5`) and cloud embeddings. |
| **Database & Hybrid Search** | `better-sqlite3`, `drizzle-orm` (`drizzle-orm/better-sqlite3`, `drizzle-orm/zod`), `drizzle-kit` _(dev)_, `@orama/orama` | `better-sqlite3` + Drizzle ORM manage `library.sqlite` and per-book `index.sqlite` (`DocumentBlock`, `SentenceSpan`, annotations, chat) with WAL mode, transaction-batched inserts, versioned migrations, and native Zod v4 schemas via `drizzle-orm/zod` (avoiding standalone `drizzle-zod`). Pure-TS `@orama/orama` handles per-book **hybrid (BM25 + vector)** search. |
| **Hybrid Canvas** | `@excalidraw/excalidraw` (v18+), `@excalidraw/mermaid-to-excalidraw` | React 19–compatible, MIT-licensed infinite whiteboard with freehand sketching, clean JSON scene state, PNG export for vision LLMs, and direct Mermaid-to-Excalidraw diagram generation. |

### Electron Forge + Vite Packaging Notes

- **`better-sqlite3`, `onnxruntime-node` & Mastra:** Because [forge.config.mts](file:///Users/parsa4523/Developer/pdf-reader/apps/desktop/forge.config.mts) uses `@electron-forge/plugin-vite` with `asar: true` and `FusesPlugin`, native/binary packages (`better-sqlite3`, `onnxruntime-node` if used by `ppu-paddle-ocr`, and any Mastra native storage adapters if enabled) must be marked `external` in [vite.main.config.mts](file:///Users/parsa4523/Developer/pdf-reader/apps/desktop/vite.main.config.mts) and unpacked via `@electron-forge/plugin-auto-unpack-natives` (plus Electron ABI rebuilds).
- **Drizzle Migrations & Batching:** Bundle the `drizzle/` SQL migrations folder via `packagerConfig.extraResource` in [forge.config.mts](file:///Users/parsa4523/Developer/pdf-reader/apps/desktop/forge.config.mts) so `migrate(db, { migrationsFolder })` resolves `process.resourcesPath/drizzle` when `app.isPackaged` is true. Batch large `SentenceSpan` inserts inside `db.transaction(...)` in chunks of ~200–300 rows to stay well under SQLite's bind-parameter limit.
- **Worker / Process Isolation:** The TTS engine runs in the bundled `audio.cpp` sidecar process, outside Electron entirely. Run `@huggingface/transformers`, `ppu-paddle-ocr`, and heavy PDF ingestion inside Electron `utilityProcess` / Node workers so UI scrolling and WebAudio playback stay locked at 60–120fps.
- **No Localhost Server Required in Production:** Mastra runs embedded in Electron Main/Utility process and streams to the Renderer over typed IPC (`preload.ts` ↔ `ipcMain`). (A dev-only toggle can optionally expose Mastra Studio on `localhost` during local debugging.)
- **Explicit Non-Dependencies:** Prefer native WebAudio (`AudioContext` + `AudioBufferSourceNode` + `requestAnimationFrame`) over audio wrappers like `howler` for sub-millisecond word-timestamp sync, and use PDF.js offscreen canvas + Electron's built-in `nativeImage` instead of `sharp` to avoid extra native binaries in ASAR packaging.
