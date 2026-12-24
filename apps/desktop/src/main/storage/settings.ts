import crypto from "node:crypto";
import fs from "node:fs";

import log from "electron-log";

import {
  createDefaultAppSettings,
  getDefaultTtsSelection,
} from "../../shared/types/settings";
import type { AppSettings } from "../../shared/types/settings";
import { ensureDir } from "./paths";
import type { AppPaths } from "./paths";

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends (infer U)[]
    ? U[]
    : T[K] extends Record<string, unknown>
      ? DeepPartial<T[K]>
      : T[K];
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const deepMergeObjects = <T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>
): T => {
  const result: Record<string, unknown> = { ...base };

  for (const [key, overrideValue] of Object.entries(override)) {
    if (overrideValue === undefined) {
      continue;
    }

    const baseValue = result[key];
    if (isPlainObject(baseValue) && isPlainObject(overrideValue)) {
      result[key] = deepMergeObjects(baseValue, overrideValue);
    } else if (Array.isArray(overrideValue)) {
      result[key] = structuredClone(overrideValue);
    } else {
      result[key] = overrideValue;
    }
  }

  return result as T;
};

const writeFileAtomic = (filePath: string, content: string): void => {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf-8");
  fs.renameSync(tmpPath, filePath);
};

export class SettingsStore {
  private readonly paths: AppPaths;
  private readonly platform: NodeJS.Platform;
  private cache: AppSettings | null = null;

  constructor(paths: AppPaths, platform: NodeJS.Platform = process.platform) {
    this.paths = paths;
    this.platform = platform;
  }

  private normalizeForPlatform(settings: AppSettings): AppSettings {
    if (
      this.platform !== "darwin" &&
      settings.tts.providerId === "macos-native"
    ) {
      const fallback = getDefaultTtsSelection(this.platform);
      return {
        ...settings,
        tts: {
          ...settings.tts,
          providerId: fallback.providerId,
          voiceId: fallback.voiceId,
        },
      };
    }
    return settings;
  }

  load(): AppSettings {
    const defaults = createDefaultAppSettings(this.platform);
    if (!fs.existsSync(this.paths.settingsFile)) {
      this.cache = defaults;
      return structuredClone(defaults);
    }

    try {
      const raw = fs.readFileSync(this.paths.settingsFile, "utf-8");
      const parsed: unknown = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        const merged = this.normalizeForPlatform(
          deepMergeObjects(
            defaults as unknown as Record<string, unknown>,
            parsed
          ) as unknown as AppSettings
        );
        this.cache = merged;
        return structuredClone(merged);
      }
    } catch (error) {
      log.warn(
        "[settings] Failed to parse settings.json; using defaults:",
        error
      );
    }

    this.cache = defaults;
    return structuredClone(defaults);
  }

  get(): AppSettings {
    if (!this.cache) {
      return this.load();
    }
    return structuredClone(this.cache);
  }

  update(
    partial: DeepPartial<AppSettings> | Partial<AppSettings>
  ): AppSettings {
    const current = this.get();
    const merged = this.normalizeForPlatform(
      deepMergeObjects(
        current as unknown as Record<string, unknown>,
        partial as unknown as Record<string, unknown>
      ) as unknown as AppSettings
    );

    ensureDir(this.paths.configDir);
    writeFileAtomic(this.paths.settingsFile, JSON.stringify(merged, null, 2));
    this.cache = merged;
    return structuredClone(merged);
  }

  reset(): AppSettings {
    const defaults = createDefaultAppSettings(this.platform);
    ensureDir(this.paths.configDir);
    writeFileAtomic(this.paths.settingsFile, JSON.stringify(defaults, null, 2));
    this.cache = defaults;
    return structuredClone(defaults);
  }
}
