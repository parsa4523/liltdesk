import { describe, expect, test } from "bun:test";

import { fetchRemoteProviderModels } from "../../../main/ai/model-factory";
import type { RemoteProviderModel } from "../../../shared/types/ai";
import { DEFAULT_APP_SETTINGS } from "../../../shared/types/settings";
import type { SecretKeyStatus } from "../../../shared/types/settings";
import type { LocalModelInfo } from "../../../shared/types/tts";
import {
  buildAlignerRoleOptions,
  buildEmbeddingRoleOptions,
  buildLlmRoleOptions,
  buildTtsRoleOptions,
} from "../model-catalog";

const NO_KEYS: SecretKeyStatus = {
  anthropic: false,
  cartesia: false,
  "custom-llm": false,
  "custom-tts": false,
  elevenlabs: false,
  google: false,
  openai: false,
  openrouter: false,
};

const makeLocalModel = (
  id: LocalModelInfo["id"],
  category: LocalModelInfo["category"],
  installed: boolean
): LocalModelInfo => ({
  category,
  description: "Test model",
  downloadUrl: "https://example.com/model.gguf",
  id,
  installed,
  license: "Apache-2.0",
  name: id,
  sizeMb: 100,
});

describe("model-catalog inactive cloud options & live merging", () => {
  test("marks cloud LLM options disabled when API keys are missing and puts local models first", () => {
    const options = buildLlmRoleOptions({
      activeProfile: DEFAULT_APP_SETTINGS.chatModel,
      discoveredLocalModels: [
        {
          baseUrl: "http://127.0.0.1:11434/v1",
          isEmbedding: false,
          modelId: "qwen3:8b",
          provider: "ollama",
        },
      ],
      role: "chat",
      secretStatuses: NO_KEYS,
    });

    expect(options[0]?.providerKey).toBe("ollama");
    expect(options[0]?.disabled).toBeFalsy();
    expect(options[0]?.availability).toBe("ready");

    const anthropicOpt = options.find((o) => o.providerKey === "anthropic");
    expect(anthropicOpt?.availability).toBe("needs-key");
    expect(anthropicOpt?.disabled).toBe(true);

    const openAiOpt = options.find((o) => o.providerKey === "openai");
    expect(openAiOpt?.availability).toBe("needs-key");
    expect(openAiOpt?.disabled).toBe(true);
  });

  test("merges dynamically fetched cloud models when API key is configured", () => {
    const remoteModels: RemoteProviderModel[] = [
      {
        capabilities: ["vision", "tools", "reasoning"],
        contextLength: 200_000,
        modelId: "claude-sonnet-4-5-20260101",
        name: "Claude Sonnet 4.5",
        provider: "anthropic",
        supportsVision: true,
      },
    ];

    const options = buildLlmRoleOptions({
      activeProfile: {
        modelId: "claude-sonnet-4-5-20260101",
        provider: "anthropic",
        supportsVision: true,
      },
      discoveredLocalModels: [],
      remoteProviderModels: remoteModels,
      role: "chat",
      secretStatuses: { ...NO_KEYS, anthropic: true },
    });

    const liveAnthropic = options.find(
      (o) => o.modelId === "claude-sonnet-4-5-20260101"
    );
    expect(liveAnthropic?.availability).toBe("ready");
    expect(liveAnthropic?.availabilityLabel).toBe("Live");
    expect(liveAnthropic?.disabled).toBeFalsy();
    expect(liveAnthropic?.isActive).toBe(true);

    // Unconfigured cloud providers remain disabled and sorted after ready models
    const firstDisabledIdx = options.findIndex((o) => o.disabled);
    const lastReadyIdx = options.findLastIndex(
      (o) => o.availability === "ready"
    );
    expect(firstDisabledIdx).toBeGreaterThan(lastReadyIdx);
  });

  test("marks unconfigured cloud TTS and embedding options disabled while keeping local/system options enabled", () => {
    const localModels = [
      makeLocalModel("kokoro-82m", "tts", true),
      makeLocalModel("bge-small-en-v1.5", "embedding", true),
      makeLocalModel("qwen3-forced-aligner", "aligner", true),
    ];

    const ttsOptions = buildTtsRoleOptions({
      localModels,
      platform: "darwin",
      secretStatuses: NO_KEYS,
      settings: DEFAULT_APP_SETTINGS,
      voices: [],
    });

    const elevenLabs = ttsOptions.find((o) => o.providerKey === "elevenlabs");
    expect(elevenLabs?.disabled).toBe(true);
    expect(elevenLabs?.availability).toBe("needs-key");

    const macOsNative = ttsOptions.find(
      (o) => o.providerKey === "macos-native"
    );
    expect(macOsNative?.disabled).toBeFalsy();

    const linuxTtsOptions = buildTtsRoleOptions({
      localModels,
      platform: "linux",
      secretStatuses: NO_KEYS,
      settings: DEFAULT_APP_SETTINGS,
      voices: [],
    });
    expect(
      linuxTtsOptions.find((o) => o.providerKey === "macos-native")
    ).toBeUndefined();
    expect(
      linuxTtsOptions.find((o) => o.providerKey === "audio-cpp")?.disabled
    ).toBeFalsy();

    const embedOptions = buildEmbeddingRoleOptions({
      activeProfile: DEFAULT_APP_SETTINGS.embeddingModel,
      discoveredLocalModels: [],
      localModels,
      secretStatuses: NO_KEYS,
    });
    const openAiEmbed = embedOptions.find((o) => o.providerKey === "openai");
    expect(openAiEmbed?.disabled).toBe(true);
    expect(openAiEmbed?.availability).toBe("needs-key");

    const alignerOptions = buildAlignerRoleOptions(
      localModels,
      "audio-cpp",
      "qwen3-forced-aligner"
    );
    const qwenAligner = alignerOptions.find(
      (o) => o.modelId === "qwen3-forced-aligner"
    );
    expect(qwenAligner?.isActive).toBe(true);
    expect(qwenAligner?.availability).toBe("ready");
  });
});

describe("fetchRemoteProviderModels", () => {
  test("queries only providers with API keys and parses models cleanly", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = ((input) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes("api.anthropic.com")) {
        return Promise.resolve(
          Response.json(
            {
              data: [
                { display_name: "Claude Sonnet 4", id: "claude-sonnet-4-test" },
              ],
            },
            { status: 200 }
          )
        );
      }
      if (url.includes("api.openai.com")) {
        return Promise.resolve(
          Response.json(
            {
              data: [
                { created: 200, id: "gpt-4.1" },
                { created: 150, id: "whisper-1" },
                { created: 100, id: "text-embedding-3-small" },
              ],
            },
            { status: 200 }
          )
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    }) as typeof fetch;

    const results = await fetchRemoteProviderModels({
      apiKeys: {
        anthropic: "sk-ant-test",
        google: null,
        openai: "sk-openai-test",
        openrouter: undefined,
      },
      fetchImpl: mockFetch,
    });

    expect(requestedUrls).toHaveLength(2);
    expect(results.map((r) => r.modelId)).toEqual([
      "claude-sonnet-4-test",
      "gpt-4.1",
      "text-embedding-3-small",
    ]);
    expect(
      results.find((r) => r.modelId === "text-embedding-3-small")?.isEmbedding
    ).toBe(true);
  });
});
