import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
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
const LAYOUT_MODEL_URL = `https://github.com/docling-project/docling.rs/releases/download/models-v1/${LAYOUT_MODEL_ASSET}`;
const LAYOUT_MODEL_SHA256 =
  "387be1f67bd58ec7fc575c53966492890d91af0810866bb383af45a18cc66161";

/** The name `docling.rs` asks for; it prefers an int8 sibling when one exists. */
const MODELS_DIR_NAME = ".models";
const LAYOUT_MODEL_FILE = "layout_heron.onnx";

const sha256OfFile = async (filePath: string): Promise<string> => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
};

const isNonEmptyFile = async (filePath: string): Promise<boolean> => {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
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
 * that already exists is trusted only if its SHA-256 matches the pinned digest,
 * so a truncated or tampered download is replaced instead of loaded.
 */
export const ensureLayoutModel = async (
  layoutModelsDir: string,
  options: LayoutModelOptions = {}
): Promise<string> => {
  const modelsDir = path.join(layoutModelsDir, MODELS_DIR_NAME);
  const targetPath = path.join(modelsDir, LAYOUT_MODEL_FILE);
  const expectedSha256 = options.expectedSha256 ?? LAYOUT_MODEL_SHA256;

  if (await isNonEmptyFile(targetPath)) {
    if ((await sha256OfFile(targetPath)) === expectedSha256) {
      return layoutModelsDir;
    }
    await rm(targetPath, { force: true });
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
    return layoutModelsDir;
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
};
