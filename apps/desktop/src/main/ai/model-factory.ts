import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import type {
  DiscoveredLocalModel,
  ModelProfileConfig,
} from "../../shared/types/ai";

export type AppLanguageModel = ReturnType<ReturnType<typeof createOpenAI>>;

const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";
const DEFAULT_LMSTUDIO_BASE_URL = "http://127.0.0.1:1234/v1";
const DEFAULT_OPENAI_COMPAT_BASE_URL = "http://127.0.0.1:8080/v1";
const DEFAULT_DISCOVERY_TIMEOUT_MS = 1500;
const TRAILING_SLASH_RE = /\/+$/u;
const TRAILING_V1_RE = /\/v1\/?$/iu;
const EMBEDDING_MODEL_RE =
  /embed|bge-|bge_|e5-|nomic-embed|mxbai|minilm|snowflake-arctic-embed|text-embedding/iu;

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
  fetchImpl: typeof fetch
): Promise<T | null> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(url, {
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
