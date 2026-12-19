/** The rig's small pure arithmetic: percentiles, rates and the 200-send ledger. Unit-tested in `tests/unit/bad-network/ferret-tail`. */

/** The `p`-th percentile (0–100) by nearest rank; NaN for no samples. */
export const percentile = (samples: readonly number[], p: number): number => {
  if (samples.length === 0) return Number.NaN;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] as number;
};

/** CPU milliseconds per second of wall time over a window, with an idle baseline (also ms/s) taken off, never below 0. */
export const cpuRate = (busyMs: number, windowMs: number, idleRate = 0): number =>
  Math.max(0, busyMs / (windowMs / 1000) - idleRate);

/** How a Send ended as the client saw it: the daemon said yes, said no, or never answered (a retry budget spent in doubt). */
export type Outcome = 'accepted' | 'refused' | 'unconfirmed';

export interface SendAccount {
  readonly sent: number;
  /** Tokens the harness's transcript holds more than once. */
  readonly duplicates: number;
  /** Accepted by the daemon yet absent from the transcript at the end. */
  readonly lost: number;
  /** Never confirmed to the client: whether it landed is not a loss (doubt is unconfirmed). */
  readonly unconfirmed: number;
  readonly refused: number;
}

/** How many times `token` stands in `text` as a whole word (`T1` is not found inside `T10`). */
const occurrences = (text: string, token: string): number =>
  text.match(new RegExp(`${token.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9A-Za-z])`, 'g'))?.length ?? 0;

/** Judges every Send against what the harness actually received. */
export const accountSends = (outcomes: ReadonlyMap<string, Outcome>, transcript: string): SendAccount => {
  let duplicates = 0;
  let lost = 0;
  let unconfirmed = 0;
  let refused = 0;
  for (const [token, outcome] of outcomes) {
    const seen = occurrences(transcript, token);
    if (seen > 1) duplicates += 1;
    if (outcome === 'unconfirmed') unconfirmed += 1;
    else if (outcome === 'refused') refused += 1;
    else if (seen === 0) lost += 1;
  }
  return { sent: outcomes.size, duplicates, lost, unconfirmed, refused };
};

export const describeAccount = (account: SendAccount): string =>
  `${account.sent} sent: ${account.duplicates} duplicates, ${account.lost} lost, ${account.unconfirmed} unconfirmed, ${account.refused} refused`;
