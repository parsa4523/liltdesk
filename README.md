<p align="center">
  <img src="./assets/banner.png" alt="Liltdesk — Local-first AI reading and synced audio workspace" width="100%" />
</p>

<h1 align="center">Liltdesk</h1>

<p align="center">
  An <strong>AI-native, local-first desktop study workspace</strong> for deeply reading and listening to complex PDFs—built for technical papers, research documents, and dense non-fiction.
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-0a84ff.svg" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Platform-macOS_%7C_Windows_%7C_Linux-18181b.svg" alt="Platform: macOS | Windows | Linux" />
  <img src="https://img.shields.io/badge/Built_with-Electron_%2B_React_19-27272a.svg" alt="Built with Electron + React 19" />
</p>

## Features

- **Synchronized Audio Reading (TTS + Auto-Follow):** Click any sentence to read aloud with live sentence and word highlighting, smart auto-scrolling, and skip rules. Supports local neural TTS (`audio.cpp`), macOS native speech (`AVSpeechSynthesizer`), OpenAI-compatible local servers, Edge TTS, OpenAI, ElevenLabs, and Cartesia.
- **Layout-Aware Ingestion & Local OCR:** Recovers reading order across multi-column papers, repairs line-break hyphenation, filters repeating headers/footers, and normalizes math/numbers for natural speech—with local OCR via Apple Vision (macOS) and PaddleOCR ONNX fallback.
- **Context-Aware AI Reading Companion:** Chat with local (Ollama / LM Studio / OpenAI-compatible) or cloud models (OpenAI, Anthropic, Google, OpenRouter) backed by per-document hybrid RAG (BM25 + vector via Orama), visual page inspection, and tools to navigate or annotate the PDF.
- **Bidirectional Concept Canvas:** An on-demand Excalidraw whiteboard (floating overlay, docked split pane, or detached window) where both you and the AI companion can sketch diagrams, convert Mermaid graphs, and link nodes back to exact PDF pages.
- **Local-First Persistence & Export:** Document annotations, highlights, chat history, canvases, and indexes are stored locally in SQLite and your OS keychain (`safeStorage`), with structured Markdown export.

## Tech Stack

- **Desktop Shell:** Electron, Electron Forge, Vite
- **UI:** React 19, TypeScript, Tailwind CSS v4, Base UI / shadcn, Zustand, Excalidraw, PDF.js
- **AI & Search:** Mastra (`@mastra/core`, `@mastra/rag`), Vercel AI SDK, Orama, `@huggingface/transformers`
- **Persistence:** SQLite (`better-sqlite3` + Drizzle ORM)
- **Monorepo & Tooling:** Bun workspaces, Turborepo, Ultracite (`oxlint` + `oxfmt`)

## Getting Started

### Prerequisites

- [Bun](https://bun.sh/) (`bun@1.4.4` or compatible)
- Node.js 22+ (for Electron Forge packaging)
- macOS, Windows, or Linux (on Linux, install `dpkg`, `fakeroot`, and `rpm` to build `.deb`/`.rpm` installers)

### Install & Run

```bash
bun install
bun run dev
```

### Scripts

| Command               | Description                                    |
| :-------------------- | :--------------------------------------------- |
| `bun run dev`         | Start Liltdesk in development mode             |
| `bun run build`       | Package/build the desktop application          |
| `bun run check-types` | Type-check all workspaces                      |
| `bun run check`       | Lint and format check (`ultracite check`)      |
| `bun run fix`         | Auto-fix lint and formatting (`ultracite fix`) |

### Releases

Pushing a version tag (`v*.*.*`) or manually triggering the **Release** workflow in GitHub Actions builds installers for macOS (`.dmg`, `.zip`), Windows (`.exe`, portable `.zip`), and Linux (`.deb`, `.rpm`, `.zip`), generates `SHA256SUMS.txt`, and creates a **Draft GitHub Release** for review before publishing:

```bash
git tag v0.1.0
git push origin v0.1.0
```

Builds are unsigned by default. To enable automated code signing and notarization, add the following repository secrets in GitHub:

- **macOS:** `APPLE_CERTIFICATE_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_IDENTITY`, and (for notarization) `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`
- **Windows:** `WINDOWS_CERTIFICATE_BASE64`, `WINDOWS_CERTIFICATE_PASSWORD`

## Project Structure

```text
liltdesk/
├── apps/
│   └── desktop/        # Electron main, preload, renderer, TTS/OCR/AI engines
└── packages/
    └── config/         # Shared TypeScript configuration
```

## License

Liltdesk is licensed under the [Apache License 2.0](./LICENSE).

### Third-Party Models & Runtimes

Liltdesk does not bundle model weights in this repository. Optional local TTS, alignment, embedding, and OCR models downloaded at runtime remain subject to their respective upstream licenses (for example, Apache-2.0 for Kokoro / Qwen3 Forced Aligner, and CC-BY-NC-4.0 for Meta's optional MMS-300M Forced Aligner). Please review the license of any model you choose to download.
