import log from "electron-log";

import type { NormalizedRect } from "../../shared/types/document";
import type {
  OcrLine,
  OcrOptions,
  OcrProvider,
  OcrResult,
  OcrWordBox,
} from "../../shared/types/ocr";
import type { AppPaths } from "../storage/paths";

interface PaddleBox {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  left?: number;
  top?: number;
}

interface PaddleDetectionItem {
  text?: string;
  confidence?: number;
  box?: PaddleBox | [number, number][];
}

interface PaddleOcrServiceLike {
  initialize?: () => Promise<void>;
  recognize?: (input: ArrayBuffer | Buffer | Uint8Array) => Promise<{
    lines?: PaddleDetectionItem[];
    results?: PaddleDetectionItem[];
  }>;
}

interface PaddleOcrModuleLike {
  PaddleOcrService?: new (
    options?: Record<string, unknown>
  ) => PaddleOcrServiceLike;
  default?: {
    PaddleOcrService?: new (
      options?: Record<string, unknown>
    ) => PaddleOcrServiceLike;
  };
}

const PNG_SIGNATURE_LENGTH = 24;
const PADDLE_MODULE_NAME = "ppu-paddle-ocr";

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

const readPngDimensions = (
  image: Uint8Array
): { height: number; width: number } | null => {
  if (image.byteLength < PNG_SIGNATURE_LENGTH) {
    return null;
  }
  const isPng =
    image[0] === 0x89 &&
    image[1] === 0x50 &&
    image[2] === 0x4e &&
    image[3] === 0x47;
  if (!isPng) {
    return null;
  }
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) {
    return null;
  }
  return { height, width };
};

const normalizeBox = (
  box: PaddleBox | [number, number][] | undefined,
  width: number,
  height: number
): NormalizedRect => {
  if (!box) {
    return { h: 0, w: 0, x: 0, y: 0 };
  }

  if (Array.isArray(box) && box.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const point of box) {
      minX = Math.min(minX, point[0]);
      minY = Math.min(minY, point[1]);
      maxX = Math.max(maxX, point[0]);
      maxY = Math.max(maxY, point[1]);
    }
    const x = clamp01(minX / width);
    const y = clamp01(minY / height);
    const w = clamp01((maxX - minX) / width);
    const h = clamp01((maxY - minY) / height);
    return { h, w, x, y };
  }

  const rect = box as PaddleBox;
  const rawX = rect.x ?? rect.left ?? 0;
  const rawY = rect.y ?? rect.top ?? 0;
  const rawW = rect.width ?? 0;
  const rawH = rect.height ?? 0;
  const isAlreadyNormalized =
    rawX <= 1 && rawY <= 1 && rawW <= 1 && rawH <= 1 && (rawW > 0 || rawH > 0);

  if (isAlreadyNormalized) {
    return {
      h: clamp01(rawH),
      w: clamp01(rawW),
      x: clamp01(rawX),
      y: clamp01(rawY),
    };
  }

  return {
    h: clamp01(rawH / height),
    w: clamp01(rawW / width),
    x: clamp01(rawX / width),
    y: clamp01(rawY / height),
  };
};

const approximateWords = (
  text: string,
  lineBbox: NormalizedRect,
  confidence: number
): OcrWordBox[] => {
  const words: OcrWordBox[] = [];
  const totalLen = Math.max(1, text.length);
  const regex = /\S+/gu;
  let match = regex.exec(text);
  while (match !== null) {
    const [token] = match;
    const startFrac = match.index / totalLen;
    const widthFrac = token.length / totalLen;
    words.push({
      bbox: {
        h: lineBbox.h,
        w: clamp01(lineBbox.w * widthFrac),
        x: clamp01(lineBbox.x + lineBbox.w * startFrac),
        y: lineBbox.y,
      },
      confidence,
      text: token,
    });
    match = regex.exec(text);
  }
  return words;
};

export class PaddleOnnxOcrProvider implements OcrProvider {
  readonly id = "paddle-onnx";
  readonly name = "PaddleOCR (ONNX)";

  private readonly paths: AppPaths;
  private serviceInstance: PaddleOcrServiceLike | null = null;
  private loadedModule: PaddleOcrModuleLike | null = null;
  private checkedModule = false;

  constructor(paths: AppPaths) {
    this.paths = paths;
  }

  private async tryLoadModule(): Promise<PaddleOcrModuleLike | null> {
    if (this.checkedModule) {
      return this.loadedModule;
    }
    this.checkedModule = true;
    try {
      const specifier: string = PADDLE_MODULE_NAME;
      const mod = (await import(specifier)) as PaddleOcrModuleLike;
      this.loadedModule = mod;
      return mod;
    } catch {
      this.loadedModule = null;
      return null;
    }
  }

  async isAvailable(): Promise<boolean> {
    const mod = await this.tryLoadModule();
    if (!mod) {
      return false;
    }
    const Ctor = mod.PaddleOcrService ?? mod.default?.PaddleOcrService;
    return typeof Ctor === "function";
  }

  private async getService(): Promise<PaddleOcrServiceLike> {
    if (this.serviceInstance) {
      return this.serviceInstance;
    }

    const mod = await this.tryLoadModule();
    const Ctor = mod?.PaddleOcrService ?? mod?.default?.PaddleOcrService;
    if (!Ctor) {
      throw new Error(
        "Optional package ppu-paddle-ocr is not installed. Install it to enable cross-platform ONNX OCR."
      );
    }

    const service = new Ctor({
      modelDir: this.paths.ocrModelsDir,
    });
    if (typeof service.initialize === "function") {
      await service.initialize();
    }
    this.serviceInstance = service;
    return service;
  }

  async recognize(
    image: Uint8Array,
    _options?: OcrOptions
  ): Promise<OcrResult> {
    const startedAt = Date.now();
    const service = await this.getService();
    if (typeof service.recognize !== "function") {
      throw new TypeError(
        "ppu-paddle-ocr service does not expose recognize()."
      );
    }

    const dimensions = readPngDimensions(image) ?? {
      height: 1000,
      width: 1000,
    };
    const bufferCopy = image.buffer.slice(
      image.byteOffset,
      image.byteOffset + image.byteLength
    ) as ArrayBuffer;

    const rawResult = await service.recognize(bufferCopy);
    const items = rawResult.lines ?? rawResult.results ?? [];

    const lines: OcrLine[] = [];
    for (const item of items) {
      const text = (item.text ?? "").trim();
      if (!text) {
        continue;
      }
      const confidence =
        typeof item.confidence === "number" ? item.confidence : 0.9;
      const bbox = normalizeBox(item.box, dimensions.width, dimensions.height);
      lines.push({
        bbox,
        confidence,
        text,
        words: approximateWords(text, bbox, confidence),
      });
    }

    log.debug(
      `[ocr:paddle-onnx] Recognized ${lines.length} lines in ${Date.now() - startedAt}ms`
    );

    return {
      computeDevices: ["onnxruntime-cpu"],
      durationMs: Date.now() - startedAt,
      lines,
      providerId: this.id,
    };
  }
}
