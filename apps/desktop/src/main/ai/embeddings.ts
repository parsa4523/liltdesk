import { mkdir } from "node:fs/promises";

import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { embedMany } from "ai";

import type { EmbeddingProfileConfig } from "../../shared/types/ai";

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const LOCAL_ONNX_BATCH_SIZE = 32;
const CLOUD_EMBED_BATCH_SIZE = 64;
const TRAILING_SLASH_RE = /\/+$/u;
const TRAILING_V1_RE = /\/v1\/?$/iu;

export interface EmbeddingClient {
  embedTexts: (
    texts: string[],
    profile: EmbeddingProfileConfig,
    apiKey?: string
  ) => Promise<number[][]>;
  embedQuery: (
    text: string,
    profile: EmbeddingProfileConfig,
    apiKey?: string
  ) => Promise<number[]>;
}

export interface EmbeddingServiceOptions {
  /** Cache directory for downloaded HuggingFace ONNX models (<userData>/models/embeddings). */
  cacheDir?: string;
  /** Optional custom fetch implementation (useful for testing). */
  fetchImpl?: typeof fetch;
}

interface OnnxTensorOutput {
  data?: ArrayLike<number>;
  dims?: number[];
  tolist?: () => unknown;
}

type FeatureExtractionPipelineFn = (
  inputs: string[],
  options: { pooling: "mean"; normalize: boolean }
) => Promise<OnnxTensorOutput>;

const normalizeVector = (vector: number[]): number[] => {
  let sumSq = 0;
  for (const value of vector) {
    sumSq += value * value;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0 || !Number.isFinite(norm)) {
    return vector;
  }
  return vector.map((value) => value / norm);
};

const extractVectorsFromTensor = (
  output: OnnxTensorOutput,
  expectedCount: number
): number[][] => {
  if (typeof output.tolist === "function") {
    const raw = output.tolist();
    if (Array.isArray(raw) && raw.length > 0) {
      if (Array.isArray(raw[0])) {
        return (raw as number[][]).map((row) =>
          normalizeVector(row.map(Number))
        );
      }
      return [normalizeVector((raw as number[]).map(Number))];
    }
  }

  if (output.data && output.dims && output.dims.length >= 2) {
    const rows = output.dims[0] ?? expectedCount;
    const cols = output.dims.at(-1) ?? 0;
    const vectors: number[][] = [];
    for (let r = 0; r < rows; r += 1) {
      const row: number[] = [];
      const offset = r * cols;
      for (let c = 0; c < cols; c += 1) {
        row.push(Number(output.data[offset + c] ?? 0));
      }
      vectors.push(normalizeVector(row));
    }
    return vectors;
  }

  if (output.data && expectedCount === 1) {
    const row = Array.from(output.data, Number);
    return [normalizeVector(row)];
  }

  throw new Error("Unexpected ONNX feature-extraction tensor output shape.");
};

const resolveOllamaRootUrl = (baseUrl?: string): string => {
  const raw = (baseUrl ?? DEFAULT_OLLAMA_BASE_URL).trim();
  const withoutTrailing = raw.replace(TRAILING_SLASH_RE, "");
  return withoutTrailing.replace(TRAILING_V1_RE, "");
};

const resolveOllamaOpenAiCompatUrl = (baseUrl?: string): string =>
  `${resolveOllamaRootUrl(baseUrl)}/v1`;

const chunkArray = <T>(items: T[], batchSize: number): T[][] => {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return batches;
};

const runBatchesSequentially = async <T, R>(
  batches: T[],
  fn: (batch: T) => Promise<R[]>,
  index = 0,
  accumulated: R[] = []
): Promise<R[]> => {
  const batch = batches[index];
  if (!batch) {
    return accumulated;
  }
  const next = await fn(batch);
  for (const item of next) {
    accumulated.push(item);
  }
  return await runBatchesSequentially(batches, fn, index + 1, accumulated);
};

const embedInBatchesWithAiSdk = async (
  texts: string[],
  model: Parameters<typeof embedMany>[0]["model"]
): Promise<number[][]> => {
  const batches = chunkArray(texts, CLOUD_EMBED_BATCH_SIZE);
  return await runBatchesSequentially(batches, async (batch) => {
    const { embeddings } = await embedMany({
      model,
      values: batch,
    });
    return embeddings;
  });
};

export class EmbeddingService implements EmbeddingClient {
  private readonly cacheDir?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onnxPipelines = new Map<
    string,
    Promise<FeatureExtractionPipelineFn>
  >();

  constructor(options: EmbeddingServiceOptions = {}) {
    this.cacheDir = options.cacheDir;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async embedTexts(
    texts: string[],
    profile: EmbeddingProfileConfig,
    apiKey?: string
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    switch (profile.provider) {
      case "local-onnx": {
        return await this.embedWithLocalOnnx(texts, profile);
      }
      case "ollama": {
        return await this.embedWithOllama(texts, profile, apiKey);
      }
      case "openai": {
        return await this.embedWithOpenAi(texts, profile, apiKey);
      }
      case "google": {
        return await this.embedWithGoogle(texts, profile, apiKey);
      }
      default: {
        const exhaustive: never = profile.provider;
        throw new Error(
          `Unsupported embedding provider: ${String(exhaustive)}`
        );
      }
    }
  }

  async embedQuery(
    text: string,
    profile: EmbeddingProfileConfig,
    apiKey?: string
  ): Promise<number[]> {
    const [first] = await this.embedTexts([text], profile, apiKey);
    if (!first) {
      throw new Error(
        `Embedding provider "${profile.provider}" returned no vector for query.`
      );
    }
    return first;
  }

  private async getLocalOnnxPipeline(
    modelId: string
  ): Promise<FeatureExtractionPipelineFn> {
    const cached = this.onnxPipelines.get(modelId);
    if (cached) {
      return await cached;
    }

    const loader = (async (): Promise<FeatureExtractionPipelineFn> => {
      const transformers = await import("@huggingface/transformers");
      if (this.cacheDir) {
        await mkdir(this.cacheDir, { recursive: true });
        transformers.env.cacheDir = this.cacheDir;
      }
      transformers.env.allowLocalModels = true;

      const extractor = await transformers.pipeline(
        "feature-extraction",
        modelId
      );
      return extractor as unknown as FeatureExtractionPipelineFn;
    })();

    this.onnxPipelines.set(modelId, loader);
    try {
      return await loader;
    } catch (error) {
      this.onnxPipelines.delete(modelId);
      throw error;
    }
  }

  private async embedWithLocalOnnx(
    texts: string[],
    profile: EmbeddingProfileConfig
  ): Promise<number[][]> {
    const extractor = await this.getLocalOnnxPipeline(profile.modelId);
    const batches = chunkArray(texts, LOCAL_ONNX_BATCH_SIZE);

    return await runBatchesSequentially(batches, async (batch) => {
      const tensor = await extractor(batch, {
        normalize: true,
        pooling: "mean",
      });
      return extractVectorsFromTensor(tensor, batch.length);
    });
  }

  private async embedWithOllama(
    texts: string[],
    profile: EmbeddingProfileConfig,
    apiKey?: string
  ): Promise<number[][]> {
    const rootUrl = resolveOllamaRootUrl(profile.baseUrl);
    const endpoint = `${rootUrl}/api/embed`;

    const response = await this.fetchImpl(endpoint, {
      body: JSON.stringify({
        input: texts,
        model: profile.modelId,
      }),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    });

    if (response.ok) {
      const payload = (await response.json()) as {
        embeddings?: number[][];
      };
      if (
        Array.isArray(payload.embeddings) &&
        payload.embeddings.length === texts.length
      ) {
        return payload.embeddings.map((vector) => normalizeVector(vector));
      }
    }

    if (response.status !== 404) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `Ollama embeddings request failed (${response.status}): ${detail || response.statusText}`
      );
    }

    // Fallback for older Ollama servers using OpenAI-compatible /v1/embeddings
    const provider = createOpenAICompatible({
      apiKey: apiKey ?? "ollama",
      baseURL: resolveOllamaOpenAiCompatUrl(profile.baseUrl),
      fetch: this.fetchImpl,
      name: "ollama",
    });

    return await embedInBatchesWithAiSdk(
      texts,
      provider.embeddingModel(profile.modelId)
    );
  }

  private async embedWithOpenAi(
    texts: string[],
    profile: EmbeddingProfileConfig,
    apiKey?: string
  ): Promise<number[][]> {
    const provider = createOpenAI({
      apiKey,
      baseURL: profile.baseUrl,
      fetch: this.fetchImpl,
    });

    return await embedInBatchesWithAiSdk(
      texts,
      provider.embeddingModel(profile.modelId)
    );
  }

  private async embedWithGoogle(
    texts: string[],
    profile: EmbeddingProfileConfig,
    apiKey?: string
  ): Promise<number[][]> {
    const provider = createGoogle({
      apiKey,
      baseURL: profile.baseUrl,
      fetch: this.fetchImpl,
    });

    return await embedInBatchesWithAiSdk(
      texts,
      provider.embeddingModel(profile.modelId)
    );
  }
}
