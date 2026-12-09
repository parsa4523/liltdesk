import {
  AlertCircle,
  Check,
  ChevronDown,
  Filter,
  Headphones,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Volume2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import type {
  SkipRules,
  TtsProviderId,
  VoiceProfile,
} from "../../../shared/types/tts";
import { cn } from "../../lib/cn";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import { Badge, Button, PopoverPanel, ToggleSwitch } from "../ui/primitives";

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

const TRAILING_DOUBLE_ZERO_REGEX = /\.00$/u;

const formatSpeed = (speed: number): string =>
  `${speed.toFixed(2).replace(TRAILING_DOUBLE_ZERO_REGEX, ".0")}x`;

const PROVIDER_LABELS: Record<TtsProviderId, string> = {
  "audio-cpp": "audio.cpp (Local Neural)",
  cartesia: "Cartesia Sonic",
  "edge-tts": "Edge TTS",
  elevenlabs: "ElevenLabs",
  "macos-native": "macOS Native Speech",
  openai: "OpenAI Speech",
  "openai-compatible": "Local OpenAI-Compatible Server",
};

const SKIP_RULE_ITEMS: readonly {
  key: keyof Omit<SkipRules, "speakMathPlaceholder">;
  label: string;
  description: string;
}[] = [
  {
    description: "Ignore repeated top/bottom running page chrome",
    key: "skipHeadersFooters",
    label: "Skip repeating headers & footers",
  },
  {
    description: "Ignore isolated numeric page markers",
    key: "skipPageNumbers",
    label: "Skip standalone page numbers",
  },
  {
    description: "Skip footnote blocks at the bottom of pages",
    key: "skipFootnotes",
    label: "Skip footnotes",
  },
  {
    description: "Skip Figure and Table caption blocks",
    key: "skipCaptions",
    label: "Skip figure & table captions",
  },
  {
    description: "Avoid reading tabular grid cells mid-paragraph",
    key: "skipTables",
    label: "Skip tables",
  },
  {
    description: "Stop or skip bibliography & reference sections",
    key: "skipReferences",
    label: "Skip references / bibliography",
  },
  {
    description: "Skip raw code snippets and display equations",
    key: "skipCodeAndMath",
    label: "Skip code blocks / raw equations",
  },
];

interface VoicePickerContentProps {
  voices: VoiceProfile[];
  activeProviderId: TtsProviderId;
  activeVoiceId: string;
  isRefreshing: boolean;
  onSelectVoice: (voice: VoiceProfile) => void;
  onRefresh: () => void;
}

const VoicePickerContent = ({
  voices,
  activeProviderId,
  activeVoiceId,
  isRefreshing,
  onSelectVoice,
  onRefresh,
}: VoicePickerContentProps) => {
  const groupedVoices = useMemo(() => {
    const groups = new Map<TtsProviderId, VoiceProfile[]>();
    for (const voice of voices) {
      const existing = groups.get(voice.providerId);
      if (existing) {
        existing.push(voice);
      } else {
        groups.set(voice.providerId, [voice]);
      }
    }
    return [...groups.entries()];
  }, [voices]);

  return (
    <div className="w-80">
      <div className="mb-2 flex items-center justify-between border-b border-zinc-800/90 pb-2">
        <div>
          <p className="text-xs font-semibold text-zinc-100">TTS Voice</p>
          <p className="text-[11px] text-zinc-400">
            Switch local or cloud voice immediately
          </p>
        </div>
        <Button
          aria-label="Refresh voices"
          disabled={isRefreshing}
          onClick={onRefresh}
          size="icon"
          title="Refresh available voices"
          variant="ghost"
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
          />
        </Button>
      </div>

      {groupedVoices.length === 0 ? (
        <div className="py-6 text-center text-xs text-zinc-400">
          No voices available yet. Configure a provider in Settings or refresh.
        </div>
      ) : (
        <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
          {groupedVoices.map(([providerId, providerVoices]) => {
            const isLocal = providerVoices[0]?.isLocal ?? false;
            return (
              <div className="space-y-1" key={providerId}>
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-medium text-zinc-400">
                    {PROVIDER_LABELS[providerId]}
                  </span>
                  <Badge variant={isLocal ? "emerald" : "sky"}>
                    {isLocal ? "Local" : "Cloud"}
                  </Badge>
                </div>
                <div className="space-y-0.5">
                  {providerVoices.map((voice) => {
                    const isSelected =
                      voice.providerId === activeProviderId &&
                      voice.id === activeVoiceId;
                    return (
                      <button
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                          isSelected
                            ? "bg-amber-400/15 text-amber-200"
                            : "text-zinc-200 hover:bg-zinc-800/80"
                        )}
                        key={`${voice.providerId}:${voice.id}`}
                        onClick={() => onSelectVoice(voice)}
                        type="button"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">
                            {voice.name}
                          </div>
                          <div className="truncate text-[10px] text-zinc-400">
                            {voice.language}
                            {voice.gender ? ` · ${voice.gender}` : ""}
                          </div>
                        </div>
                        {isSelected ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface SkipRulesContentProps {
  rules: SkipRules;
  hasDocument: boolean;
  onChangeRule: <K extends keyof SkipRules>(
    key: K,
    value: SkipRules[K]
  ) => void;
}

const SkipRulesContent = ({
  rules,
  hasDocument,
  onChangeRule,
}: SkipRulesContentProps) => (
  <div className="w-80 space-y-2.5">
    <div className="border-b border-zinc-800/90 pb-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-zinc-100">Skip Rules</p>
        <Badge variant={hasDocument ? "amber" : "default"}>
          {hasDocument ? "This Document" : "Defaults"}
        </Badge>
      </div>
      <p className="mt-0.5 text-[11px] text-zinc-400">
        Choose which structural blocks audio reading skips
      </p>
    </div>

    <div className="space-y-2.5">
      {SKIP_RULE_ITEMS.map((item) => (
        <ToggleSwitch
          checked={rules[item.key]}
          description={item.description}
          id={`skip-rule-${item.key}`}
          key={item.key}
          label={item.label}
          onCheckedChange={(checked) => onChangeRule(item.key, checked)}
        />
      ))}

      <div className="ml-3 border-l border-zinc-800 pl-3">
        <ToggleSwitch
          checked={rules.speakMathPlaceholder}
          description='Speak brief placeholder (e.g. "Equation") when skipping raw math'
          disabled={!rules.skipCodeAndMath}
          id="skip-rule-speakMathPlaceholder"
          label="Speak equation placeholder"
          onCheckedChange={(checked) =>
            onChangeRule("speakMathPlaceholder", checked)
          }
        />
      </div>
    </div>
  </div>
);

interface PlayPauseIconProps {
  isLoading: boolean;
  isPlayingActively: boolean;
}

const PlayPauseIcon = ({
  isLoading,
  isPlayingActively,
}: PlayPauseIconProps) => {
  if (isLoading) {
    return <Loader2 className="h-4 w-4 animate-spin" />;
  }
  if (isPlayingActively) {
    return <Pause className="h-3.5 w-3.5 fill-current" />;
  }
  return <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />;
};

interface NowReadingTickerProps {
  error: string | null;
  speakingExplanation: boolean;
  hasDoc: boolean;
  listenMode: boolean;
  activeSentence: { id: string; pageNumber: number; rawText: string } | null;
  activeSectionTitle: string | null;
  onJumpToSentence: (pageNumber: number, sentenceId: string) => void;
}

const NowReadingTicker = ({
  error,
  speakingExplanation,
  hasDoc,
  listenMode,
  activeSentence,
  activeSectionTitle,
  onJumpToSentence,
}: NowReadingTickerProps) => {
  if (error) {
    return (
      <div
        className="flex min-w-0 items-center gap-1.5 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300"
        title={error}
      >
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{error}</span>
      </div>
    );
  }

  if (speakingExplanation) {
    return (
      <Badge variant="amber">
        <Volume2 className="h-3 w-3 animate-pulse" />
        <span>Speaking AI explanation…</span>
      </Badge>
    );
  }

  if (activeSentence) {
    return (
      <button
        className="group flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-xs transition-colors hover:bg-zinc-900"
        onClick={() =>
          onJumpToSentence(activeSentence.pageNumber, activeSentence.id)
        }
        title="Jump to active sentence"
        type="button"
      >
        <span className="shrink-0 text-[11px] font-medium text-amber-400">
          Now reading:
        </span>
        <span className="shrink-0 font-mono text-[11px] text-zinc-300">
          p.{activeSentence.pageNumber}
          {activeSectionTitle ? ` §${activeSectionTitle}` : ""}
        </span>
        <span className="text-zinc-600">—</span>
        <span className="truncate text-zinc-400 group-hover:text-zinc-200">
          “{activeSentence.rawText}”
        </span>
      </button>
    );
  }

  let idleMessage = "Open a PDF to enable synchronized audio reading";
  if (hasDoc) {
    idleMessage = listenMode
      ? "Listen Mode active — click any sentence to start reading"
      : "Alt+Click any sentence or press Play to start synced reading";
  }

  return (
    <span className="truncate text-[11px] text-zinc-500">{idleMessage}</span>
  );
};

export const TtsTransportBar = () => {
  const document = useWorkspaceStore((s) => s.document);
  const settings = useWorkspaceStore((s) => s.settings);
  const setSettings = useWorkspaceStore((s) => s.setSettings);
  const navigateToLocation = useWorkspaceStore((s) => s.navigateToLocation);

  const playback = useTtsStore((s) => s.playback);
  const voices = useTtsStore((s) => s.voices);
  const skipRules = useTtsStore((s) => s.skipRules);
  const togglePlayPause = useTtsStore((s) => s.togglePlayPause);
  const prevSentence = useTtsStore((s) => s.prevSentence);
  const nextSentence = useTtsStore((s) => s.nextSentence);
  const setSpeed = useTtsStore((s) => s.setSpeed);
  const setVoice = useTtsStore((s) => s.setVoice);
  const setVoices = useTtsStore((s) => s.setVoices);
  const setSkipRules = useTtsStore((s) => s.setSkipRules);
  const setListenMode = useTtsStore((s) => s.setListenMode);

  const [voiceOpen, setVoiceOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [isRefreshingVoices, setIsRefreshingVoices] = useState(false);

  const activeVoice = useMemo(
    () =>
      voices.find(
        (v) => v.providerId === playback.providerId && v.id === playback.voiceId
      ) ?? null,
    [voices, playback.providerId, playback.voiceId]
  );

  const activeSentence = useMemo(() => {
    if (!document || !playback.activeSentenceId) {
      return null;
    }
    for (const sentence of document.sentences) {
      if (sentence.id === playback.activeSentenceId) {
        return sentence;
      }
    }
    return null;
  }, [document, playback.activeSentenceId]);

  const activeSectionTitle = useMemo(() => {
    if (!document || !activeSentence?.sectionId) {
      return null;
    }
    for (const section of document.sections) {
      if (section.id === activeSentence.sectionId) {
        return section.title;
      }
    }
    return null;
  }, [document, activeSentence]);

  const enabledSkipCount = useMemo(() => {
    let count = 0;
    for (const item of SKIP_RULE_ITEMS) {
      if (skipRules[item.key]) {
        count += 1;
      }
    }
    return count;
  }, [skipRules]);

  const handleSpeedSelect = async (nextSpeed: number) => {
    setSpeed(nextSpeed);
    setSpeedOpen(false);
    try {
      const updated = await window.desktop.updateSettings({
        tts: {
          ...settings.tts,
          speed: nextSpeed,
        },
      });
      setSettings(updated);
    } catch {
      // Keep playback speed responsive even if settings persist fails
    }
  };

  const handleVoiceSelect = async (voice: VoiceProfile) => {
    setVoice(voice.providerId, voice.id);
    setVoiceOpen(false);
    try {
      const updated = await window.desktop.updateSettings({
        tts: {
          ...settings.tts,
          providerId: voice.providerId,
          voiceId: voice.id,
        },
      });
      setSettings(updated);
    } catch {
      toast.error("Failed to save selected voice to settings");
    }
  };

  const handleRefreshVoices = async () => {
    setIsRefreshingVoices(true);
    try {
      const list = await window.desktop.listVoices();
      setVoices(list);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load voices";
      toast.error(message);
    } finally {
      setIsRefreshingVoices(false);
    }
  };

  const handleSkipRuleChange = async <K extends keyof SkipRules>(
    key: K,
    value: SkipRules[K]
  ) => {
    const nextRules: SkipRules = {
      ...skipRules,
      [key]: value,
    };
    setSkipRules(nextRules);

    if (document) {
      try {
        await window.desktop.setDocumentSkipRules(
          document.metadata.documentHash,
          nextRules
        );
      } catch {
        toast.error("Failed to save document skip rules");
      }
    }
  };

  const isPlayingActively = playback.isPlaying && !playback.isPaused;
  const hasDoc = document !== null;

  const voiceLabel = activeVoice
    ? activeVoice.name
    : playback.voiceId.split(".").pop() || "Default";

  return (
    <footer className="flex h-11 shrink-0 items-center gap-2 border-t border-zinc-800/90 bg-zinc-950/95 px-2.5 text-zinc-100 select-none">
      {/* Transport controls */}
      <div className="flex shrink-0 items-center gap-1">
        <Button
          aria-label="Previous sentence"
          disabled={!hasDoc}
          onClick={() => {
            prevSentence();
          }}
          size="icon"
          title="Previous sentence"
          variant="ghost"
        >
          <SkipBack className="h-3.5 w-3.5" />
        </Button>

        <Button
          aria-label={isPlayingActively ? "Pause reading" : "Start reading"}
          className="h-8 w-8 rounded-full"
          disabled={!hasDoc}
          onClick={() => {
            togglePlayPause();
          }}
          size="icon"
          title={isPlayingActively ? "Pause (Space)" : "Play (Space)"}
          variant="primary"
        >
          <PlayPauseIcon
            isLoading={playback.isLoading}
            isPlayingActively={isPlayingActively}
          />
        </Button>

        <Button
          aria-label="Next sentence"
          disabled={!hasDoc}
          onClick={() => {
            nextSentence();
          }}
          size="icon"
          title="Next sentence"
          variant="ghost"
        >
          <SkipForward className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Speed selector */}
      <PopoverPanel
        align="start"
        className="w-28 p-1.5"
        onOpenChange={setSpeedOpen}
        open={speedOpen}
        side="top"
        trigger={
          <span className="font-mono text-[11px] font-medium">
            {formatSpeed(playback.speed)}
          </span>
        }
        triggerAriaLabel="Playback speed"
        triggerClassName="h-7 px-2"
        triggerTitle="Playback speed"
      >
        <div className="space-y-0.5">
          {SPEED_OPTIONS.map((speedOption) => {
            const active = Math.abs(playback.speed - speedOption) < 0.01;
            return (
              <button
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 font-mono text-xs transition-colors",
                  active
                    ? "bg-amber-400/15 font-medium text-amber-300"
                    : "text-zinc-300 hover:bg-zinc-800"
                )}
                key={speedOption}
                onClick={() => {
                  handleSpeedSelect(speedOption);
                }}
                type="button"
              >
                <span>{formatSpeed(speedOption)}</span>
                {active ? <Check className="h-3 w-3 text-amber-400" /> : null}
              </button>
            );
          })}
        </div>
      </PopoverPanel>

      {/* Voice picker */}
      <PopoverPanel
        align="start"
        onOpenChange={setVoiceOpen}
        open={voiceOpen}
        side="top"
        trigger={
          <>
            <Volume2 className="h-3.5 w-3.5 text-amber-400" />
            <span className="max-w-32 truncate">{voiceLabel}</span>
            <ChevronDown className="h-3 w-3 text-zinc-400" />
          </>
        }
        triggerAriaLabel="Select TTS voice"
        triggerClassName="h-7"
        triggerTitle={`Voice: ${voiceLabel} (${PROVIDER_LABELS[playback.providerId]})`}
      >
        <VoicePickerContent
          activeProviderId={playback.providerId}
          activeVoiceId={playback.voiceId}
          isRefreshing={isRefreshingVoices}
          onRefresh={() => {
            handleRefreshVoices();
          }}
          onSelectVoice={(voice) => {
            handleVoiceSelect(voice);
          }}
          voices={voices}
        />
      </PopoverPanel>

      {/* Skip rules popover */}
      <PopoverPanel
        align="start"
        side="top"
        trigger={
          <>
            <Filter className="h-3 w-3 text-zinc-400" />
            <span className="hidden sm:inline">Skip Rules</span>
            {enabledSkipCount > 0 ? (
              <span className="rounded bg-zinc-800 px-1 font-mono text-[10px] text-zinc-300">
                {enabledSkipCount}
              </span>
            ) : null}
            <ChevronDown className="h-3 w-3 text-zinc-400" />
          </>
        }
        triggerAriaLabel="Configure TTS skip rules"
        triggerClassName="h-7"
        triggerTitle="Configure structural skip rules"
      >
        <SkipRulesContent
          hasDocument={hasDoc}
          onChangeRule={(key, value) => {
            handleSkipRuleChange(key, value);
          }}
          rules={skipRules}
        />
      </PopoverPanel>

      {/* Listen Mode toggle */}
      <Button
        aria-label="Toggle Listen Mode"
        aria-pressed={playback.listenMode}
        className={cn(
          "h-7",
          playback.listenMode &&
            "border-amber-400/45 bg-amber-400/15 text-amber-300 hover:bg-amber-400/20"
        )}
        onClick={() => setListenMode(!playback.listenMode)}
        size="xs"
        title="Listen Mode: single-click any sentence on the PDF to read from there"
        variant="outline"
      >
        <Headphones className="h-3 w-3" />
        <span className="hidden md:inline">Listen Mode</span>
      </Button>

      {/* Divider */}
      <div className="h-4 w-px shrink-0 bg-zinc-800" />

      {/* Now reading ticker / error pill */}
      <div className="flex min-w-0 flex-1 items-center">
        <NowReadingTicker
          activeSectionTitle={activeSectionTitle}
          activeSentence={activeSentence}
          error={playback.error}
          hasDoc={hasDoc}
          listenMode={playback.listenMode}
          onJumpToSentence={(pageNumber, sentenceId) =>
            navigateToLocation(pageNumber, sentenceId, true)
          }
          speakingExplanation={playback.speakingExplanation}
        />
      </div>
    </footer>
  );
};
