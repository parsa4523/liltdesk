import type {
  NormalizedTextResult,
  SentenceSpan,
  SpokenWordMapping,
} from "../../shared/types/document";
import type { PronunciationEntry, WordTiming } from "../../shared/types/tts";

export const SPEECH_NORMALIZATION_VERSION = 2;

interface CleanTextWithMap {
  origEnd: number[];
  origStart: number[];
  text: string;
}

interface TextPiece {
  cleanEnd: number;
  cleanStart: number;
  locked: boolean;
  text: string;
}

const LIGATURE_AND_CHAR_MAP: Record<string, string> = {
  "\u00A0": " ",
  "\u00AD": "",
  "\u2009": " ",
  "\u2010": "-",
  "\u2011": "-",
  "\u2013": "-",
  "\u2014": ", ",
  "\u2018": "'",
  "\u2019": "'",
  "\u201C": '"',
  "\u201D": '"',
  "\u202F": " ",
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
] as const;

const TENS = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
] as const;

const SCALES = ["", "thousand", "million", "billion", "trillion"] as const;

const ORDINAL_ONES: Record<string, string> = {
  eight: "eighth",
  eighteen: "eighteenth",
  eleven: "eleventh",
  fifteen: "fifteenth",
  five: "fifth",
  four: "fourth",
  fourteen: "fourteenth",
  nine: "ninth",
  nineteen: "nineteenth",
  one: "first",
  seven: "seventh",
  seventeen: "seventeenth",
  six: "sixth",
  sixteen: "sixteenth",
  ten: "tenth",
  thirteen: "thirteenth",
  three: "third",
  twelve: "twelfth",
  two: "second",
  zero: "zeroth",
};

const ORDINAL_TENS: Record<string, string> = {
  eighty: "eightieth",
  fifty: "fiftieth",
  forty: "fortieth",
  ninety: "ninetieth",
  seventy: "seventieth",
  sixty: "sixtieth",
  thirty: "thirtieth",
  twenty: "twentieth",
};

const SUPERSCRIPT_CHAR_MAP: Record<string, string> = {
  "\u00B2": "2",
  "\u00B3": "3",
  "\u00B9": "1",
  "\u1D48": "d",
  "\u1D4F": "k",
  "\u1D50": "m",
  "\u1D57": "t",
  "\u2070": "0",
  "\u2074": "4",
  "\u2075": "5",
  "\u2076": "6",
  "\u2077": "7",
  "\u2078": "8",
  "\u2079": "9",
  "\u207A": "+",
  "\u207B": "-",
  "\u207F": "n",
};

const SUBSCRIPT_CHAR_MAP: Record<string, string> = {
  "\u1D62": "i",
  "\u2080": "0",
  "\u2081": "1",
  "\u2082": "2",
  "\u2083": "3",
  "\u2084": "4",
  "\u2085": "5",
  "\u2086": "6",
  "\u2087": "7",
  "\u2088": "8",
  "\u2089": "9",
  "\u2093": "x",
  "\u2096": "k",
  "\u2098": "m",
  "\u2099": "n",
  "\u209C": "t",
  "\u2C7C": "j",
};

const SYMBOL_MAP: Record<string, string> = {
  "\u00B1": "plus or minus",
  "\u00B5": "mu",
  "\u00D7": "times",
  "\u00F7": "divided by",
  "\u0393": "Gamma",
  "\u0394": "Delta",
  "\u0398": "Theta",
  "\u039B": "Lambda",
  "\u039E": "Xi",
  "\u03A0": "Pi",
  "\u03A3": "Sigma",
  "\u03A6": "Phi",
  "\u03A8": "Psi",
  "\u03A9": "Omega",
  "\u03B1": "alpha",
  "\u03B2": "beta",
  "\u03B3": "gamma",
  "\u03B4": "delta",
  "\u03B5": "epsilon",
  "\u03B6": "zeta",
  "\u03B7": "eta",
  "\u03B8": "theta",
  "\u03B9": "iota",
  "\u03BA": "kappa",
  "\u03BB": "lambda",
  "\u03BC": "mu",
  "\u03BD": "nu",
  "\u03BE": "xi",
  "\u03C0": "pi",
  "\u03C1": "rho",
  "\u03C2": "sigma",
  "\u03C3": "sigma",
  "\u03C4": "tau",
  "\u03C5": "upsilon",
  "\u03C6": "phi",
  "\u03C7": "chi",
  "\u03C8": "psi",
  "\u03C9": "omega",
  "\u03D1": "theta",
  "\u03D5": "phi",
  "\u03F5": "epsilon",
  "\u2190": "from",
  "\u2192": "to",
  "\u2194": "if and only if",
  "\u21D2": "implies",
  "\u2200": "for all",
  "\u2202": "partial",
  "\u2203": "there exists",
  "\u2207": "nabla",
  "\u2208": "in",
  "\u2209": "not in",
  "\u220F": "product of",
  "\u2211": "sum of",
  "\u221A": "square root of",
  "\u221E": "infinity",
  "\u2229": "intersection",
  "\u222A": "union",
  "\u222B": "integral of",
  "\u223C": "approximately",
  "\u2248": "approximately equal to",
  "\u2260": "not equal to",
  "\u2264": "less than or equal to",
  "\u2265": "greater than or equal to",
  "\u2282": "subset of",
  "\u2286": "subset or equal to",
};

const UNIT_EXPANSIONS: Record<string, string> = {
  cm: "centimeters",
  fps: "frames per second",
  gb: "gigabytes",
  gbps: "gigabits per second",
  ghz: "gigahertz",
  hz: "hertz",
  kb: "kilobytes",
  kg: "kilograms",
  khz: "kilohertz",
  km: "kilometers",
  kw: "kilowatts",
  mb: "megabytes",
  mbps: "megabits per second",
  mg: "milligrams",
  mhz: "megahertz",
  mm: "millimeters",
  ms: "milliseconds",
  mw: "milliwatts",
  nm: "nanometers",
  ns: "nanoseconds",
  tb: "terabytes",
  us: "microseconds",
};

const ACADEMIC_ABBREVIATIONS: { pattern: RegExp; replacement: string }[] = [
  { pattern: /\bet\s+al\.(?=\s*$)/giu, replacement: "et al." },
  { pattern: /\bet\s+al\./giu, replacement: "et al" },
  { pattern: /\be\.g\./giu, replacement: "for example" },
  { pattern: /\bi\.e\./giu, replacement: "that is" },
  { pattern: /\bFigs\./gu, replacement: "Figures" },
  { pattern: /\bFig\./gu, replacement: "Figure" },
  { pattern: /\bEqs\./gu, replacement: "Equations" },
  { pattern: /\bEq\./gu, replacement: "Equation" },
  { pattern: /\bSecs\./gu, replacement: "Sections" },
  { pattern: /\bSec\./gu, replacement: "Section" },
  { pattern: /\bTabs\./gu, replacement: "Tables" },
  { pattern: /\bTab\./gu, replacement: "Table" },
  { pattern: /\bRefs\./gu, replacement: "References" },
  { pattern: /\bRef\./gu, replacement: "Reference" },
  { pattern: /\bApp\./gu, replacement: "Appendix" },
  { pattern: /\bvs\./giu, replacement: "versus" },
  { pattern: /\bcf\./giu, replacement: "compare" },
  { pattern: /\betc\.(?=\s*$)/giu, replacement: "et cetera." },
  { pattern: /\betc\./giu, replacement: "et cetera" },
  { pattern: /\bDr\./gu, replacement: "Doctor" },
  { pattern: /\bProf\./gu, replacement: "Professor" },
  { pattern: /\bVol\./gu, replacement: "Volume" },
  { pattern: /\bNo\./gu, replacement: "Number" },
  { pattern: /\bCh\./gu, replacement: "Chapter" },
];

const ESCAPE_REGEX_RE = /[.*+?^${}()|[\]\\]/gu;
const WORD_CHAR_RE = /[A-Za-z0-9]/u;
const SCI_E_RE = /(?<mantissa>-?\d+(?:\.\d+)?)[eE](?<exp>[+-]?\d+)/gu;
const UNICODE_POWER_RE =
  /(?<base>[A-Za-z0-9]+(?:\.\d+)?)(?<sup>[\u2070\u00B9\u00B2\u00B3\u2074-\u2079\u207A\u207B\u207F\u1D48\u1D4F\u1D50\u1D57]+)/gu;
const CARET_POWER_RE =
  /(?<base>[A-Za-z0-9]+(?:\.\d+)?)\^(?<exp>\{?[+-]?[A-Za-z0-9]+\}?)/gu;
const UNDERSCORE_SUB_RE = /\b(?<base>[A-Za-z])_\{?(?<sub>[A-Za-z0-9]+)\}?\b/gu;
const UNICODE_SUB_RE =
  /(?<base>[A-Za-z])(?<sub>[\u2080-\u2089\u2096\u1D62\u2C7C\u2099\u2098\u209C\u2093]+)/gu;
const MATH_SLASH_RE =
  /(?:(?<leftNum>\d+)\/(?:[A-Za-z0-9\u221A(])|(?<leftExpr>[A-Za-z0-9)])\/(?:\u221A|\d+))/gu;
const TEMP_UNIT_RE = /(?<num>-?\d+(?:\.\d+)?)\s*°\s*(?<scale>[CF])\b/gu;
const DEGREE_SYMBOL_RE = /°/gu;
const NUMBER_WITH_UNIT_RE =
  /(?<num>-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*(?<unit>ms|ns|km|cm|mm|nm|KB|MB|GB|TB|GHz|MHz|kHz|Hz|kg|mg|mW|kW|fps|Mbps|Gbps|μs|µs|μm|µm)\b/gu;
const STANDALONE_UNIT_RE =
  /\b(?<unit>GHz|MHz|kHz|KB|MB|GB|TB|Mbps|Gbps|fps)\b/gu;
const PERCENT_RE = /(?<num>-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)%/gu;
const ORDINAL_RE = /\b(?<num>\d+)(?:st|nd|rd|th)\b/giu;
const YEAR_CONTEXT_RE =
  /\b(?:in|from|since|by|until|circa|year|published|copyright)\s+(?<year>1[89]\d{2}|20\d{2})\b/giu;
const PAREN_YEAR_RE = /\((?<year>1[89]\d{2}|20\d{2})\)/gu;
const NUMERIC_RANGE_RE = /\b(?<first>\d+)-(?<second>\d+)\b/gu;
const NEGATIVE_NUM_RE =
  /(?<prefix>^|[\s([=,;:])[−-](?<num>\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)\b/gu;
const GENERAL_NUM_RE =
  /\b(?<num>\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)\b/gu;
const SYMBOL_REGEX = new RegExp(
  `[${Object.keys(SYMBOL_MAP)
    .map((ch) => ch.replaceAll(ESCAPE_REGEX_RE, "\\$&"))
    .join("")}]`,
  "gu"
);
const SPOKEN_TOKEN_RE = /\p{L}+(?:'\p{L}+)*|[.,!?;:…]+/gu;
const LETTER_OR_DIGIT_RE = /[\p{L}\p{N}]/u;
const DOT_OR_COLON_ONLY_RE = /^[.:]+$/u;
const TRAILING_PROSODIC_PUNCT_RE = /(?:\.\.\.|[?!]{2}|[.,!?;:…])$/u;
const SPACED_DASH_RE = /(?<=\s)-(?=\s)/gu;
const COMPARE_CLEAN_RE = /[^\p{L}\p{N}]/gu;
const DIGITS_ONLY_RE = /^\d+$/u;
const SIGNED_INT_RE = /^[+-]?\d+$/u;
const COMMA_RE = /,/gu;
const CURLY_BRACES_RE = /[{}]/gu;

const normalizeLigaturesWithMap = (rawText: string): CleanTextWithMap => {
  let text = "";
  const origStart: number[] = [];
  const origEnd: number[] = [];

  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i] ?? "";
    const mapped = LIGATURE_AND_CHAR_MAP[ch];
    if (mapped === undefined) {
      text += ch;
      origStart.push(i);
      origEnd.push(i + 1);
    } else {
      for (const outCh of mapped) {
        text += outCh;
        origStart.push(i);
        origEnd.push(i + 1);
      }
    }
  }

  return { origEnd, origStart, text };
};

const spellUnderThousand = (n: number): string => {
  if (n < 20) {
    return ONES[n] ?? "";
  }
  if (n < 100) {
    const ten = Math.floor(n / 10);
    const rem = n % 10;
    const tenWord = TENS[ten] ?? "";
    return rem === 0 ? tenWord : `${tenWord} ${ONES[rem] ?? ""}`;
  }
  const hundred = Math.floor(n / 100);
  const rem = n % 100;
  const prefix = `${ONES[hundred] ?? ""} hundred`;
  return rem === 0 ? prefix : `${prefix} ${spellUnderThousand(rem)}`;
};

const spellInteger = (value: number): string => {
  if (!Number.isFinite(value)) {
    return "infinity";
  }
  if (value < 0) {
    return `minus ${spellInteger(Math.abs(value))}`;
  }
  if (value === 0) {
    return "zero";
  }
  if (value >= 1e15) {
    return String(Math.trunc(value))
      .split("")
      .map((digit) => ONES[Number(digit)] ?? "")
      .join(" ");
  }

  const parts: string[] = [];
  let remaining = Math.trunc(value);
  let scaleIdx = 0;

  while (remaining > 0) {
    const chunk = remaining % 1000;
    if (chunk > 0) {
      const chunkWords = spellUnderThousand(chunk);
      const scaleWord = SCALES[scaleIdx] ?? "";
      parts.unshift(scaleWord ? `${chunkWords} ${scaleWord}` : chunkWords);
    }
    remaining = Math.floor(remaining / 1000);
    scaleIdx += 1;
  }

  return parts.join(" ");
};

const spellDecimalString = (numStr: string): string => {
  const cleaned = numStr.replaceAll(COMMA_RE, "");
  const isNegative = cleaned.startsWith("-") || cleaned.startsWith("−");
  const unsigned = isNegative ? cleaned.slice(1) : cleaned;
  const [intPart = "0", fracPart] = unsigned.split(".");

  const intWords = spellInteger(Math.trunc(Number(intPart)));
  let result = intWords;

  if (fracPart !== undefined && fracPart.length > 0) {
    const digitWords = fracPart
      .split("")
      .map((d) => ONES[Math.trunc(Number(d))] ?? "zero")
      .join(" ");
    result = `${intWords} point ${digitWords}`;
  }

  return isNegative ? `minus ${result}` : result;
};

const spellYear = (year: number): string => {
  if (year === 2000) {
    return "two thousand";
  }
  if (year > 2000 && year < 2010) {
    return `two thousand ${spellInteger(year - 2000)}`;
  }
  const century = Math.floor(year / 100);
  const rem = year % 100;
  const centuryWords = spellUnderThousand(century);
  if (rem === 0) {
    return `${centuryWords} hundred`;
  }
  if (rem < 10) {
    return `${centuryWords} oh ${ONES[rem] ?? ""}`;
  }
  return `${centuryWords} ${spellUnderThousand(rem)}`;
};

const spellOrdinal = (numStr: string): string => {
  const value = Math.trunc(Number(numStr));
  const cardinal = spellInteger(value);
  const words = cardinal.split(" ");
  const lastWord = words.at(-1) ?? "";

  const mappedOne = ORDINAL_ONES[lastWord];
  if (mappedOne) {
    words[words.length - 1] = mappedOne;
    return words.join(" ");
  }

  const mappedTen = ORDINAL_TENS[lastWord];
  if (mappedTen) {
    words[words.length - 1] = mappedTen;
    return words.join(" ");
  }

  words[words.length - 1] = `${lastWord}th`;
  return words.join(" ");
};

const spellExponent = (rawExp: string): string => {
  const exp = rawExp.replaceAll(CURLY_BRACES_RE, "");
  if (SIGNED_INT_RE.test(exp)) {
    const val = Math.trunc(Number(exp));
    if (val < 0) {
      return `minus ${spellInteger(Math.abs(val))}`;
    }
    return spellInteger(val);
  }
  return exp;
};

const spellBase = (rawBase: string): string => {
  if (DIGITS_ONLY_RE.test(rawBase) || rawBase.includes(".")) {
    return spellDecimalString(rawBase);
  }
  return rawBase;
};

const decodeSuperscript = (sup: string): string => {
  let out = "";
  for (const ch of sup) {
    out += SUPERSCRIPT_CHAR_MAP[ch] ?? ch;
  }
  return out;
};

const decodeSubscript = (sub: string): string => {
  let out = "";
  for (const ch of sub) {
    out += SUBSCRIPT_CHAR_MAP[ch] ?? ch;
  }
  return out;
};

const applyRegexPass = (
  pieces: TextPiece[],
  pattern: RegExp,
  replacer: (match: RegExpExecArray) => {
    matchLength?: number;
    matchOffset?: number;
    text: string;
  } | null
): TextPiece[] => {
  const next: TextPiece[] = [];
  let { flags } = pattern;
  if (!flags.includes("g")) {
    flags += "g";
  }
  if (!flags.includes("u")) {
    flags += "u";
  }

  for (const piece of pieces) {
    if (piece.locked || piece.text.length === 0) {
      next.push(piece);
      continue;
    }

    const re = new RegExp(pattern.source, flags);
    let cursor = 0;

    for (
      let match = re.exec(piece.text);
      match !== null;
      match = re.exec(piece.text)
    ) {
      const replacement = replacer(match);
      if (replacement === null) {
        if (match[0].length === 0) {
          re.lastIndex += 1;
        }
        continue;
      }

      const startIdx = match.index + (replacement.matchOffset ?? 0);
      const length = replacement.matchLength ?? match[0].length;
      const endIdx = startIdx + length;

      if (startIdx > cursor) {
        next.push({
          cleanEnd: piece.cleanStart + startIdx,
          cleanStart: piece.cleanStart + cursor,
          locked: false,
          text: piece.text.slice(cursor, startIdx),
        });
      }

      next.push({
        cleanEnd: piece.cleanStart + endIdx,
        cleanStart: piece.cleanStart + startIdx,
        locked: true,
        text: replacement.text,
      });

      cursor = endIdx;
      if (match[0].length === 0) {
        re.lastIndex += 1;
      }
    }

    if (cursor < piece.text.length) {
      next.push({
        cleanEnd: piece.cleanEnd,
        cleanStart: piece.cleanStart + cursor,
        locked: false,
        text: piece.text.slice(cursor),
      });
    }
  }

  return next;
};

const applyDictionary = (
  pieces: TextPiece[],
  dictionary: PronunciationEntry[]
): TextPiece[] => {
  if (dictionary.length === 0) {
    return pieces;
  }

  const sorted = [...dictionary]
    .filter((entry) => entry.term.trim().length > 0)
    .toSorted((a, b) => b.term.length - a.term.length);

  let current = pieces;
  for (const entry of sorted) {
    const escaped = entry.term.replaceAll(ESCAPE_REGEX_RE, "\\$&");
    const startsWord = WORD_CHAR_RE.test(entry.term[0] ?? "");
    const endsWord = WORD_CHAR_RE.test(entry.term.at(-1) ?? "");
    const patternStr = `${startsWord ? "\\b" : ""}${escaped}${endsWord ? "\\b" : ""}`;
    const flags = entry.caseSensitive ? "gu" : "giu";
    const re = new RegExp(patternStr, flags);
    current = applyRegexPass(current, re, () => ({
      text: ` ${entry.replacement.trim()} `,
    }));
  }

  return current;
};

const expandUnit = (unit: string): string => {
  if (unit === "μs" || unit === "µs") {
    return "microseconds";
  }
  if (unit === "μm" || unit === "µm") {
    return "micrometers";
  }
  return UNIT_EXPANSIONS[unit.toLowerCase()] ?? unit;
};

const resolveOrigSpan = (
  cleanMap: CleanTextWithMap,
  cleanStart: number,
  cleanEnd: number,
  rawLength: number
): { sourceEnd: number; sourceStart: number } => {
  if (cleanMap.origStart.length === 0) {
    return { sourceEnd: rawLength, sourceStart: 0 };
  }
  const safeStart = Math.max(
    0,
    Math.min(cleanStart, cleanMap.origStart.length - 1)
  );
  const safeEndIdx = Math.max(
    safeStart,
    Math.min(cleanEnd - 1, cleanMap.origEnd.length - 1)
  );
  return {
    sourceEnd: cleanMap.origEnd[safeEndIdx] ?? rawLength,
    sourceStart: cleanMap.origStart[safeStart] ?? 0,
  };
};

const normalizeSpokenWordForCompare = (word: string): string =>
  word.toLowerCase().replaceAll(COMPARE_CLEAN_RE, "");

const PROSODIC_PUNCT_PRECEDENCE: Record<string, number> = {
  "!": 4,
  ",": 1,
  ".": 3,
  "...": 4,
  ":": 2,
  ";": 2,
  "?": 5,
  "?!": 6,
  "…": 4,
};

const normalizeProsodicPunctuation = (run: string): string => {
  if (run.includes("…") || run.includes("...")) {
    return "...";
  }
  if (run.includes("?") && run.includes("!")) {
    return "?!";
  }
  let best = "";
  let bestScore = 0;
  for (const ch of run) {
    const score = PROSODIC_PUNCT_PRECEDENCE[ch] ?? 0;
    if (score > bestScore) {
      best = ch;
      bestScore = score;
    }
  }
  return best;
};

const isWordInternalPunctuation = (
  pieceText: string,
  matchIndex: number,
  matchText: string
): boolean => {
  if (!DOT_OR_COLON_ONLY_RE.test(matchText)) {
    return false;
  }
  const nextChar = pieceText[matchIndex + matchText.length];
  return Boolean(nextChar && LETTER_OR_DIGIT_RE.test(nextChar));
};

type OutputToken =
  | {
      kind: "word";
      sourceEnd: number;
      sourceStart: number;
      word: string;
    }
  | {
      kind: "punct";
      value: string;
    };

const buildFinalOutput = (
  pieces: TextPiece[],
  cleanMap: CleanTextWithMap,
  rawText: string
): NormalizedTextResult => {
  const tokens: OutputToken[] = [];

  for (const piece of pieces) {
    const re = new RegExp(SPOKEN_TOKEN_RE.source, "gu");
    const lockedSpan = piece.locked
      ? resolveOrigSpan(
          cleanMap,
          piece.cleanStart,
          piece.cleanEnd,
          rawText.length
        )
      : null;

    for (
      let match = re.exec(piece.text);
      match !== null;
      match = re.exec(piece.text)
    ) {
      const [matched] = match;
      const isWord = LETTER_OR_DIGIT_RE.test(matched[0] ?? "");

      if (!isWord) {
        if (
          !piece.locked &&
          isWordInternalPunctuation(piece.text, match.index, matched)
        ) {
          continue;
        }
        const normalizedPunct = normalizeProsodicPunctuation(matched);
        if (normalizedPunct) {
          tokens.push({ kind: "punct", value: normalizedPunct });
        }
        continue;
      }

      if (lockedSpan) {
        tokens.push({
          kind: "word",
          sourceEnd: lockedSpan.sourceEnd,
          sourceStart: lockedSpan.sourceStart,
          word: matched,
        });
      } else {
        const span = resolveOrigSpan(
          cleanMap,
          piece.cleanStart + match.index,
          piece.cleanStart + match.index + matched.length,
          rawText.length
        );
        tokens.push({
          kind: "word",
          sourceEnd: span.sourceEnd,
          sourceStart: span.sourceStart,
          word: matched,
        });
      }
    }
  }

  let speakableText = "";
  const wordMap: SpokenWordMapping[] = [];
  let spokenIndex = 0;

  for (const token of tokens) {
    if (token.kind === "punct") {
      if (speakableText.length === 0) {
        continue;
      }
      const existingMatch = TRAILING_PROSODIC_PUNCT_RE.exec(speakableText);
      if (existingMatch) {
        const [prevPunct] = existingMatch;
        const prevScore = PROSODIC_PUNCT_PRECEDENCE[prevPunct] ?? 0;
        const nextScore = PROSODIC_PUNCT_PRECEDENCE[token.value] ?? 0;
        if (nextScore > prevScore) {
          speakableText = `${speakableText.slice(0, -prevPunct.length)}${token.value}`;
        }
      } else {
        speakableText += token.value;
      }
      continue;
    }

    if (speakableText.length > 0) {
      speakableText += " ";
    }
    const spokenStartChar = speakableText.length;
    speakableText += token.word;
    const spokenEndChar = speakableText.length;

    wordMap.push({
      sourceEndChar: token.sourceEnd,
      sourceStartChar: token.sourceStart,
      spokenEndChar,
      spokenIndex,
      spokenStartChar,
      spokenWord: token.word,
    });
    spokenIndex += 1;
  }

  return {
    rawText,
    speakableText,
    wordMap,
  };
};

const applyMathAndNotationPasses = (
  initialPieces: TextPiece[]
): TextPiece[] => {
  let pieces = initialPieces;

  pieces = applyRegexPass(pieces, SCI_E_RE, (match) => {
    const mantissa = match.groups?.mantissa ?? "1";
    const exponent = match.groups?.exp ?? "0";
    return {
      text: ` ${spellDecimalString(mantissa)} times ten to the ${spellExponent(exponent)} `,
    };
  });

  pieces = applyRegexPass(pieces, UNICODE_POWER_RE, (match) => {
    const base = spellBase(match.groups?.base ?? "");
    const decoded = decodeSuperscript(match.groups?.sup ?? "");
    return {
      text: ` ${base} to the ${spellExponent(decoded)} `,
    };
  });

  pieces = applyRegexPass(pieces, CARET_POWER_RE, (match) => {
    const base = spellBase(match.groups?.base ?? "");
    const exp = match.groups?.exp ?? "";
    return {
      text: ` ${base} to the ${spellExponent(exp)} `,
    };
  });

  pieces = applyRegexPass(pieces, UNDERSCORE_SUB_RE, (match) => {
    const base = match.groups?.base ?? "";
    const rawSub = match.groups?.sub ?? "";
    const spokenSub = DIGITS_ONLY_RE.test(rawSub)
      ? spellInteger(Math.trunc(Number(rawSub)))
      : rawSub;
    return {
      text: ` ${base} sub ${spokenSub} `,
    };
  });

  pieces = applyRegexPass(pieces, UNICODE_SUB_RE, (match) => {
    const base = match.groups?.base ?? "";
    const decoded = decodeSubscript(match.groups?.sub ?? "");
    const spokenSub = DIGITS_ONLY_RE.test(decoded)
      ? spellInteger(Math.trunc(Number(decoded)))
      : decoded;
    return {
      text: ` ${base} sub ${spokenSub} `,
    };
  });

  pieces = applyRegexPass(pieces, MATH_SLASH_RE, (match) => {
    const leftLen = (match.groups?.leftNum ?? match.groups?.leftExpr ?? "")
      .length;
    return {
      matchLength: 1,
      matchOffset: leftLen,
      text: " over ",
    };
  });

  return pieces;
};

const applyNumberAndUnitPasses = (initialPieces: TextPiece[]): TextPiece[] => {
  let pieces = initialPieces;

  pieces = applyRegexPass(pieces, TEMP_UNIT_RE, (match) => {
    const num = match.groups?.num ?? "0";
    const scale = match.groups?.scale === "F" ? "Fahrenheit" : "Celsius";
    return {
      text: ` ${spellDecimalString(num)} degrees ${scale} `,
    };
  });

  pieces = applyRegexPass(pieces, DEGREE_SYMBOL_RE, () => ({
    text: " degrees ",
  }));

  pieces = applyRegexPass(pieces, NUMBER_WITH_UNIT_RE, (match) => {
    const num = match.groups?.num ?? "0";
    const unit = match.groups?.unit ?? "";
    return {
      text: ` ${spellDecimalString(num)} ${expandUnit(unit)} `,
    };
  });

  pieces = applyRegexPass(pieces, STANDALONE_UNIT_RE, (match) => ({
    text: ` ${expandUnit(match.groups?.unit ?? "")} `,
  }));

  pieces = applyRegexPass(pieces, PERCENT_RE, (match) => ({
    text: ` ${spellDecimalString(match.groups?.num ?? "0")} percent `,
  }));

  pieces = applyRegexPass(pieces, ORDINAL_RE, (match) => ({
    text: ` ${spellOrdinal(match.groups?.num ?? "0")} `,
  }));

  pieces = applyRegexPass(pieces, YEAR_CONTEXT_RE, (match) => {
    const yearStr = match.groups?.year ?? "2000";
    const yearOffset = match[0].lastIndexOf(yearStr);
    return {
      matchLength: yearStr.length,
      matchOffset: yearOffset,
      text: ` ${spellYear(Math.trunc(Number(yearStr)))} `,
    };
  });

  pieces = applyRegexPass(pieces, PAREN_YEAR_RE, (match) => {
    const yearStr = match.groups?.year ?? "2000";
    return {
      matchLength: yearStr.length,
      matchOffset: 1,
      text: ` ${spellYear(Math.trunc(Number(yearStr)))} `,
    };
  });

  pieces = applyRegexPass(pieces, NUMERIC_RANGE_RE, (match) => {
    const first = Math.trunc(Number(match.groups?.first ?? "0"));
    const second = Math.trunc(Number(match.groups?.second ?? "0"));
    return {
      text: ` ${spellInteger(first)} to ${spellInteger(second)} `,
    };
  });

  pieces = applyRegexPass(pieces, NEGATIVE_NUM_RE, (match) => {
    const prefix = match.groups?.prefix ?? "";
    const numStr = match.groups?.num ?? "0";
    return {
      matchLength: match[0].length - prefix.length,
      matchOffset: prefix.length,
      text: ` minus ${spellDecimalString(numStr)} `,
    };
  });

  pieces = applyRegexPass(pieces, GENERAL_NUM_RE, (match) => ({
    text: ` ${spellDecimalString(match.groups?.num ?? "0")} `,
  }));

  pieces = applyRegexPass(pieces, SYMBOL_REGEX, (match) => {
    const spoken = SYMBOL_MAP[match[0]];
    if (!spoken) {
      return null;
    }
    return { text: ` ${spoken} ` };
  });

  pieces = applyRegexPass(pieces, SPACED_DASH_RE, () => ({
    text: ", ",
  }));

  return pieces;
};

/**
 * Normalize raw PDF sentence text into fully speakable text suitable for both
 * TTS synthesis and forced alignment (all numbers, units, math/Greek symbols,
 * and academic abbreviations spelled out), while maintaining a word-level map
 * back to original character offsets in `rawText`.
 */
export const normalizeForSpeech = (
  rawText: string,
  dictionary: PronunciationEntry[] = []
): NormalizedTextResult => {
  const cleanMap = normalizeLigaturesWithMap(rawText);
  let pieces: TextPiece[] = [
    {
      cleanEnd: cleanMap.text.length,
      cleanStart: 0,
      locked: false,
      text: cleanMap.text,
    },
  ];

  pieces = applyDictionary(pieces, dictionary);

  for (const abbrev of ACADEMIC_ABBREVIATIONS) {
    pieces = applyRegexPass(pieces, abbrev.pattern, () => ({
      text: ` ${abbrev.replacement} `,
    }));
  }

  pieces = applyMathAndNotationPasses(pieces);
  pieces = applyNumberAndUnitPasses(pieces);

  return buildFinalOutput(pieces, cleanMap, rawText);
};

/**
 * Maps forced-alignment word timings (against `speakableText`) back to exact
 * `[startChar, endChar]` spans in the original PDF sentence `rawText`.
 * Consecutive spoken words originating from the same source token (e.g.,
 * "three", "point", "five" -> "3.5") are merged into a single continuous span.
 */
export const mapAlignedTimingsToSource = (
  alignedWords: { endMs: number; startMs: number; word: string }[],
  wordMap: SpokenWordMapping[]
): WordTiming[] => {
  if (alignedWords.length === 0 || wordMap.length === 0) {
    return [];
  }

  const mapped: WordTiming[] = [];
  let mapCursor = 0;

  for (const aligned of alignedWords) {
    const target = normalizeSpokenWordForCompare(aligned.word);
    if (target.length === 0) {
      continue;
    }

    let matchedIdx = -1;
    const searchLimit = Math.min(wordMap.length, mapCursor + 5);

    for (let idx = mapCursor; idx < searchLimit; idx += 1) {
      const candidate = wordMap[idx];
      if (
        candidate &&
        normalizeSpokenWordForCompare(candidate.spokenWord) === target
      ) {
        matchedIdx = idx;
        break;
      }
    }

    if (matchedIdx === -1 && mapCursor < wordMap.length) {
      matchedIdx = mapCursor;
    }

    const mapping = matchedIdx === -1 ? undefined : wordMap[matchedIdx];
    if (!mapping) {
      continue;
    }

    mapCursor = matchedIdx + 1;

    const prev = mapped.at(-1);
    if (
      prev &&
      prev.startChar === mapping.sourceStartChar &&
      prev.endChar === mapping.sourceEndChar
    ) {
      prev.word = `${prev.word} ${aligned.word}`;
      prev.endMs = Math.max(prev.endMs, aligned.endMs);
    } else {
      mapped.push({
        endChar: mapping.sourceEndChar,
        endMs: aligned.endMs,
        startChar: mapping.sourceStartChar,
        startMs: aligned.startMs,
        word: aligned.word,
      });
    }
  }

  return mapped;
};

/**
 * Re-runs speech normalization over cached `SentenceSpan[]` (for example when
 * upgrading previously ingested documents to preserve prosodic punctuation)
 * while preserving `sourceWordIndex` bindings to each sentence's `words`.
 */
export const renormalizeSentencesForSpeech = (
  sentences: readonly SentenceSpan[],
  dictionary: PronunciationEntry[] = []
): SentenceSpan[] =>
  sentences.map((sentence) => {
    const normalized = normalizeForSpeech(sentence.rawText, dictionary);
    const words = sentence.words ?? [];
    if (words.length > 0) {
      for (const mapping of normalized.wordMap) {
        const idx = words.findIndex(
          (w) =>
            w.endChar > mapping.sourceStartChar &&
            w.startChar < mapping.sourceEndChar
        );
        if (idx !== -1) {
          mapping.sourceWordIndex = idx;
        }
      }
    }
    return {
      ...sentence,
      speakableText: normalized.speakableText,
      wordMap: normalized.wordMap,
    };
  });
