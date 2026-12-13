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
import {
  buildTtsCacheKey,
  formatSpeedBucket,
  hashCacheText,
  TtsAudioCache,
} from "../cache";
import { ModelManager } from "../model-manager";
import { AudioCppProvider } from "../providers/audio-cpp";
import { encodePcmToWav } from "../providers/audio-utils";
import { aggregateElevenLabsCharacterTimings } from "../providers/elevenlabs";
import { TtsSynthesisCoordinator } from "../synthesis-coordinator";
import { TtsService } from "../tts-service";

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
  test("formats cache keys and speed buckets deterministically with text hash", () => {
    expect(formatSpeedBucket(1.25)).toBe("1.25x");
    expect(formatSpeedBucket(1)).toBe("1.00x");

    const textA = "Attention is all you need.";
    const hashA = hashCacheText(textA);
    expect(hashA).toHaveLength(16);

    expect(
      buildTtsCacheKey({
        documentHash: "abc123",
        providerId: "audio-cpp",
        sentenceId: "s_42",
        speed: 1.254,
        text: textA,
        voiceId: "af_heart",
      })
    ).toBe(`abc123:s_42:audio-cpp:af_heart:1.25x:${hashA}`);
    expect(
      buildTtsCacheKey({
        providerId: "openai",
        sentenceId: "s_1",
        speed: 1,
        text: "Hello world.",
        voiceId: "alloy",
      })
    ).toBe(`global:s_1:openai:alloy:1.00x:${hashCacheText("Hello world.")}`);
  });

  test("invalidates cached audio when synthesized text changes for the same sentenceId", async () => {
    const userDataPath = await makeTempDir("tts-cache-text-hash-");
    const cache = new TtsAudioCache({ limitMb: 10, userDataPath });

    const keyV1 = buildTtsCacheKey({
      documentHash: "doc-text-change",
      providerId: "openai",
      sentenceId: "s_1",
      speed: 1,
      text: "Equation 4",
      voiceId: "alloy",
    });
    const keyV2 = buildTtsCacheKey({
      documentHash: "doc-text-change",
      providerId: "openai",
      sentenceId: "s_1",
      speed: 1,
      text: "E equals m c squared",
      voiceId: "alloy",
    });

    expect(keyV1).not.toBe(keyV2);

    await cache.set(keyV1, {
      audioData: new Uint8Array([9, 8, 7, 6]),
      durationMs: 400,
      mimeType: "audio/mpeg",
      timestampSupport: "none",
    });

    expect(await cache.get(keyV1)).not.toBeNull();
    expect(await cache.get(keyV2)).toBeNull();
  });

  test("TtsService passes request.text into cache key so updated text never hits stale audio", async () => {
    const userDataPath = await makeTempDir("tts-service-cache-hash-");
    let synthCalls = 0;
    const mockFetch: typeof fetch = ((input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/audio/speech")) {
        synthCalls += 1;
        return Promise.resolve(
          new Response(new Uint8Array([synthCalls, 1, 2, 3]), {
            headers: { "content-type": "audio/mpeg" },
            status: 200,
          })
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    }) as typeof fetch;

    const service = new TtsService({
      fetchImpl: mockFetch,
      getApiKey: () => "test-key",
      getSettings: () => ({
        chatModel: {
          modelId: "gpt-4o-mini",
          provider: "openai",
        },
        embeddingModel: {
          dimensions: 1536,
          modelId: "text-embedding-3-small",
          provider: "openai",
        },
        ocr: { languages: ["en-US"] },
        rag: { disableByDefaultOverPages: 250, enableRerank: false },
        tts: {
          audioCppBinaryPath: "",
          audioCppPort: 8172,
          defaultSkipRules: DEFAULT_SKIP_RULES,
          diskCacheLimitMb: 50,
          openAiCompatibleBaseUrl: "http://127.0.0.1:9999/v1",
          openAiCompatibleModel: "kokoro",
          pronunciationDictionary: [],
          providerId: "openai-compatible",
          speed: 1,
          voiceId: "alloy",
        },
        visionModel: {
          modelId: "gpt-4o-mini",
          provider: "openai",
        },
      }),
      userDataPath,
    });

    const first = await service.synthesize({
      documentHash: "doc-1",
      providerId: "openai-compatible",
      sentenceId: "s_1",
      speed: 1,
      text: "Original sentence",
      voiceId: "alloy",
    });
    const cachedFirst = await service.synthesize({
      documentHash: "doc-1",
      providerId: "openai-compatible",
      sentenceId: "s_1",
      speed: 1,
      text: "Original sentence",
      voiceId: "alloy",
    });
    const second = await service.synthesize({
      documentHash: "doc-1",
      providerId: "openai-compatible",
      sentenceId: "s_1",
      speed: 1,
      text: "Updated pronunciation",
      voiceId: "alloy",
    });

    expect(synthCalls).toBe(2);
    expect(cachedFirst.fromCache).toBe(true);
    expect(first.audioData[0]).toBe(1);
    expect(second.audioData[0]).toBe(2);
  });

  test("persists audio and word timings to disk across cache instances", async () => {
    const userDataPath = await makeTempDir("tts-cache-persist-");
    const cacheA = new TtsAudioCache({ limitMb: 10, userDataPath });

    const key = buildTtsCacheKey({
      documentHash: "doc-hash-1",
      providerId: "elevenlabs",
      sentenceId: "s_10",
      speed: 1.25,
      text: "Hello world",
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
      text: "First",
      voiceId: "alloy",
    });
    const key2 = buildTtsCacheKey({
      documentHash: "doc-evict",
      providerId: "openai",
      sentenceId: "s_2",
      speed: 1,
      text: "Second",
      voiceId: "alloy",
    });
    const key3 = buildTtsCacheKey({
      documentHash: "doc-evict",
      providerId: "openai",
      sentenceId: "s_3",
      speed: 1,
      text: "Third",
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
      "kokoro-82m-bf16",
      "piper-lessac-medium",
      "kitten-tts-mini",
      "mms-300m-aligner",
      "qwen3-forced-aligner",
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

  test("sends punctuated text to Kokoro speech synthesis and stripped text to forced alignment while mapping offsets cleanly", async () => {
    const userDataPath = await makeTempDir("audio-cpp-punct-align-");
    const modelManager = new ModelManager({ userDataPath });
    const ttsDir = path.join(userDataPath, "models", "tts");
    await import("node:fs/promises").then((fsMod) =>
      fsMod.mkdir(ttsDir, { recursive: true })
    );
    await writeFile(
      path.join(ttsDir, "mms-300m-aligner.gguf"),
      Buffer.from("GGUF\u0003\u0000\u0000\u0000", "binary")
    );

    const wavBytes = encodePcmToWav(new Uint8Array(4800), {
      bitsPerSample: 16,
      channels: 1,
      sampleRate: 24_000,
    });

    let capturedSpeechInput = "";
    let capturedAlignerText = "";

    const mockFetch: typeof fetch = ((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/health")) {
        return Promise.resolve(new Response("ok", { status: 200 }));
      }
      if (url.endsWith("/v1/audio/speech")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          input?: string;
        };
        capturedSpeechInput = parsed.input ?? "";
        return Promise.resolve(
          new Response(wavBytes as Uint8Array<ArrayBuffer>, {
            headers: { "content-type": "audio/wav" },
            status: 200,
          })
        );
      }
      if (url.endsWith("/v1/audio/alignments")) {
        const form = init?.body as FormData | undefined;
        capturedAlignerText = String(form?.get("text") ?? "");
        return Promise.resolve(
          Response.json(
            {
              words: [
                { end_ms: 200, start_ms: 0, word: "Hello" },
                { end_ms: 450, start_ms: 210, word: "world" },
                { end_ms: 700, start_ms: 460, word: "today" },
              ],
            },
            { status: 200 }
          )
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    }) as typeof fetch;

    const provider = new AudioCppProvider({
      fetchImpl: mockFetch,
      getAlignerModelId: () => "mms-300m-aligner",
      getBinaryPath: () => "",
      getPort: () => 8172,
      modelManager,
    });

    const punctuatedText = "Hello, world; today!";
    const result = await provider.synthesize({
      signal: new AbortController().signal,
      speed: 1,
      text: punctuatedText,
      voiceId: "af_heart",
    });

    expect(capturedSpeechInput).toBe(punctuatedText);
    expect(capturedAlignerText).toBe("Hello world today");
    expect(result.timestampSupport).toBe("aligned");
    expect(result.wordTimings).toHaveLength(3);
    expect(
      punctuatedText.slice(
        result.wordTimings?.[1]?.startChar ?? 0,
        result.wordTimings?.[1]?.endChar ?? 0
      )
    ).toBe("world");
    expect(
      punctuatedText.slice(
        result.wordTimings?.[2]?.startChar ?? 0,
        result.wordTimings?.[2]?.endChar ?? 0
      )
    ).toBe("today");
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

  test("cancels an active local model download via cancelDownload()", async () => {
    const userDataPath = await makeTempDir("model-cancel-");
    const deferred = Promise.withResolvers<Response>();
    const fetchStarted = Promise.withResolvers<null>();
    let receivedSignal: AbortSignal | undefined;

    const mockFetch: typeof fetch = ((_input, init) => {
      receivedSignal = init?.signal ?? undefined;
      receivedSignal?.addEventListener(
        "abort",
        () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          deferred.reject(err);
        },
        { once: true }
      );
      fetchStarted.resolve(null);
      return deferred.promise;
    }) as typeof fetch;

    const manager = new ModelManager({
      fetchImpl: mockFetch,
      userDataPath,
    });

    const statuses: string[] = [];
    const downloadPromise = manager.downloadModel(
      "piper-lessac-medium",
      (progress) => {
        statuses.push(progress.status);
      }
    );

    await fetchStarted.promise;

    expect(manager.cancelDownload("piper-lessac-medium")).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);
    await expect(downloadPromise).rejects.toThrow("Download cancelled");
    expect(statuses).toContain("cancelled");
    expect(manager.cancelDownload("piper-lessac-medium")).toBe(false);
  });
});

describe("TtsSynthesisCoordinator (IPC abort + wordMap pass-through)", () => {
  test("avoids DB document load when wordMap is provided and caches fallback loads", async () => {
    let dbLoads = 0;
    const seenWordMaps: unknown[] = [];

    const coordinator = new TtsSynthesisCoordinator({
      loadParsedDocument: (documentHash) => {
        dbLoads += 1;
        return {
          blocks: [],
          chunks: [],
          metadata: {
            createdAt: 0,
            documentHash,
            fileName: "test.pdf",
            filePath: "/tmp/test.pdf",
            lastOpenedAt: 0,
            pageCount: 1,
            title: "Test",
          },
          outline: [],
          pages: [],
          sections: [],
          sentences: [
            makeSentence({
              id: "s_1",
              wordMap: [
                {
                  sourceEndChar: 5,
                  sourceStartChar: 0,
                  spokenEndChar: 5,
                  spokenIndex: 0,
                  spokenStartChar: 0,
                  spokenWord: "Hello",
                },
              ],
            }),
          ],
        };
      },
      synthesize: (req) => {
        seenWordMaps.push(req.wordMap);
        return Promise.resolve({
          audioData: new Uint8Array([1, 2]),
          durationMs: 100,
          mimeType: "audio/wav",
          timestampSupport: "none",
        });
      },
    });

    const providedMap = [
      {
        sourceEndChar: 4,
        sourceStartChar: 0,
        spokenEndChar: 4,
        spokenIndex: 0,
        spokenStartChar: 0,
        spokenWord: "Test",
      },
    ];
    await coordinator.synthesize({
      documentHash: "doc-1",
      providerId: "audio-cpp",
      sentenceId: "s_1",
      speed: 1,
      text: "Test",
      voiceId: "af_heart",
      wordMap: providedMap,
    });
    expect(dbLoads).toBe(0);
    expect(seenWordMaps[0]).toEqual(providedMap);

    // Fallback when wordMap is omitted loads once and caches
    await coordinator.synthesize({
      documentHash: "doc-1",
      providerId: "audio-cpp",
      sentenceId: "s_1",
      speed: 1,
      text: "Hello",
      voiceId: "af_heart",
    });
    await coordinator.synthesize({
      documentHash: "doc-1",
      providerId: "audio-cpp",
      sentenceId: "s_1",
      speed: 1,
      text: "Hello",
      voiceId: "af_heart",
    });
    expect(dbLoads).toBe(1);
    expect(seenWordMaps[1]).toHaveLength(1);
    expect(seenWordMaps[2]).toHaveLength(1);
  });

  test("cancels active synthesis request via requestId and cleans up on AbortError", async () => {
    let observedSignal: AbortSignal | undefined;
    const coordinator = new TtsSynthesisCoordinator({
      loadParsedDocument: () => null,
      synthesize: (req) => {
        observedSignal = req.signal;
        const deferred = Promise.withResolvers<SynthesizedAudio>();
        req.signal.addEventListener(
          "abort",
          () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            deferred.reject(err);
          },
          { once: true }
        );
        return deferred.promise;
      },
    });

    const pending = coordinator.synthesize({
      providerId: "openai",
      requestId: "req-abort-1",
      speed: 1,
      text: "Hello",
      voiceId: "alloy",
      wordMap: [],
    });

    expect(coordinator.cancel("req-abort-1")).toBe(true);
    expect(observedSignal?.aborted).toBe(true);
    expect(coordinator.cancel("req-abort-1")).toBe(false);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
