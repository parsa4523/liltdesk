import {
  CheckCircle2,
  Cpu,
  Download,
  HardDrive,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { toast } from "sonner";

import type {
  DiscoveredLocalModel,
  EmbeddingProfileConfig,
  EmbeddingProviderType,
  LlmProviderType,
  ModelProfileConfig,
} from "../../../shared/types/ai";
import type { CanvasDisplayMode } from "../../../shared/types/canvas";
import type {
  AppSettings,
  ProviderApiKeyId,
  SecretKeyStatus,
} from "../../../shared/types/settings";
import type {
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
  PronunciationEntry,
  SkipRules,
  TtsProviderId,
  VoiceProfile,
} from "../../../shared/types/tts";
import { cn } from "../../lib/cn";
import { useTtsStore } from "../../store/tts-store";
import { useWorkspaceStore } from "../../store/workspace-store";
import {
  Badge,
  Button,
  Input,
  ModalDialog,
  Select,
  ToggleSwitch,
} from "../ui/primitives";

type SettingsTabId = "ai" | "tts" | "models" | "canvas-rag";

const SETTINGS_TABS: readonly {
  id: SettingsTabId;
  label: string;
}[] = [
  { id: "ai", label: "AI & Keys" },
  { id: "tts", label: "TTS & Speech" },
  { id: "models", label: "Model Manager" },
  { id: "canvas-rag", label: "Canvas & RAG" },
];

const LLM_PROVIDER_OPTIONS: readonly {
  value: LlmProviderType;
  label: string;
}[] = [
  { label: "Anthropic", value: "anthropic" },
  { label: "OpenAI", value: "openai" },
  { label: "Google Gemini", value: "google" },
  { label: "OpenRouter", value: "openrouter" },
  { label: "Ollama (Local)", value: "ollama" },
  { label: "LM Studio (Local)", value: "lmstudio" },
  { label: "Custom OpenAI-Compatible", value: "openai-compatible" },
];

const EMBEDDING_PROVIDER_OPTIONS: readonly {
  value: EmbeddingProviderType;
  label: string;
}[] = [
  { label: "Local ONNX (Zero-Setup)", value: "local-onnx" },
  { label: "Ollama (Local)", value: "ollama" },
  { label: "OpenAI", value: "openai" },
  { label: "Google Gemini", value: "google" },
];

const TTS_PROVIDER_OPTIONS: readonly {
  value: TtsProviderId;
  label: string;
}[] = [
  { label: "audio.cpp (Local Kokoro + MMS Aligner)", value: "audio-cpp" },
  { label: "macOS Native Speech (AVSpeechSynthesizer)", value: "macos-native" },
  { label: "ElevenLabs (Cloud, Word Timestamps)", value: "elevenlabs" },
  { label: "Cartesia Sonic (Cloud, Word Timestamps)", value: "cartesia" },
  { label: "OpenAI Speech (Cloud)", value: "openai" },
  { label: "Local OpenAI-Compatible Server", value: "openai-compatible" },
  { label: "Edge TTS (Online)", value: "edge-tts" },
];

const API_KEY_PROVIDERS: readonly {
  id: ProviderApiKeyId;
  label: string;
  placeholder: string;
}[] = [
  { id: "anthropic", label: "Anthropic", placeholder: "sk-ant-..." },
  { id: "openai", label: "OpenAI", placeholder: "sk-..." },
  { id: "google", label: "Google Gemini", placeholder: "AIza..." },
  { id: "openrouter", label: "OpenRouter", placeholder: "sk-or-..." },
  { id: "elevenlabs", label: "ElevenLabs", placeholder: "xi-..." },
  { id: "cartesia", label: "Cartesia", placeholder: "sk_car_..." },
  {
    id: "custom-llm",
    label: "Custom LLM",
    placeholder: "Bearer token (optional)",
  },
  {
    id: "custom-tts",
    label: "Custom TTS",
    placeholder: "Bearer token (optional)",
  },
];

const DEFAULT_SKIP_RULE_FIELDS: readonly {
  key: keyof Omit<SkipRules, "speakMathPlaceholder">;
  label: string;
}[] = [
  { key: "skipHeadersFooters", label: "Skip repeating headers & footers" },
  { key: "skipPageNumbers", label: "Skip standalone page numbers" },
  { key: "skipFootnotes", label: "Skip footnotes" },
  { key: "skipCaptions", label: "Skip figure & table captions" },
  { key: "skipTables", label: "Skip tables" },
  { key: "skipReferences", label: "Skip references / bibliography" },
  { key: "skipCodeAndMath", label: "Skip code blocks / raw equations" },
];

const COMMA_SPLIT_REGEX = /\s*,\s*/u;

const isNonCommercialLicense = (license: string): boolean =>
  license.toUpperCase().includes("NC");

const formatMb = (bytes: number): string =>
  `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

interface SettingsSectionProps {
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}

const SettingsSection = ({
  title,
  description,
  action,
  children,
}: SettingsSectionProps) => (
  <section className="space-y-3 rounded-xl border border-zinc-800/90 bg-zinc-900/45 p-4">
    <div className="flex items-start justify-between gap-3">
      <div>
        <h3 className="text-xs font-semibold tracking-wide text-zinc-100 uppercase">
          {title}
        </h3>
        {description ? (
          <p className="mt-0.5 text-[11px] text-zinc-400">{description}</p>
        ) : null}
      </div>
      {action}
    </div>
    {children}
  </section>
);

interface ModelProfileEditorProps {
  idPrefix: string;
  title: string;
  subtitle: string;
  profile: ModelProfileConfig;
  onChange: (next: ModelProfileConfig) => void;
}

const ModelProfileEditor = ({
  idPrefix,
  title,
  subtitle,
  profile,
  onChange,
}: ModelProfileEditorProps) => (
  <div className="space-y-3 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
    <div>
      <div className="text-xs font-medium text-zinc-100">{title}</div>
      <div className="text-[11px] text-zinc-400">{subtitle}</div>
    </div>

    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      <div className="space-y-1">
        <label
          className="block text-[11px] text-zinc-400"
          htmlFor={`${idPrefix}-provider`}
        >
          Provider
        </label>
        <Select
          id={`${idPrefix}-provider`}
          onChange={(event) =>
            onChange({
              ...profile,
              provider: event.target.value as LlmProviderType,
            })
          }
          value={profile.provider}
        >
          {LLM_PROVIDER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </Select>
      </div>

      <div className="space-y-1">
        <label
          className="block text-[11px] text-zinc-400"
          htmlFor={`${idPrefix}-model`}
        >
          Model ID
        </label>
        <Input
          id={`${idPrefix}-model`}
          onChange={(event) =>
            onChange({ ...profile, modelId: event.target.value })
          }
          placeholder="e.g. claude-sonnet-4-20250514"
          value={profile.modelId}
        />
      </div>

      <div className="space-y-1 sm:col-span-2">
        <label
          className="block text-[11px] text-zinc-400"
          htmlFor={`${idPrefix}-baseurl`}
        >
          Custom Base URL (optional)
        </label>
        <Input
          id={`${idPrefix}-baseurl`}
          onChange={(event) =>
            onChange({
              ...profile,
              baseUrl: event.target.value.trim() || undefined,
            })
          }
          placeholder="http://127.0.0.1:11434/v1"
          value={profile.baseUrl ?? ""}
        />
      </div>
    </div>

    <ToggleSwitch
      checked={profile.supportsVision}
      description="Allow sending PDF page crops and canvas snapshots to this model"
      id={`${idPrefix}-vision`}
      label="Supports vision inputs"
      onCheckedChange={(supportsVision) =>
        onChange({ ...profile, supportsVision })
      }
    />
  </div>
);

interface EmbeddingProfileEditorProps {
  profile: EmbeddingProfileConfig;
  onChange: (next: EmbeddingProfileConfig) => void;
}

const EmbeddingProfileEditor = ({
  profile,
  onChange,
}: EmbeddingProfileEditorProps) => (
  <div className="space-y-3 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
    <div>
      <div className="text-xs font-medium text-zinc-100">
        Embeddings (Hybrid RAG)
      </div>
      <div className="text-[11px] text-zinc-400">
        Used for semantic vector retrieval alongside BM25 lexical search
      </div>
    </div>

    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
      <div className="space-y-1">
        <label
          className="block text-[11px] text-zinc-400"
          htmlFor="embed-provider"
        >
          Provider
        </label>
        <Select
          id="embed-provider"
          onChange={(event) =>
            onChange({
              ...profile,
              provider: event.target.value as EmbeddingProviderType,
            })
          }
          value={profile.provider}
        >
          {EMBEDDING_PROVIDER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </Select>
      </div>

      <div className="space-y-1">
        <label
          className="block text-[11px] text-zinc-400"
          htmlFor="embed-model"
        >
          Model ID
        </label>
        <Input
          id="embed-model"
          onChange={(event) =>
            onChange({ ...profile, modelId: event.target.value })
          }
          placeholder="Xenova/bge-small-en-v1.5"
          value={profile.modelId}
        />
      </div>

      <div className="space-y-1">
        <label className="block text-[11px] text-zinc-400" htmlFor="embed-dims">
          Dimensions
        </label>
        <Input
          id="embed-dims"
          min={64}
          onChange={(event) => {
            const parsed = Math.trunc(Number(event.target.value));
            if (!Number.isNaN(parsed) && parsed > 0) {
              onChange({ ...profile, dimensions: parsed });
            }
          }}
          type="number"
          value={profile.dimensions}
        />
      </div>

      <div className="space-y-1 sm:col-span-3">
        <label
          className="block text-[11px] text-zinc-400"
          htmlFor="embed-baseurl"
        >
          Custom Base URL (optional)
        </label>
        <Input
          id="embed-baseurl"
          onChange={(event) =>
            onChange({
              ...profile,
              baseUrl: event.target.value.trim() || undefined,
            })
          }
          placeholder="http://127.0.0.1:11434"
          value={profile.baseUrl ?? ""}
        />
      </div>
    </div>
  </div>
);

interface ApiKeysSectionProps {
  secretStatuses: SecretKeyStatus;
  onSaveKey: (provider: ProviderApiKeyId, value: string) => Promise<void>;
  onDeleteKey: (provider: ProviderApiKeyId) => Promise<void>;
}

const ApiKeysSection = ({
  secretStatuses,
  onSaveKey,
  onDeleteKey,
}: ApiKeysSectionProps) => {
  const [drafts, setDrafts] = useState<
    Partial<Record<ProviderApiKeyId, string>>
  >({});
  const [busyProvider, setBusyProvider] = useState<ProviderApiKeyId | null>(
    null
  );

  const handleSave = async (provider: ProviderApiKeyId) => {
    const value = (drafts[provider] ?? "").trim();
    if (!value) {
      toast.error("Enter an API key before saving");
      return;
    }
    setBusyProvider(provider);
    try {
      await onSaveKey(provider, value);
      setDrafts((prev) => ({ ...prev, [provider]: "" }));
    } finally {
      setBusyProvider(null);
    }
  };

  const handleDelete = async (provider: ProviderApiKeyId) => {
    setBusyProvider(provider);
    try {
      await onDeleteKey(provider);
      setDrafts((prev) => ({ ...prev, [provider]: "" }));
    } finally {
      setBusyProvider(null);
    }
  };

  return (
    <SettingsSection
      description="Stored encrypted via Electron safeStorage (macOS Keychain). Saved keys are never shown back in plaintext."
      title="API Keys (Keychain)"
    >
      <div className="space-y-2">
        {API_KEY_PROVIDERS.map((entry) => {
          const isSaved = secretStatuses[entry.id];
          const isBusy = busyProvider === entry.id;
          const draft = drafts[entry.id] ?? "";
          return (
            <div
              className="flex flex-col gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 sm:flex-row sm:items-center"
              key={entry.id}
            >
              <div className="flex min-w-44 items-center justify-between gap-2 sm:flex-col sm:items-start sm:gap-1">
                <label
                  className="flex items-center gap-1.5 text-xs font-medium text-zinc-200"
                  htmlFor={`secret-${entry.id}`}
                >
                  <KeyRound className="h-3.5 w-3.5 text-zinc-400" />
                  {entry.label}
                </label>
                {isSaved ? (
                  <Badge variant="emerald">
                    <CheckCircle2 className="h-3 w-3" />
                    Saved in Keychain
                  </Badge>
                ) : (
                  <span className="text-[10px] text-zinc-500">Not set</span>
                )}
              </div>

              <div className="flex flex-1 items-center gap-1.5">
                <Input
                  autoComplete="off"
                  id={`secret-${entry.id}`}
                  onChange={(event) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [entry.id]: event.target.value,
                    }))
                  }
                  placeholder={
                    isSaved
                      ? "Enter new key to replace saved value…"
                      : entry.placeholder
                  }
                  type="password"
                  value={draft}
                />
                <Button
                  disabled={isBusy || draft.trim().length === 0}
                  onClick={() => {
                    handleSave(entry.id);
                  }}
                  size="sm"
                  variant="secondary"
                >
                  {isBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    "Save"
                  )}
                </Button>
                {isSaved ? (
                  <Button
                    aria-label={`Remove ${entry.label} API key`}
                    disabled={isBusy}
                    onClick={() => {
                      handleDelete(entry.id);
                    }}
                    size="sm"
                    variant="danger"
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </SettingsSection>
  );
};

interface AiAndKeysTabProps {
  settings: AppSettings;
  secretStatuses: SecretKeyStatus;
  discoveredModels: DiscoveredLocalModel[];
  isDiscovering: boolean;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onDiscoverLocal: () => Promise<void>;
  onSaveKey: (provider: ProviderApiKeyId, value: string) => Promise<void>;
  onDeleteKey: (provider: ProviderApiKeyId) => Promise<void>;
}

const AiAndKeysTab = ({
  settings,
  secretStatuses,
  discoveredModels,
  isDiscovering,
  onUpdateSettings,
  onDiscoverLocal,
  onSaveKey,
  onDeleteKey,
}: AiAndKeysTabProps) => {
  const applyDiscoveredModel = (
    model: DiscoveredLocalModel,
    target: "chat" | "vision" | "embedding"
  ) => {
    if (target === "embedding") {
      onUpdateSettings({
        embeddingModel: {
          ...settings.embeddingModel,
          baseUrl: model.baseUrl,
          modelId: model.modelId,
          provider: "ollama",
        },
      });
      toast.success(`Embeddings set to ${model.modelId}`);
      return;
    }

    const nextProfile: ModelProfileConfig = {
      ...(target === "chat" ? settings.chatModel : settings.visionModel),
      baseUrl: model.baseUrl,
      modelId: model.modelId,
      provider: model.provider,
    };

    if (target === "chat") {
      onUpdateSettings({ chatModel: nextProfile });
      toast.success(`Chat model set to ${model.modelId}`);
    } else {
      onUpdateSettings({ visionModel: nextProfile });
      toast.success(`Vision model set to ${model.modelId}`);
    }
  };

  return (
    <div className="space-y-4">
      <SettingsSection
        action={
          <Button
            disabled={isDiscovering}
            onClick={() => {
              onDiscoverLocal();
            }}
            size="sm"
            variant="outline"
          >
            {isDiscovering ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-amber-400" />
            )}
            Discover Local Models
          </Button>
        }
        description="Configure independent Chat, Vision, and Embedding profiles, or auto-discover local Ollama / LM Studio models."
        title="Model Profiles"
      >
        {discoveredModels.length > 0 ? (
          <div className="space-y-1.5 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3">
            <div className="text-[11px] font-medium text-amber-300">
              Discovered Local Models ({discoveredModels.length}) — Click to
              apply:
            </div>
            <div className="flex flex-wrap gap-1.5">
              {discoveredModels.map((model) => (
                <div
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900/90 px-2 py-1 text-[11px]"
                  key={`${model.provider}:${model.modelId}`}
                >
                  <Badge variant="default">{model.provider}</Badge>
                  <span className="font-mono text-zinc-200">
                    {model.modelId}
                  </span>
                  {model.isEmbedding ? (
                    <Button
                      onClick={() => applyDiscoveredModel(model, "embedding")}
                      size="xs"
                      variant="ghost"
                    >
                      Use Embed
                    </Button>
                  ) : (
                    <>
                      <Button
                        onClick={() => applyDiscoveredModel(model, "chat")}
                        size="xs"
                        variant="ghost"
                      >
                        Chat
                      </Button>
                      <Button
                        onClick={() => applyDiscoveredModel(model, "vision")}
                        size="xs"
                        variant="ghost"
                      >
                        Vision
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <div className="space-y-3">
          <ModelProfileEditor
            idPrefix="chat-model"
            onChange={(chatModel) => {
              onUpdateSettings({ chatModel });
            }}
            profile={settings.chatModel}
            subtitle="Primary model for document Q&A, tool execution, and canvas generation"
            title="Chat / Reasoning"
          />

          <ModelProfileEditor
            idPrefix="vision-model"
            onChange={(visionModel) => {
              onUpdateSettings({ visionModel });
            }}
            profile={settings.visionModel}
            subtitle="Used for inspecting figures, equations, plots, and canvas sketches"
            title="Vision"
          />

          <EmbeddingProfileEditor
            onChange={(embeddingModel) => {
              onUpdateSettings({ embeddingModel });
            }}
            profile={settings.embeddingModel}
          />
        </div>
      </SettingsSection>

      <ApiKeysSection
        onDeleteKey={onDeleteKey}
        onSaveKey={onSaveKey}
        secretStatuses={secretStatuses}
      />
    </div>
  );
};

interface PronunciationDictionaryEditorProps {
  entries: PronunciationEntry[];
  onChange: (entries: PronunciationEntry[]) => void;
}

const PronunciationDictionaryEditor = ({
  entries,
  onChange,
}: PronunciationDictionaryEditorProps) => {
  const [term, setTerm] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);

  const handleAdd = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTerm = term.trim();
    const trimmedReplacement = replacement.trim();
    if (!trimmedTerm || !trimmedReplacement) {
      return;
    }
    const nextEntry: PronunciationEntry = {
      caseSensitive,
      id: `pron_${crypto.randomUUID().slice(0, 8)}`,
      replacement: trimmedReplacement,
      term: trimmedTerm,
    };
    onChange([...entries, nextEntry]);
    setTerm("");
    setReplacement("");
    setCaseSensitive(false);
  };

  const handleToggleCase = (entryId: string, nextCaseSensitive: boolean) => {
    onChange(
      entries.map((entry) =>
        entry.id === entryId
          ? { ...entry, caseSensitive: nextCaseSensitive }
          : entry
      )
    );
  };

  const handleDelete = (entryId: string) => {
    onChange(entries.filter((entry) => entry.id !== entryId));
  };

  return (
    <SettingsSection
      description="Map technical jargon, acronyms, and homographs to spoken forms used for synthesis and forced alignment."
      title="Pronunciation Dictionary"
    >
      <div className="overflow-hidden rounded-lg border border-zinc-800/90">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-zinc-800 bg-zinc-950/80 text-[11px] text-zinc-400">
            <tr>
              <th className="px-3 py-2 font-medium">Term</th>
              <th className="px-3 py-2 font-medium">Spoken Replacement</th>
              <th className="px-3 py-2 font-medium">Case-Sensitive</th>
              <th className="w-12 px-3 py-2 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70 bg-zinc-950/40">
            {entries.length === 0 ? (
              <tr>
                <td className="px-3 py-4 text-center text-zinc-500" colSpan={4}>
                  No pronunciation rules yet. Add one below.
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="px-3 py-2 font-mono text-zinc-100">
                    {entry.term}
                  </td>
                  <td className="px-3 py-2 text-zinc-300">
                    {entry.replacement}
                  </td>
                  <td className="px-3 py-2">
                    <ToggleSwitch
                      ariaLabel={`Case-sensitive match for ${entry.term}`}
                      checked={entry.caseSensitive}
                      onCheckedChange={(checked) =>
                        handleToggleCase(entry.id, checked)
                      }
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button
                      aria-label={`Delete pronunciation rule for ${entry.term}`}
                      onClick={() => handleDelete(entry.id)}
                      size="icon"
                      variant="ghost"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-zinc-400 hover:text-rose-400" />
                    </Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <form
        className="flex flex-col gap-2 rounded-lg border border-zinc-800/70 bg-zinc-950/50 p-2.5 sm:flex-row sm:items-center"
        onSubmit={handleAdd}
      >
        <Input
          aria-label="New pronunciation term"
          onChange={(event) => setTerm(event.target.value)}
          placeholder="Term (e.g. LoRA)"
          value={term}
        />
        <Input
          aria-label="Spoken replacement"
          onChange={(event) => setReplacement(event.target.value)}
          placeholder="Spoken as (e.g. law-rah)"
          value={replacement}
        />
        <div className="flex shrink-0 items-center gap-2">
          <ToggleSwitch
            ariaLabel="Case-sensitive new rule"
            checked={caseSensitive}
            id="pron-new-case"
            label="Aa"
            onCheckedChange={setCaseSensitive}
          />
          <Button
            disabled={!term.trim() || !replacement.trim()}
            size="sm"
            type="submit"
            variant="primary"
          >
            <Plus className="h-3.5 w-3.5" />
            Add
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
};

interface TtsAndSpeechTabProps {
  settings: AppSettings;
  voices: VoiceProfile[];
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onClearTtsCache: () => Promise<void>;
  isClearingCache: boolean;
}

const TtsAndSpeechTab = ({
  settings,
  voices,
  onUpdateSettings,
  onClearTtsCache,
  isClearingCache,
}: TtsAndSpeechTabProps) => {
  const { tts } = settings;
  const providerVoices = voices.filter((v) => v.providerId === tts.providerId);

  const updateTts = (patch: Partial<AppSettings["tts"]>) => {
    onUpdateSettings({
      tts: {
        ...tts,
        ...patch,
      },
    });
  };

  const updateDefaultSkipRule = <K extends keyof SkipRules>(
    key: K,
    value: SkipRules[K]
  ) => {
    updateTts({
      defaultSkipRules: {
        ...tts.defaultSkipRules,
        [key]: value,
      },
    });
  };

  return (
    <div className="space-y-4">
      <SettingsSection
        description="Choose your default speech provider, local server endpoints, and disk cache cap."
        title="Default Speech Provider & Runtimes"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="tts-provider"
            >
              Default Provider
            </label>
            <Select
              id="tts-provider"
              onChange={(event) => {
                const nextProvider = event.target.value as TtsProviderId;
                const firstVoice = voices.find(
                  (v) => v.providerId === nextProvider
                );
                updateTts({
                  providerId: nextProvider,
                  voiceId: firstVoice ? firstVoice.id : tts.voiceId,
                });
              }}
              value={tts.providerId}
            >
              {TTS_PROVIDER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="tts-voice"
            >
              Default Voice
            </label>
            {providerVoices.length > 0 ? (
              <Select
                id="tts-voice"
                onChange={(event) => updateTts({ voiceId: event.target.value })}
                value={tts.voiceId}
              >
                {providerVoices.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.name} ({voice.language})
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                id="tts-voice"
                onChange={(event) => updateTts({ voiceId: event.target.value })}
                placeholder="Voice ID"
                value={tts.voiceId}
              />
            )}
          </div>

          <div className="space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="tts-openai-url"
            >
              Local OpenAI-Compatible Server URL
            </label>
            <Input
              id="tts-openai-url"
              onChange={(event) =>
                updateTts({ openAiCompatibleBaseUrl: event.target.value })
              }
              placeholder="http://127.0.0.1:8880/v1"
              value={tts.openAiCompatibleBaseUrl}
            />
          </div>

          <div className="space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="tts-openai-model"
            >
              Local Server Model
            </label>
            <Input
              id="tts-openai-model"
              onChange={(event) =>
                updateTts({ openAiCompatibleModel: event.target.value })
              }
              placeholder="kokoro"
              value={tts.openAiCompatibleModel}
            />
          </div>

          <div className="space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="tts-audiocpp-port"
            >
              audio.cpp Sidecar Port
            </label>
            <Input
              id="tts-audiocpp-port"
              max={65_535}
              min={1024}
              onChange={(event) => {
                const parsed = Math.trunc(Number(event.target.value));
                if (!Number.isNaN(parsed)) {
                  updateTts({ audioCppPort: parsed });
                }
              }}
              type="number"
              value={tts.audioCppPort}
            />
          </div>

          <div className="space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="tts-audiocpp-bin"
            >
              audio.cpp Binary Path (optional override)
            </label>
            <Input
              id="tts-audiocpp-bin"
              onChange={(event) =>
                updateTts({
                  audioCppBinaryPath: event.target.value.trim() || undefined,
                })
              }
              placeholder="Bundled audiocpp_server"
              value={tts.audioCppBinaryPath ?? ""}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-zinc-800/80 pt-3">
          <div className="w-48 space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="tts-cache-mb"
            >
              Disk Cache Limit (MB)
            </label>
            <Input
              id="tts-cache-mb"
              min={64}
              onChange={(event) => {
                const parsed = Math.trunc(Number(event.target.value));
                if (!Number.isNaN(parsed) && parsed > 0) {
                  updateTts({ diskCacheLimitMb: parsed });
                }
              }}
              type="number"
              value={tts.diskCacheLimitMb}
            />
          </div>

          <Button
            disabled={isClearingCache}
            onClick={() => {
              onClearTtsCache();
            }}
            size="sm"
            variant="danger"
          >
            {isClearingCache ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            Clear TTS Cache
          </Button>
        </div>
      </SettingsSection>

      <SettingsSection
        description="Control how synchronized audio interacts when you interrupt to ask the AI companion a question."
        title="Ask & Resume"
      >
        <div className="space-y-3">
          <ToggleSwitch
            checked={tts.askAndResumeEnabled}
            description="Automatically pause PDF reading when you submit a question to the AI companion, and resume afterward"
            id="tts-ask-resume"
            label="Pause audio when asking AI"
            onCheckedChange={(askAndResumeEnabled) =>
              updateTts({ askAndResumeEnabled })
            }
          />
          <ToggleSwitch
            checked={tts.speakExplanationsAloud}
            description="Synthesize and speak the AI assistant's answer aloud before resuming the document"
            id="tts-speak-explanations"
            label="Read AI explanations aloud"
            onCheckedChange={(speakExplanationsAloud) =>
              updateTts({ speakExplanationsAloud })
            }
          />
        </div>
      </SettingsSection>

      <SettingsSection
        description="Applied as initial defaults whenever you open a new PDF (can be overridden per document in the transport bar)."
        title="Global Default Skip Rules"
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {DEFAULT_SKIP_RULE_FIELDS.map((field) => (
            <ToggleSwitch
              checked={tts.defaultSkipRules[field.key]}
              id={`default-skip-${field.key}`}
              key={field.key}
              label={field.label}
              onCheckedChange={(checked) =>
                updateDefaultSkipRule(field.key, checked)
              }
            />
          ))}
          <ToggleSwitch
            checked={tts.defaultSkipRules.speakMathPlaceholder}
            disabled={!tts.defaultSkipRules.skipCodeAndMath}
            id="default-skip-speakMathPlaceholder"
            label="Speak equation placeholder"
            onCheckedChange={(checked) =>
              updateDefaultSkipRule("speakMathPlaceholder", checked)
            }
          />
        </div>
      </SettingsSection>

      <PronunciationDictionaryEditor
        entries={tts.pronunciationDictionary}
        onChange={(pronunciationDictionary) =>
          updateTts({ pronunciationDictionary })
        }
      />
    </div>
  );
};

interface ModelProgressBannerProps {
  progress: ModelDownloadProgress | undefined;
}

const isProgressActive = (
  progress: ModelDownloadProgress | undefined
): boolean =>
  progress?.status === "downloading" ||
  progress?.status === "verifying" ||
  progress?.status === "converting";

const ModelProgressBanner = ({ progress }: ModelProgressBannerProps) => {
  if (!progress) {
    return null;
  }

  if (isProgressActive(progress)) {
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-amber-300 capitalize">
            {progress.message ?? progress.status}
          </span>
          <span className="font-mono text-zinc-400">
            {Math.round(progress.percent)}%
            {progress.totalBytes > 0
              ? ` (${formatMb(progress.bytesDownloaded)} / ${formatMb(progress.totalBytes)})`
              : ""}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className="h-full rounded-full bg-amber-400 transition-all duration-200"
            style={{
              width: `${Math.max(2, Math.min(100, progress.percent))}%`,
            }}
          />
        </div>
      </div>
    );
  }

  if (progress.status === "error" && progress.message) {
    return (
      <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
        Download error: {progress.message}
      </div>
    );
  }

  return null;
};

interface LocalModelCardProps {
  model: LocalModelInfo;
  progress: ModelDownloadProgress | undefined;
  isBusy: boolean;
  onDownload: (modelId: LocalModelId) => void;
  onDelete: (modelId: LocalModelId) => void;
}

const LocalModelCard = ({
  model,
  progress,
  isBusy,
  onDownload,
  onDelete,
}: LocalModelCardProps) => {
  const nonCommercial = isNonCommercialLicense(model.license);
  const disabled = isBusy || isProgressActive(progress);

  return (
    <div className="space-y-2.5 rounded-lg border border-zinc-800/90 bg-zinc-950/60 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-zinc-100">
              {model.name}
            </span>
            <Badge variant="default">{model.category.toUpperCase()}</Badge>
            <Badge variant="default">{model.sizeMb} MB</Badge>
            <Badge variant={nonCommercial ? "rose" : "sky"}>
              {nonCommercial ? <ShieldAlert className="h-3 w-3" /> : null}
              {model.license}
            </Badge>
            {model.installed ? (
              <Badge variant="emerald">
                <CheckCircle2 className="h-3 w-3" />
                Installed
              </Badge>
            ) : null}
          </div>

          <p className="text-[11px] leading-relaxed text-zinc-400">
            {model.description}
          </p>

          {nonCommercial ? (
            <p className="text-[11px] text-rose-300/90">
              Non-commercial license ({model.license}) — personal & research use
              only. Converted locally on first download.
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {model.installed ? (
            <Button
              disabled={disabled}
              onClick={() => onDelete(model.id)}
              size="sm"
              variant="danger"
            >
              {disabled ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              Delete
            </Button>
          ) : (
            <Button
              disabled={disabled}
              onClick={() => onDownload(model.id)}
              size="sm"
              variant="primary"
            >
              {disabled ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Download
            </Button>
          )}
        </div>
      </div>

      <ModelProgressBanner progress={progress} />
    </div>
  );
};

interface ModelManagerTabProps {
  models: LocalModelInfo[];
  downloadProgress: Partial<Record<LocalModelId, ModelDownloadProgress>>;
  isRefreshing: boolean;
  onRefresh: () => Promise<void>;
  onDownload: (modelId: LocalModelId) => Promise<void>;
  onDelete: (modelId: LocalModelId) => Promise<void>;
}

const ModelManagerTab = ({
  models,
  downloadProgress,
  isRefreshing,
  onRefresh,
  onDownload,
  onDelete,
}: ModelManagerTabProps) => {
  const [busyModels, setBusyModels] = useState<Set<LocalModelId>>(new Set());

  const runModelAction = async (
    modelId: LocalModelId,
    action: () => Promise<void>
  ) => {
    setBusyModels((prev) => new Set(prev).add(modelId));
    try {
      await action();
    } finally {
      setBusyModels((prev) => {
        const next = new Set(prev);
        next.delete(modelId);
        return next;
      });
    }
  };

  return (
    <div className="space-y-4">
      <SettingsSection
        action={
          <Button
            disabled={isRefreshing}
            onClick={() => {
              onRefresh();
            }}
            size="sm"
            variant="outline"
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
            />
            Refresh
          </Button>
        }
        description="Download and manage offline neural TTS voices, forced alignment checkpoints, and local ONNX embedding models."
        title="Local Models"
      >
        {models.length === 0 ? (
          <div className="py-8 text-center text-xs text-zinc-400">
            No local model definitions loaded. Click Refresh to query the Model
            Manager.
          </div>
        ) : (
          <div className="space-y-2.5">
            {models.map((model) => (
              <LocalModelCard
                isBusy={busyModels.has(model.id)}
                key={model.id}
                model={model}
                onDelete={(id) => {
                  runModelAction(id, () => onDelete(id));
                }}
                onDownload={(id) => {
                  runModelAction(id, () => onDownload(id));
                }}
                progress={downloadProgress[model.id]}
              />
            ))}
          </div>
        )}
      </SettingsSection>
    </div>
  );
};

interface CanvasAndRagTabProps {
  settings: AppSettings;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
}

const CanvasAndRagTab = ({
  settings,
  onUpdateSettings,
}: CanvasAndRagTabProps) => {
  const [languagesInput, setLanguagesInput] = useState(
    settings.ocr.languages.join(", ")
  );

  useEffect(() => {
    setLanguagesInput(settings.ocr.languages.join(", "));
  }, [settings.ocr.languages]);

  const commitLanguages = () => {
    const parsed = languagesInput
      .split(COMMA_SPLIT_REGEX)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const nextLanguages = parsed.length > 0 ? parsed : ["en-US"];
    onUpdateSettings({
      ocr: {
        ...settings.ocr,
        languages: nextLanguages,
      },
    });
  };

  return (
    <div className="space-y-4">
      <SettingsSection
        description="Configure how the on-demand Concept Canvas appears when you toggle it or when the AI draws diagrams."
        title="Concept Canvas"
      >
        <div className="space-y-3">
          <div className="max-w-xs space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="canvas-reveal-mode"
            >
              Preferred Reveal Mode
            </label>
            <Select
              id="canvas-reveal-mode"
              onChange={(event) => {
                onUpdateSettings({
                  canvas: {
                    ...settings.canvas,
                    preferredRevealMode: event.target
                      .value as CanvasDisplayMode,
                  },
                });
              }}
              value={settings.canvas.preferredRevealMode}
            >
              <option value="floating">Floating Overlay (Default)</option>
              <option value="docked">Docked Split Pane</option>
              <option value="detached">Detached Window</option>
            </Select>
          </div>

          <ToggleSwitch
            checked={settings.canvas.autoRevealOnAiWrite}
            description="Automatically surface the Concept Canvas whenever the AI agent creates or edits a diagram"
            id="canvas-auto-reveal"
            label="Auto-reveal canvas on AI write"
            onCheckedChange={(autoRevealOnAiWrite) => {
              onUpdateSettings({
                canvas: {
                  ...settings.canvas,
                  autoRevealOnAiWrite,
                },
              });
            }}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        description="Control lazy hybrid BM25 + vector indexing and @mastra/rag post-retrieval reranking."
        title="Hybrid RAG Indexing"
      >
        <div className="space-y-3">
          <ToggleSwitch
            checked={settings.rag.autoIndexOnFirstAiUse}
            description="Keep PDF opening instant; build the hybrid search index in the background on first AI query"
            id="rag-lazy-index"
            label="Lazy auto-index on first AI use"
            onCheckedChange={(autoIndexOnFirstAiUse) => {
              onUpdateSettings({
                rag: {
                  ...settings.rag,
                  autoIndexOnFirstAiUse,
                },
              });
            }}
          />

          <div className="max-w-xs space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="rag-page-threshold"
            >
              Auto-disable indexing for books longer than (pages)
            </label>
            <Input
              id="rag-page-threshold"
              min={20}
              onChange={(event) => {
                const parsed = Math.trunc(Number(event.target.value));
                if (!Number.isNaN(parsed) && parsed > 0) {
                  onUpdateSettings({
                    rag: {
                      ...settings.rag,
                      disableByDefaultOverPages: parsed,
                    },
                  });
                }
              }}
              type="number"
              value={settings.rag.disableByDefaultOverPages}
            />
          </div>

          <ToggleSwitch
            checked={settings.rag.enableRerank}
            description="Re-score hybrid retrieval candidates with @mastra/rag reranking for higher precision"
            id="rag-rerank"
            label="Enable @mastra/rag reranking"
            onCheckedChange={(enableRerank) => {
              onUpdateSettings({
                rag: {
                  ...settings.rag,
                  enableRerank,
                },
              });
            }}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        description="Automatically run Tier 1 local bounding-box OCR (Apple Vision on macOS) on scanned or image-only PDF pages."
        title="Local OCR"
      >
        <div className="space-y-3">
          <ToggleSwitch
            checked={settings.ocr.enabled}
            description="Detect pages with sparse or garbled text and recognize sentence bounding boxes locally"
            id="ocr-enabled"
            label="Enable local OCR for scanned pages"
            onCheckedChange={(enabled) => {
              onUpdateSettings({
                ocr: {
                  ...settings.ocr,
                  enabled,
                },
              });
            }}
          />

          <div className="max-w-sm space-y-1">
            <label
              className="block text-[11px] text-zinc-400"
              htmlFor="ocr-languages"
            >
              OCR Languages (comma-separated BCP-47 tags)
            </label>
            <Input
              disabled={!settings.ocr.enabled}
              id="ocr-languages"
              onBlur={commitLanguages}
              onChange={(event) => setLanguagesInput(event.target.value)}
              placeholder="en-US, fr-FR, de-DE"
              value={languagesInput}
            />
          </div>
        </div>
      </SettingsSection>
    </div>
  );
};

const TabIcon = ({ tabId }: { tabId: SettingsTabId }) => {
  switch (tabId) {
    case "ai": {
      return <Sparkles className="h-3.5 w-3.5" />;
    }
    case "tts": {
      return <Volume2 className="h-3.5 w-3.5" />;
    }
    case "models": {
      return <HardDrive className="h-3.5 w-3.5" />;
    }
    case "canvas-rag": {
      return <Layers className="h-3.5 w-3.5" />;
    }
    default: {
      return <Cpu className="h-3.5 w-3.5" />;
    }
  }
};

export const SettingsDialog = () => {
  const open = useWorkspaceStore((s) => s.settingsOpen);
  const setOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const settings = useWorkspaceStore((s) => s.settings);
  const setSettings = useWorkspaceStore((s) => s.setSettings);
  const secretStatuses = useWorkspaceStore((s) => s.secretStatuses);
  const setSecretStatuses = useWorkspaceStore((s) => s.setSecretStatuses);
  const discoveredLocalModels = useWorkspaceStore(
    (s) => s.discoveredLocalModels
  );
  const setDiscoveredLocalModels = useWorkspaceStore(
    (s) => s.setDiscoveredLocalModels
  );

  const voices = useTtsStore((s) => s.voices);
  const setVoices = useTtsStore((s) => s.setVoices);
  const setVoice = useTtsStore((s) => s.setVoice);
  const localModels = useTtsStore((s) => s.localModels);
  const setLocalModels = useTtsStore((s) => s.setLocalModels);
  const downloadProgress = useTtsStore((s) => s.downloadProgress);

  const [activeTab, setActiveTab] = useState<SettingsTabId>("ai");
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);
  const [isClearingCache, setIsClearingCache] = useState(false);

  // Sync fresh statuses when opening Settings
  useEffect(() => {
    if (!open) {
      return;
    }
    const hydrate = async () => {
      try {
        const [statuses, models] = await Promise.all([
          window.desktop.getSecretStatuses(),
          window.desktop.listLocalModels(),
        ]);
        setSecretStatuses(statuses);
        setLocalModels(models);
      } catch {
        // Keep existing cached store values
      }
    };
    hydrate();
  }, [open, setSecretStatuses, setLocalModels]);

  const handleUpdateSettings = async (partial: Partial<AppSettings>) => {
    try {
      const updated = await window.desktop.updateSettings(partial);
      setSettings(updated);
      if (partial.tts) {
        setVoice(updated.tts.providerId, updated.tts.voiceId);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to save settings";
      toast.error(message);
    }
  };

  const handleDiscoverLocal = async () => {
    setIsDiscovering(true);
    try {
      const models = await window.desktop.discoverLocalModels();
      setDiscoveredLocalModels(models);
      if (models.length === 0) {
        toast.info("No running Ollama or LM Studio models found on localhost.");
      } else {
        toast.success(`Discovered ${models.length} local model(s)`);
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to discover local models";
      toast.error(message);
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleSaveKey = async (provider: ProviderApiKeyId, value: string) => {
    try {
      await window.desktop.setSecretKey(provider, value);
      const statuses = await window.desktop.getSecretStatuses();
      setSecretStatuses(statuses);
      const refreshedVoices = await window.desktop.listVoices();
      setVoices(refreshedVoices);
      toast.success("API key saved securely in Keychain");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to save API key";
      toast.error(message);
    }
  };

  const handleDeleteKey = async (provider: ProviderApiKeyId) => {
    try {
      await window.desktop.deleteSecretKey(provider);
      const statuses = await window.desktop.getSecretStatuses();
      setSecretStatuses(statuses);
      toast.success("API key removed from Keychain");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to remove API key";
      toast.error(message);
    }
  };

  const handleClearTtsCache = async () => {
    setIsClearingCache(true);
    try {
      await window.desktop.clearTtsCache();
      toast.success("TTS audio cache cleared");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to clear TTS cache";
      toast.error(message);
    } finally {
      setIsClearingCache(false);
    }
  };

  const handleRefreshModels = async () => {
    setIsRefreshingModels(true);
    try {
      const models = await window.desktop.listLocalModels();
      setLocalModels(models);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to list local models";
      toast.error(message);
    } finally {
      setIsRefreshingModels(false);
    }
  };

  const handleDownloadModel = async (modelId: LocalModelId) => {
    try {
      await window.desktop.downloadLocalModel(modelId);
      const [models, refreshedVoices] = await Promise.all([
        window.desktop.listLocalModels(),
        window.desktop.listVoices(),
      ]);
      setLocalModels(models);
      setVoices(refreshedVoices);
      toast.success(`Model ${modelId} installed`);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : `Failed to download ${modelId}`;
      toast.error(message);
    }
  };

  const handleDeleteModel = async (modelId: LocalModelId) => {
    try {
      await window.desktop.deleteLocalModel(modelId);
      const [models, refreshedVoices] = await Promise.all([
        window.desktop.listLocalModels(),
        window.desktop.listVoices(),
      ]);
      setLocalModels(models);
      setVoices(refreshedVoices);
      toast.success(`Removed local model ${modelId}`);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : `Failed to delete ${modelId}`;
      toast.error(message);
    }
  };

  return (
    <ModalDialog
      description="Configure AI providers, encrypted API keys, synchronized TTS speech, local models, and workspace preferences."
      maxWidthClassName="max-w-4xl"
      onOpenChange={setOpen}
      open={open}
      title="Settings"
    >
      <div className="flex flex-col">
        {/* Tab bar */}
        <div
          aria-label="Settings sections"
          className="sticky top-0 z-10 flex items-center gap-1 border-b border-zinc-800/90 bg-zinc-950/95 px-5 py-2.5 backdrop-blur-sm"
          role="tablist"
        >
          {SETTINGS_TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                aria-selected={selected}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                  selected
                    ? "bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/35"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                )}
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                role="tab"
                type="button"
              >
                <TabIcon tabId={tab.id} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab content */}
        <div className="p-5">
          {activeTab === "ai" ? (
            <AiAndKeysTab
              discoveredModels={discoveredLocalModels}
              isDiscovering={isDiscovering}
              onDeleteKey={handleDeleteKey}
              onDiscoverLocal={handleDiscoverLocal}
              onSaveKey={handleSaveKey}
              onUpdateSettings={handleUpdateSettings}
              secretStatuses={secretStatuses}
              settings={settings}
            />
          ) : null}

          {activeTab === "tts" ? (
            <TtsAndSpeechTab
              isClearingCache={isClearingCache}
              onClearTtsCache={handleClearTtsCache}
              onUpdateSettings={handleUpdateSettings}
              settings={settings}
              voices={voices}
            />
          ) : null}

          {activeTab === "models" ? (
            <ModelManagerTab
              downloadProgress={downloadProgress}
              isRefreshing={isRefreshingModels}
              models={localModels}
              onDelete={handleDeleteModel}
              onDownload={handleDownloadModel}
              onRefresh={handleRefreshModels}
            />
          ) : null}

          {activeTab === "canvas-rag" ? (
            <CanvasAndRagTab
              onUpdateSettings={handleUpdateSettings}
              settings={settings}
            />
          ) : null}
        </div>
      </div>
    </ModalDialog>
  );
};
