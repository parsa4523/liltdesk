import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import type {
  CloudLlmProviderType,
  DiscoveredLocalModel,
  ModelProfileConfig,
  RemoteProviderModel,
} from "../../shared/types/ai";

export type AppLanguageModel = ReturnType<ReturnType<typeof createOpenAI>>;

const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";
const DEFAULT_LMSTUDIO_BASE_URL = "http://127.0.0.1:1234/v1";
const DEFAULT_OPENAI_COMPAT_BASE_URL = "http://127.0.0.1:8080/v1";
const DEFAULT_DISCOVERY_TIMEOUT_MS = 1500;
const REMOTE_CATALOG_TIMEOUT_MS = 4500;
const TRAILING_SLASH_RE = /\/+$/u;
const TRAILING_V1_RE = /\/v1\/?$/iu;
const EMBEDDING_MODEL_RE =
  /embed|bge-|bge_|e5-|nomic-embed|mxbai|minilm|snowflake-arctic-embed|text-embedding/iu;
const OPENAI_CHAT_MODEL_RE = /^(?:gpt-4|gpt-5|chatgpt-|o1|o3|o4)/iu;
const OPENAI_EXCLUDED_RE =
  /audio|realtime|transcribe|tts|whisper|dall-e|moderation|search|instruct|codex-mini/iu;
const REASONING_MODEL_RE =
  /(?:^|\/)(?:o1|o3|o4|deepseek-r1|qwq)|sonnet-4|opus-4|claude-3-7|gemini-2\.5-pro|gemini-3|thinking|reasoner/iu;
const NON_VISION_MODEL_RE = /^(?:o1-mini|o3-mini|gpt-3\.5|deepseek-chat)/iu;
const LEADING_MODELS_PREFIX_RE = /^models\//iu;
const OPENROUTER_PREFERRED_PREFIX_RE =
  /^(?:anthropic|openai|google|meta-llama|deepseek|qwen|mistralai|x-ai)\//iu;
const MAX_OPENROUTER_MODELS = 50;

export interface DiscoverLocalModelsOptions {
  ollamaBaseUrl?: string;
  lmStudioBaseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const normalizeOpenAiCompatUrl = (
  baseUrl: string | undefined,
  fallback: string
): string => {
  const value = (baseUrl ?? fallback).trim();
  return value.replace(TRAILING_SLASH_RE, "");
};

const stripV1Suffix = (url: string): string =>
  url.replace(TRAILING_SLASH_RE, "").replace(TRAILING_V1_RE, "");

const looksLikeEmbeddingModel = (modelId: string, family?: string): boolean => {
  if (EMBEDDING_MODEL_RE.test(modelId)) {
    return true;
  }
  if (family && EMBEDDING_MODEL_RE.test(family)) {
    return true;
  }
  return false;
};

export const createLanguageModel = (
  profile: ModelProfileConfig,
  apiKey?: string
): AppLanguageModel => {
  switch (profile.provider) {
    case "anthropic": {
      const provider = createAnthropic({
        apiKey,
        baseURL: profile.baseUrl,
      });
      return provider(profile.modelId);
    }
    case "openai": {
      const provider = createOpenAI({
        apiKey,
        baseURL: profile.baseUrl,
      });
      return provider(profile.modelId);
    }
    case "google": {
      const provider = createGoogle({
        apiKey,
        baseURL: profile.baseUrl,
      });
      return provider(profile.modelId);
    }
    case "openrouter": {
      const provider = createOpenAICompatible({
        apiKey,
        baseURL: normalizeOpenAiCompatUrl(
          profile.baseUrl,
          DEFAULT_OPENROUTER_BASE_URL
        ),
        headers: {
          "HTTP-Referer": "https://pdf-reader.local",
          "X-Title": "AI-Native PDF Reader",
        },
        name: "openrouter",
      });
      return provider(profile.modelId);
    }
    case "ollama": {
      const provider = createOpenAICompatible({
        apiKey: apiKey ?? "ollama",
        baseURL: normalizeOpenAiCompatUrl(
          profile.baseUrl,
          DEFAULT_OLLAMA_BASE_URL
        ),
        name: "ollama",
      });
      return provider(profile.modelId);
    }
    case "lmstudio": {
      const provider = createOpenAICompatible({
        apiKey: apiKey ?? "lm-studio",
        baseURL: normalizeOpenAiCompatUrl(
          profile.baseUrl,
          DEFAULT_LMSTUDIO_BASE_URL
        ),
        name: "lmstudio",
      });
      return provider(profile.modelId);
    }
    case "openai-compatible": {
      const provider = createOpenAICompatible({
        apiKey,
        baseURL: normalizeOpenAiCompatUrl(
          profile.baseUrl,
          DEFAULT_OPENAI_COMPAT_BASE_URL
        ),
        name: "openai-compatible",
      });
      return provider(profile.modelId);
    }
    default: {
      const exhaustive: never = profile.provider;
      throw new Error(`Unsupported LLM provider: ${String(exhaustive)}`);
    }
  }
};

const fetchJsonWithTimeout = async <T>(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  headers?: Record<string, string>
): Promise<T | null> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(url, {
      headers,
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const probeOllama = async (
  baseUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<DiscoveredLocalModel[]> => {
  const rootUrl = stripV1Suffix(baseUrl);
  const data = await fetchJsonWithTimeout<{
    models?: {
      name?: string;
      model?: string;
      details?: { family?: string; families?: string[] };
    }[];
  }>(`${rootUrl}/api/tags`, timeoutMs, fetchImpl);

  if (!(data?.models && Array.isArray(data.models))) {
    return [];
  }

  const discovered: DiscoveredLocalModel[] = [];
  const compatBaseUrl = `${rootUrl}/v1`;

  for (const item of data.models) {
    const modelId = item.name ?? item.model;
    if (!modelId) {
      continue;
    }
    const family =
      item.details?.family ?? item.details?.families?.join(" ") ?? undefined;
    discovered.push({
      baseUrl: compatBaseUrl,
      isEmbedding: looksLikeEmbeddingModel(modelId, family),
      modelId,
      provider: "ollama",
    });
  }

  return discovered;
};

const probeLmStudio = async (
  baseUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<DiscoveredLocalModel[]> => {
  const compatBaseUrl = normalizeOpenAiCompatUrl(
    baseUrl,
    DEFAULT_LMSTUDIO_BASE_URL
  );
  const data = await fetchJsonWithTimeout<{
    data?: { id?: string; type?: string }[];
  }>(`${compatBaseUrl}/models`, timeoutMs, fetchImpl);

  if (!(data?.data && Array.isArray(data.data))) {
    return [];
  }

  const discovered: DiscoveredLocalModel[] = [];
  for (const item of data.data) {
    if (!item.id) {
      continue;
    }
    discovered.push({
      baseUrl: compatBaseUrl,
      isEmbedding:
        item.type === "embeddings" || looksLikeEmbeddingModel(item.id),
      modelId: item.id,
      provider: "lmstudio",
    });
  }

  return discovered;
};

export const discoverLocalModels = async (
  options: DiscoverLocalModelsOptions = {}
): Promise<DiscoveredLocalModel[]> => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const ollamaUrl = options.ollamaBaseUrl ?? DEFAULT_OLLAMA_BASE_URL;
  const lmStudioUrl = options.lmStudioBaseUrl ?? DEFAULT_LMSTUDIO_BASE_URL;

  const [ollamaModels, lmStudioModels] = await Promise.all([
    probeOllama(ollamaUrl, timeoutMs, fetchImpl),
    probeLmStudio(lmStudioUrl, timeoutMs, fetchImpl),
  ]);

  return [...ollamaModels, ...lmStudioModels];
};

export interface FetchRemoteProviderModelsOptions {
  apiKeys: Partial<Record<CloudLlmProviderType, string | null | undefined>>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const buildCapabilities = (
  modelId: string,
  supportsVision: boolean
): ("vision" | "tools" | "reasoning")[] => {
  const caps: ("vision" | "tools" | "reasoning")[] = ["tools"];
  if (supportsVision) {
    caps.unshift("vision");
  }
  if (REASONING_MODEL_RE.test(modelId)) {
    caps.push("reasoning");
  }
  return caps;
};

const fetchAnthropicModels = async (
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<RemoteProviderModel[]> => {
  const payload = await fetchJsonWithTimeout<{
    data?: { display_name?: string; id?: string }[];
  }>("https://api.anthropic.com/v1/models?limit=40", timeoutMs, fetchImpl, {
    "anthropic-version": "2023-06-01",
    "x-api-key": apiKey,
  });

  if (!Array.isArray(payload?.data)) {
    return [];
  }

  const results: RemoteProviderModel[] = [];
  for (const item of payload.data) {
    if (!item.id) {
      continue;
    }
    const supportsVision = !item.id.includes("claude-2");
    results.push({
      capabilities: buildCapabilities(item.id, supportsVision),
      contextLength: 200_000,
      modelId: item.id,
      name: item.display_name?.trim() || item.id,
      provider: "anthropic",
      supportsVision,
    });
  }
  return results;
};

const fetchOpenAiModels = async (
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<RemoteProviderModel[]> => {
  const payload = await fetchJsonWithTimeout<{
    data?: { created?: number; id?: string }[];
  }>("https://api.openai.com/v1/models", timeoutMs, fetchImpl, {
    Authorization: `Bearer ${apiKey}`,
  });

  if (!Array.isArray(payload?.data)) {
    return [];
  }

  const sorted = [...payload.data].toSorted(
    (a, b) => (b.created ?? 0) - (a.created ?? 0)
  );
  const results: RemoteProviderModel[] = [];

  for (const item of sorted) {
    const { id } = item;
    if (!id) {
      continue;
    }
    if (id.startsWith("text-embedding-")) {
      const dimensions = id.includes("large") ? 3072 : 1536;
      results.push({
        dimensions,
        isEmbedding: true,
        modelId: id,
        name: `OpenAI ${id}`,
        provider: "openai",
      });
      continue;
    }
    if (!OPENAI_CHAT_MODEL_RE.test(id) || OPENAI_EXCLUDED_RE.test(id)) {
      continue;
    }
    const supportsVision = !NON_VISION_MODEL_RE.test(id);
    results.push({
      capabilities: buildCapabilities(id, supportsVision),
      modelId: id,
      name: id,
      provider: "openai",
      supportsVision,
    });
  }

  return results.slice(0, 40);
};

const fetchGoogleModels = async (
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<RemoteProviderModel[]> => {
  const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`;
  const payload = await fetchJsonWithTimeout<{
    models?: {
      displayName?: string;
      inputTokenLimit?: number;
      name?: string;
      supportedGenerationMethods?: string[];
    }[];
  }>(url, timeoutMs, fetchImpl);

  if (!Array.isArray(payload?.models)) {
    return [];
  }

  const results: RemoteProviderModel[] = [];
  for (const item of payload.models) {
    if (!item.name) {
      continue;
    }
    const modelId = item.name.replace(LEADING_MODELS_PREFIX_RE, "");
    const methods = item.supportedGenerationMethods ?? [];
    if (methods.includes("embedContent") && EMBEDDING_MODEL_RE.test(modelId)) {
      results.push({
        dimensions: 768,
        isEmbedding: true,
        modelId,
        name: item.displayName?.trim() || modelId,
        provider: "google",
      });
      continue;
    }
    if (
      !methods.includes("generateContent") ||
      !modelId.startsWith("gemini-")
    ) {
      continue;
    }
    results.push({
      capabilities: buildCapabilities(modelId, true),
      contextLength: item.inputTokenLimit,
      modelId,
      name: item.displayName?.trim() || modelId,
      provider: "google",
      supportsVision: true,
    });
  }
  return results.slice(0, 40);
};

const fetchOpenRouterModels = async (
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<RemoteProviderModel[]> => {
  const payload = await fetchJsonWithTimeout<{
    data?: {
      architecture?: { input_modalities?: string[]; modality?: string };
      context_length?: number;
      id?: string;
      name?: string;
    }[];
  }>("https://openrouter.ai/api/v1/models", timeoutMs, fetchImpl, {
    Authorization: `Bearer ${apiKey}`,
    "HTTP-Referer": "https://pdf-reader.local",
    "X-Title": "AI-Native PDF Reader",
  });

  if (!Array.isArray(payload?.data)) {
    return [];
  }

  const results: RemoteProviderModel[] = [];
  for (const item of payload.data) {
    if (!item.id || !OPENROUTER_PREFERRED_PREFIX_RE.test(item.id)) {
      continue;
    }
    const inputModalities = item.architecture?.input_modalities ?? [];
    const modalityStr = item.architecture?.modality ?? "";
    const supportsVision =
      inputModalities.includes("image") || modalityStr.includes("image");
    results.push({
      capabilities: buildCapabilities(item.id, supportsVision),
      contextLength: item.context_length,
      modelId: item.id,
      name: item.name?.trim() || item.id,
      provider: "openrouter",
      supportsVision,
    });
    if (results.length >= MAX_OPENROUTER_MODELS) {
      break;
    }
  }
  return results;
};

export const fetchRemoteProviderModels = async (
  options: FetchRemoteProviderModelsOptions
): Promise<RemoteProviderModel[]> => {
  const timeoutMs = options.timeoutMs ?? REMOTE_CATALOG_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const { apiKeys } = options;

  const tasks: Promise<RemoteProviderModel[]>[] = [];
  if (apiKeys.anthropic?.trim()) {
    tasks.push(
      fetchAnthropicModels(apiKeys.anthropic.trim(), timeoutMs, fetchImpl)
    );
  }
  if (apiKeys.openai?.trim()) {
    tasks.push(fetchOpenAiModels(apiKeys.openai.trim(), timeoutMs, fetchImpl));
  }
  if (apiKeys.google?.trim()) {
    tasks.push(fetchGoogleModels(apiKeys.google.trim(), timeoutMs, fetchImpl));
  }
  if (apiKeys.openrouter?.trim()) {
    tasks.push(
      fetchOpenRouterModels(apiKeys.openrouter.trim(), timeoutMs, fetchImpl)
    );
  }

  if (tasks.length === 0) {
    return [];
  }

  const settled = await Promise.all(tasks);
  return settled.flat();
};
