import PQueue from "p-queue";

import type {
  SentenceSpan,
  SpokenWordMapping,
} from "../../shared/types/document";
import { getDefaultTtsSelection } from "../../shared/types/settings";
import type {
  LiveRangeEvent,
  SkipRules,
  SynthesizedAudio,
  TimestampSupport,
  TtsPlaybackState,
  TtsProviderId,
  WordTiming,
} from "../../shared/types/tts";
import {
  buildTtsChunks,
  getProviderChunkOptions,
  resolveChunkWordRange,
} from "./tts-chunker";
import type { TtsChunk } from "./tts-chunker";

export { getEffectiveSpeechText, shouldSkipSentence } from "./tts-chunker";
export type { TtsChunk, TtsChunkSegment } from "./tts-chunker";

const ACTIVE_SYNTHESIS_PRIORITY = 10;
const LOOKAHEAD_SYNTHESIS_PRIORITY = 0;
const MAX_BUFFER_CACHE_ENTRIES = 16;
const MAC_UA_RE = /Mac|iPhone|iPad/u;

const detectDefaultPlatform = (): string => {
  if (typeof navigator !== "undefined") {
    return MAC_UA_RE.test(navigator.platform || navigator.userAgent)
      ? "darwin"
      : "linux";
  }
  if (typeof process !== "undefined" && typeof process.platform === "string") {
    return process.platform;
  }
  return "darwin";
};

export interface ProviderQueueConfig {
  concurrency: number;
  lookahead: number;
}

export const PROVIDER_QUEUE_CONFIG: Record<TtsProviderId, ProviderQueueConfig> =
  {
    "audio-cpp": { concurrency: 1, lookahead: 4 },
    cartesia: { concurrency: 3, lookahead: 4 },
    "edge-tts": { concurrency: 3, lookahead: 4 },
    elevenlabs: { concurrency: 3, lookahead: 4 },
    "macos-native": { concurrency: 1, lookahead: 0 },
    openai: { concurrency: 3, lookahead: 4 },
    "openai-compatible": { concurrency: 3, lookahead: 4 },
  };

/**
 * Implements SPEC §5.1 word highlighting policy:
 * Render word highlights from `wordTimings` only when `timestampSupport` is
 * `"word"`, `"aligned"`, or `"predicted"` after passing a local accuracy check.
 * `"live-range"` providers drive highlighting from live callbacks instead of `wordTimings`.
 * `"none"` stays strictly at sentence-level highlighting.
 */
export const shouldHighlightWords = (
  timestampSupport: TimestampSupport,
  predictedValidated = false
): boolean => {
  if (timestampSupport === "word" || timestampSupport === "aligned") {
    return true;
  }
  if (timestampSupport === "predicted") {
    return Boolean(predictedValidated);
  }
  return false;
};

export interface TtsEngineTransport {
  cancelTtsSynthesis?: (requestId: string) => Promise<void>;
  speakLiveTts: (input: {
    sentenceId?: string;
    speed: number;
    text: string;
    utteranceId: string;
    voiceId: string;
  }) => Promise<void>;
  stopLiveTts: () => Promise<void>;
  synthesizeSpeech: (input: {
    documentHash?: string;
    providerId: TtsProviderId;
    rawText?: string;
    requestId?: string;
    sentenceId?: string;
    speed: number;
    text: string;
    voiceId: string;
    wordMap?: SpokenWordMapping[];
  }) => Promise<SynthesizedAudio>;
}

export interface SyncedTtsEngineOptions {
  initialProviderId?: TtsProviderId;
  initialSpeed?: number;
  initialVoiceId?: string;
  onStateChange?: (state: TtsPlaybackState) => void;
  transport?: TtsEngineTransport;
}

interface DecodedChunkItem {
  buffer: AudioBuffer;
  chunk: TtsChunk;
  timestampSupport: TimestampSupport;
  wordTimings?: WordTiming[];
}

const getDefaultTransport = (): TtsEngineTransport => {
  if (typeof window !== "undefined" && window.desktop) {
    return window.desktop;
  }
  return {
    speakLiveTts: () => {
      throw new Error("Desktop IPC bridge is unavailable for live TTS.");
    },
    stopLiveTts: () => Promise.resolve(),
    synthesizeSpeech: () => {
      throw new Error("Desktop IPC bridge is unavailable for TTS synthesis.");
    },
  };
};

const hashSpeechText = (text: string): string => {
  let h1 = 2_166_136_261;
  let h2 = 2_654_435_761;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    h1 = (h1 * 31 + code) % 2_147_483_647;
    h2 = (h2 * 131 + code) % 2_147_483_629;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
};

const findActiveWordTiming = (
  timings: readonly WordTiming[],
  elapsedMs: number
): WordTiming | null => {
  let low = 0;
  let high = timings.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const item = timings[mid];
    if (!item) {
      break;
    }
    if (elapsedMs < item.startMs) {
      high = mid - 1;
    } else if (elapsedMs > item.endMs) {
      low = mid + 1;
    } else {
      return item;
    }
  }
  return null;
};

const createDefaultSkipRules = (): SkipRules => ({
  skipCaptions: false,
  skipCodeAndMath: false,
  skipFootnotes: true,
  skipHeadersFooters: true,
  skipPageNumbers: true,
  skipReferences: false,
  skipTables: false,
  speakMathPlaceholder: true,
});

const ignoreRejection = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch {
    // Intentionally ignored for best-effort cleanup or lookahead prefetch
  }
};

export class SyncedTtsEngine {
  private readonly transport: TtsEngineTransport;
  private readonly onStateChange?: (state: TtsPlaybackState) => void;
  private readonly lookaheadQueue: PQueue;

  private audioContext: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeSourceEndedHandler: (() => void) | null = null;
  private rafId: ReturnType<typeof setTimeout> | number | null = null;
  private rafUsesTimeout = false;

  private documentHash = "";
  private sentences: SentenceSpan[] = [];
  private sentenceIndexById = new Map<string, number>();
  private chunks: TtsChunk[] = [];
  private chunkIndexBySentenceId = new Map<string, number>();
  private skipRules: SkipRules = createDefaultSkipRules();

  private currentChunkIndex = -1;
  private playbackStartContextTime = 0;
  private pausedOffsetSec = 0;
  private activeDecoded: DecodedChunkItem | null = null;

  private readonly prefetchCache = new Map<string, Promise<DecodedChunkItem>>();
  private playbackAbortController: AbortController | null = null;
  private playbackGeneration = 0;
  private requestSeq = 0;

  private activeLiveUtteranceId: string | null = null;
  private activeLiveChunk: TtsChunk | null = null;
  private explanationResolve: (() => void) | null = null;

  private state: TtsPlaybackState;

  constructor(options: SyncedTtsEngineOptions = {}) {
    this.transport = options.transport ?? getDefaultTransport();
    this.onStateChange = options.onStateChange;

    const defaultTts = getDefaultTtsSelection(detectDefaultPlatform());
    const initialProviderId =
      options.initialProviderId ?? defaultTts.providerId;
    this.lookaheadQueue = new PQueue({
      concurrency: PROVIDER_QUEUE_CONFIG[initialProviderId].concurrency,
    });

    this.state = {
      activePageNumber: null,
      activeSentenceId: null,
      activeWordRange: null,
      autoFollow: true,
      error: null,
      isLoading: false,
      isPaused: false,
      isPlaying: false,
      listenMode: false,
      providerId: initialProviderId,
      speakingExplanation: false,
      speed: options.initialSpeed ?? 1,
      voiceId: options.initialVoiceId ?? defaultTts.voiceId,
    };
  }

  getState(): TtsPlaybackState {
    return { ...this.state };
  }

  getChunks(): readonly TtsChunk[] {
    return this.chunks;
  }

  private emitState(partial: Partial<TtsPlaybackState>): void {
    this.state = {
      ...this.state,
      ...partial,
    };
    this.onStateChange?.({ ...this.state });
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
    }
    return this.audioContext;
  }

  private createRequestId(): string {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    this.requestSeq += 1;
    return `tts-req-${Date.now()}-${this.requestSeq}`;
  }

  private getPrefetchKey(chunk: TtsChunk): string {
    const textHash = hashSpeechText(chunk.speakableText);
    return `${this.documentHash}:${chunk.id}:${this.state.providerId}:${this.state.voiceId}:${this.state.speed.toFixed(2)}:${textHash}`;
  }

  private rebuildChunks(): void {
    this.chunks = buildTtsChunks(
      this.sentences,
      this.skipRules,
      getProviderChunkOptions(this.state.providerId)
    );
    this.chunkIndexBySentenceId.clear();

    for (let i = 0; i < this.chunks.length; i += 1) {
      const chunk = this.chunks[i];
      if (!chunk) {
        continue;
      }
      for (const sentenceId of chunk.sentenceIds) {
        if (!this.chunkIndexBySentenceId.has(sentenceId)) {
          this.chunkIndexBySentenceId.set(sentenceId, i);
        }
      }
    }
  }

  private indexSentences(sentences: SentenceSpan[]): void {
    this.sentences = sentences;
    this.sentenceIndexById.clear();
    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i];
      if (sentence) {
        this.sentenceIndexById.set(sentence.id, i);
      }
    }
  }

  loadSentences(
    documentHash: string,
    sentences: SentenceSpan[],
    skipRules: SkipRules
  ): void {
    void this.stop();
    this.documentHash = documentHash;
    this.skipRules = { ...skipRules };
    this.indexSentences(sentences);
    this.rebuildChunks();

    this.currentChunkIndex = -1;
    this.clearPrefetchCache();
  }

  /**
   * Replaces the sentence list for the currently loaded document (for example
   * after background layout refinement finishes) without interrupting active
   * playback.
   */
  refreshDocumentSentences(
    documentHash: string,
    sentences: SentenceSpan[]
  ): void {
    if (this.documentHash !== documentHash) {
      return;
    }

    const activeSentence = this.state.activeSentenceId
      ? this.sentences[
          this.sentenceIndexById.get(this.state.activeSentenceId) ?? -1
        ]
      : undefined;
    const fallbackSentenceId =
      this.currentChunkIndex >= 0
        ? this.chunks[this.currentChunkIndex]?.primarySentenceId
        : undefined;
    const refSentence =
      activeSentence ??
      (fallbackSentenceId
        ? this.sentences[this.sentenceIndexById.get(fallbackSentenceId) ?? -1]
        : undefined);

    this.indexSentences(sentences);
    this.rebuildChunks();

    let nextSentenceId = this.state.activeSentenceId ?? undefined;
    if (refSentence) {
      const matched = sentences.find(
        (s) =>
          s.pageNumber === refSentence.pageNumber &&
          s.rawText === refSentence.rawText
      );
      if (matched) {
        nextSentenceId = matched.id;
        if (this.state.activeSentenceId !== matched.id) {
          this.emitState({ activeSentenceId: matched.id });
        }
      }
    }

    if (nextSentenceId) {
      const matchedChunkIdx = this.chunkIndexBySentenceId.get(nextSentenceId);
      if (matchedChunkIdx !== undefined) {
        this.currentChunkIndex = matchedChunkIdx;
      }
    }

    this.clearPrefetchCache();
  }

  updateSkipRules(rules: SkipRules): void {
    this.skipRules = { ...rules };
    this.rebuildChunks();
    if (this.state.activeSentenceId) {
      this.currentChunkIndex = this.resolveTargetChunkIndex(
        this.state.activeSentenceId
      );
    }
    this.clearPrefetchCache();
  }

  setSpeed(speed: number): void {
    const clamped = Math.max(0.5, Math.min(3, speed));
    if (clamped === this.state.speed) {
      return;
    }
    this.clearPrefetchCache();
    this.emitState({ speed: clamped });
    if (this.state.isPlaying && this.state.activeSentenceId) {
      void this.playFromSentence(this.state.activeSentenceId);
    }
  }

  setVoice(providerId: TtsProviderId, voiceId: string): void {
    const providerChanged = providerId !== this.state.providerId;
    if (!providerChanged && voiceId === this.state.voiceId) {
      return;
    }
    this.lookaheadQueue.concurrency =
      PROVIDER_QUEUE_CONFIG[providerId].concurrency;
    this.clearPrefetchCache();
    this.emitState({ providerId, voiceId });
    if (providerChanged && this.sentences.length > 0) {
      this.rebuildChunks();
      if (this.state.activeSentenceId) {
        this.currentChunkIndex = this.resolveTargetChunkIndex(
          this.state.activeSentenceId
        );
      }
    }
    if (this.state.isPlaying && this.state.activeSentenceId) {
      void this.playFromSentence(this.state.activeSentenceId);
    }
  }

  private resolveTargetChunkIndex(sentenceId?: string): number {
    if (this.chunks.length === 0) {
      return -1;
    }

    if (!sentenceId) {
      return this.currentChunkIndex >= 0 &&
        this.currentChunkIndex < this.chunks.length
        ? this.currentChunkIndex
        : 0;
    }

    const direct = this.chunkIndexBySentenceId.get(sentenceId);
    if (direct !== undefined) {
      return direct;
    }

    const rawStartIndex = this.sentenceIndexById.get(sentenceId);
    if (rawStartIndex === undefined) {
      return -1;
    }

    for (let i = rawStartIndex; i < this.sentences.length; i += 1) {
      const candidate = this.sentences[i];
      if (!candidate) {
        continue;
      }
      const chunkIdx = this.chunkIndexBySentenceId.get(candidate.id);
      if (chunkIdx !== undefined) {
        return chunkIdx;
      }
    }

    return -1;
  }

  private async playChunkAtIndex(chunkIndex: number): Promise<void> {
    if (chunkIndex < 0 || chunkIndex >= this.chunks.length) {
      await this.stop();
      return;
    }

    this.cancelInFlight();
    this.pausedOffsetSec = 0;
    this.currentChunkIndex = chunkIndex;

    const generation = this.playbackGeneration;
    await this.playIndex(chunkIndex, 0, generation);
  }

  async playFromSentence(sentenceId?: string): Promise<void> {
    if (this.chunks.length === 0) {
      return;
    }

    const targetChunkIndex = this.resolveTargetChunkIndex(sentenceId);
    if (targetChunkIndex === -1) {
      if (sentenceId && this.sentenceIndexById.has(sentenceId)) {
        await this.stop();
      }
      return;
    }

    await this.playChunkAtIndex(targetChunkIndex);
  }

  private async playIndex(
    index: number,
    offsetSec: number,
    generation: number
  ): Promise<void> {
    const chunk = this.chunks[index];
    if (!chunk || generation !== this.playbackGeneration) {
      return;
    }

    this.currentChunkIndex = index;
    this.emitState({
      activePageNumber: chunk.pageNumber,
      activeSentenceId: chunk.primarySentenceId,
      activeWordRange: null,
      error: null,
      isLoading: true,
      isPaused: false,
      isPlaying: true,
    });

    if (this.state.providerId === "macos-native") {
      await this.playLiveChunk(chunk, generation);
      return;
    }

    try {
      const activePromise = this.fetchAndDecodeChunk(
        chunk,
        generation,
        ACTIVE_SYNTHESIS_PRIORITY
      );
      this.scheduleLookahead(index, generation);

      const decoded = await activePromise;
      if (generation !== this.playbackGeneration) {
        return;
      }

      const ctx = this.ensureAudioContext();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      if (generation !== this.playbackGeneration) {
        return;
      }

      this.stopActiveAudioSource();

      const source = ctx.createBufferSource();
      source.buffer = decoded.buffer;
      source.connect(ctx.destination);

      const safeOffset = Math.max(
        0,
        Math.min(offsetSec, Math.max(0, decoded.buffer.duration - 0.01))
      );

      this.activeSource = source;
      this.activeDecoded = decoded;
      this.playbackStartContextTime = ctx.currentTime - safeOffset;

      const onEnded = (): void => {
        if (
          this.activeSource !== source ||
          generation !== this.playbackGeneration
        ) {
          return;
        }
        this.activeSource = null;
        this.activeSourceEndedHandler = null;
        this.stopWordSyncLoop();
        void this.advanceAfterChunk(index, generation);
      };
      this.activeSourceEndedHandler = onEnded;
      source.addEventListener("ended", onEnded, { once: true });

      this.emitState({
        activeWordRange: null,
        isLoading: false,
        isPaused: false,
        isPlaying: true,
      });

      source.start(0, safeOffset);

      if (
        shouldHighlightWords(decoded.timestampSupport) &&
        decoded.wordTimings &&
        decoded.wordTimings.length > 0
      ) {
        this.startWordSyncLoop(chunk, decoded.wordTimings, generation);
      }
    } catch (error) {
      if (generation !== this.playbackGeneration) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.emitState({
        activeWordRange: null,
        error: message,
        isLoading: false,
        isPaused: false,
        isPlaying: false,
      });
    }
  }

  private async playLiveChunk(
    chunk: TtsChunk,
    generation: number
  ): Promise<void> {
    const utteranceId = `live-${generation}-${chunk.id}`;
    this.activeLiveUtteranceId = utteranceId;
    this.activeLiveChunk = chunk;

    this.emitState({
      activePageNumber: chunk.pageNumber,
      activeSentenceId: chunk.primarySentenceId,
      activeWordRange: null,
      error: null,
      isLoading: false,
      isPaused: false,
      isPlaying: true,
    });

    try {
      await this.transport.speakLiveTts({
        sentenceId: chunk.primarySentenceId,
        speed: this.state.speed,
        text: chunk.speakableText,
        utteranceId,
        voiceId: this.state.voiceId,
      });
    } catch (error) {
      if (generation !== this.playbackGeneration) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.emitState({
        activeWordRange: null,
        error: message,
        isLoading: false,
        isPlaying: false,
      });
    }
  }

  handleLiveRangeEvent(event: LiveRangeEvent): void {
    if (event.utteranceId !== this.activeLiveUtteranceId) {
      return;
    }

    if (event.finished) {
      this.activeLiveUtteranceId = null;
      this.activeLiveChunk = null;
      if (this.explanationResolve) {
        const resolve = this.explanationResolve;
        this.explanationResolve = null;
        resolve();
        return;
      }

      if (this.state.isPlaying && !this.state.isPaused) {
        const generation = this.playbackGeneration;
        void this.advanceAfterChunk(this.currentChunkIndex, generation);
      }
      return;
    }

    if (!this.state.speakingExplanation && event.endChar > event.startChar) {
      const liveChunk = this.activeLiveChunk;
      if (liveChunk) {
        const resolved = resolveChunkWordRange(liveChunk, event, "spoken");
        if (resolved) {
          this.emitState({
            activePageNumber: resolved.pageNumber,
            activeSentenceId: resolved.sentenceId,
            activeWordRange: resolved.wordRange,
          });
          return;
        }
      }

      this.emitState({
        activeWordRange: {
          endChar: event.endChar,
          startChar: event.startChar,
        },
      });
    }
  }

  private async advanceAfterChunk(
    finishedIndex: number,
    generation: number
  ): Promise<void> {
    if (generation !== this.playbackGeneration) {
      return;
    }
    const nextIndex = finishedIndex + 1;
    if (nextIndex >= this.chunks.length) {
      await this.stop();
      return;
    }
    this.pausedOffsetSec = 0;
    await this.playIndex(nextIndex, 0, generation);
  }

  private scheduleLookahead(currentIndex: number, generation: number): void {
    const { lookahead } = PROVIDER_QUEUE_CONFIG[this.state.providerId];
    if (lookahead <= 0 || this.state.providerId === "macos-native") {
      return;
    }

    const endIndex = Math.min(this.chunks.length, currentIndex + 1 + lookahead);
    for (let cursor = currentIndex + 1; cursor < endIndex; cursor += 1) {
      const candidate = this.chunks[cursor];
      if (!candidate) {
        continue;
      }
      const key = this.getPrefetchKey(candidate);
      if (!this.prefetchCache.has(key)) {
        void ignoreRejection(
          this.fetchAndDecodeChunk(
            candidate,
            generation,
            LOOKAHEAD_SYNTHESIS_PRIORITY
          )
        );
      }
    }
  }

  private async removeFailedCacheEntry(
    cacheKey: string,
    taskPromise: Promise<DecodedChunkItem>
  ): Promise<void> {
    try {
      await taskPromise;
    } catch {
      if (this.prefetchCache.get(cacheKey) === taskPromise) {
        this.prefetchCache.delete(cacheKey);
      }
    }
  }

  private async synthesizeWithAbort(
    input: Omit<
      Parameters<TtsEngineTransport["synthesizeSpeech"]>[0],
      "requestId"
    >,
    signal?: AbortSignal
  ): Promise<SynthesizedAudio> {
    if (signal?.aborted) {
      throw new Error("Playback cancelled");
    }

    const requestId = this.createRequestId();
    const onAbort = (): void => {
      void ignoreRejection(
        this.transport.cancelTtsSynthesis?.(requestId) ?? Promise.resolve()
      );
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await this.transport.synthesizeSpeech({
        ...input,
        requestId,
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private fetchAndDecodeChunk(
    chunk: TtsChunk,
    generation: number,
    priority: number
  ): Promise<DecodedChunkItem> {
    const cacheKey = this.getPrefetchKey(chunk);
    const existing = this.prefetchCache.get(cacheKey);
    if (existing) {
      return existing;
    }

    const signal = this.playbackAbortController?.signal;
    const taskPromise = this.lookaheadQueue.add(
      async (): Promise<DecodedChunkItem> => {
        if (generation !== this.playbackGeneration || signal?.aborted) {
          throw new Error("Playback cancelled");
        }

        const synthesized = await this.synthesizeWithAbort(
          {
            documentHash: this.documentHash || undefined,
            providerId: this.state.providerId,
            rawText: chunk.rawText,
            sentenceId: chunk.primarySentenceId,
            speed: this.state.speed,
            text: chunk.speakableText,
            voiceId: this.state.voiceId,
            wordMap: chunk.wordMap,
          },
          signal
        );

        if (generation !== this.playbackGeneration || signal?.aborted) {
          throw new Error("Playback cancelled");
        }

        const ctx = this.ensureAudioContext();
        const arrayBuf = synthesized.audioData.buffer.slice(
          synthesized.audioData.byteOffset,
          synthesized.audioData.byteOffset + synthesized.audioData.byteLength
        ) as ArrayBuffer;
        const buffer = await ctx.decodeAudioData(arrayBuf);

        return {
          buffer,
          chunk,
          timestampSupport: synthesized.timestampSupport,
          wordTimings: synthesized.wordTimings,
        };
      },
      { priority, signal }
    ) as Promise<DecodedChunkItem>;

    this.prefetchCache.set(cacheKey, taskPromise);
    this.prunePrefetchCache();
    void this.removeFailedCacheEntry(cacheKey, taskPromise);

    return taskPromise;
  }

  private prunePrefetchCache(): void {
    while (this.prefetchCache.size > MAX_BUFFER_CACHE_ENTRIES) {
      const oldestKey = this.prefetchCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.prefetchCache.delete(oldestKey);
    }
  }

  private clearPrefetchCache(): void {
    this.prefetchCache.clear();
  }

  private startWordSyncLoop(
    chunk: TtsChunk,
    timings: readonly WordTiming[],
    generation: number
  ): void {
    this.stopWordSyncLoop();

    const scheduleTick = (fn: () => void): void => {
      if (typeof requestAnimationFrame === "function") {
        this.rafUsesTimeout = false;
        this.rafId = requestAnimationFrame(fn);
      } else {
        this.rafUsesTimeout = true;
        this.rafId = setTimeout(fn, 16);
      }
    };

    const tick = (): void => {
      if (
        generation !== this.playbackGeneration ||
        !this.state.isPlaying ||
        this.state.isPaused ||
        !this.audioContext
      ) {
        return;
      }

      const elapsedMs =
        (this.audioContext.currentTime - this.playbackStartContextTime) * 1000;
      const activeWord = findActiveWordTiming(timings, elapsedMs);
      const prev = this.state.activeWordRange;

      if (activeWord) {
        const resolved = resolveChunkWordRange(chunk, activeWord, "raw");
        if (resolved) {
          const nextRange = resolved.wordRange;
          const sentenceChanged =
            this.state.activeSentenceId !== resolved.sentenceId ||
            this.state.activePageNumber !== resolved.pageNumber;
          const rangeChanged =
            prev?.startChar !== nextRange?.startChar ||
            prev?.endChar !== nextRange?.endChar;

          if (sentenceChanged || rangeChanged) {
            this.emitState({
              activePageNumber: resolved.pageNumber,
              activeSentenceId: resolved.sentenceId,
              activeWordRange: nextRange,
            });
          }
        }
      } else if (prev !== null) {
        this.emitState({ activeWordRange: null });
      }

      scheduleTick(tick);
    };

    scheduleTick(tick);
  }

  private stopWordSyncLoop(): void {
    if (this.rafId !== null) {
      if (this.rafUsesTimeout) {
        clearTimeout(this.rafId);
      } else if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.rafId as number);
      }
      this.rafId = null;
    }
  }

  private stopActiveAudioSource(): void {
    const source = this.activeSource;
    const handler = this.activeSourceEndedHandler;
    this.activeSource = null;
    this.activeSourceEndedHandler = null;
    if (source) {
      if (handler) {
        source.removeEventListener("ended", handler);
      }
      try {
        source.stop();
      } catch {
        // Source may have already finished
      }
      source.disconnect();
    }
  }

  private cancelInFlight(): void {
    this.playbackGeneration += 1;
    this.playbackAbortController?.abort();
    this.playbackAbortController = new AbortController();
    this.lookaheadQueue.clear();
    this.stopActiveAudioSource();
    this.stopWordSyncLoop();

    if (this.activeLiveUtteranceId) {
      this.activeLiveUtteranceId = null;
      this.activeLiveChunk = null;
      void ignoreRejection(this.transport.stopLiveTts());
    }
  }

  async pause(): Promise<void> {
    if (!this.state.isPlaying || this.state.isPaused) {
      return;
    }

    if (this.state.providerId === "macos-native") {
      this.playbackGeneration += 1;
      this.activeLiveUtteranceId = null;
      this.activeLiveChunk = null;
      await ignoreRejection(this.transport.stopLiveTts());
      this.emitState({
        isLoading: false,
        isPaused: true,
        isPlaying: false,
      });
      return;
    }

    if (this.audioContext && this.activeSource) {
      this.pausedOffsetSec = Math.max(
        0,
        this.audioContext.currentTime - this.playbackStartContextTime
      );
    }

    this.playbackGeneration += 1;
    this.stopActiveAudioSource();
    this.stopWordSyncLoop();

    this.emitState({
      isLoading: false,
      isPaused: true,
      isPlaying: false,
    });
  }

  async resume(): Promise<void> {
    if (!this.state.isPaused || this.currentChunkIndex < 0) {
      if (this.currentChunkIndex >= 0 && !this.state.isPlaying) {
        await this.playChunkAtIndex(this.currentChunkIndex);
      }
      return;
    }

    this.playbackGeneration += 1;
    const generation = this.playbackGeneration;
    this.playbackAbortController = new AbortController();

    const currentChunk = this.chunks[this.currentChunkIndex];
    if (
      this.state.providerId !== "macos-native" &&
      this.activeDecoded &&
      currentChunk &&
      this.activeDecoded.chunk.id === currentChunk.id
    ) {
      await this.playIndex(
        this.currentChunkIndex,
        this.pausedOffsetSec,
        generation
      );
      return;
    }

    await this.playIndex(this.currentChunkIndex, 0, generation);
  }

  stop(): Promise<void> {
    this.cancelInFlight();
    this.pausedOffsetSec = 0;
    this.activeDecoded = null;

    if (this.explanationResolve) {
      const resolve = this.explanationResolve;
      this.explanationResolve = null;
      resolve();
    }

    this.emitState({
      activeWordRange: null,
      error: null,
      isLoading: false,
      isPaused: false,
      isPlaying: false,
      speakingExplanation: false,
    });

    return Promise.resolve();
  }

  async nextSentence(): Promise<void> {
    if (this.chunks.length === 0) {
      return;
    }
    const nextIdx = this.currentChunkIndex + 1;
    if (nextIdx >= this.chunks.length) {
      return;
    }
    await this.playChunkAtIndex(nextIdx);
  }

  async prevSentence(): Promise<void> {
    if (this.chunks.length === 0) {
      return;
    }
    const prevIdx = this.currentChunkIndex - 1;
    if (prevIdx < 0) {
      return;
    }
    await this.playChunkAtIndex(prevIdx);
  }

  /**
   * "Ask & Resume" flow (SPEC §6.4):
   * Pauses book reading, speaks the AI explanation aloud using the active voice,
   * and resumes book reading afterward if `autoResume` is true and playback was active.
   */
  async speakExplanationAndResume(
    text: string,
    autoResume = true
  ): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }

    const wasPlayingBook = this.state.isPlaying;
    if (wasPlayingBook) {
      await this.pause();
    }

    this.playbackGeneration += 1;
    const generation = this.playbackGeneration;
    this.playbackAbortController?.abort();
    const controller = new AbortController();
    this.playbackAbortController = controller;

    this.emitState({
      error: null,
      speakingExplanation: true,
    });

    try {
      if (this.state.providerId === "macos-native") {
        const utteranceId = `explanation-${generation}`;
        this.activeLiveUtteranceId = utteranceId;
        this.activeLiveChunk = null;
        const deferred = Promise.withResolvers<boolean>();
        this.explanationResolve = () => {
          deferred.resolve(true);
        };
        try {
          await this.transport.speakLiveTts({
            speed: this.state.speed,
            text: trimmed,
            utteranceId,
            voiceId: this.state.voiceId,
          });
          await deferred.promise;
        } catch (error) {
          this.explanationResolve = null;
          throw error;
        }
      } else {
        const synthesized = await this.synthesizeWithAbort(
          {
            providerId: this.state.providerId,
            rawText: trimmed,
            speed: this.state.speed,
            text: trimmed,
            voiceId: this.state.voiceId,
          },
          controller.signal
        );

        if (
          generation !== this.playbackGeneration ||
          controller.signal.aborted
        ) {
          return;
        }

        const ctx = this.ensureAudioContext();
        if (ctx.state === "suspended") {
          await ctx.resume();
        }

        const arrayBuf = synthesized.audioData.buffer.slice(
          synthesized.audioData.byteOffset,
          synthesized.audioData.byteOffset + synthesized.audioData.byteLength
        ) as ArrayBuffer;
        const decodedBuffer = await ctx.decodeAudioData(arrayBuf);

        if (
          generation !== this.playbackGeneration ||
          controller.signal.aborted
        ) {
          return;
        }

        const finished = Promise.withResolvers<boolean>();
        const source = ctx.createBufferSource();
        source.buffer = decodedBuffer;
        source.connect(ctx.destination);
        this.activeSource = source;
        const onEnded = (): void => {
          if (this.activeSource === source) {
            this.activeSource = null;
            this.activeSourceEndedHandler = null;
          }
          finished.resolve(true);
        };
        this.activeSourceEndedHandler = onEnded;
        source.addEventListener("ended", onEnded, { once: true });
        source.start(0);
        await finished.promise;
      }
    } catch (error) {
      if (
        generation === this.playbackGeneration &&
        !controller.signal.aborted
      ) {
        throw error;
      }
    } finally {
      this.emitState({ speakingExplanation: false });
    }

    if (
      autoResume &&
      wasPlayingBook &&
      generation === this.playbackGeneration &&
      this.state.isPaused
    ) {
      await this.resume();
    }
  }

  dispose(): void {
    this.cancelInFlight();
    this.clearPrefetchCache();
    if (this.audioContext) {
      void ignoreRejection(this.audioContext.close());
      this.audioContext = null;
    }
  }
}
