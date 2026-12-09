import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";

import log from "electron-log";

import type {
  ProviderApiKeyId,
  SecretKeyStatus,
} from "../../shared/types/settings";
import { ensureDir } from "./paths";
import type { AppPaths } from "./paths";

export const ALL_PROVIDER_API_KEY_IDS: readonly ProviderApiKeyId[] = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "elevenlabs",
  "cartesia",
  "custom-llm",
  "custom-tts",
] as const;

export interface SafeStorageAdapter {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

export interface KeychainService {
  getKey: (id: ProviderApiKeyId) => string | null;
  setKey: (id: ProviderApiKeyId, value: string) => void;
  deleteKey: (id: ProviderApiKeyId) => void;
  getStatuses: () => SecretKeyStatus;
}

interface SecretsEnvelope {
  version: 1;
  mode: "safeStorage" | "local-fallback";
  payload: string;
  iv?: string;
  authTag?: string;
}

type SecretsMap = Partial<Record<ProviderApiKeyId, string>>;

const resolveElectronSafeStorage = (): SafeStorageAdapter | null => {
  try {
    const requireFn = createRequire(import.meta.url);
    const electronMod: unknown = requireFn("electron");
    if (
      typeof electronMod === "object" &&
      electronMod !== null &&
      "safeStorage" in electronMod
    ) {
      const candidate = (electronMod as { safeStorage?: SafeStorageAdapter })
        .safeStorage;
      if (
        candidate &&
        typeof candidate.isEncryptionAvailable === "function" &&
        typeof candidate.encryptString === "function" &&
        typeof candidate.decryptString === "function"
      ) {
        return candidate;
      }
    }
  } catch {
    // Running outside Electron runtime
  }
  return null;
};

const writeFileAtomicSecure = (filePath: string, content: string): void => {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
};

export class ElectronKeychainService implements KeychainService {
  private readonly paths: AppPaths;
  private readonly injectedAdapter?: SafeStorageAdapter;
  private fallbackWarningLogged = false;

  constructor(paths: AppPaths, adapter?: SafeStorageAdapter) {
    this.paths = paths;
    this.injectedAdapter = adapter;
  }

  private getSafeStorage(): SafeStorageAdapter | null {
    const adapter = this.injectedAdapter ?? resolveElectronSafeStorage();
    if (adapter?.isEncryptionAvailable()) {
      return adapter;
    }
    if (!this.fallbackWarningLogged) {
      this.fallbackWarningLogged = true;
      log.warn(
        "[keychain] Electron safeStorage is unavailable; using local AES-256-GCM fallback for config/secrets.enc."
      );
    }
    return null;
  }

  private deriveFallbackKey(): Buffer {
    const material = `${this.paths.userDataDir}:${os.hostname()}:${os.userInfo().username}`;
    return crypto.createHash("sha256").update(material).digest();
  }

  private encryptFallback(plainText: string): SecretsEnvelope {
    const key = this.deriveFallbackKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plainText, "utf-8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    return {
      authTag: authTag.toString("base64"),
      iv: iv.toString("base64"),
      mode: "local-fallback",
      payload: encrypted.toString("base64"),
      version: 1,
    };
  }

  private decryptFallback(envelope: SecretsEnvelope): string {
    if (!envelope.iv || !envelope.authTag) {
      throw new Error("Corrupted local fallback secrets envelope");
    }
    const key = this.deriveFallbackKey();
    const iv = Buffer.from(envelope.iv, "base64");
    const authTag = Buffer.from(envelope.authTag, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.payload, "base64")),
      decipher.final(),
    ]);
    return decrypted.toString("utf-8");
  }

  private readAll(): SecretsMap {
    if (!fs.existsSync(this.paths.secretsFile)) {
      return {};
    }

    try {
      const raw = fs.readFileSync(this.paths.secretsFile, "utf-8");
      const envelope = JSON.parse(raw) as SecretsEnvelope;
      let plainJson: string;

      if (envelope.mode === "safeStorage") {
        const adapter = this.getSafeStorage();
        if (!adapter) {
          log.warn(
            "[keychain] Cannot decrypt safeStorage secrets because safeStorage is unavailable."
          );
          return {};
        }
        plainJson = adapter.decryptString(
          Buffer.from(envelope.payload, "base64")
        );
      } else {
        plainJson = this.decryptFallback(envelope);
      }

      const parsed = JSON.parse(plainJson) as unknown;
      if (typeof parsed === "object" && parsed !== null) {
        return parsed as SecretsMap;
      }
      return {};
    } catch (error) {
      log.warn("[keychain] Failed to read secrets store:", error);
      return {};
    }
  }

  private writeAll(secrets: SecretsMap): void {
    ensureDir(this.paths.configDir);
    const plainJson = JSON.stringify(secrets);
    const adapter = this.getSafeStorage();

    const envelope: SecretsEnvelope = adapter
      ? {
          mode: "safeStorage",
          payload: adapter.encryptString(plainJson).toString("base64"),
          version: 1,
        }
      : this.encryptFallback(plainJson);

    writeFileAtomicSecure(
      this.paths.secretsFile,
      JSON.stringify(envelope, null, 2)
    );
  }

  getKey(id: ProviderApiKeyId): string | null {
    const secrets = this.readAll();
    const value = secrets[id];
    return typeof value === "string" && value.length > 0 ? value : null;
  }

  setKey(id: ProviderApiKeyId, value: string): void {
    const trimmed = value.trim();
    if (!trimmed) {
      this.deleteKey(id);
      return;
    }
    const secrets = this.readAll();
    secrets[id] = trimmed;
    this.writeAll(secrets);
  }

  deleteKey(id: ProviderApiKeyId): void {
    const secrets = this.readAll();
    if (!(id in secrets)) {
      return;
    }
    const nextSecrets: SecretsMap = {};
    for (const [key, val] of Object.entries(secrets)) {
      if (key !== id && typeof val === "string") {
        nextSecrets[key as ProviderApiKeyId] = val;
      }
    }
    this.writeAll(nextSecrets);
  }

  getStatuses(): SecretKeyStatus {
    const secrets = this.readAll();
    const status: SecretKeyStatus = {
      anthropic: false,
      cartesia: false,
      "custom-llm": false,
      "custom-tts": false,
      elevenlabs: false,
      google: false,
      openai: false,
      openrouter: false,
    };

    for (const keyId of ALL_PROVIDER_API_KEY_IDS) {
      const value = secrets[keyId];
      status[keyId] = typeof value === "string" && value.length > 0;
    }

    return status;
  }
}
