import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { LRUCache } from "lru-cache";

import type {
  SynthesizedAudio,
  TimestampSupport,
  TtsProviderId,
  WordTiming,
} from "../../shared/types/tts";

const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_DISK_LIMIT_MB = 1024;
const DEFAULT_MEMORY_LIMIT_MB = 64;
const GLOBAL_CACHE_BUCKET = "global";
const SAFE_SEGMENT_RE = /[^a-zA-Z0-9._-]/gu;
const TEXT_HASH_LENGTH = 16;

export interface TtsCacheKeyParams {
  documentHash?: string;
  providerId: TtsProviderId;
  sentenceId: string;
  speed: number;
  text?: string;
  textHash?: string;
  voiceId: string;
}

export interface TtsCacheStats {
  entryCount: number;
  hits: number;
  maxBytes: number;
  memoryBytes: number;
  memoryEntryCount: number;
  misses: number;
  totalBytes: number;
}

interface DiskCacheMetadata {
  byteSize: number;
  createdAt: number;
  documentHash: string;
  durationMs: number;
  key: string;
  mimeType: string;
  sampleRate?: number;
  timestampSupport: TimestampSupport;
  wordTimings?: WordTiming[];
}

interface DiskIndexEntry {
  audioPath: string;
  byteSize: number;
  documentHash: string;
  key: string;
  metaPath: string;
}

export const formatSpeedBucket = (speed: number): string => {
  const clamped = Number.isFinite(speed)
    ? Math.max(0.25, Math.min(4, speed))
    : 1;
  return `${clamped.toFixed(2)}x`;
};

export const hashCacheText = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, TEXT_HASH_LENGTH);

export const buildTtsCacheKey = (params: TtsCacheKeyParams): string => {
  const docHash = params.documentHash?.trim() || GLOBAL_CACHE_BUCKET;
  const speedBucket = formatSpeedBucket(params.speed);
  const textHash = params.textHash?.trim() || hashCacheText(params.text ?? "");
  return `${docHash}:${params.sentenceId}:${params.providerId}:${params.voiceId}:${speedBucket}:${textHash}`;
};

const hashKey = (key: string): string =>
  createHash("sha256").update(key).digest("hex");

const sanitizeSegment = (segment: string): string =>
  segment.replaceAll(SAFE_SEGMENT_RE, "_");

const extractDocumentHashFromKey = (key: string): string => {
  const separatorIndex = key.indexOf(":");
  if (separatorIndex <= 0) {
    return GLOBAL_CACHE_BUCKET;
  }
  return key.slice(0, separatorIndex) || GLOBAL_CACHE_BUCKET;
};

const safeUnlink = async (filePath: string): Promise<void> => {
  try {
    await rm(filePath, { force: true });
  } catch {
    // Ignore missing or already-removed cache files
  }
};

const removeEntryFiles = async (entry: DiskIndexEntry): Promise<void> => {
  await Promise.all([safeUnlink(entry.audioPath), safeUnlink(entry.metaPath)]);
};

const atomicWriteFile = async (
  filePath: string,
  data: Uint8Array | string
): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp.${randomUUID()}`;
  try {
    await writeFile(tempPath, data);
    await rename(tempPath, filePath);
  } catch (error) {
    await safeUnlink(tempPath);
    throw error;
  }
};

export interface TtsAudioCacheOptions {
  limitMb?: number;
  memoryLimitMb?: number;
  userDataPath: string;
}

export class TtsAudioCache {
  private readonly userDataPath: string;
  private maxBytes: number;
  private readonly memoryMaxBytes: number;
  private diskIndex: LRUCache<string, DiskIndexEntry>;
  private readonly memoryCache: LRUCache<string, SynthesizedAudio>;
  private readonly knownDocHashes = new Set<string>();
  private hits = 0;
  private misses = 0;
  private readonly pendingRemovals = new Set<Promise<void>>();

  constructor(options: TtsAudioCacheOptions) {
    this.userDataPath = options.userDataPath;
    this.maxBytes = Math.max(
      1,
      (options.limitMb ?? DEFAULT_DISK_LIMIT_MB) * BYTES_PER_MB
    );
    this.memoryMaxBytes = Math.max(
      1,
      Math.min(
        this.maxBytes,
        (options.memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB) * BYTES_PER_MB
      )
    );

    this.diskIndex = this.createDiskIndex(this.maxBytes);
    this.memoryCache = new LRUCache<string, SynthesizedAudio>({
      maxSize: this.memoryMaxBytes,
      sizeCalculation: (audio) => Math.max(1, audio.audioData.byteLength),
    });
  }

  private createDiskIndex(maxBytes: number): LRUCache<string, DiskIndexEntry> {
    return new LRUCache<string, DiskIndexEntry>({
      dispose: (entry, key, reason) => {
        if (reason === "evict") {
          this.memoryCache.delete(key);
          this.scheduleEntryRemoval(entry);
        }
      },
      maxSize: maxBytes,
      sizeCalculation: (entry) => Math.max(1, entry.byteSize),
    });
  }

  private scheduleEntryRemoval(entry: DiskIndexEntry): void {
    this.pendingRemovals.add(removeEntryFiles(entry));
  }

  /**
   * Waits for any background eviction file deletions to finish (useful in tests/shutdown).
   */
  async flushPendingDeletes(): Promise<void> {
    if (this.pendingRemovals.size === 0) {
      return;
    }
    const snapshot = [...this.pendingRemovals];
    this.pendingRemovals.clear();
    await Promise.all(snapshot);
  }

  getCacheDir(documentHash?: string): string {
    const clean = documentHash?.trim();
    if (clean && clean !== GLOBAL_CACHE_BUCKET) {
      return path.join(
        this.userDataPath,
        "docs",
        sanitizeSegment(clean),
        "tts-cache"
      );
    }
    return path.join(this.userDataPath, "tts-cache-global");
  }

  private getFilePaths(key: string): {
    audioPath: string;
    documentHash: string;
    metaPath: string;
  } {
    const documentHash = extractDocumentHashFromKey(key);
    const dir = this.getCacheDir(documentHash);
    const hashed = hashKey(key);
    return {
      audioPath: path.join(dir, `${hashed}.bin`),
      documentHash,
      metaPath: path.join(dir, `${hashed}.meta.json`),
    };
  }

  /**
   * Updates the configured disk cache limit in MB, evicting oldest entries if needed.
   */
  setLimitMb(limitMb: number): void {
    const nextMaxBytes = Math.max(1, Math.round(limitMb * BYTES_PER_MB));
    if (nextMaxBytes === this.maxBytes) {
      return;
    }
    this.maxBytes = nextMaxBytes;
    const oldEntries = [...this.diskIndex.entries()];
    this.diskIndex = this.createDiskIndex(this.maxBytes);
    for (let i = oldEntries.length - 1; i >= 0; i -= 1) {
      const pair = oldEntries[i];
      if (!pair) {
        continue;
      }
      const [key, entry] = pair;
      if (entry.byteSize <= this.maxBytes) {
        this.diskIndex.set(key, entry);
      } else {
        this.memoryCache.delete(key);
        this.scheduleEntryRemoval(entry);
      }
    }
  }

  async get(key: string): Promise<SynthesizedAudio | null> {
    const memHit = this.memoryCache.get(key);
    if (memHit) {
      this.diskIndex.get(key);
      this.hits += 1;
      return {
        ...memHit,
        fromCache: true,
      };
    }

    const indexed = this.diskIndex.get(key);
    const paths = indexed
      ? {
          audioPath: indexed.audioPath,
          documentHash: indexed.documentHash,
          metaPath: indexed.metaPath,
        }
      : this.getFilePaths(key);

    try {
      const [metaRaw, audioBuffer] = await Promise.all([
        readFile(paths.metaPath, "utf-8"),
        readFile(paths.audioPath),
      ]);
      const meta = JSON.parse(metaRaw) as DiskCacheMetadata;
      const audioData = new Uint8Array(
        audioBuffer.buffer,
        audioBuffer.byteOffset,
        audioBuffer.byteLength
      );

      const audio: SynthesizedAudio = {
        audioData,
        durationMs: meta.durationMs,
        fromCache: true,
        mimeType: meta.mimeType,
        sampleRate: meta.sampleRate,
        timestampSupport: meta.timestampSupport,
        wordTimings: meta.wordTimings,
      };

      const byteSize = Math.max(
        1,
        audioData.byteLength + Buffer.byteLength(metaRaw, "utf-8")
      );
      if (!indexed && byteSize <= this.maxBytes) {
        this.diskIndex.set(key, {
          audioPath: paths.audioPath,
          byteSize,
          documentHash: paths.documentHash,
          key,
          metaPath: paths.metaPath,
        });
      }
      this.knownDocHashes.add(paths.documentHash);

      if (audioData.byteLength <= this.memoryMaxBytes) {
        this.memoryCache.set(key, audio);
      }

      this.hits += 1;
      return audio;
    } catch {
      if (indexed) {
        this.diskIndex.delete(key);
      }
      this.misses += 1;
      return null;
    }
  }

  async set(key: string, audio: SynthesizedAudio): Promise<void> {
    const { documentHash, audioPath, metaPath } = this.getFilePaths(key);
    const meta: DiskCacheMetadata = {
      byteSize: audio.audioData.byteLength,
      createdAt: Date.now(),
      documentHash,
      durationMs: audio.durationMs,
      key,
      mimeType: audio.mimeType,
      sampleRate: audio.sampleRate,
      timestampSupport: audio.timestampSupport,
      wordTimings: audio.wordTimings,
    };
    const metaJson = JSON.stringify(meta);
    const totalBytes = Math.max(
      1,
      audio.audioData.byteLength + Buffer.byteLength(metaJson, "utf-8")
    );

    if (totalBytes > this.maxBytes) {
      return;
    }

    await Promise.all([
      atomicWriteFile(audioPath, audio.audioData),
      atomicWriteFile(metaPath, metaJson),
    ]);

    this.knownDocHashes.add(documentHash);
    this.diskIndex.set(key, {
      audioPath,
      byteSize: totalBytes,
      documentHash,
      key,
      metaPath,
    });

    if (audio.audioData.byteLength <= this.memoryMaxBytes) {
      this.memoryCache.set(key, {
        ...audio,
        fromCache: true,
      });
    }
  }

  async clear(documentHash?: string): Promise<void> {
    if (documentHash) {
      const normalized = documentHash.trim() || GLOBAL_CACHE_BUCKET;
      for (const [key, entry] of this.diskIndex.entries()) {
        if (entry.documentHash === normalized) {
          this.diskIndex.delete(key);
          this.memoryCache.delete(key);
        }
      }
      this.knownDocHashes.delete(normalized);
      await rm(this.getCacheDir(normalized), { force: true, recursive: true });
      return;
    }

    this.diskIndex.clear();
    this.memoryCache.clear();

    const dirsToClear = new Set<string>([
      this.getCacheDir(GLOBAL_CACHE_BUCKET),
    ]);
    for (const hash of this.knownDocHashes) {
      dirsToClear.add(this.getCacheDir(hash));
    }
    this.knownDocHashes.clear();

    const docsRoot = path.join(this.userDataPath, "docs");
    try {
      const docDirs = await readdir(docsRoot);
      for (const docDir of docDirs) {
        dirsToClear.add(path.join(docsRoot, docDir, "tts-cache"));
      }
    } catch {
      // docs folder may not exist yet
    }

    await Promise.all(
      [...dirsToClear].map((dir) => rm(dir, { force: true, recursive: true }))
    );
  }

  /**
   * Hydrates the in-memory disk index from existing files in a document's cache directory
   * so LRU eviction respects entries written in previous app sessions.
   */
  async hydrateDirectory(documentHash?: string): Promise<void> {
    const dir = this.getCacheDir(documentHash);
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }

    const metaNames = entries.filter((name) => name.endsWith(".meta.json"));
    const loadedResults = await Promise.all(
      metaNames.map(async (name) => {
        const metaPath = path.join(dir, name);
        const audioPath = path.join(dir, name.replace(".meta.json", ".bin"));
        try {
          const [metaRaw, metaStat, audioStat] = await Promise.all([
            readFile(metaPath, "utf-8"),
            stat(metaPath),
            stat(audioPath),
          ]);
          const meta = JSON.parse(metaRaw) as DiskCacheMetadata;
          return {
            entry: {
              audioPath,
              byteSize: Math.max(1, audioStat.size + metaStat.size),
              documentHash: meta.documentHash,
              key: meta.key,
              metaPath,
            },
            mtimeMs: audioStat.mtimeMs,
          };
        } catch {
          return null;
        }
      })
    );

    const loaded = loadedResults.filter(
      (item): item is { entry: DiskIndexEntry; mtimeMs: number } =>
        item !== null
    );
    loaded.sort((a, b) => a.mtimeMs - b.mtimeMs);

    for (const item of loaded) {
      if (item.entry.byteSize <= this.maxBytes) {
        this.knownDocHashes.add(item.entry.documentHash);
        this.diskIndex.set(item.entry.key, item.entry);
      }
    }
  }

  getStats(): TtsCacheStats {
    return {
      entryCount: this.diskIndex.size,
      hits: this.hits,
      maxBytes: this.maxBytes,
      memoryBytes: this.memoryCache.calculatedSize,
      memoryEntryCount: this.memoryCache.size,
      misses: this.misses,
      totalBytes: this.diskIndex.calculatedSize,
    };
  }
}
