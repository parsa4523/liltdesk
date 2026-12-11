import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const SAFE_HASH_PATTERN = /^[a-zA-Z0-9_-]+$/u;

export const ensureDir = (dirPath: string): string => {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
};

export const getMigrationsDir = (
  isPackaged: boolean,
  resourcesPath?: string
): string => {
  if (isPackaged) {
    const resolvedResourcesPath = resourcesPath ?? process.resourcesPath ?? "";
    return path.join(resolvedResourcesPath, "drizzle");
  }

  const candidates = [
    path.resolve(process.cwd(), "drizzle"),
    path.resolve(process.cwd(), "apps", "desktop", "drizzle"),
    path.resolve(import.meta.dirname, "..", "..", "..", "drizzle"),
    path.resolve(import.meta.dirname, "..", "..", "drizzle"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return path.resolve(import.meta.dirname, "..", "..", "..", "drizzle");
};

const resolveElectronUserDataDir = (): string | null => {
  try {
    const requireFn = createRequire(import.meta.url);
    const electronMod: unknown = requireFn("electron");
    if (
      typeof electronMod === "object" &&
      electronMod !== null &&
      "app" in electronMod
    ) {
      const appObj = (
        electronMod as { app?: { getPath?: (name: string) => string } }
      ).app;
      if (typeof appObj?.getPath === "function") {
        return appObj.getPath("userData");
      }
    }
  } catch {
    // Running outside Electron (e.g. unit tests or CLI)
  }
  return null;
};

export const resolveDefaultUserDataDir = (): string => {
  const electronDir = resolveElectronUserDataDir();
  if (electronDir) {
    return electronDir;
  }
  return path.join(os.tmpdir(), "pdf-reader-user-data");
};

const sanitizeDocumentHash = (documentHash: string): string => {
  if (!documentHash || !SAFE_HASH_PATTERN.test(documentHash)) {
    throw new Error(`Invalid document hash: "${documentHash}"`);
  }
  return documentHash;
};

export class AppPaths {
  readonly userDataDir: string;
  readonly configDir: string;
  readonly settingsFile: string;
  readonly secretsFile: string;
  readonly defaultModelsDir: string;
  readonly libraryDbFile: string;
  readonly docsDir: string;
  private customModelsDir: string | null = null;
  private readonly defaultResourcesPath?: string;

  constructor(
    userDataDir?: string,
    resourcesPath?: string,
    customModelsDir?: string
  ) {
    this.userDataDir = path.resolve(userDataDir ?? resolveDefaultUserDataDir());
    this.defaultResourcesPath = resourcesPath;
    this.configDir = path.join(this.userDataDir, "config");
    this.settingsFile = path.join(this.configDir, "settings.json");
    this.secretsFile = path.join(this.configDir, "secrets.enc");
    this.defaultModelsDir = path.join(this.userDataDir, "models");
    if (customModelsDir && customModelsDir.trim().length > 0) {
      this.customModelsDir = path.resolve(customModelsDir.trim());
    }
    this.libraryDbFile = path.join(this.userDataDir, "library.sqlite");
    this.docsDir = path.join(this.userDataDir, "docs");
  }

  get modelsDir(): string {
    return this.customModelsDir ?? this.defaultModelsDir;
  }

  get ttsModelsDir(): string {
    return path.join(this.modelsDir, "tts");
  }

  get embeddingModelsDir(): string {
    return path.join(this.modelsDir, "embeddings");
  }

  get layoutModelsDir(): string {
    return path.join(this.modelsDir, "layout");
  }

  get ocrModelsDir(): string {
    return path.join(this.modelsDir, "ocr");
  }

  isCustomModelsDir(): boolean {
    return (
      this.customModelsDir !== null &&
      this.customModelsDir !== this.defaultModelsDir
    );
  }

  setModelsDir(directory?: string | null): void {
    const trimmed = directory?.trim() ?? "";
    if (trimmed) {
      const resolved = path.resolve(trimmed);
      this.customModelsDir =
        resolved === this.defaultModelsDir ? null : resolved;
    } else {
      this.customModelsDir = null;
    }
    ensureDir(this.modelsDir);
    ensureDir(this.ttsModelsDir);
    ensureDir(this.embeddingModelsDir);
    ensureDir(this.layoutModelsDir);
    ensureDir(this.ocrModelsDir);
  }

  ensureBaseDirs(): void {
    ensureDir(this.userDataDir);
    ensureDir(this.configDir);
    ensureDir(this.modelsDir);
    ensureDir(this.ttsModelsDir);
    ensureDir(this.embeddingModelsDir);
    ensureDir(this.layoutModelsDir);
    ensureDir(this.ocrModelsDir);
    ensureDir(this.docsDir);
  }

  getDocumentDir(documentHash: string): string {
    const safeHash = sanitizeDocumentHash(documentHash);
    return path.join(this.docsDir, safeHash);
  }

  getDocumentIndexDbFile(documentHash: string): string {
    return path.join(this.getDocumentDir(documentHash), "index.sqlite");
  }

  getDocumentRagFile(documentHash: string): string {
    return path.join(this.getDocumentDir(documentHash), "rag-orama.json");
  }

  getDocumentCanvasesFile(documentHash: string): string {
    return path.join(this.getDocumentDir(documentHash), "canvases.json");
  }

  getDocumentTtsCacheDir(documentHash: string): string {
    return path.join(this.getDocumentDir(documentHash), "tts-cache");
  }

  ensureDocumentDirs(documentHash: string): void {
    ensureDir(this.getDocumentDir(documentHash));
    ensureDir(this.getDocumentTtsCacheDir(documentHash));
  }

  getLibraryMigrationsDir(isPackaged: boolean, resourcesPath?: string): string {
    return path.join(
      getMigrationsDir(isPackaged, resourcesPath ?? this.defaultResourcesPath),
      "library"
    );
  }

  getDocMigrationsDir(isPackaged: boolean, resourcesPath?: string): string {
    return path.join(
      getMigrationsDir(isPackaged, resourcesPath ?? this.defaultResourcesPath),
      "doc"
    );
  }
}

export const createAppPaths = (
  userDataDir?: string,
  resourcesPath?: string
): AppPaths => new AppPaths(userDataDir, resourcesPath);
