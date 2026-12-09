import type { SpokenWordMapping } from "../../../shared/types/document";
import type { WordTiming } from "../../../shared/types/tts";

const WAV_HEADER_SIZE = 44;
const RIFF_MAGIC = "RIFF";
const WAVE_MAGIC = "WAVE";
const FMT_CHUNK_ID = "fmt ";
const DATA_CHUNK_ID = "data";
const DEFAULT_BITRATE_KBPS = 96;
const NON_WORD_CHAR_RE = /^[\s.,!?;:()[\]{}"'«»“”‘’—–-]+$/u;
const LEADING_PUNCT_RE = /^[^a-z0-9\p{L}\p{N}]+/iu;
const TRAILING_PUNCT_RE = /[^a-z0-9\p{L}\p{N}]+$/iu;

export interface ParsedWavInfo {
  bitsPerSample: number;
  channels: number;
  dataByteLength: number;
  durationMs: number;
  sampleRate: number;
}

const writeAscii = (
  target: Uint8Array,
  offset: number,
  value: string
): void => {
  for (let i = 0; i < value.length; i += 1) {
    target[offset + i] = value.codePointAt(i) ?? 0;
  }
};

const readAscii = (
  source: Uint8Array,
  offset: number,
  length: number
): string => {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const byte = source[offset + i];
    if (byte === undefined) {
      break;
    }
    out += String.fromCodePoint(byte);
  }
  return out;
};

const stripOuterPunctuation = (token: string): string =>
  token.replace(LEADING_PUNCT_RE, "").replace(TRAILING_PUNCT_RE, "");

/**
 * Wraps raw PCM audio bytes into a standard RIFF/WAV buffer so WebAudio's
 * `decodeAudioData` can decode it reliably across platforms.
 * `audioFormat`: 1 = PCM integer, 3 = IEEE float.
 */
export const encodePcmToWav = (
  pcmBytes: Uint8Array,
  options: {
    audioFormat?: 1 | 3;
    bitsPerSample?: number;
    channels?: number;
    sampleRate: number;
  }
): Uint8Array => {
  const channels = options.channels ?? 1;
  const bitsPerSample = options.bitsPerSample ?? 16;
  const audioFormat = options.audioFormat ?? 1;
  const byteRate = (options.sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const dataSize = pcmBytes.byteLength;

  const wav = new Uint8Array(WAV_HEADER_SIZE + dataSize);
  const view = new DataView(wav.buffer);

  writeAscii(wav, 0, RIFF_MAGIC);
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(wav, 8, WAVE_MAGIC);
  writeAscii(wav, 12, FMT_CHUNK_ID);
  view.setUint32(16, 16, true);
  view.setUint16(20, audioFormat, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, options.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(wav, 36, DATA_CHUNK_ID);
  view.setUint32(40, dataSize, true);

  wav.set(pcmBytes, WAV_HEADER_SIZE);
  return wav;
};

/**
 * Parses RIFF/WAV headers to extract sample rate and exact duration in ms.
 */
export const parseWavInfo = (bytes: Uint8Array): ParsedWavInfo | null => {
  if (bytes.byteLength < WAV_HEADER_SIZE) {
    return null;
  }
  if (
    readAscii(bytes, 0, 4) !== RIFF_MAGIC ||
    readAscii(bytes, 8, 4) !== WAVE_MAGIC
  ) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sampleRate = 24_000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataByteLength = 0;
  let offset = 12;

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkDataStart = offset + 8;

    if (chunkId === FMT_CHUNK_ID && chunkDataStart + 16 <= bytes.byteLength) {
      channels = view.getUint16(chunkDataStart + 2, true);
      sampleRate = view.getUint32(chunkDataStart + 4, true);
      bitsPerSample = view.getUint16(chunkDataStart + 14, true);
    } else if (chunkId === DATA_CHUNK_ID) {
      dataByteLength = Math.min(chunkSize, bytes.byteLength - chunkDataStart);
      break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    offset = chunkDataStart + paddedSize;
  }

  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  const durationMs =
    bytesPerSecond > 0
      ? Math.round((dataByteLength / bytesPerSecond) * 1000)
      : 0;

  return {
    bitsPerSample,
    channels,
    dataByteLength,
    durationMs,
    sampleRate,
  };
};

/**
 * Estimates audio duration when container headers are absent or compressed.
 */
export const estimateAudioDurationMs = (
  bytes: Uint8Array,
  mimeType: string,
  wordTimings?: WordTiming[]
): number => {
  if (wordTimings && wordTimings.length > 0) {
    let maxEnd = 0;
    for (const timing of wordTimings) {
      if (timing.endMs > maxEnd) {
        maxEnd = timing.endMs;
      }
    }
    if (maxEnd > 0) {
      return Math.round(maxEnd);
    }
  }

  if (mimeType.includes("wav")) {
    const wav = parseWavInfo(bytes);
    if (wav && wav.durationMs > 0) {
      return wav.durationMs;
    }
  }

  const estimatedBytesPerMs = (DEFAULT_BITRATE_KBPS * 1000) / 8 / 1000;
  return Math.max(100, Math.round(bytes.byteLength / estimatedBytesPerMs));
};

/**
 * Aligns an ordered sequence of timed words onto character spans in `sourceText`.
 * Used by providers that emit `(word, startMs, endMs)` without explicit character offsets.
 */
export const alignWordsToSourceOffsets = (
  sourceText: string,
  timedWords: readonly { endMs: number; startMs: number; word: string }[]
): WordTiming[] => {
  const results: WordTiming[] = [];
  const lowerSource = sourceText.toLowerCase();
  let cursor = 0;

  for (const item of timedWords) {
    const trimmed = item.word.trim();
    if (!trimmed || NON_WORD_CHAR_RE.test(trimmed)) {
      continue;
    }

    const lowerWord = trimmed.toLowerCase();
    let matchIndex = lowerSource.indexOf(lowerWord, cursor);

    if (matchIndex === -1) {
      const bare = stripOuterPunctuation(lowerWord);
      if (bare) {
        matchIndex = lowerSource.indexOf(bare, cursor);
        if (matchIndex !== -1) {
          const endChar = matchIndex + bare.length;
          results.push({
            endChar,
            endMs: Math.round(item.endMs),
            startChar: matchIndex,
            startMs: Math.round(item.startMs),
            word: sourceText.slice(matchIndex, endChar),
          });
          cursor = endChar;
          continue;
        }
      }
    }

    if (matchIndex !== -1) {
      const endChar = matchIndex + trimmed.length;
      results.push({
        endChar,
        endMs: Math.round(item.endMs),
        startChar: matchIndex,
        startMs: Math.round(item.startMs),
        word: sourceText.slice(matchIndex, endChar),
      });
      cursor = endChar;
    }
  }

  return results;
};

/**
 * Remaps word timings whose `startChar`/`endChar` are offsets inside `speakableText`
 * back onto character spans in the original PDF `rawText` using `SpokenWordMapping[]`.
 */
export const remapWordTimingsToSource = (
  timings: readonly WordTiming[],
  wordMap: readonly SpokenWordMapping[],
  rawText?: string
): WordTiming[] => {
  if (timings.length === 0 || wordMap.length === 0) {
    return [...timings];
  }

  const mapped: WordTiming[] = [];
  let mapCursor = 0;

  for (const timing of timings) {
    let matched: SpokenWordMapping | undefined;

    for (let i = mapCursor; i < wordMap.length; i += 1) {
      const entry = wordMap[i];
      if (!entry) {
        continue;
      }
      const overlaps =
        timing.startChar < entry.spokenEndChar &&
        timing.endChar > entry.spokenStartChar;
      if (overlaps) {
        matched = entry;
        mapCursor = i;
        break;
      }
    }

    if (!matched) {
      const lowerWord = stripOuterPunctuation(timing.word.toLowerCase());
      for (let i = mapCursor; i < wordMap.length; i += 1) {
        const entry = wordMap[i];
        if (!entry) {
          continue;
        }
        if (
          stripOuterPunctuation(entry.spokenWord.toLowerCase()) === lowerWord
        ) {
          matched = entry;
          mapCursor = i + 1;
          break;
        }
      }
    }

    if (matched) {
      const sourceWord = rawText
        ? rawText.slice(matched.sourceStartChar, matched.sourceEndChar)
        : timing.word;
      mapped.push({
        endChar: matched.sourceEndChar,
        endMs: timing.endMs,
        startChar: matched.sourceStartChar,
        startMs: timing.startMs,
        word: sourceWord || timing.word,
      });
    } else {
      mapped.push(timing);
    }
  }

  return mapped;
};

/**
 * Concatenates multiple Uint8Array chunks into a single contiguous Uint8Array.
 */
export const concatUint8Arrays = (
  chunks: readonly Uint8Array[]
): Uint8Array => {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
};
