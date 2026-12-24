import type {
  DiscoveredLocalModel,
  EmbeddingProviderType,
  LlmProviderType,
  RemoteProviderModel,
} from "../../shared/types/ai";
import type { AppSettings, SecretKeyStatus } from "../../shared/types/settings";
import type {
  AudioCppAlignerModelId,
  AudioCppTtsModelId,
  LocalModelInfo,
  TtsProviderId,
  VoiceProfile,
} from "../../shared/types/tts";

export type ModelRole = "chat" | "vision" | "embedding" | "tts" | "aligner";

export type ModelCapabilityTag =
  | "vision"
  | "tools"
  | "reasoning"
  | "local"
  | "timestamps";

export type ModelAvailability = "ready" | "needs-key" | "not-installed";

export interface RoleModelOption {
  availability: ModelAvailability;
  availabilityLabel: string;
  baseUrl?: string;
  capabilities?: ModelCapabilityTag[];
  description?: string;
  dimensions?: number;
  disabled?: boolean;
  id: string;
  isActive: boolean;
  meta?: string;
  modelId: string;
  name: string;
  provider: string;
  providerKey: string;
  supportsVision?: boolean;
  voiceId?: string;
}

interface PresetLlmModel {
  capabilities: ModelCapabilityTag[];
  contextLabel: string;
  modelId: string;
  name: string;
  provider: LlmProviderType;
  providerLabel: string;
  supportsVision: boolean;
}

const PRESET_LLM_MODELS: readonly PresetLlmModel[] = [
  {
    capabilities: ["vision", "tools", "reasoning"],
    contextLabel: "200k ctx",
    modelId: "claude-sonnet-4-20250514",
    name: "Claude Sonnet 4",
    provider: "anthropic",
    providerLabel: "Anthropic",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools", "reasoning"],
    contextLabel: "200k ctx",
    modelId: "claude-opus-4-20250514",
    name: "Claude Opus 4",
    provider: "anthropic",
    providerLabel: "Anthropic",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools"],
    contextLabel: "200k ctx",
    modelId: "claude-3-5-haiku-latest",
    name: "Claude 3.5 Haiku",
    provider: "anthropic",
    providerLabel: "Anthropic",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools", "reasoning"],
    contextLabel: "1M ctx",
    modelId: "gpt-4.1",
    name: "GPT-4.1",
    provider: "openai",
    providerLabel: "OpenAI",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools"],
    contextLabel: "128k ctx",
    modelId: "gpt-4o",
    name: "GPT-4o",
    provider: "openai",
    providerLabel: "OpenAI",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools"],
    contextLabel: "128k ctx",
    modelId: "gpt-4o-mini",
    name: "GPT-4o mini",
    provider: "openai",
    providerLabel: "OpenAI",
    supportsVision: true,
  },
  {
    capabilities: ["tools", "reasoning"],
    contextLabel: "200k ctx",
    modelId: "o3-mini",
    name: "o3-mini",
    provider: "openai",
    providerLabel: "OpenAI",
    supportsVision: false,
  },
  {
    capabilities: ["vision", "tools", "reasoning"],
    contextLabel: "1M ctx",
    modelId: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    provider: "google",
    providerLabel: "Google Gemini",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools"],
    contextLabel: "1M ctx",
    modelId: "gemini-2.5-flash",
    name: "Gemini 2.5 Flash",
    provider: "google",
    providerLabel: "Google Gemini",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools", "reasoning"],
    contextLabel: "200k ctx",
    modelId: "anthropic/claude-sonnet-4",
    name: "Claude Sonnet 4 (OpenRouter)",
    provider: "openrouter",
    providerLabel: "OpenRouter",
    supportsVision: true,
  },
  {
    capabilities: ["vision", "tools"],
    contextLabel: "128k ctx",
    modelId: "openai/gpt-4o",
    name: "GPT-4o (OpenRouter)",
    provider: "openrouter",
    providerLabel: "OpenRouter",
    supportsVision: true,
  },
];

export const LLM_PROVIDER_LABELS: Record<LlmProviderType, string> = {
  anthropic: "Anthropic",
  google: "Google Gemini",
  lmstudio: "LM Studio",
  ollama: "Ollama",
  openai: "OpenAI",
  "openai-compatible": "Custom OpenAI",
  openrouter: "OpenRouter",
};

export const EMBEDDING_PROVIDER_LABELS: Record<EmbeddingProviderType, string> =
  {
    google: "Google Gemini",
    "local-onnx": "Local ONNX",
    ollama: "Ollama",
    openai: "OpenAI",
  };

export const TTS_PROVIDER_LABELS: Record<TtsProviderId, string> = {
  "audio-cpp": "audio.cpp (Local Neural)",
  cartesia: "Cartesia Sonic",
  "edge-tts": "Edge TTS",
  elevenlabs: "ElevenLabs",
  "macos-native": "macOS Native Speech",
  openai: "OpenAI Speech",
  "openai-compatible": "Local OpenAI-Compatible",
};

export const AUDIO_CPP_TTS_LABELS: Record<AudioCppTtsModelId, string> = {
  "kitten-tts-mini": "KittenTTS Mini 0.8",
  "kokoro-82m": "Kokoro 82M (Q8_0)",
  "kokoro-82m-bf16": "Kokoro 82M (BF16)",
  "piper-lessac-medium": "Piper Lessac Medium",
};

export const AUDIO_CPP_ALIGNER_LABELS: Record<AudioCppAlignerModelId, string> =
  {
    "mms-300m-aligner": "Meta MMS-300M Forced Aligner",
    none: "Sentence-Level Sync Only",
    "qwen3-forced-aligner": "Qwen3 Forced Aligner 0.6B",
  };

const formatContextLength = (
  tokens: number | undefined
): string | undefined => {
  if (!tokens || tokens <= 0) {
    return undefined;
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M ctx`;
  }
  return `${Math.round(tokens / 1000)}k ctx`;
};

const availabilitySortWeight = (opt: RoleModelOption): number => {
  if (opt.availability === "ready") {
    return 0;
  }
  if (opt.availability === "not-installed") {
    return 1;
  }
  return 2;
};

const sortByAvailability = (options: RoleModelOption[]): RoleModelOption[] =>
  options.toSorted(
    (a, b) => availabilitySortWeight(a) - availabilitySortWeight(b)
  );

const hasLlmKey = (
  provider: LlmProviderType,
  secrets: SecretKeyStatus
): boolean => {
  switch (provider) {
    case "anthropic": {
      return secrets.anthropic;
    }
    case "openai": {
      return secrets.openai;
    }
    case "google": {
      return secrets.google;
    }
    case "openrouter": {
      return secrets.openrouter;
    }
    case "ollama":
    case "lmstudio":
    case "openai-compatible": {
      return true;
    }
    default: {
      return false;
    }
  }
};

export const makeOptionKey = (provider: string, modelId: string): string =>
  `${provider}::${modelId}`;

const buildConfiguredLlmOption = (
  activeProfile: AppSettings["chatModel"],
  activeKey: string,
  secretStatuses: SecretKeyStatus
): RoleModelOption => {
  const keyReady = hasLlmKey(activeProfile.provider, secretStatuses);
  const isLocal =
    activeProfile.provider === "ollama" ||
    activeProfile.provider === "lmstudio" ||
    activeProfile.provider === "openai-compatible";
  let availabilityLabel = "Needs API key";
  if (isLocal) {
    availabilityLabel = "Local";
  } else if (keyReady) {
    availabilityLabel = "Ready";
  }
  return {
    availability: keyReady ? "ready" : "needs-key",
    availabilityLabel,
    baseUrl: activeProfile.baseUrl,
    capabilities: [
      ...(activeProfile.supportsVision ? (["vision"] as const) : []),
      ...(isLocal ? (["local"] as const) : []),
      "tools",
    ],
    disabled: !keyReady,
    id: activeKey,
    isActive: true,
    meta: "Configured",
    modelId: activeProfile.modelId,
    name: activeProfile.modelId,
    provider: LLM_PROVIDER_LABELS[activeProfile.provider],
    providerKey: activeProfile.provider,
    supportsVision: activeProfile.supportsVision,
  };
};

const mapRemoteLlmOption = (
  remote: RemoteProviderModel,
  activeKey: string
): RoleModelOption => {
  const id = makeOptionKey(remote.provider, remote.modelId);
  return {
    availability: "ready",
    availabilityLabel: "Live",
    capabilities: remote.capabilities ?? ["tools"],
    id,
    isActive: id === activeKey,
    meta: formatContextLength(remote.contextLength) ?? "Live API",
    modelId: remote.modelId,
    name: remote.name,
    provider: LLM_PROVIDER_LABELS[remote.provider],
    providerKey: remote.provider,
    supportsVision: remote.supportsVision ?? true,
  };
};

const mapPresetLlmOption = (
  preset: PresetLlmModel,
  activeKey: string,
  keyReady: boolean
): RoleModelOption => {
  const id = makeOptionKey(preset.provider, preset.modelId);
  return {
    availability: keyReady ? "ready" : "needs-key",
    availabilityLabel: keyReady ? "Ready" : "Needs API key",
    capabilities: preset.capabilities,
    disabled: !keyReady,
    id,
    isActive: id === activeKey,
    meta: preset.contextLabel,
    modelId: preset.modelId,
    name: preset.name,
    provider: preset.providerLabel,
    providerKey: preset.provider,
    supportsVision: preset.supportsVision,
  };
};

export const buildLlmRoleOptions = (params: {
  activeProfile: AppSettings["chatModel"];
  discoveredLocalModels: readonly DiscoveredLocalModel[];
  remoteProviderModels?: readonly RemoteProviderModel[];
  role: "chat" | "vision";
  secretStatuses: SecretKeyStatus;
}): RoleModelOption[] => {
  const {
    activeProfile,
    discoveredLocalModels,
    remoteProviderModels = [],
    role,
    secretStatuses,
  } = params;
  const activeKey = makeOptionKey(
    activeProfile.provider,
    activeProfile.modelId
  );
  const options: RoleModelOption[] = [];
  const seen = new Set<string>();
  const fetchedProviders = new Set<string>();

  const pushUnique = (opt: RoleModelOption): void => {
    if (seen.has(opt.id)) {
      return;
    }
    seen.add(opt.id);
    options.push(opt);
  };

  for (const local of discoveredLocalModels) {
    if (local.isEmbedding) {
      continue;
    }
    const id = makeOptionKey(local.provider, local.modelId);
    pushUnique({
      availability: "ready",
      availabilityLabel: "Local",
      baseUrl: local.baseUrl,
      capabilities: ["local", "tools"],
      id,
      isActive: id === activeKey,
      meta: "Local runtime",
      modelId: local.modelId,
      name: local.modelId,
      provider:
        local.provider === "ollama" ? "Ollama (Local)" : "LM Studio (Local)",
      providerKey: local.provider,
      supportsVision: true,
    });
  }

  for (const remote of remoteProviderModels) {
    const skipForRole =
      remote.isEmbedding ||
      (role === "vision" && remote.supportsVision === false);
    if (skipForRole || !hasLlmKey(remote.provider, secretStatuses)) {
      continue;
    }
    fetchedProviders.add(remote.provider);
    pushUnique(mapRemoteLlmOption(remote, activeKey));
  }

  for (const preset of PRESET_LLM_MODELS) {
    if (role === "vision" && !preset.supportsVision) {
      continue;
    }
    const keyReady = hasLlmKey(preset.provider, secretStatuses);
    const id = makeOptionKey(preset.provider, preset.modelId);
    if (keyReady && fetchedProviders.has(preset.provider) && id !== activeKey) {
      continue;
    }
    pushUnique(mapPresetLlmOption(preset, activeKey, keyReady));
  }

  if (!seen.has(activeKey)) {
    pushUnique(
      buildConfiguredLlmOption(activeProfile, activeKey, secretStatuses)
    );
  }

  return sortByAvailability(options);
};

interface PresetEmbeddingEntry {
  dimensions: number;
  modelId: string;
  name: string;
  provider: "openai" | "google";
}

const PRESET_CLOUD_EMBEDDINGS: readonly PresetEmbeddingEntry[] = [
  {
    dimensions: 1536,
    modelId: "text-embedding-3-small",
    name: "OpenAI text-embedding-3-small",
    provider: "openai",
  },
  {
    dimensions: 3072,
    modelId: "text-embedding-3-large",
    name: "OpenAI text-embedding-3-large",
    provider: "openai",
  },
  {
    dimensions: 768,
    modelId: "text-embedding-004",
    name: "Google text-embedding-004",
    provider: "google",
  },
];

const hasEmbeddingCloudKey = (
  provider: "openai" | "google",
  secretStatuses: SecretKeyStatus
): boolean =>
  provider === "openai" ? secretStatuses.openai : secretStatuses.google;

const buildLocalOnnxEmbeddingOptions = (
  activeKey: string,
  localModels: readonly LocalModelInfo[]
): RoleModelOption[] => {
  const bgeInstalled = Boolean(
    localModels.find((m) => m.id === "bge-small-en-v1.5")?.installed
  );
  const nomicInstalled = Boolean(
    localModels.find((m) => m.id === "nomic-embed-text-v1.5")?.installed
  );
  return [
    {
      availability: bgeInstalled ? "ready" : "not-installed",
      availabilityLabel: bgeInstalled ? "Downloaded" : "Auto-downloads",
      capabilities: ["local"],
      description: "Fast 384-dim offline English embeddings",
      dimensions: 384,
      id: makeOptionKey("local-onnx", "Xenova/bge-small-en-v1.5"),
      isActive:
        activeKey === makeOptionKey("local-onnx", "Xenova/bge-small-en-v1.5"),
      meta: "384d · 33 MB",
      modelId: "Xenova/bge-small-en-v1.5",
      name: "BGE Small EN v1.5 (ONNX)",
      provider: "Local ONNX",
      providerKey: "local-onnx",
    },
    {
      availability: nomicInstalled ? "ready" : "not-installed",
      availabilityLabel: nomicInstalled ? "Downloaded" : "Auto-downloads",
      capabilities: ["local"],
      description: "High-accuracy 768-dim long-context embeddings",
      dimensions: 768,
      id: makeOptionKey("local-onnx", "nomic-ai/nomic-embed-text-v1.5"),
      isActive:
        activeKey ===
        makeOptionKey("local-onnx", "nomic-ai/nomic-embed-text-v1.5"),
      meta: "768d · 137 MB",
      modelId: "nomic-ai/nomic-embed-text-v1.5",
      name: "Nomic Embed Text v1.5 (ONNX)",
      provider: "Local ONNX",
      providerKey: "local-onnx",
    },
  ];
};

export const buildEmbeddingRoleOptions = (params: {
  activeProfile: AppSettings["embeddingModel"];
  discoveredLocalModels: readonly DiscoveredLocalModel[];
  localModels: readonly LocalModelInfo[];
  remoteProviderModels?: readonly RemoteProviderModel[];
  secretStatuses: SecretKeyStatus;
}): RoleModelOption[] => {
  const {
    activeProfile,
    discoveredLocalModels,
    localModels,
    remoteProviderModels = [],
    secretStatuses,
  } = params;
  const activeKey = makeOptionKey(
    activeProfile.provider,
    activeProfile.modelId
  );
  const options: RoleModelOption[] = [];
  const seen = new Set<string>();

  const pushUnique = (opt: RoleModelOption): void => {
    if (seen.has(opt.id)) {
      return;
    }
    seen.add(opt.id);
    options.push(opt);
  };

  for (const onnxOpt of buildLocalOnnxEmbeddingOptions(
    activeKey,
    localModels
  )) {
    pushUnique(onnxOpt);
  }

  for (const local of discoveredLocalModels) {
    if (!local.isEmbedding) {
      continue;
    }
    const id = makeOptionKey("ollama", local.modelId);
    pushUnique({
      availability: "ready",
      availabilityLabel: "Local",
      baseUrl: local.baseUrl,
      capabilities: ["local"],
      dimensions: 768,
      id,
      isActive: id === activeKey,
      meta: "Ollama",
      modelId: local.modelId,
      name: local.modelId,
      provider: "Ollama (Local)",
      providerKey: "ollama",
    });
  }

  for (const remote of remoteProviderModels) {
    if (
      !remote.isEmbedding ||
      (remote.provider !== "openai" && remote.provider !== "google") ||
      !hasEmbeddingCloudKey(remote.provider, secretStatuses)
    ) {
      continue;
    }
    const id = makeOptionKey(remote.provider, remote.modelId);
    const dims = remote.dimensions ?? 768;
    pushUnique({
      availability: "ready",
      availabilityLabel: "Live",
      dimensions: dims,
      id,
      isActive: id === activeKey,
      meta: `${dims}d`,
      modelId: remote.modelId,
      name: remote.name,
      provider: EMBEDDING_PROVIDER_LABELS[remote.provider],
      providerKey: remote.provider,
    });
  }

  for (const preset of PRESET_CLOUD_EMBEDDINGS) {
    const hasKey = hasEmbeddingCloudKey(preset.provider, secretStatuses);
    const id = makeOptionKey(preset.provider, preset.modelId);
    pushUnique({
      availability: hasKey ? "ready" : "needs-key",
      availabilityLabel: hasKey ? "Ready" : "Needs API key",
      dimensions: preset.dimensions,
      disabled: !hasKey,
      id,
      isActive: activeKey === id,
      meta: `${preset.dimensions}d`,
      modelId: preset.modelId,
      name: preset.name,
      provider: EMBEDDING_PROVIDER_LABELS[preset.provider],
      providerKey: preset.provider,
    });
  }

  if (!seen.has(activeKey)) {
    const cloudNeedsKey =
      (activeProfile.provider === "openai" && !secretStatuses.openai) ||
      (activeProfile.provider === "google" && !secretStatuses.google);
    pushUnique({
      availability: cloudNeedsKey ? "needs-key" : "ready",
      availabilityLabel: cloudNeedsKey ? "Needs API key" : "Configured",
      baseUrl: activeProfile.baseUrl,
      dimensions: activeProfile.dimensions,
      disabled: cloudNeedsKey,
      id: activeKey,
      isActive: true,
      meta: `${activeProfile.dimensions}d`,
      modelId: activeProfile.modelId,
      name: activeProfile.modelId,
      provider: EMBEDDING_PROVIDER_LABELS[activeProfile.provider],
      providerKey: activeProfile.provider,
    });
  }

  return sortByAvailability(options);
};

const MAC_PLATFORM_RE = /Mac|iPhone|iPad/u;

const resolveIsMacPlatform = (platform?: string): boolean => {
  if (platform) {
    return platform === "darwin";
  }
  if (typeof navigator !== "undefined") {
    return MAC_PLATFORM_RE.test(navigator.platform || navigator.userAgent);
  }
  return typeof process === "undefined" || process.platform === "darwin";
};

export const buildTtsRoleOptions = (params: {
  localModels: readonly LocalModelInfo[];
  platform?: string;
  secretStatuses: SecretKeyStatus;
  settings: AppSettings;
  voices: readonly VoiceProfile[];
}): RoleModelOption[] => {
  const { localModels, secretStatuses, settings, voices } = params;
  const activeProvider = settings.tts.providerId;
  const isMac = resolveIsMacPlatform(params.platform);
  const activeAudioCppModel: AudioCppTtsModelId =
    settings.tts.audioCppTtsModelId ?? "kokoro-82m";

  const firstVoiceFor = (providerId: TtsProviderId, fallback: string): string =>
    voices.find((v) => v.providerId === providerId)?.id ?? fallback;

  const isInstalled = (id: AudioCppTtsModelId): boolean =>
    Boolean(localModels.find((m) => m.id === id)?.installed);

  const audioCppEntries: {
    description: string;
    fallbackVoice: string;
    meta: string;
    modelId: AudioCppTtsModelId;
    name: string;
  }[] = [
    {
      description: "Fast 54-voice multilingual neural TTS (audio.cpp)",
      fallbackVoice: "af_heart",
      meta: "181 MB Q8_0",
      modelId: "kokoro-82m",
      name: "Kokoro 82M (Q8_0)",
    },
    {
      description: "Full BF16 precision Kokoro 82M neural TTS (audio.cpp)",
      fallbackVoice: "af_heart",
      meta: "202 MB BF16",
      modelId: "kokoro-82m-bf16",
      name: "Kokoro 82M (BF16)",
    },
    {
      description: "Ultra-lightweight US English CPU/Metal TTS (audio.cpp)",
      fallbackVoice: "lessac-medium",
      meta: "60 MB GGUF",
      modelId: "piper-lessac-medium",
      name: "Piper Lessac Medium",
    },
    {
      description: "Expressive 8-voice English TTS, no eSpeak needed",
      fallbackVoice: "Leo",
      meta: "288 MB GGUF",
      modelId: "kitten-tts-mini",
      name: "KittenTTS Mini 0.8",
    },
  ];

  const options: RoleModelOption[] = audioCppEntries.map((entry) => {
    const installed = isInstalled(entry.modelId);
    const isActive =
      activeProvider === "audio-cpp" && activeAudioCppModel === entry.modelId;
    return {
      availability: installed ? "ready" : "not-installed",
      availabilityLabel: installed ? "Installed" : "Not downloaded",
      capabilities: ["local", "timestamps"],
      description: entry.description,
      id: makeOptionKey("audio-cpp", entry.modelId),
      isActive,
      meta: entry.meta,
      modelId: entry.modelId,
      name: entry.name,
      provider: "Local Neural (audio.cpp)",
      providerKey: "audio-cpp",
      voiceId: isActive ? settings.tts.voiceId : entry.fallbackVoice,
    };
  });

  const otherEntries: {
    availability: ModelAvailability;
    availabilityLabel: string;
    capabilities: ModelCapabilityTag[];
    description: string;
    disabled?: boolean;
    fallbackVoice: string;
    meta: string;
    modelId: string;
    name: string;
    providerGroup: string;
    providerId: Exclude<TtsProviderId, "audio-cpp">;
  }[] = [
    ...(isMac
      ? [
          {
            availability: "ready" as const,
            availabilityLabel: "Built-in",
            capabilities: ["local"] as ModelCapabilityTag[],
            description: "Zero-setup macOS AVSpeechSynthesizer voices",
            fallbackVoice: "com.apple.voice.compact.en-US.Samantha",
            meta: "macOS OS",
            modelId: "avspeech",
            name: "macOS Native Speech",
            providerGroup: "System",
            providerId: "macos-native" as const,
          },
        ]
      : []),
    {
      availability: "ready",
      availabilityLabel: "Online",
      capabilities: [],
      description: "Free Microsoft Edge neural speech service",
      fallbackVoice: "en-US-AriaNeural",
      meta: "Online",
      modelId: "edge-tts",
      name: "Edge TTS",
      providerGroup: "Online Free",
      providerId: "edge-tts",
    },
    {
      availability: "ready",
      availabilityLabel: "Custom URL",
      capabilities: ["local"],
      description: settings.tts.openAiCompatibleBaseUrl,
      fallbackVoice: "af_heart",
      meta: settings.tts.openAiCompatibleModel,
      modelId: settings.tts.openAiCompatibleModel || "kokoro",
      name: "Local OpenAI-Compatible TTS",
      providerGroup: "Custom Server",
      providerId: "openai-compatible",
    },
    {
      availability: secretStatuses.elevenlabs ? "ready" : "needs-key",
      availabilityLabel: secretStatuses.elevenlabs ? "Ready" : "Needs API key",
      capabilities: ["timestamps"],
      description: "Cloud neural TTS with exact word-level timestamps",
      disabled: !secretStatuses.elevenlabs,
      fallbackVoice: "21m00Tcm4TlvDq8ikWAM",
      meta: "Cloud",
      modelId: "elevenlabs",
      name: "ElevenLabs",
      providerGroup: "Cloud TTS",
      providerId: "elevenlabs",
    },
    {
      availability: secretStatuses.cartesia ? "ready" : "needs-key",
      availabilityLabel: secretStatuses.cartesia ? "Ready" : "Needs API key",
      capabilities: ["timestamps"],
      description: "Ultra-low latency Sonic TTS with word timings",
      disabled: !secretStatuses.cartesia,
      fallbackVoice: "a0e99841-438c-4a64-b679-ae501e7d6091",
      meta: "Cloud",
      modelId: "cartesia",
      name: "Cartesia Sonic",
      providerGroup: "Cloud TTS",
      providerId: "cartesia",
    },
    {
      availability: secretStatuses.openai ? "ready" : "needs-key",
      availabilityLabel: secretStatuses.openai ? "Ready" : "Needs API key",
      capabilities: [],
      description: "OpenAI gpt-4o-mini-tts / tts-1 speech voices",
      disabled: !secretStatuses.openai,
      fallbackVoice: "alloy",
      meta: "Cloud",
      modelId: "openai-tts",
      name: "OpenAI Speech",
      providerGroup: "Cloud TTS",
      providerId: "openai",
    },
  ];

  for (const entry of otherEntries) {
    options.push({
      availability: entry.availability,
      availabilityLabel: entry.availabilityLabel,
      capabilities: entry.capabilities,
      description: entry.description,
      disabled: entry.disabled,
      id: makeOptionKey(entry.providerId, entry.modelId),
      isActive: entry.providerId === activeProvider,
      meta: entry.meta,
      modelId: entry.modelId,
      name: entry.name,
      provider: entry.providerGroup,
      providerKey: entry.providerId,
      voiceId:
        entry.providerId === activeProvider
          ? settings.tts.voiceId
          : firstVoiceFor(entry.providerId, entry.fallbackVoice),
    });
  }

  return sortByAvailability(options);
};

export const buildAlignerRoleOptions = (
  localModels: readonly LocalModelInfo[],
  activeTtsProvider: TtsProviderId,
  activeAlignerId: AudioCppAlignerModelId = "mms-300m-aligner"
): RoleModelOption[] => {
  const mmsInstalled = Boolean(
    localModels.find((m) => m.id === "mms-300m-aligner")?.installed
  );
  const qwenInstalled = Boolean(
    localModels.find((m) => m.id === "qwen3-forced-aligner")?.installed
  );
  const mmsActive =
    activeTtsProvider === "audio-cpp" &&
    activeAlignerId === "mms-300m-aligner" &&
    mmsInstalled;
  const qwenActive =
    activeTtsProvider === "audio-cpp" &&
    activeAlignerId === "qwen3-forced-aligner" &&
    qwenInstalled;

  return sortByAvailability([
    {
      availability: qwenInstalled ? "ready" : "not-installed",
      availabilityLabel: qwenInstalled ? "Installed" : "Not downloaded",
      capabilities: ["local", "timestamps"],
      description:
        "Commercial-friendly Apache-2.0 multilingual word aligner (11 languages)",
      id: "aligner::qwen3-forced-aligner",
      isActive: qwenActive,
      meta: "1.09 GB GGUF",
      modelId: "qwen3-forced-aligner",
      name: "Qwen3 Forced Aligner 0.6B",
      provider: "audio.cpp Aligner",
      providerKey: "audio-cpp",
    },
    {
      availability: mmsInstalled ? "ready" : "not-installed",
      availabilityLabel: mmsInstalled ? "Installed" : "Not downloaded",
      capabilities: ["local", "timestamps"],
      description:
        "Fast 20ms frame word-level sync for audio.cpp (CC-BY-NC-4.0)",
      id: "aligner::mms-300m-aligner",
      isActive: mmsActive,
      meta: "602 MB GGUF",
      modelId: "mms-300m-aligner",
      name: "Meta MMS-300M Forced Aligner",
      provider: "audio.cpp Aligner",
      providerKey: "audio-cpp",
    },
    {
      availability: "ready",
      availabilityLabel: "Built-in",
      capabilities: ["local"],
      description: "Sentence-level highlighting without word alignment",
      id: "aligner::none",
      isActive: !mmsActive && !qwenActive,
      meta: "Built-in",
      modelId: "none",
      name: "Sentence-Level Sync Only",
      provider: "Built-in",
      providerKey: "builtin",
    },
  ]);
};
