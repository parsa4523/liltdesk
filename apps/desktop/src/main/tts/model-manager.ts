import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { promisify } from "node:util";

import type {
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
} from "../../shared/types/tts";

const execFileAsync = promisify(execFile);

interface ModelCatalogEntry {
  category: "tts" | "aligner" | "embedding";
  description: string;
  downloadUrl: string;
  id: LocalModelId;
  license: string;
  name: string;
  rawRelativePath?: string;
  relativePath: string;
  requiresConversion?: boolean;
  sha256?: string;
  sizeMb: number;
}

export const LOCAL_MODEL_CATALOG: readonly ModelCatalogEntry[] = [
  {
    category: "tts",
    description:
      "Fast local neural TTS voice model for audio.cpp supporting English, Spanish, French, Hindi, Italian, Portuguese, and Chinese.",
    downloadUrl:
      "https://huggingface.co/hexgrad/Kokoro-82M/resolve/main/kokoro-v1_0.pth",
    id: "kokoro-82m",
    license: "Apache-2.0",
    name: "Kokoro 82M (GGUF)",
    relativePath: path.join("tts", "kokoro-82m.gguf"),
    sizeMb: 82,
  },
  {
    category: "aligner",
    description:
      "Forced audio-text aligner (20 ms frames) for exact offline word timings with audio.cpp. Non-commercial license (CC-BY-NC-4.0); converted locally on first download.",
    downloadUrl:
      "https://huggingface.co/MahmoudAshraf/mms-300m-1130-forced-aligner/resolve/main/model.safetensors",
    id: "mms-300m-aligner",
    license: "CC-BY-NC-4.0 (Non-Commercial Only)",
    name: "Meta MMS-300M Forced Aligner",
    rawRelativePath: path.join("tts", "mms-300m-aligner.raw.safetensors"),
    relativePath: path.join("tts", "mms-300m-aligner.gguf"),
    requiresConversion: true,
    sizeMb: 356,
  },
  {
    category: "embedding",
    description:
      "Lightweight 384-dim local English embedding model (Xenova/bge-small-en-v1.5) for offline hybrid RAG search.",
    downloadUrl:
      "https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/main/onnx/model_quantized.onnx",
    id: "bge-small-en-v1.5",
    license: "MIT",
    name: "BGE Small EN v1.5 (ONNX)",
    relativePath: path.join(
      "embeddings",
      "bge-small-en-v1.5",
      "model_quantized.onnx"
    ),
    sizeMb: 33,
  },
  {
    category: "embedding",
    description:
      "High-accuracy 768-dim local embedding model (nomic-ai/nomic-embed-text-v1.5) with long context window for academic papers.",
    downloadUrl:
      "https://huggingface.co/nomic-ai/nomic-embed-text-v1.5/resolve/main/onnx/model_quantized.onnx",
    id: "nomic-embed-text-v1.5",
    license: "Apache-2.0",
    name: "Nomic Embed Text v1.5 (ONNX)",
    relativePath: path.join(
      "embeddings",
      "nomic-embed-text-v1.5",
      "model_quantized.onnx"
    ),
    sizeMb: 137,
  },
];

export interface ModelManagerOptions {
  fetchImpl?: typeof fetch;
  getAudioCppConverterPath?: () => string | undefined;
  userDataPath: string;
}

const fileExists = async (targetPath: string): Promise<boolean> => {
  try {
    await access(targetPath);
    const info = await stat(targetPath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
};

const safeRemove = async (targetPath: string): Promise<void> => {
  try {
    await rm(targetPath, { force: true });
  } catch {
    // Ignore missing files
  }
};

const isAbortError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "AbortError" ||
    error.message.toLowerCase().includes("abort"));

const findCatalogEntry = (modelId: LocalModelId): ModelCatalogEntry => {
  const entry = LOCAL_MODEL_CATALOG.find((item) => item.id === modelId);
  if (!entry) {
    throw new Error(`Unknown local model ID: ${modelId}`);
  }
  return entry;
};

const streamBodyToFile = async (params: {
  body: ReadableStream<Uint8Array>;
  emit: (progress: ModelDownloadProgress) => void;
  modelId: LocalModelId;
  signal?: AbortSignal;
  tempPath: string;
  totalBytes: number;
}): Promise<number> => {
  let bytesDownloaded = 0;
  let lastReportAt = 0;

  const trackProgress = async function* trackProgress(
    source: AsyncIterable<Buffer>
  ): AsyncIterable<Buffer> {
    for await (const chunk of source) {
      bytesDownloaded += chunk.byteLength;
      const now = Date.now();
      if (now - lastReportAt >= 150) {
        lastReportAt = now;
        const percent =
          params.totalBytes > 0
            ? Math.min(
                97,
                Math.round((bytesDownloaded / params.totalBytes) * 100)
              )
            : 0;
        params.emit({
          bytesDownloaded,
          modelId: params.modelId,
          percent,
          status: "downloading",
          totalBytes: params.totalBytes,
        });
      }
      yield chunk;
    }
  };

  const nodeReadable = Readable.fromWeb(
    params.body as unknown as NodeReadableStream<Uint8Array>
  );
  const writer = createWriteStream(params.tempPath);
  await pipeline(nodeReadable, trackProgress, writer, {
    signal: params.signal,
  });

  return bytesDownloaded;
};

export class ModelManager {
  private readonly modelsRoot: string;
  private readonly getAudioCppConverterPath?: () => string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ModelManagerOptions) {
    this.modelsRoot = path.join(options.userDataPath, "models");
    this.getAudioCppConverterPath = options.getAudioCppConverterPath;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getModelsRoot(): string {
    return this.modelsRoot;
  }

  private resolveTargetPath(entry: ModelCatalogEntry): string {
    return path.join(this.modelsRoot, entry.relativePath);
  }

  private resolveRawPath(entry: ModelCatalogEntry): string | null {
    if (!entry.rawRelativePath) {
      return null;
    }
    return path.join(this.modelsRoot, entry.rawRelativePath);
  }

  listModels(): Promise<LocalModelInfo[]> {
    return Promise.all(
      LOCAL_MODEL_CATALOG.map(async (entry): Promise<LocalModelInfo> => {
        const targetPath = this.resolveTargetPath(entry);
        const rawPath = this.resolveRawPath(entry);
        const [targetInstalled, rawInstalled] = await Promise.all([
          fileExists(targetPath),
          rawPath ? fileExists(rawPath) : Promise.resolve(false),
        ]);

        const installed = targetInstalled || rawInstalled;
        let localPath: string | undefined;
        if (targetInstalled) {
          localPath = targetPath;
        } else if (rawInstalled && rawPath) {
          localPath = rawPath;
        }

        return {
          category: entry.category,
          description: entry.description,
          downloadUrl: entry.downloadUrl,
          id: entry.id,
          installed,
          license: entry.license,
          localPath,
          name: entry.name,
          requiresConversion: entry.requiresConversion,
          sha256: entry.sha256,
          sizeMb: entry.sizeMb,
        };
      })
    );
  }

  async getModelPath(modelId: LocalModelId): Promise<string | null> {
    const entry = findCatalogEntry(modelId);
    const targetPath = this.resolveTargetPath(entry);
    if (await fileExists(targetPath)) {
      return targetPath;
    }
    const rawPath = this.resolveRawPath(entry);
    if (rawPath && (await fileExists(rawPath))) {
      return rawPath;
    }
    return null;
  }

  async verifyChecksum(
    filePath: string,
    expectedSha256: string
  ): Promise<boolean> {
    if (!this.modelsRoot) {
      return false;
    }
    const normalizedExpected = expectedSha256.trim().toLowerCase();
    const hash = createHash("sha256");

    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk as Buffer);
    }

    return hash.digest("hex").toLowerCase() === normalizedExpected;
  }

  async downloadModel(
    modelId: LocalModelId,
    onProgress?: (progress: ModelDownloadProgress) => void,
    signal?: AbortSignal
  ): Promise<LocalModelInfo> {
    const entry = findCatalogEntry(modelId);
    const finalPath = this.resolveTargetPath(entry);
    const rawDownloadPath =
      entry.requiresConversion && entry.rawRelativePath
        ? path.join(this.modelsRoot, entry.rawRelativePath)
        : finalPath;

    await mkdir(path.dirname(rawDownloadPath), { recursive: true });
    const tempPath = `${rawDownloadPath}.tmp.${randomUUID()}`;

    const emit = (progress: ModelDownloadProgress): void => {
      onProgress?.(progress);
    };

    try {
      const response = await this.fetchImpl(entry.downloadUrl, { signal });
      if (!response.ok || !response.body) {
        throw new Error(
          `Failed to download ${entry.name}: HTTP ${response.status} ${response.statusText}`
        );
      }

      const contentLengthHeader = response.headers.get("content-length");
      const totalBytes = contentLengthHeader
        ? Math.trunc(Number(contentLengthHeader))
        : entry.sizeMb * 1024 * 1024;

      const bytesDownloaded = await streamBodyToFile({
        body: response.body,
        emit,
        modelId,
        signal,
        tempPath,
        totalBytes:
          Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0,
      });

      emit({
        bytesDownloaded,
        message: "Verifying downloaded model integrity...",
        modelId,
        percent: 98,
        status: "verifying",
        totalBytes: totalBytes || bytesDownloaded,
      });

      if (entry.sha256) {
        const valid = await this.verifyChecksum(tempPath, entry.sha256);
        if (!valid) {
          throw new Error(
            `SHA-256 checksum verification failed for ${entry.name}`
          );
        }
      }

      await rename(tempPath, rawDownloadPath);

      let resolvedLocalPath = rawDownloadPath;
      if (entry.requiresConversion && rawDownloadPath !== finalPath) {
        resolvedLocalPath = await this.runLocalConversion({
          bytesDownloaded,
          emit,
          entry,
          finalPath,
          rawDownloadPath,
          signal,
        });
      }

      emit({
        bytesDownloaded,
        message: `${entry.name} ready`,
        modelId,
        percent: 100,
        status: "complete",
        totalBytes: totalBytes || bytesDownloaded,
      });

      return {
        category: entry.category,
        description: entry.description,
        downloadUrl: entry.downloadUrl,
        id: entry.id,
        installed: true,
        license: entry.license,
        localPath: resolvedLocalPath,
        name: entry.name,
        requiresConversion: entry.requiresConversion,
        sha256: entry.sha256,
        sizeMb: entry.sizeMb,
      };
    } catch (error) {
      await safeRemove(tempPath);

      if (signal?.aborted || isAbortError(error)) {
        emit({
          bytesDownloaded: 0,
          message: "Download cancelled",
          modelId,
          percent: 0,
          status: "cancelled",
          totalBytes: 0,
        });
        throw new Error(`Download cancelled for ${entry.name}`, {
          cause: error,
        });
      }

      const message = error instanceof Error ? error.message : String(error);
      emit({
        bytesDownloaded: 0,
        message,
        modelId,
        percent: 0,
        status: "error",
        totalBytes: 0,
      });
      throw error;
    }
  }

  private async runLocalConversion(params: {
    bytesDownloaded: number;
    emit: (progress: ModelDownloadProgress) => void;
    entry: ModelCatalogEntry;
    finalPath: string;
    rawDownloadPath: string;
    signal?: AbortSignal;
  }): Promise<string> {
    params.emit({
      bytesDownloaded: params.bytesDownloaded,
      message: "Converting checkpoint to audio.cpp GGUF format...",
      modelId: params.entry.id,
      percent: 99,
      status: "converting",
      totalBytes: params.bytesDownloaded,
    });

    const converterBinary = this.getAudioCppConverterPath?.();
    if (!converterBinary || !(await fileExists(converterBinary))) {
      return params.rawDownloadPath;
    }

    const tempConverted = `${params.finalPath}.tmp.${randomUUID()}`;
    try {
      await execFileAsync(
        converterBinary,
        [
          "--model-type",
          "mms_forced_aligner",
          "--input",
          params.rawDownloadPath,
          "--output",
          tempConverted,
          "--quant",
          "q8_0",
        ],
        { signal: params.signal }
      );
      await rename(tempConverted, params.finalPath);
      await safeRemove(params.rawDownloadPath);
      return params.finalPath;
    } catch (error) {
      await safeRemove(tempConverted);
      if (params.signal?.aborted) {
        throw error;
      }
      return params.rawDownloadPath;
    }
  }

  async deleteModel(modelId: LocalModelId): Promise<void> {
    const entry = findCatalogEntry(modelId);
    const targetPath = this.resolveTargetPath(entry);
    const rawPath = this.resolveRawPath(entry);

    await safeRemove(targetPath);
    if (rawPath) {
      await safeRemove(rawPath);
    }
  }
}
