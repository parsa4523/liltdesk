import type {
  DiscoveredLocalModel,
  EmbeddingProviderType,
  LlmProviderType,
} from "../../shared/types/ai";
import type { AppSettings, SecretKeyStatus } from "../../shared/types/settings";
import type {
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
  "audio-cpp": "audio.cpp (Local Kokoro)",
  cartesia: "Cartesia Sonic",
  "edge-tts": "Edge TTS",
  elevenlabs: "ElevenLabs",
  "macos-native": "macOS Native Speech",
  openai: "OpenAI Speech",
  "openai-compatible": "Local OpenAI-Compatible",
};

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

export const buildLlmRoleOptions = (params: {
  activeProfile: AppSettings["chatModel"];
  discoveredLocalModels: readonly DiscoveredLocalModel[];
  role: "chat" | "vision";
  secretStatuses: SecretKeyStatus;
}): RoleModelOption[] => {
  const { activeProfile, discoveredLocalModels, role, secretStatuses } = params;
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

  // Discovered local Ollama / LM Studio models first
  for (const local of discoveredLocalModels) {
    if (local.isEmbedding) {
      continue;
    }
    const id = makeOptionKey(local.provider, local.modelId);
    const providerLabel =
      local.provider === "ollama" ? "Ollama (Local)" : "LM Studio (Local)";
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
      provider: providerLabel,
      providerKey: local.provider,
      supportsVision: true,
    });
  }

  // Curated cloud presets
  for (const preset of PRESET_LLM_MODELS) {
    if (role === "vision" && !preset.supportsVision) {
      continue;
    }
    const id = makeOptionKey(preset.provider, preset.modelId);
    const keyReady = hasLlmKey(preset.provider, secretStatuses);
    pushUnique({
      availability: keyReady ? "ready" : "needs-key",
      availabilityLabel: keyReady ? "Ready" : "Needs API key",
      capabilities: preset.capabilities,
      id,
      isActive: id === activeKey,
      meta: preset.contextLabel,
      modelId: preset.modelId,
      name: preset.name,
      provider: preset.providerLabel,
      providerKey: preset.provider,
      supportsVision: preset.supportsVision,
    });
  }

  // Ensure the currently configured custom model is always present & marked active
  if (!seen.has(activeKey)) {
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
    pushUnique({
      availability: keyReady ? "ready" : "needs-key",
      availabilityLabel,
      baseUrl: activeProfile.baseUrl,
      capabilities: [
        ...(activeProfile.supportsVision ? (["vision"] as const) : []),
        ...(isLocal ? (["local"] as const) : []),
        "tools",
      ],
      id: activeKey,
      isActive: true,
      meta: "Configured",
      modelId: activeProfile.modelId,
      name: activeProfile.modelId,
      provider: LLM_PROVIDER_LABELS[activeProfile.provider],
      providerKey: activeProfile.provider,
      supportsVision: activeProfile.supportsVision,
    });
  }

  return options;
};

export const buildEmbeddingRoleOptions = (params: {
  activeProfile: AppSettings["embeddingModel"];
  discoveredLocalModels: readonly DiscoveredLocalModel[];
  localModels: readonly LocalModelInfo[];
  secretStatuses: SecretKeyStatus;
}): RoleModelOption[] => {
  const { activeProfile, discoveredLocalModels, localModels, secretStatuses } =
    params;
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

  const bgeInstalled = Boolean(
    localModels.find((m) => m.id === "bge-small-en-v1.5")?.installed
  );
  const nomicInstalled = Boolean(
    localModels.find((m) => m.id === "nomic-embed-text-v1.5")?.installed
  );

  pushUnique({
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
  });

  pushUnique({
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
  });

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

  pushUnique({
    availability: secretStatuses.openai ? "ready" : "needs-key",
    availabilityLabel: secretStatuses.openai ? "Ready" : "Needs API key",
    dimensions: 1536,
    id: makeOptionKey("openai", "text-embedding-3-small"),
    isActive: activeKey === makeOptionKey("openai", "text-embedding-3-small"),
    meta: "1536d",
    modelId: "text-embedding-3-small",
    name: "OpenAI text-embedding-3-small",
    provider: "OpenAI",
    providerKey: "openai",
  });

  pushUnique({
    availability: secretStatuses.openai ? "ready" : "needs-key",
    availabilityLabel: secretStatuses.openai ? "Ready" : "Needs API key",
    dimensions: 3072,
    id: makeOptionKey("openai", "text-embedding-3-large"),
    isActive: activeKey === makeOptionKey("openai", "text-embedding-3-large"),
    meta: "3072d",
    modelId: "text-embedding-3-large",
    name: "OpenAI text-embedding-3-large",
    provider: "OpenAI",
    providerKey: "openai",
  });

  pushUnique({
    availability: secretStatuses.google ? "ready" : "needs-key",
    availabilityLabel: secretStatuses.google ? "Ready" : "Needs API key",
    dimensions: 768,
    id: makeOptionKey("google", "text-embedding-004"),
    isActive: activeKey === makeOptionKey("google", "text-embedding-004"),
    meta: "768d",
    modelId: "text-embedding-004",
    name: "Google text-embedding-004",
    provider: "Google Gemini",
    providerKey: "google",
  });

  if (!seen.has(activeKey)) {
    pushUnique({
      availability: "ready",
      availabilityLabel: "Configured",
      baseUrl: activeProfile.baseUrl,
      dimensions: activeProfile.dimensions,
      id: activeKey,
      isActive: true,
      meta: `${activeProfile.dimensions}d`,
      modelId: activeProfile.modelId,
      name: activeProfile.modelId,
      provider: EMBEDDING_PROVIDER_LABELS[activeProfile.provider],
      providerKey: activeProfile.provider,
    });
  }

  return options;
};

export const buildTtsRoleOptions = (params: {
  localModels: readonly LocalModelInfo[];
  secretStatuses: SecretKeyStatus;
  settings: AppSettings;
  voices: readonly VoiceProfile[];
}): RoleModelOption[] => {
  const { localModels, secretStatuses, settings, voices } = params;
  const activeProvider = settings.tts.providerId;
  const kokoroInfo = localModels.find((m) => m.id === "kokoro-82m");
  const kokoroReady = Boolean(kokoroInfo?.installed);

  const firstVoiceFor = (providerId: TtsProviderId, fallback: string): string =>
    voices.find((v) => v.providerId === providerId)?.id ?? fallback;

  const entries: {
    availability: ModelAvailability;
    availabilityLabel: string;
    capabilities: ModelCapabilityTag[];
    description: string;
    fallbackVoice: string;
    meta: string;
    modelId: string;
    name: string;
    providerId: TtsProviderId;
    providerGroup: string;
  }[] = [
    {
      availability: kokoroReady ? "ready" : "not-installed",
      availabilityLabel: kokoroReady ? "Installed" : "Not downloaded",
      capabilities: ["local", "timestamps"],
      description: "Local Metal/CPU neural TTS via audio.cpp sidecar",
      fallbackVoice: "af_heart",
      meta: "181 MB GGUF",
      modelId: "kokoro-82m",
      name: "Kokoro 82M (audio.cpp)",
      providerGroup: "Local Neural (audio.cpp)",
      providerId: "audio-cpp",
    },
    {
      availability: "ready",
      availabilityLabel: "Built-in",
      capabilities: ["local"],
      description: "Zero-setup macOS AVSpeechSynthesizer voices",
      fallbackVoice: "com.apple.voice.compact.en-US.Samantha",
      meta: "macOS OS",
      modelId: "avspeech",
      name: "macOS Native Speech",
      providerGroup: "System",
      providerId: "macos-native",
    },
    {
      availability: secretStatuses.elevenlabs ? "ready" : "needs-key",
      availabilityLabel: secretStatuses.elevenlabs ? "Ready" : "Needs API key",
      capabilities: ["timestamps"],
      description: "Cloud neural TTS with exact word-level timestamps",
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
      fallbackVoice: "alloy",
      meta: "Cloud",
      modelId: "openai-tts",
      name: "OpenAI Speech",
      providerGroup: "Cloud TTS",
      providerId: "openai",
    },
    {
      availability: "ready",
      availabilityLabel: "Online",
      capabilities: [],
      description: "Free Microsoft Edge neural speech service",
      fallbackVoice: "en-US-AriaNeural",
      meta: "Online",
      modelId: "edge-tts",
      name: "Edge TTS",
      providerGroup: "Cloud TTS",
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
  ];

  return entries.map((entry) => ({
    availability: entry.availability,
    availabilityLabel: entry.availabilityLabel,
    capabilities: entry.capabilities,
    description: entry.description,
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
  }));
};

export const buildAlignerRoleOptions = (
  localModels: readonly LocalModelInfo[],
  activeTtsProvider: TtsProviderId
): RoleModelOption[] => {
  const alignerInfo = localModels.find((m) => m.id === "mms-300m-aligner");
  const installed = Boolean(alignerInfo?.installed);
  const alignerActive = installed && activeTtsProvider === "audio-cpp";

  return [
    {
      availability: installed ? "ready" : "not-installed",
      availabilityLabel: installed ? "Installed" : "Not downloaded",
      capabilities: ["local", "timestamps"],
      description: "Exact 20ms frame word-level highlight sync for audio.cpp",
      id: "aligner::mms-300m-aligner",
      isActive: alignerActive,
      meta: "602 MB GGUF",
      modelId: "mms-300m-aligner",
      name: "Meta MMS-300M Forced Aligner",
      provider: "audio.cpp Aligner",
      providerKey: "audio-cpp",
    },
    {
      availability: "ready",
      availabilityLabel: "Fallback",
      capabilities: ["local"],
      description: "Sentence-level highlighting without word alignment",
      id: "aligner::none",
      isActive: !alignerActive,
      meta: "Built-in",
      modelId: "none",
      name: "Sentence-Level Sync Only",
      provider: "Built-in",
      providerKey: "builtin",
    },
  ];
};
