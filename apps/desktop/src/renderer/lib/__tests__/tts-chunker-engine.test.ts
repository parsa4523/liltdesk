import { afterEach, describe, expect, test } from "bun:test";

import type {
  BlockType,
  SentenceSpan,
  SpokenWordMapping,
} from "../../../shared/types/document";
import { DEFAULT_SKIP_RULES } from "../../../shared/types/settings";
import type {
  SkipRules,
  SynthesizedAudio,
  TtsPlaybackState,
  WordTiming,
} from "../../../shared/types/tts";
import {
  buildTtsChunks,
  getProviderChunkOptions,
  MAX_TTS_CHUNK_CHARS,
  resolveChunkWordRange,
} from "../tts-chunker";
import { PROVIDER_QUEUE_CONFIG, SyncedTtsEngine } from "../tts-engine";
import type { TtsEngineTransport } from "../tts-engine";

const buildWordMapForText = (text: string): SpokenWordMapping[] => {
  const mappings: SpokenWordMapping[] = [];
  const wordRe = /\S+/gu;
  let spokenIndex = 0;
  for (
    let match = wordRe.exec(text);
    match !== null;
    match = wordRe.exec(text)
  ) {
    mappings.push({
      sourceEndChar: match.index + match[0].length,
      sourceStartChar: match.index,
      spokenEndChar: match.index + match[0].length,
      spokenIndex,
      spokenStartChar: match.index,
      spokenWord: match[0],
    });
    spokenIndex += 1;
  }
  return mappings;
};

const makeSentence = (
  overrides: Partial<SentenceSpan> & { blockType?: BlockType } = {}
): SentenceSpan => {
  const rawText = overrides.rawText ?? "Attention is all you need.";
  const speakableText = overrides.speakableText ?? rawText;
  return {
    blockId: overrides.blockId ?? "b_1",
    blockType: overrides.blockType ?? "body",
    id: overrides.id ?? "s_1",
    orderIndex: overrides.orderIndex ?? 0,
    pageNumber: overrides.pageNumber ?? 1,
    rawText,
    rects: overrides.rects ?? [{ h: 0.03, w: 0.5, x: 0.1, y: 0.1 }],
    speakableText,
    wordMap: overrides.wordMap ?? buildWordMapForText(speakableText),
  };
};

interface MockAudioContextHandle {
  advanceTime: (seconds: number) => void;
  finishActiveSource: () => void;
  restore: () => void;
}

const installMockAudioContext = (): MockAudioContextHandle => {
  const originalAudioContext = globalThis.AudioContext;
  let currentTime = 0;
  let activeEndedListener: (() => void) | null = null;

  class MockAudioContext {
    state = "running";
    destination = {};
    private readonly defaultDuration = 2;
    private readonly baseTime = 0;

    get currentTime(): number {
      return this.baseTime + currentTime;
    }

    resume(): Promise<void> {
      this.state = "running";
      return Promise.resolve();
    }

    decodeAudioData(): Promise<AudioBuffer> {
      return Promise.resolve({ duration: this.defaultDuration } as AudioBuffer);
    }

    createBufferSource() {
      this.state = "running";
      return {
        addEventListener: (
          event: string,
          handler: () => void,
          _options?: { once?: boolean }
        ): void => {
          if (event === "ended") {
            activeEndedListener = handler;
          }
        },
        buffer: null as AudioBuffer | null,
        connect: (): void => {
          // No-op
        },
        disconnect: (): void => {
          // No-op
        },
        removeEventListener: (event: string, handler: () => void): void => {
          if (event === "ended" && activeEndedListener === handler) {
            activeEndedListener = null;
          }
        },
        start: (_when?: number, _offset?: number): void => {
          // No-op
        },
        stop: (): void => {
          // No-op
        },
      };
    }

    close(): Promise<void> {
      this.state = "closed";
      return Promise.resolve();
    }
  }

  globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;

  return {
    advanceTime: (seconds: number) => {
      currentTime += seconds;
    },
    finishActiveSource: () => {
      const listener = activeEndedListener;
      activeEndedListener = null;
      listener?.();
    },
    restore: () => {
      globalThis.AudioContext = originalAudioContext;
    },
  };
};

const cleanupFns: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) {
    fn();
  }
});

describe("TtsChunker", () => {
  test("splits long prose at clause boundaries and preserves accurate wordMap offsets", () => {
    const partA =
      "First, we evaluate the transformer encoder across multiple multilingual benchmarks with varying sequence lengths and attention heads;";
    const partB =
      "second, we measure latency across quantized local runtimes to confirm deterministic memory budgets under sustained lookahead pressure.";
    const fullText = `${partA} ${partB}`;
    expect(fullText.length).toBeGreaterThan(220);

    const sentence = makeSentence({
      id: "s_long",
      rawText: fullText,
      speakableText: fullText,
      wordMap: buildWordMapForText(fullText),
    });

    const chunks = buildTtsChunks([sentence], DEFAULT_SKIP_RULES, {
      maxChunkChars: 160,
    });

    expect(chunks.length).toBe(2);
    expect(chunks[0]?.speakableText).toBe(partA);
    expect(chunks[1]?.speakableText).toBe(partB);
    expect(chunks[0]?.speakableText.length).toBeLessThanOrEqual(160);
    expect(chunks[1]?.speakableText.length).toBeLessThanOrEqual(160);

    // Verify chunk wordMaps align strictly within each sub-chunk and resolve back to sentence.rawText
    for (const chunk of chunks) {
      for (const mapping of chunk.wordMap) {
        expect(
          chunk.speakableText.slice(
            mapping.spokenStartChar,
            mapping.spokenEndChar
          )
        ).toBe(mapping.spokenWord);
        expect(
          chunk.rawText.slice(mapping.sourceStartChar, mapping.sourceEndChar)
        ).toBe(mapping.spokenWord);

        const resolved = resolveChunkWordRange(
          chunk,
          {
            endChar: mapping.sourceEndChar,
            startChar: mapping.sourceStartChar,
          },
          "raw"
        );
        expect(resolved?.sentenceId).toBe("s_long");
        expect(resolved?.wordRange).not.toBeNull();
        if (resolved?.wordRange) {
          expect(
            sentence.rawText.slice(
              resolved.wordRange.startChar,
              resolved.wordRange.endChar
            )
          ).toBe(mapping.spokenWord);
        }
      }
    }
  });

  test("splits long code and math blocks on newlines when speakMathPlaceholder is false", () => {
    const codeText = [
      "function computeAttentionScores(query, key, value) {",
      "  const scale = Math.sqrt(query.length);",
      "  const logits = query.map((q, idx) => q * (key[idx] ?? 0) / scale);",
      "  return logits.reduce((acc, item, i) => acc + item * (value[i] ?? 0), 0);",
      "}",
    ].join("\n");

    const codeSentence = makeSentence({
      blockType: "code",
      id: "s_code",
      rawText: codeText,
      speakableText: codeText,
    });

    const rules: SkipRules = {
      ...DEFAULT_SKIP_RULES,
      skipCodeAndMath: false,
      speakMathPlaceholder: false,
    };

    const chunks = buildTtsChunks([codeSentence], rules, {
      maxChunkChars: 140,
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.speakableText.length).toBeLessThanOrEqual(140);
      expect(chunk.isPlaceholder).toBe(false);
    }
  });

  test("merges short adjacent sentences on the same page while respecting boundaries and placeholders", () => {
    const sentences = [
      makeSentence({
        blockType: "heading",
        id: "s_heading",
        pageNumber: 1,
        rawText: "Introduction",
      }),
      makeSentence({
        blockType: "body",
        id: "s_short_1",
        pageNumber: 1,
        rawText: "Hello world.",
      }),
      makeSentence({
        blockType: "body",
        id: "s_short_2",
        pageNumber: 1,
        rawText: "This is short.",
      }),
      makeSentence({
        blockType: "math",
        id: "s_math",
        pageNumber: 1,
        rawText: "E = mc^2 (4)",
        speakableText: "E equals m c squared",
      }),
      makeSentence({
        blockType: "body",
        id: "s_p2_short",
        pageNumber: 2,
        rawText: "Next page.",
      }),
      makeSentence({
        blockType: "body",
        id: "s_p2_short_2",
        pageNumber: 2,
        rawText: "Still page two.",
      }),
    ];

    const chunks = buildTtsChunks(sentences, DEFAULT_SKIP_RULES);

    expect(chunks.map((c) => c.sentenceIds)).toEqual([
      ["s_heading"],
      ["s_short_1", "s_short_2"],
      ["s_math"],
      ["s_p2_short", "s_p2_short_2"],
    ]);
    expect(chunks[2]?.speakableText).toBe("Equation 4");
    expect(chunks[2]?.wordMap).toEqual([]);
    expect(chunks[2]?.isPlaceholder).toBe(true);

    // Merged chunk resolves words in second constituent sentence back to s_short_2 local offsets
    const [, mergedChunk] = chunks;
    expect(mergedChunk).toBeDefined();
    if (mergedChunk) {
      const targetWord = "short.";
      const rawIdx = mergedChunk.rawText.indexOf(targetWord);
      const resolved = resolveChunkWordRange(
        mergedChunk,
        { endChar: rawIdx + targetWord.length, startChar: rawIdx },
        "raw"
      );
      expect(resolved?.sentenceId).toBe("s_short_2");
      expect(resolved?.wordRange).toEqual({
        endChar: "This is short.".length,
        startChar: "This is ".length,
      });
    }
  });

  test("never exceeds MAX_TTS_CHUNK_CHARS when merging", () => {
    const longBody = "A".repeat(290);
    const shortBody = "Short sentence.";
    const sentences = [
      makeSentence({ id: "s_1", rawText: longBody, speakableText: longBody }),
      makeSentence({ id: "s_2", rawText: shortBody, speakableText: shortBody }),
      makeSentence({
        id: "s_3",
        rawText: "Another short.",
        speakableText: "Another short.",
      }),
    ];

    const chunks = buildTtsChunks(sentences, DEFAULT_SKIP_RULES);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.sentenceIds).toEqual(["s_1"]);
    expect(chunks[1]?.sentenceIds).toEqual(["s_2", "s_3"]);
    expect(chunks[1]?.speakableText.length).toBeLessThanOrEqual(
      MAX_TTS_CHUNK_CHARS
    );
  });

  test("uses balanced midpoint splitting and never merges a split tail into the next sentence", () => {
    const clauseA =
      "When evaluating local neural speech synthesizers across long academic paragraphs,";
    const clauseB =
      "preserving commas and choosing balanced split points keeps related phrases intact,";
    const clauseC = "rather than slicing a tiny tail at the end.";
    const longSentence = `${clauseA} ${clauseB} ${clauseC}`;
    expect(longSentence.length).toBeGreaterThan(180);
    expect(longSentence.length).toBeLessThan(260);

    const nextShort = makeSentence({
      blockId: "b_1",
      id: "s_next",
      rawText: "Short follow-up.",
    });

    const chunks = buildTtsChunks(
      [
        makeSentence({
          blockId: "b_1",
          id: "s_long",
          rawText: longSentence,
          speakableText: longSentence,
        }),
        nextShort,
      ],
      DEFAULT_SKIP_RULES,
      { maxChunkChars: 175 }
    );

    expect(chunks).toHaveLength(3);
    // Midpoint comma split puts clauseA in part-0 and clauseB+clauseC in part-1 (balanced)
    expect(chunks[0]?.speakableText).toBe(clauseA);
    expect(chunks[1]?.speakableText).toBe(`${clauseB} ${clauseC}`);
    // Split tail is NEVER merged with s_next even when same blockId and next is short
    expect(chunks[2]?.sentenceIds).toEqual(["s_next"]);
  });

  test("splits punctuation-free long sentences before clause conjunctions and avoids stranding function words", () => {
    const text =
      "We train the local speech synthesis model on four million clean English sentences and evaluate every quantized checkpoint across long technical documents";
    const chunks = buildTtsChunks(
      [makeSentence({ id: "s_conj", rawText: text, speakableText: text })],
      DEFAULT_SKIP_RULES,
      { maxChunkChars: 110 }
    );

    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.speakableText).toBe(
      "We train the local speech synthesis model on four million clean English sentences"
    );
    expect(chunks[1]?.speakableText).toBe(
      "and evaluate every quantized checkpoint across long technical documents"
    );
  });

  test("respects paragraph blockId and blockType boundaries while stitching incomplete cross-block and cross-page continuations", () => {
    const sentences = [
      // Two distinct paragraphs ending with complete short sentences -> must NOT merge
      makeSentence({
        blockId: "b_p1_0",
        blockType: "body",
        id: "s_para1_end",
        pageNumber: 1,
        rawText: "First paragraph ends.",
      }),
      makeSentence({
        blockId: "b_p1_1",
        blockType: "body",
        id: "s_para2_start",
        pageNumber: 1,
        rawText: "Second paragraph starts.",
      }),
      // Body sentence followed by a caption -> must NOT merge
      makeSentence({
        blockId: "b_p1_1",
        blockType: "caption",
        id: "s_caption",
        pageNumber: 1,
        rawText: "Figure 1.",
      }),
      // Incomplete sentence wrapping from page 1 to page 2 -> MUST stitch
      makeSentence({
        blockId: "b_p1_2",
        blockType: "body",
        id: "s_wrap_1",
        pageNumber: 1,
        rawText:
          "The transformer encoder computes attention scores across every token in the",
      }),
      makeSentence({
        blockId: "b_p2_0",
        blockType: "body",
        id: "s_wrap_2",
        pageNumber: 2,
        rawText: "context window without recurrence.",
      }),
      // Heading-like body block without period before an uppercase sentence -> must NOT merge
      makeSentence({
        blockId: "b_p2_1",
        blockType: "body",
        id: "s_label",
        pageNumber: 2,
        rawText: "Experimental Setup",
      }),
      makeSentence({
        blockId: "b_p2_2",
        blockType: "body",
        id: "s_setup_body",
        pageNumber: 2,
        rawText: "All models were trained on eight accelerators.",
      }),
    ];

    const chunks = buildTtsChunks(
      sentences,
      DEFAULT_SKIP_RULES,
      getProviderChunkOptions("audio-cpp")
    );

    expect(chunks.map((c) => c.sentenceIds)).toEqual([
      ["s_para1_end"],
      ["s_para2_start"],
      ["s_caption"],
      ["s_wrap_1", "s_wrap_2"],
      ["s_label"],
      ["s_setup_body"],
    ]);

    // Cross-page stitched chunk resolves page 2 words back to pageNumber 2 & s_wrap_2
    const wrappedChunk = chunks.at(3);
    expect(wrappedChunk).toBeDefined();
    if (wrappedChunk) {
      const targetWord = "recurrence.";
      const rawIdx = wrappedChunk.rawText.indexOf(targetWord);
      const resolved = resolveChunkWordRange(
        wrappedChunk,
        { endChar: rawIdx + targetWord.length, startChar: rawIdx },
        "raw"
      );
      expect(resolved?.sentenceId).toBe("s_wrap_2");
      expect(resolved?.pageNumber).toBe(2);
    }
  });

  test("rebuilds chunks with provider-appropriate size limits when switching providers", () => {
    const audioMock = installMockAudioContext();
    cleanupFns.push(audioMock.restore);

    const transport: TtsEngineTransport = {
      speakLiveTts: () => Promise.resolve(),
      stopLiveTts: () => Promise.resolve(),
      synthesizeSpeech: () =>
        Promise.resolve({
          audioData: new Uint8Array([1, 2, 3, 4]),
          durationMs: 500,
          mimeType: "audio/wav",
          timestampSupport: "none",
        }),
    };

    // 450-char single sentence: splits into 2 chunks for audio-cpp (380 cap), stays 1 chunk for openai (600 cap)
    const longAcademicSentence =
      "Although recurrent neural networks and convolutional sequence models historically dominated machine translation benchmarks, self-attention architectures replaced sequential recurrence with parallel dot-product attention layers, dramatically improving training throughput across long documents, stabilizing gradient propagation over deep stacks, and enabling much stronger long-range contextual representations across diverse natural language processing tasks.";
    expect(longAcademicSentence.length).toBeGreaterThan(390);
    expect(longAcademicSentence.length).toBeLessThan(580);

    const engine = new SyncedTtsEngine({
      initialProviderId: "audio-cpp",
      transport,
    });
    cleanupFns.push(() => engine.dispose());

    engine.loadSentences(
      "doc-provider-cap",
      [
        makeSentence({
          id: "s_1",
          rawText: longAcademicSentence,
          speakableText: longAcademicSentence,
        }),
      ],
      DEFAULT_SKIP_RULES
    );

    expect(engine.getChunks().length).toBe(2);

    engine.setVoice("openai", "alloy");
    expect(engine.getChunks().length).toBe(1);
  });
});

describe("SyncedTtsEngine improvements", () => {
  test("enqueues active sentence ahead of lookahead and passes wordMap + requestId", async () => {
    const audioMock = installMockAudioContext();
    cleanupFns.push(audioMock.restore);

    const callLog: {
      requestId?: string;
      sentenceId?: string;
      wordMap?: SpokenWordMapping[];
    }[] = [];

    const transport: TtsEngineTransport = {
      speakLiveTts: () => Promise.resolve(),
      stopLiveTts: () => Promise.resolve(),
      synthesizeSpeech: (input) => {
        callLog.push({
          requestId: input.requestId,
          sentenceId: input.sentenceId,
          wordMap: input.wordMap,
        });
        return Promise.resolve({
          audioData: new Uint8Array([1, 2, 3, 4]),
          durationMs: 500,
          mimeType: "audio/wav",
          timestampSupport: "none",
        });
      },
    };

    const engine = new SyncedTtsEngine({
      initialProviderId: "audio-cpp",
      transport,
    });
    cleanupFns.push(() => engine.dispose());

    const sentences = Array.from({ length: 6 }, (_, i) =>
      makeSentence({
        id: `s_${i}`,
        orderIndex: i,
        rawText: `Sentence number ${i} has enough characters to prevent merging.`,
      })
    );

    engine.loadSentences("doc-1", sentences, DEFAULT_SKIP_RULES);
    await engine.playFromSentence("s_0");
    // Let lookahead queue finish
    await Bun.sleep(20);

    // Active sentence s_0 must be first, followed by lookahead 1..4 (audio-cpp lookahead = 4)
    expect(callLog.map((c) => c.sentenceId)).toEqual([
      "s_0",
      "s_1",
      "s_2",
      "s_3",
      "s_4",
    ]);
    expect(callLog[0]?.requestId).toBeTruthy();
    expect(callLog[0]?.wordMap?.length).toBeGreaterThan(0);

    // Jumping to s_5 enqueues s_5 ahead of any new lookahead items
    callLog.length = 0;
    await engine.playFromSentence("s_5");
    await Bun.sleep(20);
    expect(callLog[0]?.sentenceId).toBe("s_5");
  });

  test("sends cancelTtsSynthesis IPC when aborted and updates concurrency per provider", async () => {
    const audioMock = installMockAudioContext();
    cleanupFns.push(audioMock.restore);

    const cancelledRequestIds: string[] = [];
    const seenRequestIds: string[] = [];
    const pendingRequests = new Map<
      string,
      {
        reject: (err: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    >();
    let maxConcurrent = 0;
    let activeCount = 0;

    const transport: TtsEngineTransport = {
      cancelTtsSynthesis: (requestId) => {
        cancelledRequestIds.push(requestId);
        const pending = pendingRequests.get(requestId);
        if (pending) {
          pendingRequests.delete(requestId);
          clearTimeout(pending.timer);
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          pending.reject(abortErr);
        }
        return Promise.resolve();
      },
      speakLiveTts: () => Promise.resolve(),
      stopLiveTts: () => Promise.resolve(),
      synthesizeSpeech: async (input) => {
        if (input.requestId) {
          seenRequestIds.push(input.requestId);
        }
        activeCount += 1;
        maxConcurrent = Math.max(maxConcurrent, activeCount);
        try {
          const deferred = Promise.withResolvers<boolean>();
          const timer = setTimeout(() => {
            if (input.requestId) {
              pendingRequests.delete(input.requestId);
            }
            deferred.resolve(true);
          }, 25);
          if (input.requestId) {
            pendingRequests.set(input.requestId, {
              reject: deferred.reject,
              timer,
            });
          }
          await deferred.promise;
        } finally {
          activeCount -= 1;
        }
        return {
          audioData: new Uint8Array([1, 2, 3, 4]),
          durationMs: 500,
          mimeType: "audio/wav",
          timestampSupport: "none",
        };
      },
    };

    const engine = new SyncedTtsEngine({
      initialProviderId: "audio-cpp",
      transport,
    });
    cleanupFns.push(() => engine.dispose());

    const sentences = Array.from({ length: 6 }, (_, i) =>
      makeSentence({
        id: `s_${i}`,
        orderIndex: i,
        rawText: `Sentence ${i} is long enough not to merge with neighbors.`,
      })
    );
    engine.loadSentences("doc-conc", sentences, DEFAULT_SKIP_RULES);

    // Local audio-cpp runs with concurrency = 1
    const playPromise = engine.playFromSentence("s_0");
    await Bun.sleep(5);
    await engine.stop();
    await playPromise;

    expect(maxConcurrent).toBe(1);
    expect(cancelledRequestIds).toEqual([seenRequestIds[0] ?? ""]);

    // Switching to OpenAI updates concurrency to 3
    maxConcurrent = 0;
    engine.setVoice("openai", "alloy");
    await engine.playFromSentence("s_0");
    await Bun.sleep(60);

    expect(maxConcurrent).toBe(PROVIDER_QUEUE_CONFIG.openai.concurrency);
    expect(maxConcurrent).toBeGreaterThan(1);
  });

  test("invalidates in-memory prefetch cache when skip rules change effective speech text", async () => {
    const audioMock = installMockAudioContext();
    cleanupFns.push(audioMock.restore);

    const synthesizedTexts: string[] = [];
    const transport: TtsEngineTransport = {
      speakLiveTts: () => Promise.resolve(),
      stopLiveTts: () => Promise.resolve(),
      synthesizeSpeech: (input) => {
        synthesizedTexts.push(input.text);
        return Promise.resolve({
          audioData: new Uint8Array([1, 2, 3, 4]),
          durationMs: 500,
          mimeType: "audio/wav",
          timestampSupport: "none",
        });
      },
    };

    const engine = new SyncedTtsEngine({
      initialProviderId: "openai",
      transport,
    });
    cleanupFns.push(() => engine.dispose());

    const mathSentence = makeSentence({
      blockType: "math",
      id: "s_math",
      rawText: "E = mc^2 (4)",
      speakableText: "E equals m c squared",
    });

    engine.loadSentences("doc-rules", [mathSentence], {
      ...DEFAULT_SKIP_RULES,
      skipCodeAndMath: false,
      speakMathPlaceholder: true,
    });
    await engine.playFromSentence("s_math");
    await engine.stop();

    engine.updateSkipRules({
      ...DEFAULT_SKIP_RULES,
      skipCodeAndMath: false,
      speakMathPlaceholder: false,
    });
    await engine.playFromSentence("s_math");

    expect(synthesizedTexts).toEqual(["Equation 4", "E equals m c squared"]);
  });

  test("transitions activeSentenceId and activeWordRange across merged sentences in live and buffered modes", async () => {
    const audioMock = installMockAudioContext();
    cleanupFns.push(audioMock.restore);

    const emittedStates: TtsPlaybackState[] = [];
    const liveTexts: string[] = [];

    const s1 = makeSentence({ id: "s_1", rawText: "Hi there." });
    const s2 = makeSentence({ id: "s_2", rawText: "Good morning." });

    const mergedTimings: WordTiming[] = [
      { endChar: 2, endMs: 200, startChar: 0, startMs: 0, word: "Hi" },
      { endChar: 14, endMs: 500, startChar: 10, startMs: 300, word: "Good" },
      {
        endChar: 23,
        endMs: 900,
        startChar: 15,
        startMs: 550,
        word: "morning.",
      },
    ];

    const transport: TtsEngineTransport = {
      speakLiveTts: (input) => {
        liveTexts.push(input.text);
        return Promise.resolve();
      },
      stopLiveTts: () => Promise.resolve(),
      synthesizeSpeech: () =>
        Promise.resolve({
          audioData: new Uint8Array([1, 2, 3, 4]),
          durationMs: 1000,
          mimeType: "audio/wav",
          timestampSupport: "word",
          wordTimings: mergedTimings,
        } satisfies SynthesizedAudio),
    };

    const engine = new SyncedTtsEngine({
      initialProviderId: "openai",
      onStateChange: (state) => {
        emittedStates.push(state);
      },
      transport,
    });
    cleanupFns.push(() => engine.dispose());

    engine.loadSentences("doc-merged", [s1, s2], DEFAULT_SKIP_RULES);
    await engine.playFromSentence("s_1");

    // Advance playback clock into second sentence inside merged chunk
    audioMock.advanceTime(0.6);
    await Bun.sleep(35);

    const wordStates = emittedStates.filter((s) => s.activeWordRange !== null);
    expect(wordStates.some((s) => s.activeSentenceId === "s_2")).toBe(true);
    const secondSentenceHit = wordStates.find(
      (s) => s.activeSentenceId === "s_2"
    );
    expect(secondSentenceHit?.activeWordRange).toEqual({
      endChar: "Good morning.".length,
      startChar: "Good ".length,
    });
  });

  test("supports nextSentence, prevSentence, refreshDocumentSentences, and buffered speakExplanationAndResume", async () => {
    const audioMock = installMockAudioContext();
    cleanupFns.push(audioMock.restore);

    const synthesizedCalls: { sentenceId?: string; text: string }[] = [];
    const transport: TtsEngineTransport = {
      speakLiveTts: () => Promise.resolve(),
      stopLiveTts: () => Promise.resolve(),
      synthesizeSpeech: (input) => {
        synthesizedCalls.push({
          sentenceId: input.sentenceId,
          text: input.text,
        });
        return Promise.resolve({
          audioData: new Uint8Array([1, 2, 3, 4]),
          durationMs: 500,
          mimeType: "audio/wav",
          timestampSupport: "none",
        });
      },
    };

    const engine = new SyncedTtsEngine({
      initialProviderId: "openai",
      transport,
    });
    cleanupFns.push(() => engine.dispose());

    const s1 = makeSentence({
      id: "s_1",
      pageNumber: 1,
      rawText: "First sentence has enough length to remain standalone.",
    });
    const s2 = makeSentence({
      id: "s_2",
      pageNumber: 1,
      rawText: "Second sentence also has enough length to remain standalone.",
    });
    const s3 = makeSentence({
      id: "s_3",
      pageNumber: 1,
      rawText: "Third sentence also has enough length to remain standalone.",
    });

    engine.loadSentences("doc-nav", [s1, s2, s3], DEFAULT_SKIP_RULES);
    await engine.playFromSentence("s_1");
    expect(engine.getState().activeSentenceId).toBe("s_1");

    await engine.nextSentence();
    expect(engine.getState().activeSentenceId).toBe("s_2");

    await engine.prevSentence();
    expect(engine.getState().activeSentenceId).toBe("s_1");

    // Background Docling refinement re-IDs sentences while preserving playback position
    engine.refreshDocumentSentences("doc-nav", [
      makeSentence({
        id: "docling_s_1",
        pageNumber: 1,
        rawText: s1.rawText,
      }),
      makeSentence({
        id: "docling_s_2",
        pageNumber: 1,
        rawText: s2.rawText,
      }),
    ]);
    expect(engine.getState().activeSentenceId).toBe("docling_s_1");

    // Ask & Resume with buffered provider plays explanation and resumes docling_s_1
    const explainPromise = engine.speakExplanationAndResume(
      "Clarifying the first sentence.",
      true
    );
    await Bun.sleep(15);
    audioMock.finishActiveSource();
    await explainPromise;

    expect(
      synthesizedCalls.some((c) => c.text === "Clarifying the first sentence.")
    ).toBe(true);
    expect(engine.getState().speakingExplanation).toBe(false);
    expect(engine.getState().isPlaying).toBe(true);
    expect(engine.getState().activeSentenceId).toBe("docling_s_1");
  });

  test("maps macos-native LiveRangeEvent to merged constituent sentence and supports speakExplanationAndResume", async () => {
    const audioMock = installMockAudioContext();
    cleanupFns.push(audioMock.restore);

    const liveUtterances: { text: string; utteranceId: string }[] = [];
    const transport: TtsEngineTransport = {
      speakLiveTts: (input) => {
        liveUtterances.push({
          text: input.text,
          utteranceId: input.utteranceId,
        });
        return Promise.resolve();
      },
      stopLiveTts: () => Promise.resolve(),
      synthesizeSpeech: () =>
        Promise.resolve({
          audioData: new Uint8Array([1, 2, 3]),
          durationMs: 400,
          mimeType: "audio/wav",
          timestampSupport: "none",
        }),
    };

    const engine = new SyncedTtsEngine({
      initialProviderId: "macos-native",
      transport,
    });
    cleanupFns.push(() => engine.dispose());

    const s1 = makeSentence({ id: "s_1", rawText: "One." });
    const s2 = makeSentence({ id: "s_2", rawText: "Two words." });
    engine.loadSentences("doc-live", [s1, s2], DEFAULT_SKIP_RULES);

    await engine.playFromSentence("s_1");
    const [firstUtt] = liveUtterances;
    expect(firstUtt?.text).toBe("One. Two words.");

    if (firstUtt) {
      engine.handleLiveRangeEvent({
        endChar: "One. Two words.".length,
        startChar: "One. Two ".length,
        utteranceId: firstUtt.utteranceId,
        word: "words.",
      });
    }

    expect(engine.getState().activeSentenceId).toBe("s_2");
    expect(engine.getState().activeWordRange).toEqual({
      endChar: "Two words.".length,
      startChar: "Two ".length,
    });

    // speakExplanationAndResume works cleanly in both macos-native and buffered providers
    const explainPromise = engine.speakExplanationAndResume(
      "Here is the explanation.",
      false
    );
    await Bun.sleep(10);
    const [, explainUtt] = liveUtterances;
    expect(explainUtt?.text).toBe("Here is the explanation.");
    if (explainUtt) {
      engine.handleLiveRangeEvent({
        endChar: 0,
        finished: true,
        startChar: 0,
        utteranceId: explainUtt.utteranceId,
        word: "",
      });
    }
    await explainPromise;
    expect(engine.getState().speakingExplanation).toBe(false);
  });
});
