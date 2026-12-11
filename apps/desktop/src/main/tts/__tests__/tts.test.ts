import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  getEffectiveSpeechText,
  shouldHighlightWords,
  shouldSkipSentence,
} from "../../../renderer/lib/tts-engine";
import type { BlockType, SentenceSpan } from "../../../shared/types/document";
import { DEFAULT_SKIP_RULES } from "../../../shared/types/settings";
import type { SkipRules, SynthesizedAudio } from "../../../shared/types/tts";
import { buildTtsCacheKey, formatSpeedBucket, TtsAudioCache } from "../cache";
import { ModelManager } from "../model-manager";
import { AudioCppProvider } from "../providers/audio-cpp";
import { encodePcmToWav } from "../providers/audio-utils";
import { aggregateElevenLabsCharacterTimings } from "../providers/elevenlabs";

const tempDirs: string[] = [];

const makeTempDir = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const makeSentence = (
  overrides: Partial<SentenceSpan> & { blockType?: BlockType } = {}
): SentenceSpan => ({
  blockId: overrides.blockId ?? "b_1",
  blockType: overrides.blockType ?? "body",
  id: overrides.id ?? "s_1",
  orderIndex: overrides.orderIndex ?? 0,
  pageNumber: overrides.pageNumber ?? 1,
  rawText: overrides.rawText ?? "Attention is all you need.",
  rects: overrides.rects ?? [{ h: 0.03, w: 0.5, x: 0.1, y: 0.1 }],
  speakableText: overrides.speakableText ?? "Attention is all you need.",
  wordMap: overrides.wordMap ?? [],
});

afterEach(async () => {
  const dirs = tempDirs.splice(0);
  await Promise.all(
    dirs.map((dir) => rm(dir, { force: true, recursive: true }))
  );
});

describe("shouldSkipSentence", () => {
  test("skips headers, page numbers, and footnotes with default rules", () => {
    expect(
      shouldSkipSentence(
        makeSentence({ blockType: "header_footer" }),
        DEFAULT_SKIP_RULES
      )
    ).toBe(true);
    expect(
      shouldSkipSentence(
        makeSentence({ blockType: "page_number" }),
        DEFAULT_SKIP_RULES
      )
    ).toBe(true);
    expect(
      shouldSkipSentence(
        makeSentence({ blockType: "footnote" }),
        DEFAULT_SKIP_RULES
      )
    ).toBe(true);
    expect(
      shouldSkipSentence(
        makeSentence({ blockType: "body" }),
        DEFAULT_SKIP_RULES
      )
    ).toBe(false);
    expect(
      shouldSkipSentence(
        makeSentence({ blockType: "caption" }),
        DEFAULT_SKIP_RULES
      )
    ).toBe(false);
  });

  test("respects optional skip rules for captions, tables, and references", () => {
    const strictRules: SkipRules = {
      ...DEFAULT_SKIP_RULES,
      skipCaptions: true,
      skipReferences: true,
      skipTables: true,
    };

    expect(
      shouldSkipSentence(makeSentence({ blockType: "caption" }), strictRules)
    ).toBe(true);
    expect(
      shouldSkipSentence(makeSentence({ blockType: "table" }), strictRules)
    ).toBe(true);
    expect(
      shouldSkipSentence(makeSentence({ blockType: "references" }), strictRules)
    ).toBe(true);
  });

  test("handles code/math skip combined with speakMathPlaceholder", () => {
    const skipCompletely: SkipRules = {
      ...DEFAULT_SKIP_RULES,
      skipCodeAndMath: true,
      speakMathPlaceholder: false,
    };
    const speakPlaceholder: SkipRules = {
      ...DEFAULT_SKIP_RULES,
      skipCodeAndMath: true,
      speakMathPlaceholder: true,
    };

    const mathSentence = makeSentence({
      blockType: "math",
      rawText: "E = mc^2 (4)",
      speakableText: "E equals m c squared",
    });

    expect(shouldSkipSentence(mathSentence, skipCompletely)).toBe(true);
    expect(shouldSkipSentence(mathSentence, speakPlaceholder)).toBe(false);
  });

  test("skips sentences with empty text", () => {
    expect(
      shouldSkipSentence(
        makeSentence({ rawText: "   ", speakableText: "" }),
        DEFAULT_SKIP_RULES
      )
    ).toBe(true);
  });
});

describe("getEffectiveSpeechText", () => {
  test("returns numbered equation placeholder for math blocks when enabled", () => {
    const sentence = makeSentence({
      blockType: "math",
      rawText: "Attention(Q, K, V) = softmax(QK^T / sqrt(d_k))V (4)",
      speakableText: "Attention of Q K V",
    });

    expect(getEffectiveSpeechText(sentence, DEFAULT_SKIP_RULES)).toBe(
      "Equation 4"
    );
  });

  test("returns generic Equation placeholder when unnumbered and Code block for code", () => {
    const unnumberedMath = makeSentence({
      blockType: "math",
      rawText: "x^2 + y^2 = z^2",
    });
    const codeBlock = makeSentence({
      blockType: "code",
      rawText: "const x = 42;",
      speakableText: "const x equals forty two",
    });

    expect(getEffectiveSpeechText(unnumberedMath, DEFAULT_SKIP_RULES)).toBe(
      "Equation"
    );
    expect(getEffectiveSpeechText(codeBlock, DEFAULT_SKIP_RULES)).toBe(
      "Code block"
    );

    const literalRules: SkipRules = {
      ...DEFAULT_SKIP_RULES,
      speakMathPlaceholder: false,
    };
    expect(getEffectiveSpeechText(codeBlock, literalRules)).toBe(
      "const x equals forty two"
    );
  });
});

describe("shouldHighlightWords policy (SPEC §5.1)", () => {
  test("enforces exact policy for all 5 TimestampSupport values", () => {
    expect(shouldHighlightWords("word")).toBe(true);
    expect(shouldHighlightWords("aligned")).toBe(true);
    expect(shouldHighlightWords("predicted")).toBe(false);
    expect(shouldHighlightWords("predicted", false)).toBe(false);
    expect(shouldHighlightWords("predicted", true)).toBe(true);
    expect(shouldHighlightWords("live-range")).toBe(false);
    expect(shouldHighlightWords("none")).toBe(false);
  });
});

describe("TtsAudioCache", () => {
  test("formats cache keys and speed buckets deterministically", () => {
    expect(formatSpeedBucket(1.25)).toBe("1.25x");
    expect(formatSpeedBucket(1)).toBe("1.00x");
    expect(
      buildTtsCacheKey({
        documentHash: "abc123",
        providerId: "audio-cpp",
        sentenceId: "s_42",
        speed: 1.254,
        voiceId: "af_heart",
      })
    ).toBe("abc123:s_42:audio-cpp:af_heart:1.25x");
    expect(
      buildTtsCacheKey({
        providerId: "openai",
        sentenceId: "s_1",
        speed: 1,
        voiceId: "alloy",
      })
    ).toBe("global:s_1:openai:alloy:1.00x");
  });

  test("persists audio and word timings to disk across cache instances", async () => {
    const userDataPath = await makeTempDir("tts-cache-persist-");
    const cacheA = new TtsAudioCache({ limitMb: 10, userDataPath });

    const key = buildTtsCacheKey({
      documentHash: "doc-hash-1",
      providerId: "elevenlabs",
      sentenceId: "s_10",
      speed: 1.25,
      voiceId: "rachel",
    });

    const sampleAudio: SynthesizedAudio = {
      audioData: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      durationMs: 1200,
      mimeType: "audio/mpeg",
      sampleRate: 44_100,
      timestampSupport: "word",
      wordTimings: [
        { endChar: 5, endMs: 450, startChar: 0, startMs: 0, word: "Hello" },
        { endChar: 11, endMs: 1150, startChar: 6, startMs: 500, word: "world" },
      ],
    };

    expect(await cacheA.get(key)).toBeNull();
    await cacheA.set(key, sampleAudio);

    const hitA = await cacheA.get(key);
    expect(hitA).not.toBeNull();
    expect(hitA?.fromCache).toBe(true);
    expect([...(hitA?.audioData ?? [])]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(hitA?.wordTimings).toEqual(sampleAudio.wordTimings);

    const cacheB = new TtsAudioCache({ limitMb: 10, userDataPath });
    const hitB = await cacheB.get(key);
    expect(hitB).not.toBeNull();
    expect(hitB?.fromCache).toBe(true);
    expect(hitB?.durationMs).toBe(1200);
    expect(hitB?.timestampSupport).toBe("word");
    expect(hitB?.wordTimings).toEqual(sampleAudio.wordTimings);
    expect([...(hitB?.audioData ?? [])]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    await cacheB.clear("doc-hash-1");
    expect(await cacheB.get(key)).toBeNull();
  });

  test("evicts least-recently-used entries from memory and disk when byte cap is exceeded", async () => {
    const userDataPath = await makeTempDir("tts-cache-evict-");
    const cache = new TtsAudioCache({
      limitMb: 10 / 1024,
      memoryLimitMb: 10 / 1024,
      userDataPath,
    });

    const payload = new Uint8Array(4500).fill(42);
    const makeAudio = (): SynthesizedAudio => ({
      audioData: payload,
      durationMs: 500,
      mimeType: "audio/wav",
      timestampSupport: "none",
    });

    const key1 = buildTtsCacheKey({
      documentHash: "doc-evict",
      providerId: "openai",
      sentenceId: "s_1",
      speed: 1,
      voiceId: "alloy",
    });
    const key2 = buildTtsCacheKey({
      documentHash: "doc-evict",
      providerId: "openai",
      sentenceId: "s_2",
      speed: 1,
      voiceId: "alloy",
    });
    const key3 = buildTtsCacheKey({
      documentHash: "doc-evict",
      providerId: "openai",
      sentenceId: "s_3",
      speed: 1,
      voiceId: "alloy",
    });

    await cache.set(key1, makeAudio());
    await cache.set(key2, makeAudio());
    expect(await cache.get(key1)).not.toBeNull();

    await cache.set(key3, makeAudio());
    await cache.flushPendingDeletes();

    const stats = cache.getStats();
    expect(stats.entryCount).toBeLessThanOrEqual(2);
    expect(await cache.get(key2)).toBeNull();
    expect(await cache.get(key1)).not.toBeNull();
    expect(await cache.get(key3)).not.toBeNull();
  });
});

describe("ElevenLabs character-to-word timing aggregation", () => {
  test("aggregates character timestamps into word boundaries with exact offsets", () => {
    const text = "Hello,  world! 3.14";
    const chars = [...text];
    const starts = chars.map((_, i) => i * 0.05);
    const ends = chars.map((_, i) => (i + 1) * 0.05);

    const timings = aggregateElevenLabsCharacterTimings({
      characterEndTimesSeconds: ends,
      characterStartTimesSeconds: starts,
      characters: chars,
    });

    expect(timings).toEqual([
      { endChar: 6, endMs: 300, startChar: 0, startMs: 0, word: "Hello," },
      { endChar: 14, endMs: 700, startChar: 8, startMs: 400, word: "world!" },
      { endChar: 19, endMs: 950, startChar: 15, startMs: 750, word: "3.14" },
    ]);
  });

  test("returns empty array when alignment is missing or empty", () => {
    expect(aggregateElevenLabsCharacterTimings(null)).toEqual([]);
    expect(
      aggregateElevenLabsCharacterTimings({
        characterEndTimesSeconds: [],
        characterStartTimesSeconds: [],
        characters: [],
      })
    ).toEqual([]);
  });
});

describe("AudioCppProvider graceful degradation & ModelManager", () => {
  test("keeps synthesized WAV audio and degrades to sentence-level if alignment fails", async () => {
    const userDataPath = await makeTempDir("audiocpp-degrade-");
    const modelManager = new ModelManager({ userDataPath });

    const models = await modelManager.listModels();
    expect(models.map((m) => m.id)).toEqual([
      "kokoro-82m",
      "mms-300m-aligner",
      "bge-small-en-v1.5",
      "nomic-embed-text-v1.5",
      "docling-layout-heron",
    ]);

    const wavBytes = encodePcmToWav(new Uint8Array(4800), {
      bitsPerSample: 16,
      channels: 1,
      sampleRate: 24_000,
    });

    const mockFetch: typeof fetch = ((input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/health")) {
        return Promise.resolve(new Response("ok", { status: 200 }));
      }
      if (url.endsWith("/v1/audio/speech")) {
        return Promise.resolve(
          new Response(wavBytes as Uint8Array<ArrayBuffer>, {
            headers: { "content-type": "audio/wav" },
            status: 200,
          })
        );
      }
      if (url.endsWith("/v1/audio/alignments")) {
        return Promise.resolve(
          new Response("alignment mismatch", { status: 500 })
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    }) as typeof fetch;

    const provider = new AudioCppProvider({
      fetchImpl: mockFetch,
      getBinaryPath: () => "",
      getPort: () => 8172,
      modelManager,
    });

    const result = await provider.synthesize({
      signal: new AbortController().signal,
      speed: 1,
      text: "Testing graceful fallback.",
      voiceId: "af_heart",
    });

    expect(result.audioData.byteLength).toBe(wavBytes.byteLength);
    expect(result.mimeType).toBe("audio/wav");
    expect(result.durationMs).toBe(100);
    expect(result.timestampSupport).toBe("none");
    expect(result.wordTimings).toBeUndefined();
  });

  test("verifies SHA-256 file checksums accurately", async () => {
    const userDataPath = await makeTempDir("model-checksum-");
    const manager = new ModelManager({ userDataPath });
    const filePath = path.join(userDataPath, "sample.bin");
    const content = "kokoro-82m-test-payload";
    await writeFile(filePath, content, "utf-8");

    const expectedHash = createHash("sha256").update(content).digest("hex");
    expect(await manager.verifyChecksum(filePath, expectedHash)).toBe(true);
    expect(await manager.verifyChecksum(filePath, "0".repeat(64))).toBe(false);

    const info = await stat(filePath);
    expect(info.size).toBeGreaterThan(0);
  });

  test("rejects non-GGUF legacy files at kokoro-82m.gguf and accepts valid GGUF magic header", async () => {
    const userDataPath = await makeTempDir("model-gguf-check-");
    const manager = new ModelManager({ userDataPath });
    const ttsDir = path.join(userDataPath, "models", "tts");
    const kokoroPath = path.join(ttsDir, "kokoro-82m.gguf");
    await import("node:fs/promises").then((fsMod) =>
      fsMod.mkdir(ttsDir, { recursive: true })
    );

    // Simulate legacy PyTorch ZIP/pickle .pth saved as .gguf
    await writeFile(kokoroPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
    const invalidModels = await manager.listModels();
    const invalidKokoro = invalidModels.find((m) => m.id === "kokoro-82m");
    expect(invalidKokoro?.installed).toBe(false);
    expect(invalidKokoro?.invalidReason).toContain("GGUF");
    expect(await manager.getModelPath("kokoro-82m")).toBeNull();

    // Write a valid GGUF magic header
    await writeFile(
      kokoroPath,
      Buffer.from("GGUF\u0003\u0000\u0000\u0000", "binary")
    );
    const validModels = await manager.listModels();
    const validKokoro = validModels.find((m) => m.id === "kokoro-82m");
    expect(validKokoro?.installed).toBe(true);
    expect(validKokoro?.invalidReason).toBeUndefined();
    expect(await manager.getModelPath("kokoro-82m")).toBe(kokoroPath);
  });

  test("reports model storage stats and migrates models to a custom directory", async () => {
    const userDataPath = await makeTempDir("model-storage-src-");
    const customModelsDir = await makeTempDir("model-storage-dst-");
    let activeRoot = path.join(userDataPath, "models");
    const manager = new ModelManager({
      getModelsRoot: () => activeRoot,
      userDataPath,
    });

    const ttsDir = path.join(activeRoot, "tts");
    await import("node:fs/promises").then((fsMod) =>
      fsMod.mkdir(ttsDir, { recursive: true })
    );
    await writeFile(
      path.join(ttsDir, "kokoro-82m.gguf"),
      Buffer.from("GGUF\u0003\u0000\u0000\u0000test-data", "binary")
    );

    const before = await manager.getStorageInfo(
      path.join(userDataPath, "models")
    );
    expect(before.isCustom).toBe(false);
    expect(before.totalSizeBytes).toBeGreaterThan(0);

    await manager.migrateModelsDirectory(activeRoot, customModelsDir);
    activeRoot = customModelsDir;

    const after = await manager.getStorageInfo(
      path.join(userDataPath, "models")
    );
    expect(after.isCustom).toBe(true);
    expect(after.modelsDir).toBe(path.resolve(customModelsDir));
    expect(await manager.getModelPath("kokoro-82m")).toBe(
      path.join(customModelsDir, "tts", "kokoro-82m.gguf")
    );
  });
});
