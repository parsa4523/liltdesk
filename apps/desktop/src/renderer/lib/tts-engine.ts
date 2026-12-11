import PQueue from "p-queue";

import type { SentenceSpan } from "../../shared/types/document";
import type {
  LiveRangeEvent,
  SkipRules,
  SynthesizedAudio,
  TimestampSupport,
  TtsPlaybackState,
  TtsProviderId,
  WordTiming,
} from "../../shared/types/tts";

const LOOKAHEAD_COUNT = 3;
const LOOKAHEAD_CONCURRENCY = 2;
const MAX_BUFFER_CACHE_ENTRIES = 16;
const EQUATION_NUMBER_RE = /\(\s*(?<num>\d+(?:\.\d+)?)\s*\)\s*$/u;
const EQUATION_PREFIX_RE = /(?:eq(?:uation)?\.?\s*)(?<num>\d+(?:\.\d+)?)/iu;

/**
 * Determines whether a sentence should be skipped by TTS playback according to
 * the active SkipRules (SPEC §5.4).
 */
export const shouldSkipSentence = (
  sentence: SentenceSpan,
  rules: SkipRules
): boolean => {
  const effectiveText = (sentence.speakableText || sentence.rawText).trim();
  if (!effectiveText) {
    return true;
  }

  switch (sentence.blockType) {
    case "header_footer": {
      return rules.skipHeadersFooters;
    }
    case "page_number": {
      return rules.skipPageNumbers;
    }
    case "footnote": {
      return rules.skipFootnotes;
    }
    case "caption": {
      return rules.skipCaptions;
    }
    case "table": {
      return rules.skipTables;
    }
    case "references": {
      return rules.skipReferences;
    }
    case "code":
    case "math": {
      if (!rules.skipCodeAndMath) {
        return false;
      }
      return !rules.speakMathPlaceholder;
    }
    default: {
      return false;
    }
  }
};

/**
 * Computes the text sent to TTS synthesis for a sentence, substituting short
 * placeholders for math/code blocks when `speakMathPlaceholder` is active.
 */
export const getEffectiveSpeechText = (
  sentence: SentenceSpan,
  rules: SkipRules
): string => {
  if (sentence.blockType === "math" && rules.speakMathPlaceholder) {
    const raw = sentence.rawText.trim();
    const numMatch =
      EQUATION_NUMBER_RE.exec(raw) ?? EQUATION_PREFIX_RE.exec(raw);
    if (numMatch?.groups?.num) {
      return `Equation ${numMatch.groups.num}`;
    }
    return "Equation";
  }

  if (sentence.blockType === "code" && rules.speakMathPlaceholder) {
    return "Code block";
  }

  return (sentence.speakableText || sentence.rawText).trim();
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
    sentenceId?: string;
    speed: number;
    text: string;
    voiceId: string;
  }) => Promise<SynthesizedAudio>;
}

export interface SyncedTtsEngineOptions {
  initialProviderId?: TtsProviderId;
  initialSpeed?: number;
  initialVoiceId?: string;
  onStateChange?: (state: TtsPlaybackState) => void;
  transport?: TtsEngineTransport;
}

interface DecodedSentenceItem {
  buffer: AudioBuffer;
  sentenceId: string;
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
  private rafId: number | null = null;

  private documentHash = "";
  private sentences: SentenceSpan[] = [];
  private sentenceIndexById = new Map<string, number>();
  private skipRules: SkipRules = createDefaultSkipRules();

  private currentIndex = -1;
  private playbackStartContextTime = 0;
  private pausedOffsetSec = 0;
  private activeDecoded: DecodedSentenceItem | null = null;

  private readonly prefetchCache = new Map<
    string,
    Promise<DecodedSentenceItem>
  >();
  private playbackAbortController: AbortController | null = null;
  private playbackGeneration = 0;

  private activeLiveUtteranceId: string | null = null;
  private explanationResolve: (() => void) | null = null;

  private state: TtsPlaybackState;

  constructor(options: SyncedTtsEngineOptions = {}) {
    this.transport = options.transport ?? getDefaultTransport();
    this.onStateChange = options.onStateChange;
    this.lookaheadQueue = new PQueue({ concurrency: LOOKAHEAD_CONCURRENCY });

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
      providerId: options.initialProviderId ?? "macos-native",
      speakingExplanation: false,
      speed: options.initialSpeed ?? 1,
      voiceId:
        options.initialVoiceId ?? "com.apple.voice.compact.en-US.Samantha",
    };
  }

  getState(): TtsPlaybackState {
    return { ...this.state };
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

  private getPrefetchKey(sentenceId: string): string {
    return `${this.documentHash}:${sentenceId}:${this.state.providerId}:${this.state.voiceId}:${this.state.speed.toFixed(2)}`;
  }

  loadSentences(
    documentHash: string,
    sentences: SentenceSpan[],
    skipRules: SkipRules
  ): void {
    void this.stop();
    this.documentHash = documentHash;
    this.sentences = sentences;
    this.skipRules = { ...skipRules };
    this.sentenceIndexById.clear();

    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i];
      if (sentence) {
        this.sentenceIndexById.set(sentence.id, i);
      }
    }

    this.currentIndex = -1;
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
    const activeText =
      this.currentIndex >= 0
        ? this.sentences[this.currentIndex]?.rawText
        : undefined;
    const activePage =
      this.currentIndex >= 0
        ? this.sentences[this.currentIndex]?.pageNumber
        : undefined;

    this.sentences = sentences;
    this.sentenceIndexById.clear();
    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i];
      if (sentence) {
        this.sentenceIndexById.set(sentence.id, i);
      }
    }

    if (activeText && activePage !== undefined) {
      const matchedIdx = sentences.findIndex(
        (s) => s.pageNumber === activePage && s.rawText === activeText
      );
      if (matchedIdx !== -1) {
        this.currentIndex = matchedIdx;
        const matched = sentences[matchedIdx];
        if (matched && this.state.activeSentenceId !== matched.id) {
          this.emitState({ activeSentenceId: matched.id });
        }
      }
    }
    this.clearPrefetchCache();
  }

  updateSkipRules(rules: SkipRules): void {
    this.skipRules = { ...rules };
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
    if (
      providerId === this.state.providerId &&
      voiceId === this.state.voiceId
    ) {
      return;
    }
    this.clearPrefetchCache();
    this.emitState({ providerId, voiceId });
    if (this.state.isPlaying && this.state.activeSentenceId) {
      void this.playFromSentence(this.state.activeSentenceId);
    }
  }

  private findNextPlayableIndex(startIndex: number, direction: 1 | -1): number {
    let idx = startIndex;
    while (idx >= 0 && idx < this.sentences.length) {
      const sentence = this.sentences[idx];
      if (sentence && !shouldSkipSentence(sentence, this.skipRules)) {
        return idx;
      }
      idx += direction;
    }
    return -1;
  }

  async playFromSentence(sentenceId?: string): Promise<void> {
    if (this.sentences.length === 0) {
      return;
    }

    let startIndex = 0;
    if (sentenceId) {
      const found = this.sentenceIndexById.get(sentenceId);
      if (found === undefined) {
        return;
      }
      startIndex = found;
    } else if (this.currentIndex >= 0) {
      startIndex = this.currentIndex;
    }

    const playableIndex = this.findNextPlayableIndex(startIndex, 1);
    if (playableIndex === -1) {
      await this.stop();
      return;
    }

    this.cancelInFlight();
    this.pausedOffsetSec = 0;
    this.currentIndex = playableIndex;

    const generation = this.playbackGeneration;
    await this.playIndex(playableIndex, 0, generation);
  }

  private async playIndex(
    index: number,
    offsetSec: number,
    generation: number
  ): Promise<void> {
    const sentence = this.sentences[index];
    if (!sentence || generation !== this.playbackGeneration) {
      return;
    }

    this.currentIndex = index;
    this.emitState({
      activePageNumber: sentence.pageNumber,
      activeSentenceId: sentence.id,
      activeWordRange: null,
      error: null,
      isLoading: true,
      isPaused: false,
      isPlaying: true,
    });

    if (this.state.providerId === "macos-native") {
      await this.playLiveSentence(sentence, generation);
      return;
    }

    this.scheduleLookahead(index, generation);

    try {
      const decoded = await this.fetchAndDecodeSentence(sentence, generation);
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
        void this.advanceAfterSentence(index, generation);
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
        this.startWordSyncLoop(decoded.wordTimings, generation);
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

  private async playLiveSentence(
    sentence: SentenceSpan,
    generation: number
  ): Promise<void> {
    const utteranceId = `live-${generation}-${sentence.id}`;
    this.activeLiveUtteranceId = utteranceId;
    const text = getEffectiveSpeechText(sentence, this.skipRules);

    this.emitState({
      activePageNumber: sentence.pageNumber,
      activeSentenceId: sentence.id,
      activeWordRange: null,
      error: null,
      isLoading: false,
      isPaused: false,
      isPlaying: true,
    });

    try {
      await this.transport.speakLiveTts({
        sentenceId: sentence.id,
        speed: this.state.speed,
        text,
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
      if (this.explanationResolve) {
        const resolve = this.explanationResolve;
        this.explanationResolve = null;
        resolve();
        return;
      }

      if (this.state.isPlaying && !this.state.isPaused) {
        const generation = this.playbackGeneration;
        void this.advanceAfterSentence(this.currentIndex, generation);
      }
      return;
    }

    if (!this.state.speakingExplanation && event.endChar > event.startChar) {
      this.emitState({
        activeWordRange: {
          endChar: event.endChar,
          startChar: event.startChar,
        },
      });
    }
  }

  private async advanceAfterSentence(
    finishedIndex: number,
    generation: number
  ): Promise<void> {
    if (generation !== this.playbackGeneration) {
      return;
    }
    const nextIndex = this.findNextPlayableIndex(finishedIndex + 1, 1);
    if (nextIndex === -1) {
      await this.stop();
      return;
    }
    this.pausedOffsetSec = 0;
    await this.playIndex(nextIndex, 0, generation);
  }

  private scheduleLookahead(currentIndex: number, generation: number): void {
    if (this.state.providerId === "macos-native") {
      return;
    }

    let scheduled = 0;
    let cursor = currentIndex + 1;

    while (scheduled < LOOKAHEAD_COUNT && cursor < this.sentences.length) {
      const candidate = this.sentences[cursor];
      cursor += 1;
      if (!candidate || shouldSkipSentence(candidate, this.skipRules)) {
        continue;
      }
      scheduled += 1;
      const key = this.getPrefetchKey(candidate.id);
      if (!this.prefetchCache.has(key)) {
        void ignoreRejection(
          this.fetchAndDecodeSentence(candidate, generation)
        );
      }
    }
  }

  private async removeFailedCacheEntry(
    cacheKey: string,
    taskPromise: Promise<DecodedSentenceItem>
  ): Promise<void> {
    try {
      await taskPromise;
    } catch {
      if (this.prefetchCache.get(cacheKey) === taskPromise) {
        this.prefetchCache.delete(cacheKey);
      }
    }
  }

  private fetchAndDecodeSentence(
    sentence: SentenceSpan,
    generation: number
  ): Promise<DecodedSentenceItem> {
    const cacheKey = this.getPrefetchKey(sentence.id);
    const existing = this.prefetchCache.get(cacheKey);
    if (existing) {
      return existing;
    }

    const signal = this.playbackAbortController?.signal;
    const taskPromise = this.lookaheadQueue.add(
      async (): Promise<DecodedSentenceItem> => {
        if (generation !== this.playbackGeneration || signal?.aborted) {
          throw new Error("Playback cancelled");
        }

        const speechText = getEffectiveSpeechText(sentence, this.skipRules);
        const synthesized = await this.transport.synthesizeSpeech({
          documentHash: this.documentHash || undefined,
          providerId: this.state.providerId,
          rawText: sentence.rawText,
          sentenceId: sentence.id,
          speed: this.state.speed,
          text: speechText,
          voiceId: this.state.voiceId,
        });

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
          sentenceId: sentence.id,
          timestampSupport: synthesized.timestampSupport,
          wordTimings: synthesized.wordTimings,
        };
      },
      { signal }
    ) as Promise<DecodedSentenceItem>;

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
    timings: readonly WordTiming[],
    generation: number
  ): void {
    this.stopWordSyncLoop();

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
        if (
          !prev ||
          prev.startChar !== activeWord.startChar ||
          prev.endChar !== activeWord.endChar
        ) {
          this.emitState({
            activeWordRange: {
              endChar: activeWord.endChar,
              startChar: activeWord.startChar,
            },
          });
        }
      } else if (prev !== null) {
        this.emitState({ activeWordRange: null });
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopWordSyncLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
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
    if (!this.state.isPaused || this.currentIndex < 0) {
      if (this.currentIndex >= 0 && !this.state.isPlaying) {
        await this.playFromSentence(this.sentences[this.currentIndex]?.id);
      }
      return;
    }

    this.playbackGeneration += 1;
    const generation = this.playbackGeneration;
    this.playbackAbortController = new AbortController();

    if (
      this.state.providerId !== "macos-native" &&
      this.activeDecoded &&
      this.activeDecoded.sentenceId === this.sentences[this.currentIndex]?.id
    ) {
      await this.playIndex(this.currentIndex, this.pausedOffsetSec, generation);
      return;
    }

    await this.playIndex(this.currentIndex, 0, generation);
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
    if (this.sentences.length === 0) {
      return;
    }
    const nextIdx = this.findNextPlayableIndex(this.currentIndex + 1, 1);
    if (nextIdx === -1) {
      return;
    }
    const target = this.sentences[nextIdx];
    if (target) {
      await this.playFromSentence(target.id);
    }
  }

  async prevSentence(): Promise<void> {
    if (this.sentences.length === 0) {
      return;
    }
    const prevIdx = this.findNextPlayableIndex(this.currentIndex - 1, -1);
    if (prevIdx === -1) {
      return;
    }
    const target = this.sentences[prevIdx];
    if (target) {
      await this.playFromSentence(target.id);
    }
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
    this.emitState({
      error: null,
      speakingExplanation: true,
    });

    try {
      if (this.state.providerId === "macos-native") {
        const utteranceId = `explanation-${generation}`;
        this.activeLiveUtteranceId = utteranceId;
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
        const synthesized = await this.transport.synthesizeSpeech({
          providerId: this.state.providerId,
          rawText: trimmed,
          speed: this.state.speed,
          text: trimmed,
          voiceId: this.state.voiceId,
        });

        if (generation !== this.playbackGeneration) {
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

        if (generation !== this.playbackGeneration) {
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
