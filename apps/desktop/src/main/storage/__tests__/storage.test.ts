import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type {
  ParsedDocument,
  SentenceSpan,
} from "../../../shared/types/document";
import { DEFAULT_APP_SETTINGS } from "../../../shared/types/settings";
import { CanvasStorage } from "../canvases";
import { DatabaseManager } from "../database";
import { ElectronKeychainService } from "../keychain";
import type { SafeStorageAdapter } from "../keychain";
import { createAppPaths } from "../paths";
import type { AppPaths } from "../paths";
import { SettingsStore } from "../settings";

const buildLargeParsedDocument = (
  documentHash: string,
  sentenceCount: number
): ParsedDocument => {
  const now = Date.now();
  const sentences: SentenceSpan[] = [];
  let idx = 0;
  while (idx < sentenceCount) {
    const pageNumber = Math.floor(idx / 50) + 1;
    const sectionId = pageNumber <= 5 ? "sec_1_1" : "sec_2";
    sentences.push({
      blockId: `blk_${Math.floor(idx / 5)}`,
      blockType: "body",
      id: `s_${idx}`,
      orderIndex: idx,
      pageNumber,
      rawText: `Sentence ${idx} discusses scaling factor 1/sqrt(d_k).`,
      rects: [{ h: 0.02, w: 0.8, x: 0.1, y: 0.2 }],
      sectionId,
      speakableText: `Sentence ${idx} discusses scaling factor one over square root of d k.`,
      wordMap: [
        {
          sourceEndChar: 8,
          sourceStartChar: 0,
          sourceWordIndex: 0,
          spokenEndChar: 8,
          spokenIndex: 0,
          spokenStartChar: 0,
          spokenWord: "Sentence",
        },
      ],
      words: [
        {
          endChar: 8,
          rect: { h: 0.02, w: 0.1, x: 0.1, y: 0.2 },
          startChar: 0,
          text: "Sentence",
        },
      ],
    });
    idx += 1;
  }

  const totalPages = Math.max(1, Math.ceil(sentenceCount / 50));
  const pages = Array.from({ length: totalPages }, (_, pageIdx) => ({
    height: 792,
    needsOcr: false,
    ocrCompleted: false,
    pageNumber: pageIdx + 1,
    rotation: 0,
    sourceType: "native_text" as const,
    width: 612,
  }));

  return {
    blocks: [
      {
        bbox: { h: 0.2, w: 0.8, x: 0.1, y: 0.1 },
        columnIndex: 0,
        fontSize: 11,
        id: "blk_0",
        isBold: false,
        pageNumber: 1,
        readingOrderIndex: 0,
        sectionId: "sec_1",
        text: "Intro block text",
        type: "body",
      },
      {
        bbox: { h: 0.2, w: 0.8, x: 0.1, y: 0.1 },
        columnIndex: 0,
        fontSize: 11,
        id: "blk_10",
        isBold: false,
        pageNumber: 2,
        readingOrderIndex: 0,
        sectionId: "sec_1_1",
        text: "Background block text",
        type: "body",
      },
    ],
    chunks: [
      {
        blockTypes: ["body"],
        chunkId: "chk_1",
        pageEnd: 1,
        pageStart: 1,
        sectionId: "sec_1",
        sectionPath: "1. Introduction",
        sentenceIds: ["s_0", "s_1"],
        text: "Introduction overview chunk",
        tokenCount: 120,
      },
      {
        blockTypes: ["body"],
        chunkId: "chk_2",
        pageEnd: 3,
        pageStart: 2,
        sectionId: "sec_1_1",
        sectionPath: "1. Introduction > 1.1 Background",
        sentenceIds: ["s_50", "s_51"],
        text: "Background details chunk",
        tokenCount: 240,
      },
      {
        blockTypes: ["body"],
        chunkId: "chk_3",
        pageEnd: 7,
        pageStart: 6,
        sectionId: "sec_2",
        sectionPath: "2. Method",
        sentenceIds: ["s_250", "s_251"],
        text: "Method details chunk",
        tokenCount: 300,
      },
    ],
    metadata: {
      author: "Vaswani et al.",
      createdAt: now,
      documentHash,
      fileName: "attention.pdf",
      filePath: "/docs/attention.pdf",
      lastOpenedAt: now,
      pageCount: totalPages,
      title: "Attention Is All You Need",
    },
    outline: [
      {
        children: [
          {
            children: [],
            id: "toc_1_1",
            level: 2,
            pageNumber: 2,
            title: "1.1 Background",
          },
        ],
        id: "toc_1",
        level: 1,
        pageNumber: 1,
        title: "1. Introduction",
      },
      {
        children: [],
        id: "toc_2",
        level: 1,
        pageNumber: 6,
        title: "2. Method",
      },
    ],
    pages,
    sections: [
      {
        id: "sec_1",
        level: 1,
        pageEnd: 5,
        pageStart: 1,
        title: "1. Introduction",
        tokenCount: 1200,
      },
      {
        id: "sec_1_1",
        level: 2,
        pageEnd: 5,
        pageStart: 2,
        parentId: "sec_1",
        title: "1.1 Background",
        tokenCount: 800,
      },
      {
        id: "sec_2",
        level: 1,
        pageEnd: totalPages,
        pageStart: 6,
        title: "2. Method",
        tokenCount: 1500,
      },
    ],
    sentences,
  };
};

describe("Local Storage Suite", () => {
  let tmpDir: string;
  let paths: AppPaths;
  let dbManager: DatabaseManager;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liltdesk-storage-test-"));
    paths = createAppPaths(tmpDir);
    dbManager = new DatabaseManager(paths);
  });

  afterEach(() => {
    dbManager.closeAll();
    fs.rmSync(tmpDir, { force: true, recursive: true });
  });

  it("constructs SPEC §8 directory paths and rejects unsafe hashes", () => {
    expect(paths.settingsFile).toBe(
      path.join(tmpDir, "config", "settings.json")
    );
    expect(paths.secretsFile).toBe(path.join(tmpDir, "config", "secrets.enc"));
    expect(paths.libraryDbFile).toBe(path.join(tmpDir, "library.sqlite"));
    expect(paths.getDocumentIndexDbFile("abc123")).toBe(
      path.join(tmpDir, "docs", "abc123", "index.sqlite")
    );
    expect(paths.getDocumentRagFile("abc123")).toBe(
      path.join(tmpDir, "docs", "abc123", "rag-orama.json")
    );
    expect(paths.getDocumentCanvasesFile("abc123")).toBe(
      path.join(tmpDir, "docs", "abc123", "canvases.json")
    );
    expect(() => paths.getDocumentDir("../escape")).toThrow();
  });

  it("enables WAL mode, runs migrations, and persists 650+ batched sentences", () => {
    const docHash = "doc_attention_650";
    const parsedDoc = buildLargeParsedDocument(docHash, 650);

    expect(dbManager.getJournalMode()).toBe("wal");

    dbManager.saveParsedDocument(parsedDoc);
    expect(dbManager.getJournalMode(docHash)).toBe("wal");

    const loaded = dbManager.loadParsedDocument(docHash);
    expect(loaded).not.toBeNull();
    expect(loaded?.metadata.title).toBe("Attention Is All You Need");
    expect(loaded?.sentences).toHaveLength(650);
    expect(loaded?.sentences[0]?.id).toBe("s_0");
    expect(loaded?.sentences[649]?.id).toBe("s_649");
    expect(loaded?.sentences[0]?.words?.[0]?.text).toBe("Sentence");
    expect(loaded?.outline).toHaveLength(2);
    expect(loaded?.chunks).toHaveLength(3);

    // Query ranges and hierarchical section chunks
    const pageRange = dbManager.getPagesRange(docHash, 1, 2);
    expect(pageRange.pages.map((p) => p.pageNumber)).toEqual([1, 2]);
    expect(pageRange.sentences).toHaveLength(100);

    const parentSectionChunks = dbManager.getSectionChunks(docHash, "sec_1");
    expect(parentSectionChunks.map((c) => c.chunkId)).toEqual([
      "chk_1",
      "chk_2",
    ]);

    const outlineData = dbManager.getOutlineAndSections(docHash);
    expect(outlineData.sections).toHaveLength(3);
    expect(outlineData.outline[0]?.children[0]?.title).toBe("1.1 Background");

    // Recent document metadata & progress
    dbManager.updateReadingProgress(docHash, 4, "s_175");
    dbManager.setRagDisabled(docHash, true);
    dbManager.setDocumentSkipRules(docHash, {
      ...DEFAULT_APP_SETTINGS.tts.defaultSkipRules,
      skipTables: true,
    });

    const recent = dbManager.getRecentDocument(docHash);
    expect(recent?.lastPage).toBe(4);
    expect(recent?.lastSentenceId).toBe("s_175");
    expect(recent?.ragDisabled).toBe(true);

    const skipRules = dbManager.getDocumentSkipRules(docHash);
    expect(skipRules.skipTables).toBe(true);
    expect(skipRules.skipHeadersFooters).toBe(true);
  });

  it("tracks speech normalization version and updates cached sentence speech data in place", () => {
    const docHash = "doc_speech_norm_upgrade";
    const parsedDoc = buildLargeParsedDocument(docHash, 5);
    dbManager.saveParsedDocument(parsedDoc);

    expect(
      dbManager.getDocMeta<number>(docHash, "speechNormalizationVersion")
    ).toBeGreaterThanOrEqual(2);

    const loaded = dbManager.loadParsedDocument(docHash);
    const firstSentence = loaded?.sentences[0];
    expect(firstSentence).toBeDefined();
    if (!firstSentence) {
      return;
    }

    dbManager.updateSentenceSpeechData(
      docHash,
      [{ ...firstSentence, speakableText: "Refreshed, punctuated text." }],
      3
    );

    const reloaded = dbManager.loadParsedDocument(docHash);
    expect(reloaded?.sentences[0]?.speakableText).toBe(
      "Refreshed, punctuated text."
    );
    expect(
      dbManager.getDocMeta<number>(docHash, "speechNormalizationVersion")
    ).toBe(3);
  });

  it("supports annotations and chat threads/messages CRUD", () => {
    const docHash = "doc_notes_chat";
    dbManager.saveParsedDocument(buildLargeParsedDocument(docHash, 10));

    const ann = dbManager.createAnnotation({
      author: "user",
      color: "amber",
      documentHash: docHash,
      note: "Important denominator explanation",
      pageNumber: 1,
      quote: "Scaled Dot-Product Attention",
      rects: [{ h: 0.03, w: 0.5, x: 0.1, y: 0.2 }],
      sentenceIds: ["s_0", "s_1"],
    });

    expect(dbManager.listAnnotations(docHash)).toHaveLength(1);
    expect(dbManager.listAnnotations(docHash)[0]?.note).toBe(
      "Important denominator explanation"
    );

    dbManager.deleteAnnotation(docHash, ann.id);
    expect(dbManager.listAnnotations(docHash)).toHaveLength(0);

    const thread = dbManager.createChatThread(docHash, "Method Questions");
    expect(dbManager.listChatThreads(docHash)).toHaveLength(1);

    const userMsg = dbManager.appendChatMessage({
      content: "Why scale by sqrt(d_k)?",
      contextSummary: {
        activeSentenceId: "s_0",
        hasSelection: false,
        includedCanvas: false,
        visiblePages: [1, 2],
      },
      documentHash: docHash,
      role: "user",
      threadId: thread.id,
    });

    const assistantMsg = dbManager.appendChatMessage({
      content: "Initial draft...",
      documentHash: docHash,
      parts: [
        {
          text: "Checking variance scaling of dot products.",
          type: "reasoning",
        },
        { toolCallId: "tc_1", type: "tool-call" },
        { text: "Initial draft...", type: "text" },
      ],
      reasoning: "Checking variance scaling of dot products.",
      role: "assistant",
      threadId: thread.id,
      toolCalls: [
        {
          args: { query: "sqrt(d_k)" },
          status: "running",
          toolCallId: "tc_1",
          toolName: "search_document",
        },
      ],
    });

    const updated = dbManager.updateChatMessage(docHash, assistantMsg.id, {
      content: "To keep dot product variance unit-scaled.",
      parts: [
        {
          text: "Dot products grow linearly with d_k, so divide by sqrt(d_k).",
          type: "reasoning",
        },
        { toolCallId: "tc_1", type: "tool-call" },
        { text: "To keep dot product variance unit-scaled.", type: "text" },
      ],
      reasoning: "Dot products grow linearly with d_k, so divide by sqrt(d_k).",
      toolCalls: [
        {
          args: { query: "sqrt(d_k)" },
          result: { hits: 2 },
          status: "complete",
          toolCallId: "tc_1",
          toolName: "search_document",
        },
      ],
    });

    expect(updated?.content).toBe("To keep dot product variance unit-scaled.");
    expect(updated?.reasoning).toContain("divide by sqrt(d_k)");
    const messages = dbManager.listChatMessages(docHash, thread.id);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.id).toBe(userMsg.id);
    expect(messages[1]?.toolCalls[0]?.status).toBe("complete");
    expect(messages[1]?.reasoning).toContain("divide by sqrt(d_k)");
    expect(messages[1]?.parts?.map((p) => p.type)).toEqual([
      "reasoning",
      "tool-call",
      "text",
    ]);

    // Enriched thread summaries, auto-titling, rename, cross-doc history & delete
    const listedThreads = dbManager.listChatThreads(docHash);
    expect(listedThreads[0]?.messageCount).toBe(2);
    expect(listedThreads[0]?.lastMessagePreview).toContain("unit-scaled");

    const recentThreads = dbManager.listRecentChatThreads(10);
    expect(recentThreads).toHaveLength(1);
    expect(recentThreads[0]?.documentTitle).toBe("Attention Is All You Need");

    const renamed = dbManager.renameChatThread(
      docHash,
      thread.id,
      "Variance Scaling Discussion"
    );
    expect(renamed?.title).toBe("Variance Scaling Discussion");

    const defaultThread = dbManager.createChatThread(
      docHash,
      "Reading Session"
    );
    const autoTitled = dbManager.autoTitleChatThreadIfDefault(
      docHash,
      defaultThread.id,
      "Explain why multi-head attention uses parallel projections"
    );
    expect(autoTitled?.title).toContain("Explain why multi-head attention");

    dbManager.deleteChatThread(docHash, defaultThread.id);
    expect(dbManager.listChatThreads(docHash)).toHaveLength(1);
  });

  it("persists settings with deep merge over defaults", () => {
    const store = new SettingsStore(paths);
    const initial = store.load();
    expect(initial.theme).toBe("dark");
    expect(initial.tts.speed).toBe(1);

    store.update({
      theme: "light",
      tts: {
        speed: 1.35,
      },
    });

    // Reload from a fresh instance to verify disk persistence
    const reloaded = new SettingsStore(paths).load();
    expect(reloaded.theme).toBe("light");
    expect(reloaded.tts.speed).toBe(1.35);
    expect(reloaded.tts.audioCppPort).toBe(
      DEFAULT_APP_SETTINGS.tts.audioCppPort
    );
    expect(reloaded.rag.enableRerank).toBe(true);
  });

  it("uses audio-cpp defaults on Windows and Linux and migrates macos-native settings", () => {
    const linuxPaths = createAppPaths(path.join(tmpDir, "linux-user-data"));
    const linuxDefaults = new SettingsStore(linuxPaths, "linux").load();
    expect(linuxDefaults.tts.providerId).toBe("audio-cpp");
    expect(linuxDefaults.tts.voiceId).toBe("af_heart");

    const winPaths = createAppPaths(path.join(tmpDir, "win-user-data"));
    const macStore = new SettingsStore(winPaths, "darwin");
    macStore.update({
      tts: {
        providerId: "macos-native",
        voiceId: "com.apple.voice.compact.en-US.Samantha",
      },
    });

    const migratedWin = new SettingsStore(winPaths, "win32").load();
    expect(migratedWin.tts.providerId).toBe("audio-cpp");
    expect(migratedWin.tts.voiceId).toBe("af_heart");
  });

  it("encrypts secrets via safeStorage adapter and falls back gracefully", () => {
    const mockAdapter: SafeStorageAdapter = {
      decryptString: (buf) => buf.toString("utf-8").replace(/^enc:/u, ""),
      encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf-8"),
      isEncryptionAvailable: () => true,
    };

    const keychain = new ElectronKeychainService(paths, mockAdapter);
    keychain.setKey("openai", "sk-test-123");
    keychain.setKey("anthropic", "sk-ant-456");

    expect(keychain.getKey("openai")).toBe("sk-test-123");
    expect(keychain.getStatuses().openai).toBe(true);
    expect(keychain.getStatuses().anthropic).toBe(true);
    expect(keychain.getStatuses().google).toBe(false);

    keychain.deleteKey("openai");
    expect(keychain.getKey("openai")).toBeNull();
    expect(keychain.getStatuses().openai).toBe(false);

    // Fallback path when safeStorage reports unavailable
    const fallbackPaths = createAppPaths(
      path.join(tmpDir, "fallback-user-data")
    );
    const unavailableAdapter: SafeStorageAdapter = {
      decryptString: () => {
        throw new Error("should not be called");
      },
      encryptString: () => {
        throw new Error("should not be called");
      },
      isEncryptionAvailable: () => false,
    };
    const fallbackKeychain = new ElectronKeychainService(
      fallbackPaths,
      unavailableAdapter
    );
    fallbackKeychain.setKey("elevenlabs", "el-secret-999");
    expect(fallbackKeychain.getKey("elevenlabs")).toBe("el-secret-999");
  });

  it("persists multi-board canvases and auto-initializes Main Concept Map", () => {
    const canvasStorage = new CanvasStorage(paths);
    const docHash = "doc_canvas_test";

    const initial = canvasStorage.load(docHash);
    expect(initial.boards).toHaveLength(1);
    expect(initial.boards[0]?.name).toBe("Main Concept Map");

    const { state: withSecondBoard, board: chapterBoard } =
      canvasStorage.createBoard(docHash, "Chapter 3 Architecture");

    expect(withSecondBoard.boards).toHaveLength(2);
    expect(withSecondBoard.activeBoardId).toBe(chapterBoard.id);

    const updatedBoard = {
      ...chapterBoard,
      elements: [
        {
          customData: {
            pdfAnchor: { pageNumber: 4, sectionTitle: "3.2" },
          },
          height: 60,
          id: "node_1",
          text: "Self-Attention",
          type: "rectangle",
          width: 180,
          x: 100,
          y: 120,
        },
      ],
    };

    canvasStorage.save({
      ...withSecondBoard,
      boards: withSecondBoard.boards.map((b) =>
        b.id === chapterBoard.id ? updatedBoard : b
      ),
    });

    const reloaded = canvasStorage.load(docHash);
    expect(reloaded.boards).toHaveLength(2);
    const savedChapterBoard = reloaded.boards.find(
      (b) => b.id === chapterBoard.id
    );
    expect(savedChapterBoard?.elements).toHaveLength(1);
    expect(
      savedChapterBoard?.elements[0]?.customData?.pdfAnchor?.pageNumber
    ).toBe(4);

    const afterDelete = canvasStorage.deleteBoard(docHash, chapterBoard.id);
    expect(afterDelete.boards).toHaveLength(1);
    expect(afterDelete.boards[0]?.name).toBe("Main Concept Map");
  });
});
