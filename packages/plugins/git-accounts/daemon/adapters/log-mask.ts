/**
 * A job log with the bearer taken out. The Vault check (`maskText`) answers for ONE string: it decodes and compares with
 * whitespace removed, so a credential folded across a line break is whole to it, and it has a work budget per string, so
 * one string for a whole log would blank an ordinary long log. This sits between the two:
 *
 *   - the log is read as ONE stream with every run of whitespace (a line break included) collapsed to one space, which
 *     the check ignores anyway, so no amount of folding can push a credential out of reach of the overlap below;
 *   - that stream is checked in WINDOWS that overlap by many times the longest credential, so a credential on a window
 *     edge is whole in the next window;
 *   - a window the check reports on is checked again in two overlapping halves, down to a small stretch (a check that gave
 *     up on a big stretch is not a finding), and a small stretch is narrowed to the smallest one that holds it,
 *     and exactly the lines that stretch touches are replaced, which lets the window be checked again for a second one;
 *   - a check that runs out of budget (checks, or time) REPLACES the rest of the log: it never lets text through unchecked.
 *
 * Every other line stays as it was.
 */
import { type EchoMask, maskText } from '@ferretry/core-vault/contract';

export interface MaskLimits {
  /** How much of the collapsed stream one check reads. */
  readonly window: number;
  /** The most Vault checks one log may use. */
  readonly checks: number;
  /** The most time one log may take, in milliseconds. */
  readonly budgetMs: number;
  /** The clock, in milliseconds. */
  readonly now: () => number;
}

export const MASK_LIMITS: MaskLimits = {
  window: 64 * 1024,
  checks: 1500,
  budgetMs: 15_000,
  now: () => performance.now(),
};

/**
 * The overlap: at least this much, and this many times the longest credential. KNOWN LIMIT: a form can be longer than that
 * (a numeric entity or \u{...} escape takes any number of leading zeros), so a deliberately inflated encoding of the
 * user's own token, longer than the overlap and straddling a window edge (about 8 KB of such padding), is not found.
 */
const MIN_OVERLAP = 4096;
const OVERLAP_PER_CHAR = 16;

/** The collapsed stream, where each line's text sits in it, and which line every character belongs to. */
interface Stream {
  readonly scan: string;
  readonly lineAt: Uint32Array;
  readonly starts: Int32Array;
  readonly ends: Int32Array;
}

function streamOf(lines: readonly string[]): Stream {
  const segments = lines.map(line => line.replaceAll(/\s+/gu, ' ').trim());
  const starts = new Int32Array(lines.length).fill(-1);
  const ends = new Int32Array(lines.length).fill(-1);
  let length = 0;
  segments.forEach((segment, index) => {
    if (segment === '') return;
    if (length > 0) length += 1;
    starts[index] = length;
    length += segment.length;
    ends[index] = length;
  });
  const lineAt = new Uint32Array(length);
  let previous = 0;
  segments.forEach((segment, index) => {
    if (segment === '') return;
    // The separator before a segment belongs to it.
    lineAt.fill(index, previous, ends[index] as number);
    previous = ends[index] as number;
  });
  return { scan: segments.filter(segment => segment !== '').join(' '), lineAt, starts, ends };
}

/** The log, with every line the credential touches (in any form the Vault reads) replaced by the mask. */
export function maskLog(text: string, around: EchoMask, limits: MaskLimits = MASK_LIMITS): string {
  const lines = text.split('\n');
  const stream = streamOf(lines);
  const length = stream.scan.length;
  if (length === 0 || around.sent.length === 0) return text;
  const longest = Math.max(...around.sent.map(sent => sent.literal.length));
  const overlap = Math.max(MIN_OVERLAP, OVERLAP_PER_CHAR * longest);
  const replaced = new Uint8Array(lines.length);
  /** Every line a stretch of the stream touches. */
  const replaceSpan = (from: number, to: number): void => {
    for (let index = stream.lineAt[from] as number; index <= (stream.lineAt[to - 1] as number); index += 1)
      replaced[index] = 1;
  };
  // A credential too long for the overlap to cover cannot be searched for: nothing is let through.
  if (overlap * 4 > limits.window) {
    replaceSpan(0, length);
  } else {
    let scan = stream.scan;
    const started = limits.now();
    let checks = 0;
    const spent = (): boolean => checks >= limits.checks || limits.now() - started > limits.budgetMs;
    const leaks = (from: number, to: number): boolean => {
      checks += 1;
      const part = scan.slice(from, to);
      return maskText(part, around) !== part;
    };
    /**
     * Replaces the lines of one stretch. While checks remain it also blanks the stretch's whole range in the stream with ONE
     * slice (so a second credential nearby can be found); once the budget is spent nothing reads the stream again, so it
     * only marks lines, and the whole fail-closed path stays linear in the log.
     */
    const take = (from: number, to: number): void => {
      const first = stream.lineAt[from] as number;
      const last = stream.lineAt[to - 1] as number;
      replaceSpan(from, to);
      if (spent()) return;
      const start = stream.starts[first] as number;
      const end = stream.ends[last] as number;
      if (end > start) scan = scan.slice(0, start) + ' '.repeat(end - start) + scan.slice(end);
    };
    /** The smallest stretch of `[from, to)` that holds a credential: the earliest end, then the latest start. */
    const narrow = (from: number, to: number): void => {
      let lastEnd = to;
      for (let low = from + 1; low < lastEnd && !spent(); ) {
        const middle = (low + lastEnd) >> 1;
        if (leaks(from, middle)) lastEnd = middle;
        else low = middle + 1;
      }
      let firstStart = from;
      for (let high = lastEnd - 1; firstStart < high && !spent(); ) {
        const middle = (firstStart + high + 1) >> 1;
        if (leaks(middle, lastEnd)) firstStart = middle;
        else high = middle - 1;
      }
      // Out of budget in the middle of narrowing: the stretch is only known to lie in `[from, to)`, so take all of it.
      if (spent()) take(from, to);
      else take(firstStart, lastEnd);
    };
    /**
     * `[from, to)` checked. A stretch the Vault check reports on is checked again in two halves that overlap by the
     * overlap: a credential no longer than that lies whole in one of them, so halves that are both clean clear the
     * stretch (a check that gave up on a big stretch is not a finding), and a stretch small enough is narrowed down.
     */
    const inspect = (from: number, to: number): void => {
      if (spent()) {
        take(from, to);
        return;
      }
      if (!leaks(from, to)) return;
      if (to - from > 3 * overlap) {
        const middle = (from + to) >> 1;
        inspect(from, Math.min(to, middle + overlap));
        inspect(Math.max(from, middle - overlap), to);
        return;
      }
      // Small enough to trust: narrow, take, and look again for another in what is left.
      while (!spent() && leaks(from, to)) narrow(from, to);
      if (spent()) take(from, to);
    };
    const step = limits.window - overlap;
    for (let at = 0; at < length; at += step) {
      inspect(at, Math.min(length, at + limits.window));
      if (at + limits.window >= length) break;
    }
  }
  return lines.map((line, index) => (replaced[index] === 1 && line.trim() !== '' ? around.mask : line)).join('\n');
}
