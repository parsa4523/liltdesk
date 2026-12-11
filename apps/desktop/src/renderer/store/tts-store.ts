import { create } from "zustand";

import type { SentenceSpan } from "../../shared/types/document";
import { DEFAULT_SKIP_RULES } from "../../shared/types/settings";
import type {
  LiveRangeEvent,
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
  SkipRules,
  TtsPlaybackState,
  TtsProviderId,
  VoiceProfile,
} from "../../shared/types/tts";
import { SyncedTtsEngine } from "../lib/tts-engine";

export interface TtsStoreState {
  playback: TtsPlaybackState;
  voices: VoiceProfile[];
  skipRules: SkipRules;
  localModels: LocalModelInfo[];
  downloadProgress: Partial<Record<LocalModelId, ModelDownloadProgress>>;
  wasPlayingBeforeAsk: boolean;

  loadDocumentSentences: (
    documentHash: string,
    sentences: SentenceSpan[],
    skipRules: SkipRules
  ) => void;
  refreshDocumentSentences: (
    documentHash: string,
    sentences: SentenceSpan[]
  ) => void;
  setVoices: (voices: VoiceProfile[]) => void;
  setSkipRules: (rules: SkipRules) => void;
  setLocalModels: (models: LocalModelInfo[]) => void;
  setDownloadProgress: (progress: ModelDownloadProgress) => void;

  playFromSentence: (sentenceId?: string) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<void>;
  nextSentence: () => Promise<void>;
  prevSentence: () => Promise<void>;
  setSpeed: (speed: number) => void;
  setVoice: (providerId: TtsProviderId, voiceId: string) => void;
  setAutoFollow: (autoFollow: boolean) => void;
  setListenMode: (listenMode: boolean) => void;
  handleLiveRangeEvent: (event: LiveRangeEvent) => void;
  pauseForAskAndResume: () => Promise<boolean>;
  speakExplanationAndResume: (text: string) => Promise<void>;
  resumeAfterAskIfNeeded: () => Promise<void>;
}

let engineInstance: SyncedTtsEngine | null = null;

const getOrCreateEngine = (
  onStateChange: (next: TtsPlaybackState) => void
): SyncedTtsEngine => {
  if (!engineInstance) {
    engineInstance = new SyncedTtsEngine({ onStateChange });
  }
  return engineInstance;
};

export const useTtsStore = create<TtsStoreState>((set, get) => {
  const engine = getOrCreateEngine((playback) => {
    set((prev) => ({
      playback: {
        ...playback,
        autoFollow: prev.playback.autoFollow,
        listenMode: prev.playback.listenMode,
      },
    }));
  });

  return {
    downloadProgress: {},
    handleLiveRangeEvent: (event) => {
      engine.handleLiveRangeEvent(event);
    },
    loadDocumentSentences: (documentHash, sentences, skipRules) => {
      engine.loadSentences(documentHash, sentences, skipRules);
      set({ skipRules });
    },
    localModels: [],
    nextSentence: async () => {
      await engine.nextSentence();
    },
    pause: async () => {
      await engine.pause();
    },
    pauseForAskAndResume: async () => {
      const { playback } = get();
      const wasPlaying = playback.isPlaying && !playback.isPaused;
      if (wasPlaying) {
        await engine.pause();
        set({ wasPlayingBeforeAsk: true });
      }
      return wasPlaying;
    },
    playFromSentence: async (sentenceId) => {
      set((state) => ({
        playback: { ...state.playback, autoFollow: true },
      }));
      await engine.playFromSentence(sentenceId);
    },
    playback: engine.getState(),
    prevSentence: async () => {
      await engine.prevSentence();
    },
    refreshDocumentSentences: (documentHash, sentences) => {
      engine.refreshDocumentSentences(documentHash, sentences);
    },
    resume: async () => {
      await engine.resume();
    },
    resumeAfterAskIfNeeded: async () => {
      if (get().wasPlayingBeforeAsk) {
        set({ wasPlayingBeforeAsk: false });
        await engine.resume();
      }
    },
    setAutoFollow: (autoFollow) =>
      set((state) => ({
        playback: { ...state.playback, autoFollow },
      })),
    setDownloadProgress: (progress) =>
      set((state) => ({
        downloadProgress: {
          ...state.downloadProgress,
          [progress.modelId]: progress,
        },
      })),
    setListenMode: (listenMode) =>
      set((state) => ({
        playback: { ...state.playback, listenMode },
      })),
    setLocalModels: (localModels) => set({ localModels }),
    setSkipRules: (skipRules) => {
      engine.updateSkipRules(skipRules);
      set({ skipRules });
    },
    setSpeed: (speed) => {
      engine.setSpeed(speed);
    },
    setVoice: (providerId, voiceId) => {
      engine.setVoice(providerId, voiceId);
    },
    setVoices: (voices) => set({ voices }),
    skipRules: DEFAULT_SKIP_RULES,
    speakExplanationAndResume: async (text) => {
      await engine.speakExplanationAndResume(text);
      set({ wasPlayingBeforeAsk: false });
    },
    stop: async () => {
      await engine.stop();
    },
    togglePlayPause: async () => {
      const { playback } = get();
      if (playback.isPlaying && !playback.isPaused) {
        await engine.pause();
      } else if (playback.isPaused) {
        await engine.resume();
      } else {
        await engine.playFromSentence(playback.activeSentenceId ?? undefined);
      }
    },
    voices: [],
    wasPlayingBeforeAsk: false,
  };
});
