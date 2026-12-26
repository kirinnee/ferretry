/**
 * Which sign-in a status-line number of a login kept in the terminal (`store: host`) was taken under: the rule, pure.
 *
 * Why it is needed: a number is written by a ferret's status line into `usage.json`, and the terminal may be signed in to another account
 * by the time anybody reads it. Removing the old file is not enough: an idle ferret of the OLD account redraws its status line and
 * hands over its last answer again with a NEW time, now under the new sign-in, and `fy statusline` then drops every number of the new
 * account that ends earlier. So what was counted is remembered (`seen-sign-in.json`), and after the sign-in changed a record that carries
 * a window already counted for the old one is in doubt and does not count.
 *
 * Only a short digest of the sign-in (made by the adapter that read its file) and windows (when they reset, how far they were) are
 * kept: no token, no address, no name.
 */
import { z } from 'zod';
import type { PassiveUsageRecord } from './usage.ts';

/** Two resets within this are the same window (the status line rounds them; the same limit as `growingPassiveUsage`). */
const SAME_HOST_WINDOW_MS = 60_000;

/** The most windows kept as "before" (the windows of earlier sign-ins that have not ended). */
export const HOST_BEFORE_MAX = 4;

const SeenWindowSchema = z.strictObject({
  resetAt: z.number().int().positive(),
  usedPercent: z.number().min(0).max(100).optional(),
});
export type SeenWindow = z.infer<typeof SeenWindowSchema>;

/** The one file of this rule, `<login folder>/seen-sign-in.json`. */
export const SeenSignInSchema = z.strictObject({
  format: z.literal(1),
  /** The digest of the sign-in the terminal held at the last look. */
  signIn: z.string().min(1).max(64),
  /** The windows last COUNTED under that sign-in. */
  counted: z.array(SeenWindowSchema).max(2),
  /** The windows of earlier sign-ins that have not ended: a record that carries one of them is in doubt. */
  before: z.array(SeenWindowSchema).max(HOST_BEFORE_MAX),
  /** A record that matched nothing of "before" counted: from then on a record that matches it is refused also when it is higher. */
  settled: z.boolean(),
});
export type SeenSignIn = z.infer<typeof SeenSignInSchema>;

type Windows = Pick<PassiveUsageRecord, 'fiveHour' | 'weekly'>;

/** The windows of a reading that have a reset, and have not ended at `now`. */
export function seenWindowsOf(reading: Windows, now: number): readonly SeenWindow[] {
  return [reading.fiveHour, reading.weekly].flatMap(window =>
    window?.resetAt === undefined || window.resetAt <= now
      ? []
      : [{ resetAt: window.resetAt, ...(window.usedPercent === undefined ? {} : { usedPercent: window.usedPercent }) }],
  );
}

const alive = (windows: readonly SeenWindow[], now: number): SeenWindow[] =>
  windows.filter(window => window.resetAt > now);

const newest = (windows: readonly SeenWindow[]): SeenWindow[] =>
  windows.toSorted((left, right) => right.resetAt - left.resetAt).slice(0, HOST_BEFORE_MAX);

const matching = (before: readonly SeenWindow[], window: SeenWindow): SeenWindow | undefined =>
  before.find(each => Math.abs(each.resetAt - window.resetAt) <= SAME_HOST_WINDOW_MS);

export interface HostLookInput {
  /** What `seen-sign-in.json` said; `undefined` when there is none or it could not be read. */
  readonly kept: SeenSignIn | undefined;
  /** The digest of the sign-in the terminal holds NOW. */
  readonly signIn: string;
  /** What `usage.json` says; `undefined` when there is none. */
  readonly record: PassiveUsageRecord | undefined;
  /** A real read (Check now) of the account the terminal holds now: its windows are the account's own. */
  readonly proof?: readonly SeenWindow[] | undefined;
  readonly now: number;
}

export interface HostLook {
  /** What `seen-sign-in.json` must say now. */
  readonly seen: SeenSignIn;
  /** Whether it differs from what was kept: write it. */
  readonly write: boolean;
  /** The record that counts, or nothing. */
  readonly record: PassiveUsageRecord | undefined;
  /** The record is in doubt: remove `usage.json` whole at this look. */
  readonly refuse: boolean;
}

/** One look at a login kept in the terminal: decide what counts, what is refused, and what is remembered. */
export function lookAtHostPassive(input: HostLookInput): HostLook {
  const { kept, signIn, record, now } = input;
  let counted: SeenWindow[];
  let before: SeenWindow[];
  let settled: boolean;
  if (kept === undefined) {
    // No file yet (or a broken one): what stands in `usage.json` was taken under a sign-in nobody can name.
    counted = [];
    before = record === undefined ? [] : [...seenWindowsOf(record, now)];
    settled = false;
  } else if (kept.signIn !== signIn) {
    counted = [];
    before = alive([...kept.counted, ...kept.before], now);
    settled = false;
  } else {
    counted = alive(kept.counted, now);
    before = alive(kept.before, now);
    settled = kept.settled;
  }

  if (input.proof !== undefined && input.proof.length > 0) {
    // The account's own windows: the ones "before" held that they carry are that account's (renewed or come back) and go; any that
    // stay belong to another sign-in, so a record that matches one of them is refused from now on.
    const carriedByProof = (window: SeenWindow): boolean =>
      (input.proof ?? []).some(own => Math.abs(own.resetAt - window.resetAt) <= SAME_HOST_WINDOW_MS);
    before = before.filter(window => !carriedByProof(window));
    if (before.length > 0) settled = true;
    counted = [...input.proof];
  }

  let counts: PassiveUsageRecord | undefined;
  let refuse = false;
  if (record !== undefined) {
    const own = seenWindowsOf(record, now);
    const hits = own.flatMap(window => {
      const remembered = matching(before, window);
      return remembered === undefined ? [] : [{ window, remembered }];
    });
    // A window with no reset cannot be matched: while something is "before", it is in doubt.
    const unmatchable = [record.fiveHour, record.weekly].some(
      window => window !== undefined && window.resetAt === undefined,
    );
    if (before.length === 0 || (hits.length === 0 && !unmatchable)) {
      if (before.length > 0 && own.length > 0) settled = true;
      counts = record;
    } else if (
      hits.length > 0 &&
      !settled &&
      hits.some(
        hit =>
          hit.window.usedPercent !== undefined &&
          hit.remembered.usedPercent !== undefined &&
          hit.window.usedPercent > hit.remembered.usedPercent,
      )
    ) {
      // An idle redraw never grows; a renewed token of the same account does: it is the same account again. Only the windows the
      // record carries go (A, then B, then back to A: B's windows stand beside A's, and B's idle redraw must stay refused).
      const carried = new Set(hits.map(hit => hit.remembered));
      before = before.filter(window => !carried.has(window));
      if (before.length > 0) settled = true;
      counts = record;
    } else {
      refuse = true;
    }
    if (counts !== undefined) counted = [...own];
  }

  const seen: SeenSignIn = { format: 1, signIn, counted, before: newest(before), settled };
  return {
    seen,
    write: kept === undefined || JSON.stringify(kept) !== JSON.stringify(seen),
    record: counts,
    refuse,
  };
}
