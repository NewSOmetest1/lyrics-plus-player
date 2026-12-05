import type { LyricLine, LyricWord } from "@/types";

/** An intro longer than this before the first line gets a lead-in marker. */
export const INTERMISSION_INTRO_MS = 4_000;
/** A line-level gap needs at least this much clean silence for dots. */
export const INTERMISSION_SILENCE_MS = 3_500;
/**
 * Short gaps are just breathing room between phrases. Dots there would fight
 * the tail of the current vocal, so only long gaps may contain an intermission.
 */
export const INTERMISSION_GAP_MS = 8_000;
/** Dots keep a safety margin after the last real word ends. */
export const WORD_VOCAL_PADDING_MS = 400;
/** Pseudo words must finish before the line drops into an intermission. */
export const PSEUDO_WORD_TAIL_MS = 200;

/**
 * Vocal length fallback for a line with line-level timings only. Singing is
 * never faster than this; the extra tail covers the last word and breath.
 */
const MIN_VOCAL_MS = 3_500;
const VOCAL_MS_PER_CHAR = 145;
const VOCAL_BASE_MS = 1_200;
/** Leave room for the next line's lead-in before allowing dots to end. */
const LINE_END_RESERVE_MS = 4_000;
/** Last-resort length of a real word when the source has no duration. */
const DEFAULT_WORD_MS = 600;

export interface LyricLineRow {
  kind: "line";
  key: string;
  line: LyricLine;
  lineIndex: number;
  /** Moment when this line finishes and a pause may become active. */
  lineEndMs: number;
}

export interface LyricIntermissionRow {
  kind: "intermission";
  key: string;
  id: string;
  intro: boolean;
  prevLineIndex: number;
  nextLineIndex: number;
  /** First moment the lyrics go quiet and the dots should appear. */
  startMs: number;
  /** Timestamp of the next sung line; the dots collapse here. */
  endMs: number;
}

export type LyricRow = LyricLineRow | LyricIntermissionRow;

/** True when a word carries real timings rather than an even spread. */
export function isTimedWord(word: LyricWord): boolean {
  return !word.estimated;
}

function wordEndMs(word: LyricWord): number {
  const duration =
    word.duration && word.duration > 0 ? word.duration : DEFAULT_WORD_MS;
  return word.time + duration;
}

/** True when the line has at least one provider-supplied word timestamp. */
export function hasRealWordTimings(line: LyricLine): boolean {
  return line.words.some(isTimedWord);
}

/**
 * Explicit instrumental markers survive parsing as timed lines with no
 * vocals. Their whole interval belongs to the dots.
 */
export function isExplicitInstrumentalLine(
  line: Pick<LyricLine, "text">,
): boolean {
  const text = line.text.trim();
  return text.length === 0 || /^(?:♪+|\.{3,}|…+)$/u.test(text);
}

/**
 * Generous vocal estimate for a line that only has a line timestamp. The
 * previous word-count estimate was too short for sustained phrases, so the
 * dots could start while the singer was still holding the last word.
 */
export function estimatedVocalMs(text: string): number {
  return Math.max(MIN_VOCAL_MS, text.length * VOCAL_MS_PER_CHAR + VOCAL_BASE_MS);
}

function nextTimestamp(
  next?: Pick<LyricLine, "time"> | number | null,
): number | null {
  if (typeof next === "number") return Number.isFinite(next) ? next : null;
  if (next) return next.time;
  return null;
}

/**
 * Canonical end of the sung line. Karaoke word motion and pause rows both read
 * this value, so dots can never start before the line is actually finished.
 *
 * - Real word timings: the last word's end, with a 600 ms fallback.
 * - Line-level timings over a long gap: a character-weighted vocal estimate,
 *   capped so the next line still gets its own 4 s lead-in.
 * - Line-level timings over a short gap: the line runs intact to the next
 *   timestamp. There is no pause there, so karaoke must not be cut early.
 */
export function lineEndTime(
  line: LyricLine,
  next?: Pick<LyricLine, "time"> | number | null,
): number {
  if (isExplicitInstrumentalLine(line)) {
    const markerEnd = nextTimestamp(next);
    if (markerEnd !== null) return Math.max(line.time, markerEnd);
    return Math.max(line.endTime, line.time + 1_000);
  }

  const timedWords = line.words.filter(isTimedWord);
  if (timedWords.length > 0) {
    return wordEndMs(timedWords[timedWords.length - 1]);
  }

  const estimatedEnd = line.time + estimatedVocalMs(line.text);
  const nextTime = nextTimestamp(next);
  if (nextTime === null) {
    return line.endTime > line.time ? line.endTime : estimatedEnd;
  }
  if (nextTime - line.time < INTERMISSION_GAP_MS) return nextTime;

  return Math.max(
    line.time + 500,
    Math.min(nextTime - LINE_END_RESERVE_MS, estimatedEnd),
  );
}

/**
 * Build the lyric timeline with intermission rows inside genuinely
 * instrumental gaps and before a slow intro. Explicit empty / ♪ / ... lines
 * always become a pause over their exact interval. Real-word lines start dots
 * only after the last word plus 400 ms; line-level lines need an 8 s gap and
 * at least 3.5 s of clean silence. Rows carry line indices so compact mode and
 * scroll centring can keep using the same line coordinates as the player
 * store.
 */
export function buildLyricRows(
  lines: LyricLine[],
  options: { introMs?: number } = {},
): LyricRow[] {
  const introMs = options.introMs ?? INTERMISSION_INTRO_MS;
  const rows: LyricRow[] = [];
  const first = lines[0];

  if (first && first.time > introMs) {
    rows.push({
      kind: "intermission",
      key: "intermission-intro",
      id: "intro",
      intro: true,
      prevLineIndex: -1,
      nextLineIndex: 0,
      startMs: 0,
      endMs: first.time,
    });
  }

  lines.forEach((line, lineIndex) => {
    const next = lines[lineIndex + 1];

    // An explicit marker has no words of its own; its entire timestamp range
    // is the pause. Do not render an empty lyric row under the dots.
    if (isExplicitInstrumentalLine(line)) {
      const endMs = next
        ? next.time
        : Math.max(line.endTime, line.time + 1_000);
      if (endMs > line.time) {
        rows.push({
          kind: "intermission",
          key: `intermission-marker-${lineIndex}`,
          id: `marker-${lineIndex}`,
          intro: false,
          prevLineIndex: lineIndex - 1,
          nextLineIndex: lineIndex + 1,
          startMs: line.time,
          endMs,
        });
      }
      return;
    }

    const lineEndMs = lineEndTime(line, next);
    rows.push({
      kind: "line",
      key: `line-${lineIndex}-${line.time}`,
      line,
      lineIndex,
      lineEndMs,
    });

    if (!next || isExplicitInstrumentalLine(next)) return;

    if (hasRealWordTimings(line)) {
      const startMs = lineEndMs + WORD_VOCAL_PADDING_MS;
      if (startMs >= next.time) return;
      // Word timings alone do not mean the singer stopped. Apple and Spotify
      // put a timestamp on every line, so treating every small gap as a break
      // inserts a spacer row between each pair of lines. Require the same
      // clean silence as the line-level branch below.
      if (next.time - line.time < INTERMISSION_GAP_MS) return;
      if (next.time - startMs < INTERMISSION_SILENCE_MS) return;
      rows.push({
        kind: "intermission",
        key: `intermission-${lineIndex}`,
        id: `${lineIndex}-${lineIndex + 1}`,
        intro: false,
        prevLineIndex: lineIndex,
        nextLineIndex: lineIndex + 1,
        startMs,
        endMs: next.time,
      });
      return;
    }

    if (next.time - line.time < INTERMISSION_GAP_MS) return;
    if (next.time - lineEndMs < INTERMISSION_SILENCE_MS) return;

    rows.push({
      kind: "intermission",
      key: `intermission-${lineIndex}`,
      id: `${lineIndex}-${lineIndex + 1}`,
      intro: false,
      prevLineIndex: lineIndex,
      nextLineIndex: lineIndex + 1,
      startMs: lineEndMs,
      endMs: next.time,
    });
  });

  return rows;
}
