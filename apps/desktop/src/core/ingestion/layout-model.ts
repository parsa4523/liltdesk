import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

/**
 * The RT-DETR layout model behind Docling's reading order
 * (`docling-project/docling-layout-heron`, Apache-2.0), in the int8 ONNX form
 * `docling.rs` re-hosts. `docling.rs` itself is MIT and does not bundle the
 * weights, so the app fetches this one file on first use.
 */
const LAYOUT_MODEL_ASSET = "layout_heron_int8.onnx";
export const LAYOUT_MODEL_URL = `https://github.com/docling-project/docling.rs/releases/download/models-v1/${LAYOUT_MODEL_ASSET}`;
export const LAYOUT_MODEL_SHA256 =
  "387be1f67bd58ec7fc575c53966492890d91af0810866bb383af45a18cc66161";

/** The name `docling.rs` asks for; it prefers an int8 sibling when one exists. */
const MODELS_DIR_NAME = ".models";
const LAYOUT_MODEL_FILE = "layout_heron.onnx";
const VERIFIED_MARKER_FILE = ".layout_heron.verified.json";

interface VerifiedMarker {
  mtimeMs: number;
  sha256: string;
  size: number;
}

export const getLayoutModelFilePath = (layoutModelsDir: string): string =>
  path.join(layoutModelsDir, MODELS_DIR_NAME, LAYOUT_MODEL_FILE);

const sha256OfFile = async (filePath: string): Promise<string> => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
};

const statNonEmptyFile = async (
  filePath: string
): Promise<{ mtimeMs: number; size: number } | null> => {
  try {
    const info = await stat(filePath);
    if (info.isFile() && info.size > 0) {
      return { mtimeMs: info.mtimeMs, size: info.size };
    }
    return null;
  } catch {
    return null;
  }
};

const matchesVerifiedMarker = async (
  markerPath: string,
  fileStat: { mtimeMs: number; size: number },
  expectedSha256: string
): Promise<boolean> => {
  try {
    const raw = await readFile(markerPath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<VerifiedMarker>;
    return (
      parsed.sha256 === expectedSha256 &&
      parsed.size === fileStat.size &&
      parsed.mtimeMs === fileStat.mtimeMs
    );
  } catch {
    return false;
  }
};

const writeVerifiedMarker = async (
  markerPath: string,
  filePath: string,
  sha256: string
): Promise<void> => {
  try {
    const info = await stat(filePath);
    const marker: VerifiedMarker = {
      mtimeMs: info.mtimeMs,
      sha256,
      size: info.size,
    };
    await writeFile(markerPath, JSON.stringify(marker), "utf-8");
  } catch {
    // Non-fatal: future opens simply re-hash
  }
};

export interface LayoutModelOptions {
  fetchImpl?: typeof fetch;
  /**
   * Digest to require instead of the pinned one. Only for tests, which cannot
   * produce a file that hashes to the real model's digest; production code
   * must leave it unset so the pinned digest is enforced.
   */
  expectedSha256?: string;
}

/**
 * Makes sure the Docling layout model is on disk and returns the directory
 * `docling.rs` should be pointed at.
 *
 * The model lives at `<layoutModelsDir>/.models/layout_heron.onnx`. That layout
 * is what `docling.rs` resolves on its own: `DOCLING_RS_HOME` is the directory
 * holding `.models/`, and `DOCLING_RS_MODELS_DIR` is `.models/` itself. A file
 * that already exists is trusted only if its SHA-256 matches the pinned digest
 * (cached across opens by size + mtime), so a truncated or tampered download is
 * replaced instead of loaded.
 */
export const ensureLayoutModel = async (
  layoutModelsDir: string,
  options: LayoutModelOptions = {}
): Promise<string> => {
  const modelsDir = path.join(layoutModelsDir, MODELS_DIR_NAME);
  const targetPath = path.join(modelsDir, LAYOUT_MODEL_FILE);
  const markerPath = path.join(modelsDir, VERIFIED_MARKER_FILE);
  const expectedSha256 = options.expectedSha256 ?? LAYOUT_MODEL_SHA256;

  const existingStat = await statNonEmptyFile(targetPath);
  if (existingStat) {
    if (await matchesVerifiedMarker(markerPath, existingStat, expectedSha256)) {
      return layoutModelsDir;
    }
    if ((await sha256OfFile(targetPath)) === expectedSha256) {
      await writeVerifiedMarker(markerPath, targetPath, expectedSha256);
      return layoutModelsDir;
    }
    await rm(targetPath, { force: true });
    await rm(markerPath, { force: true });
  }

  await mkdir(modelsDir, { recursive: true });
  const tempPath = `${targetPath}.download`;
  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const response = await fetchImpl(LAYOUT_MODEL_URL);
    if (!response.ok || !response.body) {
      throw new Error(
        `Downloading the layout model failed: HTTP ${response.status} ${response.statusText}`
      );
    }

    const body = Readable.fromWeb(
      response.body as unknown as NodeReadableStream<Uint8Array>
    );
    await pipeline(body, createWriteStream(tempPath));

    if ((await sha256OfFile(tempPath)) !== expectedSha256) {
      throw new Error(
        "The downloaded layout model failed its SHA-256 check and was discarded."
      );
    }

    await rename(tempPath, targetPath);
    await writeVerifiedMarker(markerPath, targetPath, expectedSha256);
    return layoutModelsDir;
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
};
