import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import log from "electron-log";

import type {
  OcrOptions,
  OcrProvider,
  OcrResult,
} from "../../shared/types/ocr";
import { ensureDir } from "../storage/paths";
import type { AppPaths } from "../storage/paths";

const execFileAsync = promisify(execFile);
const EXEC_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const COMPILE_TIMEOUT_MS = 120_000;
const RECOGNIZE_TIMEOUT_MS = 60_000;

export interface AppleVisionOcrOptions {
  swiftSourcePath?: string;
  binaryPath?: string;
}

const resolveDefaultSwiftSourcePath = (): string => {
  const defaultPath = path.resolve(
    import.meta.dirname,
    "apple-vision-helper.swift"
  );
  const candidates = [
    ...(process.resourcesPath
      ? [
          path.join(
            process.resourcesPath,
            "helpers",
            "apple-vision-helper.swift"
          ),
          path.join(process.resourcesPath, "apple-vision-helper.swift"),
        ]
      : []),
    defaultPath,
    path.resolve(
      process.cwd(),
      "src",
      "main",
      "ocr",
      "apple-vision-helper.swift"
    ),
    path.resolve(
      process.cwd(),
      "apps",
      "desktop",
      "src",
      "main",
      "ocr",
      "apple-vision-helper.swift"
    ),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return defaultPath;
};

const commandExists = async (command: string): Promise<boolean> => {
  try {
    await execFileAsync("which", [command], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
};

export class AppleVisionOcrProvider implements OcrProvider {
  readonly id = "apple-vision";
  readonly name = "Apple Vision (macOS)";

  private readonly paths: AppPaths;
  private readonly swiftSourcePath: string;
  private readonly binaryPath: string;
  private compilePromise: Promise<string | null> | null = null;

  constructor(paths: AppPaths, options?: AppleVisionOcrOptions) {
    this.paths = paths;
    this.swiftSourcePath =
      options?.swiftSourcePath ?? resolveDefaultSwiftSourcePath();
    this.binaryPath =
      options?.binaryPath ??
      path.join(this.paths.ocrModelsDir, "apple-vision-ocr");
  }

  async isAvailable(): Promise<boolean> {
    if (process.platform !== "darwin") {
      return false;
    }

    if (fs.existsSync(this.binaryPath)) {
      return true;
    }

    if (!fs.existsSync(this.swiftSourcePath)) {
      return false;
    }

    const hasSwiftc = await commandExists("swiftc");
    if (hasSwiftc) {
      return true;
    }

    return commandExists("swift");
  }

  private needsCompile(): boolean {
    if (!fs.existsSync(this.binaryPath)) {
      return true;
    }
    if (!fs.existsSync(this.swiftSourcePath)) {
      return false;
    }
    const sourceMtime = fs.statSync(this.swiftSourcePath).mtimeMs;
    const binaryMtime = fs.statSync(this.binaryPath).mtimeMs;
    return sourceMtime > binaryMtime;
  }

  private async ensureCompiledBinary(): Promise<string | null> {
    if (!this.needsCompile()) {
      return this.binaryPath;
    }

    if (!this.compilePromise) {
      this.compilePromise = this.runCompileAndClear();
    }

    return await this.compilePromise;
  }

  private async runCompileAndClear(): Promise<string | null> {
    try {
      return await this.compileSwiftHelper();
    } finally {
      this.compilePromise = null;
    }
  }

  private async compileSwiftHelper(): Promise<string | null> {
    if (!fs.existsSync(this.swiftSourcePath)) {
      return null;
    }

    ensureDir(path.dirname(this.binaryPath));
    const tmpBinaryPath = `${this.binaryPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;

    try {
      await execFileAsync(
        "swiftc",
        ["-O", this.swiftSourcePath, "-o", tmpBinaryPath],
        {
          maxBuffer: EXEC_MAX_BUFFER_BYTES,
          timeout: COMPILE_TIMEOUT_MS,
        }
      );
      fs.renameSync(tmpBinaryPath, this.binaryPath);
      return this.binaryPath;
    } catch (error) {
      if (fs.existsSync(tmpBinaryPath)) {
        fs.rmSync(tmpBinaryPath, { force: true });
      }
      log.warn(
        "[ocr:apple-vision] swiftc compilation failed; falling back to swift interpreter:",
        error
      );
      return null;
    }
  }

  async recognize(image: Uint8Array, options?: OcrOptions): Promise<OcrResult> {
    if (process.platform !== "darwin") {
      throw new Error("Apple Vision OCR is only available on macOS.");
    }

    const tempPngPath = path.join(
      os.tmpdir(),
      `liltdesk-ocr-${process.pid}-${crypto.randomUUID()}.png`
    );

    const cliArgs = ["--image", tempPngPath];
    if (options?.languages && options.languages.length > 0) {
      cliArgs.push("--languages", options.languages.join(","));
    }
    if (options?.recognitionLevel) {
      cliArgs.push("--level", options.recognitionLevel);
    }
    if (options?.usesLanguageCorrection === false) {
      cliArgs.push("--no-language-correction");
    }

    try {
      fs.writeFileSync(tempPngPath, image);

      const compiledPath = await this.ensureCompiledBinary();
      const command = compiledPath ?? "swift";
      const args = compiledPath ? cliArgs : [this.swiftSourcePath, ...cliArgs];

      const { stdout } = await execFileAsync(command, args, {
        maxBuffer: EXEC_MAX_BUFFER_BYTES,
        timeout: RECOGNIZE_TIMEOUT_MS,
      });

      const parsed = JSON.parse(stdout) as OcrResult;
      return {
        computeDevices: Array.isArray(parsed.computeDevices)
          ? parsed.computeDevices
          : undefined,
        durationMs:
          typeof parsed.durationMs === "number" ? parsed.durationMs : 0,
        lines: Array.isArray(parsed.lines) ? parsed.lines : [],
        providerId: this.id,
      };
    } finally {
      if (fs.existsSync(tempPngPath)) {
        fs.rmSync(tempPngPath, { force: true });
      }
    }
  }
}
