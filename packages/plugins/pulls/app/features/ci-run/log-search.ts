/** SEARCH IN A JOB'S LOG, the pure half: which lines hold the words, bounded, so a word on every line of a long log costs little. */
import type { CiLogStep } from '../../../contract/job-log.ts';

export interface LogMatch {
  /** The step's place in the list that was searched. */
  readonly step: number;
  /** The line's place in the step, from 0. */
  readonly line: number;
}
export interface LogMatches {
  readonly found: readonly LogMatch[];
  /** There are more than were counted. */
  readonly more: boolean;
}

/** The most lines one search finds. */
export const MAX_MATCHES = 2_000;
export const NO_MATCHES: LogMatches = { found: [], more: false };

/** Every line that holds `words` (small and big letters alike), step by step in the order given. */
export function searchLog(steps: readonly CiLogStep[], words: string, most = MAX_MATCHES): LogMatches {
  const needle = words.trim().toLowerCase();
  if (needle === '') return NO_MATCHES;
  const found: LogMatch[] = [];
  for (const [step, { text }] of steps.entries()) {
    const hay = text.toLowerCase();
    let line = 0;
    let counted = 0;
    let at = hay.indexOf(needle);
    while (at !== -1) {
      if (found.length === most) return { found, more: true };
      for (let next = hay.indexOf('\n', counted); next !== -1 && next < at; next = hay.indexOf('\n', counted)) {
        line += 1;
        counted = next + 1;
      }
      found.push({ step, line });
      const end = hay.indexOf('\n', at);
      at = end === -1 ? -1 : hay.indexOf(needle, end);
    }
  }
  return { found, more: false };
}

/** A line cut at every place that holds the words: every second part is one of them. */
export function cutAt(line: string, words: string): readonly string[] {
  const needle = words.trim().toLowerCase();
  if (needle === '') return [line];
  const low = line.toLowerCase();
  // A letter whose small form has another length would move every place after it: such a line is shown unmarked.
  if (low.length !== line.length) return [line];
  const parts: string[] = [];
  let from = 0;
  for (let at = low.indexOf(needle); at !== -1; at = low.indexOf(needle, from)) {
    parts.push(line.slice(from, at), line.slice(at, at + needle.length));
    from = at + needle.length;
  }
  return [...parts, line.slice(from)];
}
