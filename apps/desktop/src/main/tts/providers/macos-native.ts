import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

import type {
  LiveRangeEvent,
  SyncedTTSProvider,
  SynthesizedAudio,
  TtsCapabilities,
  TtsSynthesizeInput,
  VoiceProfile,
} from "../../../shared/types/tts";
import { estimateAudioDurationMs, parseWavInfo } from "./audio-utils";

const execFileAsync = promisify(execFile);
const DEFAULT_SAY_WPM = 185;
const HELPER_BINARY_NAME = "avspeech-helper";
const HELPER_SOURCE_NAME = "avspeech-helper.swift";
const VOICE_NAME_TAIL_RE = /\.(?<voiceName>[^.]+)$/u;

const FALLBACK_MACOS_VOICES: readonly VoiceProfile[] = [
  {
    gender: "female",
    id: "com.apple.voice.compact.en-US.Samantha",
    isLocal: true,
    language: "en-US",
    name: "Samantha (macOS)",
    providerId: "macos-native",
  },
  {
    gender: "male",
    id: "com.apple.voice.compact.en-GB.Daniel",
    isLocal: true,
    language: "en-GB",
    name: "Daniel (macOS)",
    providerId: "macos-native",
  },
];

interface HelperVoiceRecord {
  gender: string;
  id: string;
  language: string;
  name: string;
}

interface HelperStreamEvent {
  endChar?: number;
  event: "word" | "finish";
  startChar?: number;
  word?: string;
}

export interface LiveSpeakInput {
  sentenceId?: string;
  signal?: AbortSignal;
  speed: number;
  text: string;
  utteranceId: string;
  voiceId: string;
}

export interface MacOsNativeTtsProviderOptions {
  swiftSourcePath?: string;
  userDataPath: string;
}

const fileExists = async (targetPath: string): Promise<boolean> => {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const safeRemove = async (targetPath: string): Promise<void> => {
  try {
    await rm(targetPath, { force: true });
  } catch {
    // Ignore missing temp files
  }
};

const mapGender = (raw?: string): "female" | "male" | "neutral" | undefined => {
  const lower = raw?.toLowerCase();
  if (lower === "female") {
    return "female";
  }
  if (lower === "male") {
    return "male";
  }
  if (lower) {
    return "neutral";
  }
  return undefined;
};

const resolveDefaultSwiftSourcePath = (): string => {
  // The Vite build flattens main into `.vite/build`, so `import.meta.dirname`
  // points there and never contains the source. Probe packaged resources and
  // dev source trees; without this the provider silently reports a missing compiler.
  const defaultPath = path.join(
    import.meta.dirname ?? process.cwd(),
    HELPER_SOURCE_NAME
  );
  const candidates = [
    ...(process.resourcesPath
      ? [
          path.join(process.resourcesPath, "helpers", HELPER_SOURCE_NAME),
          path.join(process.resourcesPath, HELPER_SOURCE_NAME),
        ]
      : []),
    defaultPath,
    path.resolve(
      process.cwd(),
      "src",
      "main",
      "tts",
      "providers",
      HELPER_SOURCE_NAME
    ),
    path.resolve(
      process.cwd(),
      "apps",
      "desktop",
      "src",
      "main",
      "tts",
      "providers",
      HELPER_SOURCE_NAME
    ),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return defaultPath;
};

const extractSayVoiceName = (voiceId?: string): string | null => {
  if (!voiceId?.trim()) {
    return null;
  }
  const trimmed = voiceId.trim();
  const match = VOICE_NAME_TAIL_RE.exec(trimmed);
  if (match?.groups?.voiceName) {
    return match.groups.voiceName;
  }
  return trimmed;
};

export class MacOsNativeTtsProvider implements SyncedTTSProvider {
  readonly id = "macos-native" as const;
  readonly name = "macOS Native (AVSpeechSynthesizer)";
  readonly capabilities: TtsCapabilities = {
    isLocal: true,
    supportsStreaming: true,
    timestampSupport: "live-range",
  };

  private readonly helperBinaryPath: string;
  private readonly swiftSourcePath: string;
  private compilePromise: Promise<string | null> | null = null;
  private activeLiveProcess: ChildProcess | null = null;
  private cachedVoices: VoiceProfile[] | null = null;

  constructor(options: MacOsNativeTtsProviderOptions) {
    this.helperBinaryPath = path.join(
      options.userDataPath,
      "models",
      "tts",
      HELPER_BINARY_NAME
    );
    this.swiftSourcePath =
      options.swiftSourcePath ?? resolveDefaultSwiftSourcePath();
  }

  isAvailable(): Promise<boolean> {
    return Promise.resolve(process.platform === "darwin" && Boolean(this.id));
  }

  private async runTrackedCompile(): Promise<string | null> {
    try {
      return await this.compileHelper();
    } finally {
      this.compilePromise = null;
    }
  }

  private async ensureHelperCompiled(): Promise<string | null> {
    if (process.platform !== "darwin") {
      return null;
    }

    if (await fileExists(this.helperBinaryPath)) {
      return this.helperBinaryPath;
    }

    if (!this.compilePromise) {
      this.compilePromise = this.runTrackedCompile();
    }

    return this.compilePromise;
  }

  private async compileHelper(): Promise<string | null> {
    if (!(await fileExists(this.swiftSourcePath))) {
      return null;
    }

    await mkdir(path.dirname(this.helperBinaryPath), { recursive: true });
    const tempOut = `${this.helperBinaryPath}.tmp.${randomUUID()}`;

    try {
      await execFileAsync("swiftc", [
        "-O",
        this.swiftSourcePath,
        "-o",
        tempOut,
        "-framework",
        "AVFoundation",
        "-framework",
        "Foundation",
      ]);
      const binaryData = await readFile(tempOut);
      await writeFile(this.helperBinaryPath, binaryData, { mode: 0o755 });
      await safeRemove(tempOut);
      return this.helperBinaryPath;
    } catch {
      await safeRemove(tempOut);
      return null;
    }
  }

  async listVoices(): Promise<VoiceProfile[]> {
    if (process.platform !== "darwin") {
      return [];
    }

    if (this.cachedVoices && this.cachedVoices.length > 0) {
      return [...this.cachedVoices];
    }

    const helperPath = await this.ensureHelperCompiled();
    if (!helperPath) {
      return [...FALLBACK_MACOS_VOICES];
    }

    try {
      const { stdout } = await execFileAsync(helperPath, ["--list-voices"], {
        maxBuffer: 4 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout) as HelperVoiceRecord[];
      const voices: VoiceProfile[] = [];

      for (const record of parsed) {
        voices.push({
          gender: mapGender(record.gender),
          id: record.id,
          isLocal: true,
          language: record.language,
          name: record.name,
          providerId: this.id,
        });
      }

      if (voices.length > 0) {
        this.cachedVoices = voices;
        return [...voices];
      }
      return [...FALLBACK_MACOS_VOICES];
    } catch {
      return [...FALLBACK_MACOS_VOICES];
    }
  }

  /**
   * Speaks live via `AVSpeechSynthesizer` and emits real-time word character ranges
   * (`"live-range"` timestamp support) until finished or stopped.
   */
  async speakLive(
    input: LiveSpeakInput,
    onRange: (event: LiveRangeEvent) => void
  ): Promise<void> {
    if (process.platform !== "darwin") {
      throw new Error("macOS Native TTS is only available on macOS.");
    }

    this.stopLive();

    const helperPath = await this.ensureHelperCompiled();
    if (!helperPath) {
      throw new Error(
        "Failed to compile macOS AVSpeechSynthesizer helper (ensure Xcode Command Line Tools / swiftc is installed)."
      );
    }

    if (input.signal?.aborted) {
      return;
    }

    const args = [
      "--speak",
      "--voice",
      input.voiceId || "com.apple.voice.compact.en-US.Samantha",
      "--rate",
      String(input.speed || 1),
      "--text",
      input.text,
    ];

    const child = spawn(helperPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.activeLiveProcess = child;

    let finishedEmitted = false;
    const emitFinishOnce = (): void => {
      if (finishedEmitted) {
        return;
      }
      finishedEmitted = true;
      onRange({
        endChar: 0,
        finished: true,
        sentenceId: input.sentenceId,
        startChar: 0,
        utteranceId: input.utteranceId,
        word: "",
      });
    };

    const onAbort = (): void => {
      if (this.activeLiveProcess === child) {
        this.stopLive();
      }
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });

    const rl = createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      try {
        const parsed = JSON.parse(trimmed) as HelperStreamEvent;
        if (parsed.event === "word") {
          onRange({
            endChar: parsed.endChar ?? 0,
            sentenceId: input.sentenceId,
            startChar: parsed.startChar ?? 0,
            utteranceId: input.utteranceId,
            word: parsed.word ?? "",
          });
        } else if (parsed.event === "finish") {
          emitFinishOnce();
        }
      } catch {
        // Ignore malformed stdout lines
      }
    });

    try {
      await once(child, "exit");
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
      rl.close();
      if (this.activeLiveProcess === child) {
        this.activeLiveProcess = null;
      }
      emitFinishOnce();
    }
  }

  stopLive(): void {
    const child = this.activeLiveProcess;
    this.activeLiveProcess = null;
    if (child && !child.killed) {
      child.kill("SIGTERM");
    }
  }

  /**
   * Buffer synthesis fallback via macOS `say -o <tmp>` (sentence-level highlighting only,
   * `timestampSupport: "none"`). Used when an audio buffer is explicitly requested.
   */
  async synthesize(input: TtsSynthesizeInput): Promise<SynthesizedAudio> {
    if (process.platform !== "darwin") {
      throw new Error("macOS Native TTS is only available on macOS.");
    }

    const tempBase = path.join(
      os.tmpdir(),
      `liltdesk-${this.id}-${randomUUID()}`
    );
    const wavPath = `${tempBase}.wav`;
    const aiffPath = `${tempBase}.aiff`;
    const rateWpm = Math.max(
      90,
      Math.min(450, Math.round(DEFAULT_SAY_WPM * (input.speed || 1)))
    );

    const voiceName = extractSayVoiceName(input.voiceId);
    const baseArgs: string[] = ["-r", String(rateWpm)];
    if (voiceName) {
      baseArgs.push("-v", voiceName);
    }

    try {
      let audioBuffer: Buffer;
      let mimeType: string;

      try {
        await execFileAsync(
          "say",
          [
            ...baseArgs,
            "--file-format=WAVE",
            "--data-format=LEI16@22050",
            "-o",
            wavPath,
            input.text,
          ],
          { signal: input.signal }
        );
        audioBuffer = await readFile(wavPath);
        mimeType = "audio/wav";
      } catch (wavError) {
        if (input.signal.aborted) {
          throw wavError;
        }
        await execFileAsync("say", [...baseArgs, "-o", aiffPath, input.text], {
          signal: input.signal,
        });
        audioBuffer = await readFile(aiffPath);
        mimeType = "audio/aiff";
      }

      const audioData = new Uint8Array(
        audioBuffer.buffer,
        audioBuffer.byteOffset,
        audioBuffer.byteLength
      );
      const wavInfo = mimeType === "audio/wav" ? parseWavInfo(audioData) : null;
      const durationMs =
        wavInfo && wavInfo.durationMs > 0
          ? wavInfo.durationMs
          : estimateAudioDurationMs(audioData, mimeType);

      return {
        audioData,
        durationMs,
        mimeType,
        sampleRate: wavInfo?.sampleRate,
        timestampSupport: "none",
      };
    } finally {
      await Promise.all([safeRemove(wavPath), safeRemove(aiffPath)]);
    }
  }
}
