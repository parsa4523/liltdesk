import type { NormalizedRect } from "./document";

export interface OcrWordBox {
  text: string;
  bbox: NormalizedRect;
  confidence: number;
}

export interface OcrLine {
  text: string;
  bbox: NormalizedRect;
  confidence: number;
  words: OcrWordBox[];
}

export interface OcrOptions {
  languages?: string[];
  recognitionLevel?: "accurate" | "fast";
  usesLanguageCorrection?: boolean;
}

export interface OcrResult {
  providerId: string;
  lines: OcrLine[];
  computeDevices?: string[];
  durationMs: number;
}

export interface OcrProvider {
  readonly id: string;
  readonly name: string;
  isAvailable: () => Promise<boolean>;
  recognize: (image: Uint8Array, options?: OcrOptions) => Promise<OcrResult>;
}
