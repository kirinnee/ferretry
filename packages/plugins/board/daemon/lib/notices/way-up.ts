/**
 * TOLD AND NOT TAKEN: when a notice goes one step further, and to whom (docs/board.md "A pull request waits for nobody"). Pure, and read from facts alone, so a
 * restart in the middle comes to the same answer.
 *
 * The steps: `first` telling, `again` to the same ferret, its `lead`, then the lead above that one in turn (the step `lead` again, to the next one up), and
 * `owner` at the very end, when there is nobody above. One that a second message can not wake (it never got the first
 * one: it stands before a question, its login is out) goes straight up.
 */
import type { NoticeStep, NoticeTold } from '../../../contract/index.ts';

/** A ferret is told at most this often in an hour, whatever is true. */
export const WAKES_AN_HOUR = 6;
const HOUR_MS = 60 * 60_000;
/** The longest a telling waits, however busy its ferret is: a step that hangs holds nobody for ever. */
const LONGEST_MS = 2 * HOUR_MS;
/** A ferret that has just stopped may be on its way back (a restart, a move to another login). */
const STOPPED_MS = 2 * 60_000;
/** A message nobody has a record of is sent again, under its own name, for this long; then it counts as lost. */
export const RESEND_MS = 5 * 60_000;

/** What became of a message: `in` the ferret since `at`, still `waiting` to go in, `lost` on the way, or `absent`: nobody has it. */
export type NoticeFate =
  | { readonly kind: 'in'; readonly at: string }
  | { readonly kind: 'waiting' | 'lost' | 'absent' };

/** What a ferret does, and since when. */
export interface FerretNow {
  readonly is: 'working' | 'resting' | 'stopped';
  readonly since: string;
}

export interface TellingNow {
  readonly told: NoticeTold;
  readonly fate: NoticeFate;
  readonly ferret: FerretNow;
  /** How long it may rest without an answer. */
  readonly limitMs: number;
  /** Since when this daemon runs: nobody could answer before. */
  readonly startedMs: number;
  readonly nowMs: number;
}

/** Whether the time is over, and whether the same ferret is worth another message. `undefined`: it still has time. */
export const outOfTime = (now: TellingNow): { readonly canWake: boolean } | undefined => {
  const { told, fate, ferret, nowMs } = now;
  if (told.step === 'owner') return undefined;
  const toldMs = Date.parse(told.at);
  const sinceMs = Date.parse(ferret.since);
  if (told.unheard === true || fate.kind === 'lost') return { canWake: false };
  if (fate.kind === 'absent') return nowMs - toldMs > RESEND_MS ? { canWake: false } : undefined;
  // It is started again for the message, unless somebody stopped it: then the message comes back unheard.
  if (ferret.is === 'stopped') return nowMs - Math.max(toldMs, sinceMs) >= STOPPED_MS ? { canWake: true } : undefined;
  if (nowMs - toldMs >= LONGEST_MS) return { canWake: false };
  if (ferret.is === 'working') return undefined;
  const from = Math.max(fate.kind === 'in' ? Date.parse(fate.at) : toldMs, sinceMs, now.startedMs);
  // A clock that was put back would let it wait for as long as it was put back.
  return Math.abs(nowMs - from) >= now.limitMs ? { canWake: fate.kind === 'in' } : undefined;
};

/** The step after `step`. */
export const stepAfter = (step: NoticeStep, canWake: boolean, hasLead: boolean): Exclude<NoticeStep, 'first'> => {
  if (step === 'first' && canWake) return 'again';
  // A lead that does not take it in time is followed by the lead above it, and so on up; the owner is the end of the ladder.
  return hasLead ? 'lead' : 'owner';
};

/** The tellings of the last hour. */
export const wakesNow = <Wake extends { readonly at: string }>(
  wakes: readonly Wake[],
  nowMs: number,
): readonly Wake[] => wakes.filter(each => Math.abs(nowMs - Date.parse(each.at)) < HOUR_MS);
