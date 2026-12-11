import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { ensureLayoutModel } from "../layout-model";

const MODEL_FILE = path.join(".models", "layout_heron.onnx");

const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** A `fetch` that serves the same bytes for every request and logs the URLs. */
const serving =
  (bytes: Uint8Array, calls: string[]): typeof fetch =>
  (input) => {
    calls.push(input instanceof Request ? input.url : String(input));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    return Promise.resolve(new Response(body));
  };

const failingFetch: typeof fetch = () =>
  Promise.resolve(new Response(null, { status: 503 }));

describe("layout-model", () => {
  const tempDirs: string[] = [];

  const makeDir = async (): Promise<string> => {
    const dir = await mkdtemp(path.join(tmpdir(), "layout-model-"));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true }))
    );
  });

  it("downloads the model into <dir>/.models under the name the loader asks for", async () => {
    const dir = await makeDir();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const calls: string[] = [];

    const home = await ensureLayoutModel(dir, {
      expectedSha256: sha256Of(bytes),
      fetchImpl: serving(bytes, calls),
    });

    expect(home).toBe(dir);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("layout_heron_int8.onnx");
    expect(new Uint8Array(await readFile(path.join(dir, MODEL_FILE)))).toEqual(
      bytes
    );
  });

  it("does not download again when the model is already there and intact", async () => {
    const dir = await makeDir();
    const bytes = new Uint8Array([5, 6, 7, 8]);
    const calls: string[] = [];
    const options = {
      expectedSha256: sha256Of(bytes),
      fetchImpl: serving(bytes, calls),
    };

    await ensureLayoutModel(dir, options);
    await ensureLayoutModel(dir, options);

    expect(calls).toHaveLength(1);
  });

  it("downloads again when the file on disk does not match the digest", async () => {
    const dir = await makeDir();
    const good = new Uint8Array([1, 2, 3, 4]);
    const calls: string[] = [];
    const target = path.join(dir, MODEL_FILE);
    await ensureLayoutModel(dir, {
      expectedSha256: sha256Of(good),
      fetchImpl: serving(good, calls),
    });
    await writeFile(target, new Uint8Array([7, 7, 7]));

    await ensureLayoutModel(dir, {
      expectedSha256: sha256Of(good),
      fetchImpl: serving(good, calls),
    });

    expect(calls).toHaveLength(2);
    expect(new Uint8Array(await readFile(target))).toEqual(good);
  });

  it("refuses a download whose contents do not match the digest", async () => {
    const dir = await makeDir();

    await expect(
      ensureLayoutModel(dir, {
        expectedSha256: sha256Of(new Uint8Array([1, 2, 3])),
        fetchImpl: serving(new Uint8Array([4, 5, 6]), []),
      })
    ).rejects.toThrow("SHA-256");
  });

  it("leaves no partial file behind when the download fails", async () => {
    const dir = await makeDir();

    await expect(
      ensureLayoutModel(dir, {
        expectedSha256: sha256Of(new Uint8Array([1])),
        fetchImpl: failingFetch,
      })
    ).rejects.toThrow("503");

    await expect(readFile(path.join(dir, MODEL_FILE))).rejects.toThrow();
    await expect(
      readFile(path.join(dir, `${MODEL_FILE}.download`))
    ).rejects.toThrow();
  });
});
