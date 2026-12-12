import type {
  ParsedDocument,
  SpokenWordMapping,
} from "../../shared/types/document";
import type { SynthesizedAudio } from "../../shared/types/tts";
import type { TtsSynthesizeRequest } from "./tts-service";

const MAX_FALLBACK_WORD_MAP_DOCS = 2;

const isAbortError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "AbortError" ||
    error.message.toLowerCase().includes("abort"));

const createAbortError = (): Error => {
  const error = new Error("TTS synthesis cancelled");
  error.name = "AbortError";
  return error;
};

export interface TtsSynthesisCoordinatorOptions {
  loadParsedDocument: (documentHash: string) => ParsedDocument | null;
  synthesize: (request: TtsSynthesizeRequest) => Promise<SynthesizedAudio>;
}

export type TtsSynthesizeIpcPayload = Omit<TtsSynthesizeRequest, "signal"> & {
  requestId?: string;
};

/**
 * Coordinates IPC synthesis requests in the main process: tracks active
 * AbortControllers by `requestId` for cancellation and resolves `wordMap`
 * directly from the payload with a bounded in-memory DB fallback.
 */
export class TtsSynthesisCoordinator {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly fallbackWordMaps = new Map<
    string,
    Map<string, SpokenWordMapping[]>
  >();
  private readonly loadParsedDocument: (
    documentHash: string
  ) => ParsedDocument | null;
  private readonly synthesizeFn: (
    request: TtsSynthesizeRequest
  ) => Promise<SynthesizedAudio>;

  constructor(options: TtsSynthesisCoordinatorOptions) {
    this.loadParsedDocument = options.loadParsedDocument;
    this.synthesizeFn = options.synthesize;
  }

  cancel(requestId: string): boolean {
    const controller = this.activeControllers.get(requestId);
    if (!controller) {
      return false;
    }
    controller.abort();
    this.activeControllers.delete(requestId);
    return true;
  }

  invalidateDocument(documentHash: string): void {
    this.fallbackWordMaps.delete(documentHash);
  }

  private resolveWordMap(
    payload: TtsSynthesizeIpcPayload
  ): SpokenWordMapping[] | undefined {
    if (payload.wordMap !== undefined) {
      return payload.wordMap;
    }
    if (!(payload.documentHash && payload.sentenceId)) {
      return undefined;
    }

    let docMap = this.fallbackWordMaps.get(payload.documentHash);
    if (!docMap) {
      const parsed = this.loadParsedDocument(payload.documentHash);
      if (!parsed) {
        return undefined;
      }
      docMap = new Map<string, SpokenWordMapping[]>();
      for (const sentence of parsed.sentences) {
        docMap.set(sentence.id, sentence.wordMap);
      }
      if (this.fallbackWordMaps.size >= MAX_FALLBACK_WORD_MAP_DOCS) {
        const oldestKey = this.fallbackWordMaps.keys().next().value;
        if (oldestKey !== undefined) {
          this.fallbackWordMaps.delete(oldestKey);
        }
      }
      this.fallbackWordMaps.set(payload.documentHash, docMap);
    }

    return docMap.get(payload.sentenceId);
  }

  async synthesize(
    payload: TtsSynthesizeIpcPayload
  ): Promise<SynthesizedAudio> {
    const controller = new AbortController();
    if (payload.requestId) {
      const existing = this.activeControllers.get(payload.requestId);
      if (existing) {
        existing.abort();
      }
      this.activeControllers.set(payload.requestId, controller);
    }

    try {
      if (controller.signal.aborted) {
        throw createAbortError();
      }

      const wordMap = this.resolveWordMap(payload);
      const { requestId: _requestId, ...synthesizeRequest } = payload;

      return await this.synthesizeFn({
        ...synthesizeRequest,
        signal: controller.signal,
        wordMap,
      });
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        throw createAbortError();
      }
      throw error;
    } finally {
      if (
        payload.requestId &&
        this.activeControllers.get(payload.requestId) === controller
      ) {
        this.activeControllers.delete(payload.requestId);
      }
    }
  }
}
