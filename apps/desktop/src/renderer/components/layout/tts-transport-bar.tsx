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
  Search,
  SkipBack,
  SkipForward,
  Volume2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import {
  Badge,
  Button,
  PopoverPanel,
  ToggleSwitch,
} from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { useTtsStore } from "@/store/tts-store";
import { useWorkspaceStore } from "@/store/workspace-store";

import type {
  SkipRules,
  TtsProviderId,
  VoiceProfile,
} from "../../../shared/types/tts";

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
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "active" | "inactive"
  >("all");

  const filteredVoices = useMemo(() => {
    const q = query.trim().toLowerCase();
    return voices.filter((voice) => {
      const isSelected =
        voice.providerId === activeProviderId && voice.id === activeVoiceId;
      if (statusFilter === "active" && !isSelected) {
        return false;
      }
      if (statusFilter === "inactive" && isSelected) {
        return false;
      }
      if (!q) {
        return true;
      }
      const statusText = isSelected ? "active" : "inactive";
      return (
        voice.name.toLowerCase().includes(q) ||
        voice.id.toLowerCase().includes(q) ||
        voice.language.toLowerCase().includes(q) ||
        PROVIDER_LABELS[voice.providerId].toLowerCase().includes(q) ||
        statusText.includes(q)
      );
    });
  }, [activeProviderId, activeVoiceId, query, statusFilter, voices]);

  const groupedVoices = useMemo(() => {
    const groups = new Map<TtsProviderId, VoiceProfile[]>();
    for (const voice of filteredVoices) {
      const existing = groups.get(voice.providerId);
      if (existing) {
        existing.push(voice);
      } else {
        groups.set(voice.providerId, [voice]);
      }
    }
    return [...groups.entries()];
  }, [filteredVoices]);

  return (
    <div className="w-80">
      <div className="mb-2 flex items-center justify-between border-b border-white/[0.07] pb-2">
        <div>
          <p className="text-foreground text-xs font-semibold">
            TTS Voice &amp; Model
          </p>
          <p className="text-muted-foreground text-[11px]">
            Search local or cloud voices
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

      {/* Search & active/inactive filter */}
      <div className="mb-2 space-y-1.5">
        <div className="flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-1">
          <Search className="text-muted-foreground size-3.5 shrink-0" />
          <input
            aria-label="Search TTS voices"
            className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search voice, language, provider…"
            value={query}
          />
        </div>
        <div className="flex items-center gap-1">
          {(["all", "active", "inactive"] as const).map((tab) => (
            <button
              className={cn(
                "cursor-pointer rounded-full px-2 py-0.5 text-[10px] font-medium capitalize transition-colors",
                statusFilter === tab
                  ? "bg-white/[0.14] text-white"
                  : "text-muted-foreground hover:bg-white/[0.06] hover:text-zinc-200"
              )}
              key={tab}
              onClick={() => setStatusFilter(tab)}
              type="button"
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {groupedVoices.length === 0 ? (
        <div className="text-muted-foreground py-6 text-center text-xs">
          {voices.length === 0
            ? "No voices available yet. Configure a provider in Settings or refresh."
            : `No voices match "${query}".`}
        </div>
      ) : (
        <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
          {groupedVoices.map(([providerId, providerVoices]) => {
            const isLocal = providerVoices[0]?.isLocal ?? false;
            return (
              <div className="space-y-1" key={providerId}>
                <div className="flex items-center justify-between px-1">
                  <span className="text-muted-foreground text-[11px] font-medium">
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
                          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors",
                          isSelected
                            ? "text-foreground bg-white/[0.11]"
                            : "text-foreground/85 hover:bg-white/[0.06]"
                        )}
                        data-model-status={isSelected ? "active" : "inactive"}
                        key={`${voice.providerId}:${voice.id}`}
                        onClick={() => onSelectVoice(voice)}
                        type="button"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">
                            {voice.name}
                          </div>
                          <div className="text-muted-foreground truncate text-[10px]">
                            {voice.language}
                            {voice.gender ? ` · ${voice.gender}` : ""}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-medium",
                              isSelected
                                ? "bg-positive/15 text-positive"
                                : "bg-white/[0.06] text-zinc-400"
                            )}
                          >
                            <span
                              className={cn(
                                "size-1.5 rounded-full",
                                isSelected ? "bg-positive" : "bg-zinc-500"
                              )}
                            />
                            {isSelected ? "Active" : "Inactive"}
                          </span>
                          {isSelected ? (
                            <Check className="text-positive h-3.5 w-3.5 shrink-0" />
                          ) : null}
                        </div>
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
    <div className="border-b border-white/[0.07] pb-2.5">
      <div className="flex items-center justify-between">
        <p className="text-foreground text-xs font-semibold">Skip Rules</p>
        <Badge variant={hasDocument ? "amber" : "default"}>
          {hasDocument ? "This Document" : "Defaults"}
        </Badge>
      </div>
      <p className="text-muted-foreground mt-0.5 text-[11px]">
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

      <div className="ml-3 border-l border-white/[0.08] pl-3">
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
    return <Loader2 className="h-3.5 w-3.5 animate-spin" />;
  }
  if (isPlayingActively) {
    return <Pause className="h-3.5 w-3.5 fill-current" />;
  }
  return <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />;
};

interface NowReadingTickerProps {
  error: string | null;
  speakingExplanation: boolean;
  listenMode: boolean;
  activeSentence: { id: string; pageNumber: number; rawText: string } | null;
  activeSectionTitle: string | null;
  onJumpToSentence: (pageNumber: number, sentenceId: string) => void;
}

const NowReadingTicker = ({
  error,
  speakingExplanation,
  listenMode,
  activeSentence,
  activeSectionTitle,
  onJumpToSentence,
}: NowReadingTickerProps) => {
  if (error) {
    return (
      <div
        className="bg-negative/15 text-negative flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px]"
        title={error}
      >
        <AlertCircle className="h-3 w-3 shrink-0" />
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
        className="group flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-2 py-0.5 text-left text-[11px] transition-colors hover:bg-white/[0.06]"
        onClick={() =>
          onJumpToSentence(activeSentence.pageNumber, activeSentence.id)
        }
        title="Jump to active sentence"
        type="button"
      >
        <span className="bg-warm size-1.5 shrink-0 rounded-full" />
        <span className="text-foreground/80 shrink-0 font-mono text-[10px]">
          p.{activeSentence.pageNumber}
          {activeSectionTitle ? ` · ${activeSectionTitle}` : ""}
        </span>
        <span className="text-muted-foreground group-hover:text-foreground/90 truncate">
          “{activeSentence.rawText}”
        </span>
      </button>
    );
  }

  return (
    <span className="text-muted-foreground truncate text-[11px]">
      {listenMode
        ? "Listen Mode — click any sentence"
        : "⌥+Click any sentence or press Play"}
    </span>
  );
};

export const TtsTransportBar = () => {
  const document = useWorkspaceStore((s) => s.document);
  const audioBarOpen = useWorkspaceStore((s) => s.audioBarOpen);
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

  if (!(document && audioBarOpen)) {
    return null;
  }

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

    try {
      await window.desktop.setDocumentSkipRules(
        document.metadata.documentHash,
        nextRules
      );
    } catch {
      toast.error("Failed to save document skip rules");
    }
  };

  const isPlayingActively = playback.isPlaying && !playback.isPaused;
  const voiceLabel = activeVoice
    ? activeVoice.name
    : playback.voiceId.split(".").pop() || "Default";

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3.5 z-30 flex justify-center px-4 select-none">
      <footer
        aria-label="Audio playback controls"
        className="mac-glass text-foreground pointer-events-auto flex h-11 w-full max-w-[680px] items-center gap-1.5 rounded-full border border-white/[0.12] px-2 shadow-2xl shadow-black/40"
      >
        {/* Transport controls */}
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            aria-label="Previous sentence"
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
          triggerClassName="h-7 px-2.5"
          triggerTitle="Playback speed"
        >
          <div className="space-y-0.5">
            {SPEED_OPTIONS.map((speedOption) => {
              const active = Math.abs(playback.speed - speedOption) < 0.01;
              return (
                <button
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1 font-mono text-xs transition-colors",
                    active
                      ? "text-foreground bg-white/[0.12] font-medium"
                      : "text-muted-foreground hover:text-foreground hover:bg-white/[0.06]"
                  )}
                  key={speedOption}
                  onClick={() => {
                    void handleSpeedSelect(speedOption);
                  }}
                  type="button"
                >
                  <span>{formatSpeed(speedOption)}</span>
                  {active ? (
                    <Check className="text-foreground h-3 w-3" />
                  ) : null}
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
              <Volume2 className="text-muted-foreground h-3 w-3" />
              <span className="max-w-24 truncate text-[11px]">
                {voiceLabel}
              </span>
              <ChevronDown className="text-muted-foreground h-3 w-3" />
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
              void handleRefreshVoices();
            }}
            onSelectVoice={(voice) => {
              void handleVoiceSelect(voice);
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
              <Filter className="text-muted-foreground h-3 w-3" />
              {enabledSkipCount > 0 ? (
                <span className="text-foreground/85 font-mono text-[10px]">
                  {enabledSkipCount}
                </span>
              ) : null}
            </>
          }
          triggerAriaLabel="Configure TTS skip rules"
          triggerClassName="h-7 px-2"
          triggerTitle="Configure structural skip rules"
        >
          <SkipRulesContent
            hasDocument
            onChangeRule={(key, value) => {
              void handleSkipRuleChange(key, value);
            }}
            rules={skipRules}
          />
        </PopoverPanel>

        {/* Listen Mode toggle */}
        <button
          aria-label="Toggle Listen Mode"
          aria-pressed={playback.listenMode}
          className={cn(
            "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors",
            playback.listenMode
              ? "bg-warm/20 text-warm"
              : "text-muted-foreground hover:text-foreground bg-white/[0.06] hover:bg-white/[0.1]"
          )}
          onClick={() => setListenMode(!playback.listenMode)}
          title="Listen Mode: click any sentence to start reading"
          type="button"
        >
          <Headphones className="h-3 w-3" />
          <span className="hidden md:inline">Listen</span>
        </button>

        {/* Hairline separator */}
        <div className="h-4 w-px shrink-0 bg-white/[0.1]" />

        {/* Now reading ticker */}
        <div className="flex min-w-0 flex-1 items-center pr-1">
          <NowReadingTicker
            activeSectionTitle={activeSectionTitle}
            activeSentence={activeSentence}
            error={playback.error}
            listenMode={playback.listenMode}
            onJumpToSentence={(pageNumber, sentenceId) =>
              navigateToLocation(pageNumber, sentenceId, true)
            }
            speakingExplanation={playback.speakingExplanation}
          />
        </div>
      </footer>
    </div>
  );
};
