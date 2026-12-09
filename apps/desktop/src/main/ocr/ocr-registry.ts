import type {
  OcrOptions,
  OcrProvider,
  OcrResult,
} from "../../shared/types/ocr";
import type { AppPaths } from "../storage/paths";
import { AppleVisionOcrProvider } from "./apple-vision-ocr";
import { PaddleOnnxOcrProvider } from "./paddle-onnx-ocr";

export interface OcrProviderStatus {
  id: string;
  name: string;
  available: boolean;
}

export class OcrService {
  private readonly providers: OcrProvider[];

  constructor(paths: AppPaths, customProviders?: OcrProvider[]) {
    if (customProviders) {
      this.providers = [...customProviders];
      return;
    }

    const paddle = new PaddleOnnxOcrProvider(paths);
    this.providers =
      process.platform === "darwin"
        ? [new AppleVisionOcrProvider(paths), paddle]
        : [paddle];
  }

  async getActiveProvider(): Promise<OcrProvider | null> {
    const checks = await Promise.all(
      this.providers.map(async (provider) => ({
        available: await provider.isAvailable(),
        provider,
      }))
    );

    const active = checks.find((entry) => entry.available);
    return active?.provider ?? null;
  }

  listProviders(): Promise<OcrProviderStatus[]> {
    return Promise.all(
      this.providers.map(async (provider) => ({
        available: await provider.isAvailable(),
        id: provider.id,
        name: provider.name,
      }))
    );
  }

  async recognize(image: Uint8Array, options?: OcrOptions): Promise<OcrResult> {
    const provider = await this.getActiveProvider();
    if (!provider) {
      throw new Error(
        "No local OCR provider is available on this system. On macOS, ensure Apple Vision / Swift toolchain is available; on Windows/Linux, install ppu-paddle-ocr."
      );
    }
    return provider.recognize(image, options);
  }
}
