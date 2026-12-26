/**
 * WHAT ONE INSTALL ROW SAYS (pure: no React, no clock, no IO). Shared by every setup page that waits for programs: the installing page of
 * the coding agents and the Add page.
 *
 * One row per program that is being installed: its LABEL (never its key), then ONE word - Waiting, Installing, Checking, Ready. While
 * the download is running and BOTH numbers are known the row also says "84 of 169 MB" and draws a thin bar; a number that is not known
 * is never made up (no percentage, no time). A failed row says ONE short sentence; the daemon's whole sentence is kept for "Why".
 */

export type InstallStage = 'waiting' | 'installing' | 'checking' | 'done' | 'failed';

/** What one row is told: the daemon's step for one program, its reason when it failed, and the bytes when the daemon counted them. */
export interface InstallRow {
  readonly key: string;
  readonly label: string;
  readonly stage: InstallStage;
  /** Why it failed (the daemon's own sentence). */
  readonly sentence?: string | undefined;
  readonly bytes?: { readonly received: number; readonly total: number } | undefined;
}

const WORDS: Readonly<Record<InstallStage, string>> = {
  waiting: 'Waiting',
  installing: 'Installing',
  checking: 'Checking',
  done: 'Ready',
  failed: 'Did not install',
};
/** The one word of a row. */
export const wordOf = (stage: InstallStage): string => WORDS[stage];

/** A megabyte is 1,000,000 bytes, as in every other size on the page ("What runs" counts the same download so), never 1,048,576. */
const MB = 1_000_000;

/**
 * "84 of 169 MB", only when both numbers are known and the row is downloading; otherwise undefined (the row then shows its word and the
 * small spinner). Nothing is rounded into a claim: received never reads above the total.
 */
export function bytesLine(row: Pick<InstallRow, 'stage' | 'bytes'>): string | undefined {
  const bytes = row.stage === 'installing' ? row.bytes : undefined;
  if (bytes === undefined) return undefined;
  const { received, total } = bytes;
  if (!Number.isFinite(received) || !Number.isFinite(total) || total <= 0 || received < 0) return undefined;
  const seen = Math.min(received, total);
  if (total < MB) {
    const kb = (value: number): number => Math.max(0, Math.round(value / 1000));
    return `${kb(seen)} of ${Math.max(1, kb(total))} KB`;
  }
  const digits = total < 10 * MB ? 1 : 0;
  const mb = (value: number): string => (value / MB).toFixed(digits).replace(/\.0$/, '');
  return `${mb(seen)} of ${mb(total)} MB`;
}

/** The thin bar's fill, 0..1, under the same rule as {@link bytesLine}: undefined when it would be a guess. */
export function barOf(row: Pick<InstallRow, 'stage' | 'bytes'>): number | undefined {
  return bytesLine(row) === undefined || row.bytes === undefined
    ? undefined
    : Math.min(1, row.bytes.received / row.bytes.total);
}

/** The most letters a first sentence may have to stand alone as the reason of a failed row. */
export const SHORT_REASON_LETTERS = 90;
/** What a row says when the daemon's first sentence is too long to stand alone (the whole sentence is behind "Why"). */
export const NO_SHORT_REASON = 'It could not be installed.';

/**
 * The reason of a failed row is ONE short sentence: the daemon's FIRST sentence when it has at most {@link SHORT_REASON_LETTERS} letters,
 * else {@link NO_SHORT_REASON}. The daemon's whole sentence is kept behind "Why" (see {@link wholeReason}), nothing is lost.
 */
export function shortReason(sentence: string | undefined, label: string): string {
  const whole = wholeReason(sentence, label);
  const first = /^.*?[.!?](?=\s|$)/su.exec(whole)?.[0] ?? whole;
  return first.length <= SHORT_REASON_LETTERS ? first : NO_SHORT_REASON;
}

/** The daemon's whole sentence (or the plain one when it said none). */
export const wholeReason = (sentence: string | undefined, label: string): string =>
  sentence === undefined || sentence.trim() === '' ? `${label} could not be installed.` : sentence.trim();

