import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema } from './ids.ts';

/**
 * WHO asked for a start, a stop or a revive of a ferret (Warden piece 39, `lifecycle` › causes). `owner` is the person or a
 * device of theirs, as the admitted credential decided it; `ferret` is a ferret acting through its own token (a lead
 * starting or stopping its helper, or a ferret ending itself with `signal done`); `warden` is the Warden's remedy;
 * `plugin` is another plugin's own act (`id` names it); `daemon` is the daemon's own recovery with nobody behind it (the
 * boot auto-resume); `reboot` is the machine's restart (a later slice writes it).
 */
const CauseActorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner') }),
  z.strictObject({ kind: z.literal('ferret'), id: FerretIdSchema }),
  z.strictObject({ kind: z.literal('warden') }),
  z.strictObject({ kind: z.literal('plugin'), id: z.string().min(1).max(64) }),
  z.strictObject({ kind: z.literal('daemon') }),
  z.strictObject({ kind: z.literal('reboot') }),
]);
export type CauseActor = z.infer<typeof CauseActorSchema>;

/** What was done: a ferret's first launch, a stop of it, or the relaunch of a stopped one. */
const CauseActSchema = z.enum(['start', 'stop', 'revive']);
export type CauseAct = z.infer<typeof CauseActSchema>;

/** The longest reason a cause keeps: it is one sentence, never what a pane showed. */
export const CAUSE_REASON_MAX = 300;

/**
 * One line of a ferret's `causes.jsonl`: the cause of one start, stop or revive, written BEFORE the act so a crash part
 * way still leaves it. `bootId` is the machine's boot id when it was written, so a reboot can be told from a crash.
 * Append-only: nothing rewrites a line.
 */
export const CauseRecordSchema = z.strictObject({
  at: InstantSchema,
  act: CauseActSchema,
  actor: CauseActorSchema,
  reason: z.string().max(CAUSE_REASON_MAX),
  bootId: z.string().min(1).max(128),
});
export type CauseRecord = z.infer<typeof CauseRecordSchema>;

/**
 * What another plugin may know of one cause line: WHEN, WHAT was done, by WHOM (the structured actor) and under WHICH boot.
 * Never the reason: that is the asker's free text (a stop's own words), shown to a person by `fy status`, and never a fact a
 * decision should be made from.
 */
export type CauseFact = Pick<CauseRecord, 'at' | 'act' | 'actor' | 'bootId'>;

/** The structured facts of a cause line, without its free text. */
export const causeFactOf = (record: CauseRecord): CauseFact => ({
  at: record.at,
  act: record.act,
  actor: record.actor,
  bootId: record.bootId,
});

/**
 * What reading a ferret's cause record can come to, so a reader can tell "nobody stopped it" from "we cannot tell":
 * - `read`: every line checked; `causes` oldest first, and empty when the file holds none.
 * - `damaged`: the file is there but `unreadable` of its lines did not check, so the lines in `causes` may not be all there
 *   was (the missing one could be the owner's stop).
 * - `absent`: the ferret has no cause file (it was never written, or the ferret is unknown).
 * - `unavailable`: the ledger is not bound, or the file could not be read at all.
 * A reader that acts alone only on `read` (or on `absent` where the ferret is known to predate causes) and never on the rest.
 */
export type FerretCausesRead =
  | { readonly kind: 'read'; readonly causes: readonly CauseFact[] }
  | { readonly kind: 'damaged'; readonly causes: readonly CauseFact[]; readonly unreadable: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unavailable' };

/** What `GET /v1/ferrets/:ferretId/causes` answers: the latest causes, oldest first. */
export const CausesAnswerSchema = z.strictObject({ causes: z.array(CauseRecordSchema) });

/** What the cause says when its asker gave no reason. */
export const NO_REASON_GIVEN = 'no reason was given';

/** The sentence a refused start or revive says: who it was, since when, and who may lift it. */
export function stickyStopSentence(stop: CauseRecord): string {
  return `you stopped this ferret at ${stop.at}, so nothing else starts it again: only you can start it again`;
}
