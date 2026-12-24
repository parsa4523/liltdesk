import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import type { Dirent } from "node:fs";
import {
  access,
  chmod,
  cp,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { promisify } from "node:util";

import {
  LAYOUT_MODEL_SHA256,
  LAYOUT_MODEL_URL,
} from "../../core/ingestion/layout-model";
import type {
  LocalModelCategory,
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
  ModelStorageInfo,
  ModelStorageSubdirInfo,
} from "../../shared/types/tts";

const execFileAsync = promisify(execFile);

export const AUDIO_CPP_RELEASE_VERSION = "v0.9.8";
const AUDIO_CPP_RUNTIME_DIRNAME = "audio-cpp-runtime";
const GGUF_MAGIC = Buffer.from("GGUF", "ascii");

interface CompanionDownload {
  relativePath: string;
  url: string;
}

interface ModelCatalogEntry {
  alternateRelativePaths?: readonly string[];
  category: LocalModelCategory;
  companionFiles?: readonly CompanionDownload[];
  description: string;
  downloadUrl: string;
  id: LocalModelId;
  languages?: string;
  license: string;
  name: string;
  quantization?: string;
  recommended?: boolean;
  relativePath: string;
  requiresAudioCppRuntime?: boolean;
  runtime: "audio.cpp" | "onnx";
  sha256?: string;
  sizeMb: number;
  validateFormat?: "gguf";
}

const buildHfCompanionFiles = (
  repoId: string,
  baseDir: string
): readonly CompanionDownload[] => {
  const files = [
    "config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
  ];
  return files.map((fileName) => ({
    relativePath: path.join(baseDir, fileName),
    url: `https://huggingface.co/${repoId}/resolve/main/${fileName}`,
  }));
};

export const LOCAL_MODEL_CATALOG: readonly ModelCatalogEntry[] = [
  {
    category: "tts",
    description:
      "Fast local neural TTS voice model with 54 built-in voices across English, Spanish, French, Hindi, Italian, Portuguese, and Chinese.",
    downloadUrl:
      "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Kokoro-82M-GGUF/kokoro-82m-q8_0.gguf",
    id: "kokoro-82m",
    languages: "7 languages · 54 voices",
    license: "Apache-2.0",
    name: "Kokoro 82M (Q8_0)",
    quantization: "Q8_0 GGUF",
    recommended: true,
    relativePath: path.join("tts", "kokoro-82m.gguf"),
    requiresAudioCppRuntime: true,
    runtime: "audio.cpp",
    sizeMb: 181,
    validateFormat: "gguf",
  },
  {
    category: "tts",
    description:
      "Full BF16 precision Kokoro 82M checkpoint for maximum vocal clarity with the same 54 multilingual preset voices.",
    downloadUrl:
      "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Kokoro-82M-GGUF/kokoro-82m-bf16.gguf",
    id: "kokoro-82m-bf16",
    languages: "7 languages · 54 voices",
    license: "Apache-2.0",
    name: "Kokoro 82M (BF16)",
    quantization: "BF16 GGUF",
    relativePath: path.join("tts", "kokoro-82m-bf16.gguf"),
    requiresAudioCppRuntime: true,
    runtime: "audio.cpp",
    sizeMb: 202,
    validateFormat: "gguf",
  },
  {
    category: "tts",
    description:
      "Ultra-lightweight single-speaker US English neural TTS optimized for minimal disk and CPU usage.",
    downloadUrl:
      "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Piper-TTS-GGUF/piper-en-us-lessac-medium-orig.gguf",
    id: "piper-lessac-medium",
    languages: "English (US) · 1 voice",
    license: "MIT",
    name: "Piper Lessac Medium",
    quantization: "Native GGUF",
    relativePath: path.join("tts", "piper-en-us-lessac-medium.gguf"),
    requiresAudioCppRuntime: true,
    runtime: "audio.cpp",
    sizeMb: 60,
    validateFormat: "gguf",
  },
  {
    category: "tts",
    description:
      "Expressive English TTS model with 8 curated male and female voices and built-in text frontend (no eSpeak required).",
    downloadUrl:
      "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/KittenTTS-GGUF/kitten-tts-mini-0.8-orig.gguf",
    id: "kitten-tts-mini",
    languages: "English · 8 voices",
    license: "Apache-2.0",
    name: "KittenTTS Mini 0.8",
    quantization: "Native GGUF",
    relativePath: path.join("tts", "kitten-tts-mini-0.8.gguf"),
    requiresAudioCppRuntime: true,
    runtime: "audio.cpp",
    sizeMb: 288,
    validateFormat: "gguf",
  },
  {
    category: "aligner",
    description:
      "Fast CTC forced audio-text aligner (20 ms frames) for exact offline word highlight sync with audio.cpp.",
    downloadUrl:
      "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/MMS-Forced-Aligner-GGUF/mms-forced-aligner-f16.gguf",
    id: "mms-300m-aligner",
    languages: "English & Dutch Latin",
    license: "CC-BY-NC-4.0 (Non-Commercial Only)",
    name: "Meta MMS-300M Forced Aligner",
    quantization: "F16 GGUF",
    relativePath: path.join("tts", "mms-300m-aligner.gguf"),
    requiresAudioCppRuntime: true,
    runtime: "audio.cpp",
    sizeMb: 602,
    validateFormat: "gguf",
  },
  {
    category: "aligner",
    description:
      "High-accuracy 0.6B multilingual forced aligner with permissive Apache-2.0 license for 11 languages.",
    downloadUrl:
      "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/main/Qwen3-ForcedAligner-0.6B-GGUF/qwen3-forced-aligner-0.6b-q8_0.gguf",
    id: "qwen3-forced-aligner",
    languages: "11 languages",
    license: "Apache-2.0",
    name: "Qwen3 Forced Aligner 0.6B",
    quantization: "Q8_0 GGUF",
    recommended: true,
    relativePath: path.join("tts", "qwen3-forced-aligner-0.6b-q8_0.gguf"),
    requiresAudioCppRuntime: true,
    runtime: "audio.cpp",
    sizeMb: 1090,
    validateFormat: "gguf",
  },
  {
    alternateRelativePaths: [
      path.join(
        "embeddings",
        "Xenova",
        "bge-small-en-v1.5",
        "onnx",
        "model.onnx"
      ),
    ],
    category: "embedding",
    companionFiles: buildHfCompanionFiles(
      "Xenova/bge-small-en-v1.5",
      path.join("embeddings", "Xenova", "bge-small-en-v1.5")
    ),
    description:
      "Lightweight 384-dim English embedding model for fast, zero-setup offline hybrid RAG search.",
    downloadUrl:
      "https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/main/onnx/model_quantized.onnx",
    id: "bge-small-en-v1.5",
    languages: "English · 384d",
    license: "MIT",
    name: "BGE Small EN v1.5",
    quantization: "ONNX q8",
    recommended: true,
    relativePath: path.join(
      "embeddings",
      "Xenova",
      "bge-small-en-v1.5",
      "onnx",
      "model_quantized.onnx"
    ),
    runtime: "onnx",
    sizeMb: 33,
  },
  {
    alternateRelativePaths: [
      path.join(
        "embeddings",
        "nomic-ai",
        "nomic-embed-text-v1.5",
        "onnx",
        "model.onnx"
      ),
    ],
    category: "embedding",
    companionFiles: buildHfCompanionFiles(
      "nomic-ai/nomic-embed-text-v1.5",
      path.join("embeddings", "nomic-ai", "nomic-embed-text-v1.5")
    ),
    description:
      "High-accuracy 768-dim long-context embedding model ideal for dense academic papers and technical PDFs.",
    downloadUrl:
      "https://huggingface.co/nomic-ai/nomic-embed-text-v1.5/resolve/main/onnx/model_quantized.onnx",
    id: "nomic-embed-text-v1.5",
    languages: "English · 768d",
    license: "Apache-2.0",
    name: "Nomic Embed Text v1.5",
    quantization: "ONNX q8",
    relativePath: path.join(
      "embeddings",
      "nomic-ai",
      "nomic-embed-text-v1.5",
      "onnx",
      "model_quantized.onnx"
    ),
    runtime: "onnx",
    sizeMb: 137,
  },
  {
    category: "layout",
    description:
      "RT-DETR int8 layout detector (Docling Heron) for accurate multi-column PDF reading-order and figure segmentation.",
    downloadUrl: LAYOUT_MODEL_URL,
    id: "docling-layout-heron",
    languages: "Document layout",
    license: "Apache-2.0",
    name: "Docling Layout Heron",
    quantization: "ONNX int8",
    recommended: true,
    relativePath: path.join("layout", ".models", "layout_heron.onnx"),
    runtime: "onnx",
    sha256: LAYOUT_MODEL_SHA256,
    sizeMb: 66,
  },
];

export interface ModelManagerOptions {
  fetchImpl?: typeof fetch;
  getAudioCppBinaryOverride?: () => string | undefined;
  getModelsRoot?: () => string;
  resourcesPath?: string;
  userDataPath: string;
}

const statFile = async (
  targetPath: string
): Promise<{ size: number } | null> => {
  try {
    await access(targetPath);
    const info = await stat(targetPath);
    if (info.isFile() && info.size > 0) {
      return { size: info.size };
    }
    return null;
  } catch {
    return null;
  }
};

const isValidGgufFile = async (filePath: string): Promise<boolean> => {
  try {
    const handle = await open(filePath, "r");
    try {
      const header = Buffer.alloc(4);
      const { bytesRead } = await handle.read(header, 0, 4, 0);
      return bytesRead === 4 && header.equals(GGUF_MAGIC);
    } finally {
      await handle.close();
    }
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

const emitDownloadFailure = (
  entry: ModelCatalogEntry,
  error: unknown,
  emit: (progress: ModelDownloadProgress) => void,
  signal?: AbortSignal
): never => {
  if (signal?.aborted || isAbortError(error)) {
    emit({
      bytesDownloaded: 0,
      message: "Download cancelled",
      modelId: entry.id,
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
    modelId: entry.id,
    percent: 0,
    status: "error",
    totalBytes: 0,
  });
  throw error;
};

const findCatalogEntry = (modelId: LocalModelId): ModelCatalogEntry => {
  const entry = LOCAL_MODEL_CATALOG.find((item) => item.id === modelId);
  if (!entry) {
    throw new Error(`Unknown local model ID: ${modelId}`);
  }
  return entry;
};

const getAudioCppReleaseAsset = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): { assetName: string; binaryName: string; isZip: boolean } | null => {
  const ver = AUDIO_CPP_RELEASE_VERSION;
  if (platform === "darwin" && arch === "arm64") {
    return {
      assetName: `audio-${ver}-bin-macos-arm64-metal.tar.gz`,
      binaryName: "audiocpp_server",
      isZip: false,
    };
  }
  if (platform === "darwin") {
    return {
      assetName: `audio-${ver}-bin-macos-x64-cpu.tar.gz`,
      binaryName: "audiocpp_server",
      isZip: false,
    };
  }
  if (platform === "linux" && arch === "x64") {
    return {
      assetName: `audio-${ver}-bin-ubuntu-x64-cpu-portable.tar.gz`,
      binaryName: "audiocpp_server",
      isZip: false,
    };
  }
  if (platform === "win32" && arch === "x64") {
    return {
      assetName: `audio-${ver}-bin-windows-x64-cpu-portable.zip`,
      binaryName: "audiocpp_server.exe",
      isZip: true,
    };
  }
  return null;
};

const measureDirectory = async (
  dirPath: string
): Promise<{ fileCount: number; sizeBytes: number }> => {
  let entries: Dirent[];
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return { fileCount: 0, sizeBytes: 0 };
  }

  const results = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        return await measureDirectory(fullPath);
      }
      if (entry.isFile()) {
        try {
          const info = await stat(fullPath);
          return { fileCount: 1, sizeBytes: info.size };
        } catch {
          return { fileCount: 0, sizeBytes: 0 };
        }
      }
      return { fileCount: 0, sizeBytes: 0 };
    })
  );

  let fileCount = 0;
  let sizeBytes = 0;
  for (const item of results) {
    fileCount += item.fileCount;
    sizeBytes += item.sizeBytes;
  }
  return { fileCount, sizeBytes };
};

const streamBodyToFile = async (params: {
  body: ReadableStream<Uint8Array>;
  emit?: (progress: ModelDownloadProgress) => void;
  message?: string;
  modelId: LocalModelId;
  percentRange?: [number, number];
  signal?: AbortSignal;
  tempPath: string;
  totalBytes: number;
}): Promise<number> => {
  let bytesDownloaded = 0;
  let lastReportAt = 0;
  const [minPct, maxPct] = params.percentRange ?? [0, 96];

  const trackProgress = async function* trackProgress(
    source: AsyncIterable<Buffer>
  ): AsyncIterable<Buffer> {
    for await (const chunk of source) {
      bytesDownloaded += chunk.byteLength;
      const now = Date.now();
      if (params.emit && now - lastReportAt >= 150) {
        lastReportAt = now;
        const rawFrac =
          params.totalBytes > 0
            ? Math.min(1, bytesDownloaded / params.totalBytes)
            : 0;
        const percent = Math.round(minPct + rawFrac * (maxPct - minPct));
        params.emit({
          bytesDownloaded,
          message: params.message,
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
  private readonly defaultModelsRoot: string;
  private readonly getModelsRootFn?: () => string;
  private readonly getAudioCppBinaryOverride?: () => string | undefined;
  private readonly resourcesPath?: string;
  private readonly fetchImpl: typeof fetch;
  private runtimeInstallPromise: Promise<string> | null = null;
  private readonly activeDownloads = new Map<LocalModelId, AbortController>();

  constructor(options: ModelManagerOptions) {
    this.defaultModelsRoot = path.join(options.userDataPath, "models");
    this.getModelsRootFn = options.getModelsRoot;
    this.getAudioCppBinaryOverride = options.getAudioCppBinaryOverride;
    this.resourcesPath = options.resourcesPath;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getModelsRoot(): string {
    return this.getModelsRootFn?.() ?? this.defaultModelsRoot;
  }

  getAudioCppRuntimeDir(): string {
    return path.join(this.getModelsRoot(), "tts", AUDIO_CPP_RUNTIME_DIRNAME);
  }

  private resolveTargetPath(entry: ModelCatalogEntry): string {
    return path.join(this.getModelsRoot(), entry.relativePath);
  }

  private resolveAlternatePaths(entry: ModelCatalogEntry): string[] {
    return (entry.alternateRelativePaths ?? []).map((rel) =>
      path.join(this.getModelsRoot(), rel)
    );
  }

  async resolveAudioCppBinaryPath(
    overridePath?: string
  ): Promise<string | null> {
    const binaryName =
      process.platform === "win32" ? "audiocpp_server.exe" : "audiocpp_server";
    const candidates: string[] = [];

    const configured = (
      overridePath ?? this.getAudioCppBinaryOverride?.()
    )?.trim();
    if (configured) {
      candidates.push(configured);
    }

    if (this.resourcesPath) {
      candidates.push(path.join(this.resourcesPath, "bin", binaryName));
    }

    candidates.push(
      path.join(this.getAudioCppRuntimeDir(), binaryName),
      path.join(this.getAudioCppRuntimeDir(), "bin", binaryName)
    );

    const checks = await Promise.all(
      candidates.map(async (candidate) => ({
        candidate,
        exists: Boolean(await statFile(candidate)),
      }))
    );

    const matched = checks.find((item) => item.exists);
    return matched ? matched.candidate : null;
  }

  async ensureAudioCppRuntime(
    onProgress?: (progress: ModelDownloadProgress) => void,
    signal?: AbortSignal,
    modelId: LocalModelId = "kokoro-82m"
  ): Promise<string> {
    const existing = await this.resolveAudioCppBinaryPath();
    if (existing) {
      return existing;
    }

    if (this.runtimeInstallPromise) {
      return await this.runtimeInstallPromise;
    }

    const installTask = this.downloadAndExtractAudioCppRuntime(
      onProgress,
      signal,
      modelId
    );
    this.runtimeInstallPromise = installTask;
    try {
      return await installTask;
    } finally {
      this.runtimeInstallPromise = null;
    }
  }

  private async downloadAndExtractAudioCppRuntime(
    onProgress?: (progress: ModelDownloadProgress) => void,
    signal?: AbortSignal,
    modelId: LocalModelId = "kokoro-82m"
  ): Promise<string> {
    const asset = getAudioCppReleaseAsset();
    if (!asset) {
      throw new Error(
        `No prebuilt audio.cpp runtime binary is available for ${process.platform}/${process.arch}. Set a custom audiocpp_server path in Settings.`
      );
    }

    const url = `https://github.com/0xShug0/audio.cpp/releases/download/${AUDIO_CPP_RELEASE_VERSION}/${asset.assetName}`;
    const runtimeDir = this.getAudioCppRuntimeDir();
    await mkdir(runtimeDir, { recursive: true });
    const archivePath = path.join(
      runtimeDir,
      `${asset.assetName}.tmp.${randomUUID()}`
    );

    try {
      onProgress?.({
        bytesDownloaded: 0,
        message: `Downloading audio.cpp ${AUDIO_CPP_RELEASE_VERSION} runtime…`,
        modelId,
        percent: 90,
        status: "downloading",
        totalBytes: 0,
      });

      const response = await this.fetchImpl(url, { signal });
      if (!response.ok || !response.body) {
        throw new Error(
          `Failed to download audio.cpp runtime (${asset.assetName}): HTTP ${response.status} ${response.statusText}`
        );
      }

      const contentLengthHeader = response.headers.get("content-length");
      const totalBytes = contentLengthHeader
        ? Math.trunc(Number(contentLengthHeader))
        : 0;

      await streamBodyToFile({
        body: response.body,
        emit: onProgress,
        message: `Downloading audio.cpp ${AUDIO_CPP_RELEASE_VERSION} runtime…`,
        modelId,
        percentRange: [90, 97],
        signal,
        tempPath: archivePath,
        totalBytes:
          Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0,
      });

      onProgress?.({
        bytesDownloaded: totalBytes,
        message: "Extracting audio.cpp runtime…",
        modelId,
        percent: 98,
        status: "converting",
        totalBytes,
      });

      const tarArgs = asset.isZip
        ? ["-xf", archivePath, "-C", runtimeDir]
        : ["-xzf", archivePath, "-C", runtimeDir];
      try {
        await execFileAsync("tar", tarArgs, { signal });
      } catch (tarError) {
        if (process.platform === "win32" && asset.isZip) {
          const escapedArchive = archivePath.replaceAll("'", "''");
          const escapedDest = runtimeDir.replaceAll("'", "''");
          await execFileAsync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `Expand-Archive -LiteralPath '${escapedArchive}' -DestinationPath '${escapedDest}' -Force`,
            ],
            { signal }
          );
        } else {
          throw tarError;
        }
      }

      const resolved = await this.resolveAudioCppBinaryPath();
      if (!resolved) {
        throw new Error(
          `Extracted audio.cpp archive did not contain ${asset.binaryName}`
        );
      }

      if (process.platform !== "win32") {
        await chmod(resolved, 0o755);
      }

      return resolved;
    } finally {
      await safeRemove(archivePath);
    }
  }

  private async inspectCatalogEntry(
    entry: ModelCatalogEntry
  ): Promise<LocalModelInfo> {
    const primaryPath = this.resolveTargetPath(entry);
    const primaryStat = await statFile(primaryPath);

    let localPath: string | undefined;
    let sizeBytesOnDisk: number | undefined;
    let installed = false;
    let invalidReason: string | undefined;

    if (primaryStat) {
      if (entry.validateFormat === "gguf") {
        const validGguf = await isValidGgufFile(primaryPath);
        if (validGguf) {
          installed = true;
          localPath = primaryPath;
          sizeBytesOnDisk = primaryStat.size;
        } else {
          installed = false;
          localPath = primaryPath;
          sizeBytesOnDisk = primaryStat.size;
          invalidReason =
            "Existing file is not a valid audio.cpp GGUF checkpoint (legacy format). Re-download to repair.";
        }
      } else {
        installed = true;
        localPath = primaryPath;
        sizeBytesOnDisk = primaryStat.size;
      }
    }

    if (!installed && !invalidReason) {
      const altPaths = this.resolveAlternatePaths(entry);
      const altStats = await Promise.all(
        altPaths.map(async (altPath) => ({
          altPath,
          statInfo: await statFile(altPath),
        }))
      );
      const foundAlt = altStats.find((item) => item.statInfo !== null);
      if (foundAlt?.statInfo) {
        installed = true;
        localPath = foundAlt.altPath;
        sizeBytesOnDisk = foundAlt.statInfo.size;
      }
    }

    return {
      category: entry.category,
      description: entry.description,
      downloadUrl: entry.downloadUrl,
      id: entry.id,
      installed,
      invalidReason,
      languages: entry.languages,
      license: entry.license,
      localPath,
      name: entry.name,
      quantization: entry.quantization,
      recommended: entry.recommended,
      runtime: entry.runtime,
      sha256: entry.sha256,
      sizeBytesOnDisk,
      sizeMb: entry.sizeMb,
    };
  }

  listModels(): Promise<LocalModelInfo[]> {
    return Promise.all(
      LOCAL_MODEL_CATALOG.map((entry) => this.inspectCatalogEntry(entry))
    );
  }

  async getModelPath(modelId: LocalModelId): Promise<string | null> {
    const entry = findCatalogEntry(modelId);
    const info = await this.inspectCatalogEntry(entry);
    return info.installed && info.localPath ? info.localPath : null;
  }

  async verifyChecksum(
    filePath: string,
    expectedSha256: string
  ): Promise<boolean> {
    if (!this.getModelsRoot()) {
      return false;
    }
    const normalizedExpected = expectedSha256.trim().toLowerCase();
    const hash = createHash("sha256");

    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk as Buffer);
    }

    return hash.digest("hex").toLowerCase() === normalizedExpected;
  }

  private async downloadSingleCompanionFile(
    entry: ModelCatalogEntry,
    file: CompanionDownload,
    signal?: AbortSignal
  ): Promise<void> {
    const targetPath = path.join(this.getModelsRoot(), file.relativePath);
    if (await statFile(targetPath)) {
      return;
    }
    await mkdir(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.tmp.${randomUUID()}`;
    try {
      const response = await this.fetchImpl(file.url, { signal });
      if (!response.ok || !response.body) {
        return;
      }
      await streamBodyToFile({
        body: response.body,
        modelId: entry.id,
        signal,
        tempPath,
        totalBytes: 0,
      });
      await rename(tempPath, targetPath);
    } catch (error) {
      await safeRemove(tempPath);
      if (signal?.aborted || isAbortError(error)) {
        throw error;
      }
    }
  }

  private async downloadCompanionFiles(
    entry: ModelCatalogEntry,
    signal?: AbortSignal
  ): Promise<void> {
    if (!entry.companionFiles || entry.companionFiles.length === 0) {
      return;
    }

    await Promise.all(
      entry.companionFiles.map((file) =>
        this.downloadSingleCompanionFile(entry, file, signal)
      )
    );
  }

  private async verifyDownloadedFile(
    entry: ModelCatalogEntry,
    tempPath: string
  ): Promise<void> {
    if (entry.validateFormat === "gguf" && !(await isValidGgufFile(tempPath))) {
      throw new Error(
        `Downloaded file for ${entry.name} is not a valid GGUF binary.`
      );
    }

    if (entry.sha256 && !(await this.verifyChecksum(tempPath, entry.sha256))) {
      throw new Error(`SHA-256 checksum verification failed for ${entry.name}`);
    }
  }

  cancelDownload(modelId: LocalModelId): boolean {
    const controller = this.activeDownloads.get(modelId);
    if (!controller) {
      return false;
    }
    controller.abort();
    this.activeDownloads.delete(modelId);
    return true;
  }

  async downloadModel(
    modelId: LocalModelId,
    onProgress?: (progress: ModelDownloadProgress) => void,
    signal?: AbortSignal
  ): Promise<LocalModelInfo> {
    const entry = findCatalogEntry(modelId);
    const finalPath = this.resolveTargetPath(entry);
    const tempPath = `${finalPath}.tmp.${randomUUID()}`;

    const controller = new AbortController();
    this.activeDownloads.set(modelId, controller);
    const onExternalAbort = (): void => {
      controller.abort();
    };
    if (signal) {
      if (signal.aborted) {
        controller.abort();
      } else {
        signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
    const effectiveSignal = controller.signal;

    const emit = (progress: ModelDownloadProgress): void => {
      onProgress?.(progress);
    };

    try {
      await mkdir(path.dirname(finalPath), { recursive: true });
      const response = await this.fetchImpl(entry.downloadUrl, {
        signal: effectiveSignal,
      });
      if (!response.ok || !response.body) {
        throw new Error(
          `Failed to download ${entry.name}: HTTP ${response.status} ${response.statusText}`
        );
      }

      const contentLengthHeader = response.headers.get("content-length");
      const parsedTotal = contentLengthHeader
        ? Math.trunc(Number(contentLengthHeader))
        : entry.sizeMb * 1024 * 1024;
      const totalBytes =
        Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : 0;

      const bytesDownloaded = await streamBodyToFile({
        body: response.body,
        emit,
        message: `Downloading ${entry.name}…`,
        modelId,
        percentRange: entry.requiresAudioCppRuntime ? [0, 88] : [0, 95],
        signal: effectiveSignal,
        tempPath,
        totalBytes,
      });

      emit({
        bytesDownloaded,
        message: "Verifying downloaded model integrity…",
        modelId,
        percent: 89,
        status: "verifying",
        totalBytes: totalBytes || bytesDownloaded,
      });

      await this.verifyDownloadedFile(entry, tempPath);
      await rename(tempPath, finalPath);

      if (entry.companionFiles && entry.companionFiles.length > 0) {
        emit({
          bytesDownloaded,
          message: "Downloading tokenizer and config files…",
          modelId,
          percent: 96,
          status: "downloading",
          totalBytes: totalBytes || bytesDownloaded,
        });
        await this.downloadCompanionFiles(entry, effectiveSignal);
      }

      if (entry.requiresAudioCppRuntime) {
        await this.ensureAudioCppRuntime(emit, effectiveSignal, modelId);
      }

      emit({
        bytesDownloaded,
        message: `${entry.name} ready`,
        modelId,
        percent: 100,
        status: "complete",
        totalBytes: totalBytes || bytesDownloaded,
      });

      return await this.inspectCatalogEntry(entry);
    } catch (error) {
      await safeRemove(tempPath);
      return emitDownloadFailure(entry, error, emit, effectiveSignal);
    } finally {
      signal?.removeEventListener("abort", onExternalAbort);
      if (this.activeDownloads.get(modelId) === controller) {
        this.activeDownloads.delete(modelId);
      }
    }
  }

  async deleteModel(modelId: LocalModelId): Promise<void> {
    const entry = findCatalogEntry(modelId);
    const targetPath = this.resolveTargetPath(entry);

    await Promise.all([
      safeRemove(targetPath),
      ...this.resolveAlternatePaths(entry).map((altPath) =>
        safeRemove(altPath)
      ),
    ]);

    try {
      const parentDir = path.dirname(targetPath);
      const baseName = path.basename(targetPath);
      const entries = await readdir(parentDir);
      await Promise.all(
        entries
          .filter((name) => name.startsWith(`${baseName}.tmp.`))
          .map((name) => safeRemove(path.join(parentDir, name)))
      );
    } catch {
      // Directory may not exist
    }
  }

  async getStorageInfo(
    defaultModelsDir: string,
    overrideBinaryPath?: string
  ): Promise<ModelStorageInfo> {
    const modelsDir = this.getModelsRoot();
    const resolvedCurrent = path.resolve(modelsDir);
    const resolvedDefault = path.resolve(defaultModelsDir);

    const specs: readonly {
      key: ModelStorageSubdirInfo["key"];
      label: string;
    }[] = [
      { key: "tts", label: "TTS Voices, Aligners & audio.cpp Runtime" },
      { key: "embeddings", label: "Local ONNX Embeddings (RAG)" },
      { key: "layout", label: "PDF Layout Detection (Docling)" },
      { key: "ocr", label: "Local OCR Models" },
    ];

    const subdirectories = await Promise.all(
      specs.map(async (spec): Promise<ModelStorageSubdirInfo> => {
        const subPath = path.join(resolvedCurrent, spec.key);
        const stats = await measureDirectory(subPath);
        return {
          fileCount: stats.fileCount,
          key: spec.key,
          label: spec.label,
          path: subPath,
          sizeBytes: stats.sizeBytes,
        };
      })
    );

    const totalSizeBytes = subdirectories.reduce(
      (sum, item) => sum + item.sizeBytes,
      0
    );
    const audioCppBinaryPath =
      (await this.resolveAudioCppBinaryPath(overrideBinaryPath)) ?? undefined;

    return {
      audioCppBinaryPath,
      audioCppRuntimeInstalled: Boolean(audioCppBinaryPath),
      defaultModelsDir: resolvedDefault,
      isCustom: resolvedCurrent !== resolvedDefault,
      modelsDir: resolvedCurrent,
      subdirectories,
      totalSizeBytes,
    };
  }

  async migrateModelsDirectory(
    oldRoot: string,
    newRoot: string
  ): Promise<void> {
    const resolvedOld = path.resolve(oldRoot || this.getModelsRoot());
    const resolvedNew = path.resolve(newRoot);
    if (resolvedOld === resolvedNew) {
      return;
    }

    await mkdir(resolvedNew, { recursive: true });
    const subdirs = ["tts", "embeddings", "layout", "ocr"] as const;

    await Promise.all(
      subdirs.map(async (sub) => {
        const src = path.join(resolvedOld, sub);
        const dst = path.join(resolvedNew, sub);
        try {
          await access(src);
        } catch {
          return;
        }
        await cp(src, dst, { force: true, recursive: true });
        await rm(src, { force: true, recursive: true });
      })
    );
  }
}
