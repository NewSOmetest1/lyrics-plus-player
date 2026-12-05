import type { LyricLine } from "@/types";

type Romanizer = (text: string) => string;
type Script = "han" | "kana" | "hangul";

const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const KANA = /[\u3040-\u30ff\u31f0-\u31ff]/;
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/**
 * Kana wins over Han: Japanese lines almost always contain both, and the
 * Chinese readings of their kanji would be wrong.
 */
export function detectScript(text: string): Script | null {
  if (HANGUL.test(text)) return "hangul";
  if (KANA.test(text)) return "kana";
  if (HAN.test(text)) return "han";
  return null;
}

function hasScript(text: string, script: Script): boolean {
  if (script === "hangul") return HANGUL.test(text);
  if (script === "kana") return KANA.test(text);
  return HAN.test(text);
}

/** True when at least one line contains CJK text worth romanizing. */
export function hasRomanizableText(lines: LyricLine[]): boolean {
  return lines.some((line) => detectScript(line.text) !== null);
}

/**
 * Keep the whitespace at the edges of a token: the karaoke renderer trims it
 * into the gaps between word boxes, and losing it would merge words.
 */
function transformWord(text: string, transform: Romanizer): string {
  const leading = /^\s*/.exec(text)?.[0] ?? "";
  const trailing = /\s*$/.exec(text)?.[0] ?? "";
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  const converted = transform(core).trim();
  return converted ? `${leading}${converted}${trailing}` : text;
}

/**
 * pinyin-pro returns one token per Han character and keeps punctuation in
 * its own token. Join syllables with spaces but attach punctuation directly.
 */
function joinPinyinTokens(tokens: string[]): string {
  let output = "";
  for (const token of tokens) {
    if (!token) continue;
    if (/^\s+$/.test(token)) {
      output += token;
      continue;
    }
    // Any punctuation, ASCII or CJK, hugs the syllable before it.
    if (/^\p{P}+$/u.test(token.trim())) {
      output += token;
      continue;
    }
    if (output && !/\s$/.test(output) && !/\p{Ps}$/u.test(output)) {
      output += " ";
    }
    output += token;
  }
  return output.replace(/\s+/g, " ").trim();
}

let chineseRomanizer: Promise<Romanizer> | null = null;
function getChineseRomanizer(): Promise<Romanizer> {
  chineseRomanizer ??= import("pinyin-pro").then(({ pinyin }) => {
    return (text) =>
      joinPinyinTokens(
        pinyin(text, {
          toneType: "none",
          type: "array",
          nonZh: "consecutive",
        }),
      );
  });
  return chineseRomanizer;
}

let koreanRomanizer: Promise<Romanizer> | null = null;
function getKoreanRomanizer(): Promise<Romanizer> {
  koreanRomanizer ??= import("@romanize/korean").then((module) => {
    // The package is CommonJS; Vite's interop exposes the function either as
    // a named export or under default depending on the bundle.
    const source = module as unknown as {
      romanize?: Romanizer;
      default?: { romanize?: Romanizer };
    };
    const romanize = source.romanize ?? source.default?.romanize;
    if (!romanize) throw new Error("Korean romanizer unavailable");
    return romanize;
  });
  return koreanRomanizer;
}

let japaneseRomanizer: Promise<Romanizer> | null = null;
function getJapaneseRomanizer(): Promise<Romanizer> {
  japaneseRomanizer ??= import("wanakana").then(({ toRomaji }) => toRomaji);
  return japaneseRomanizer;
}

function romanizerFor(
  script: Script,
  romanizers: Record<Script, Romanizer | null>,
): Romanizer | null {
  return romanizers[script];
}

/**
 * Romanize CJK lyrics without touching the original text. The libraries are
 * imported lazily so Latin-only libraries never pay the bundle cost.
 */
export async function romanizeLines(lines: LyricLine[]): Promise<LyricLine[]> {
  const scripts = new Set<Script>();
  for (const line of lines) {
    const script = detectScript(line.text);
    if (script) scripts.add(script);
  }
  if (scripts.size === 0) return lines;

  const [chinese, korean, japanese] = await Promise.all([
    scripts.has("han") ? getChineseRomanizer() : null,
    scripts.has("hangul") ? getKoreanRomanizer() : null,
    scripts.has("kana") ? getJapaneseRomanizer() : null,
  ]);
  const romanizers: Record<Script, Romanizer | null> = {
    han: chinese,
    hangul: korean,
    kana: japanese,
  };

  return lines.map((line) => {
    const script = detectScript(line.text);
    if (!script) return line;
    const transform = romanizerFor(script, romanizers);
    if (!transform) return line;

    const words = line.words.map((word) =>
      hasScript(word.text, script)
        ? { ...word, romanized: transformWord(word.text, transform) }
        : word,
    );

    return {
      ...line,
      words,
      romanizedText: transform(line.text),
    };
  });
}
