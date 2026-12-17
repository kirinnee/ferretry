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

/** What `GET /v1/ferrets/:ferretId/causes` answers: the latest causes, oldest first. */
export const CausesAnswerSchema = z.strictObject({ causes: z.array(CauseRecordSchema) });

/** What the cause says when its asker gave no reason. */
export const NO_REASON_GIVEN = 'no reason was given';

/**
 * Whether the OWNER'S STOP still holds over this history: the last record the owner wrote is a stop. Records by anyone
 * else never move it, either way: a daemon stop of an already stopped ferret does not undo the owner's, and only the
 * owner's own start or revive lifts it. Only the owner can start such a ferret again.
 */
export function ownerStopOf(records: readonly CauseRecord[]): CauseRecord | undefined {
  let held: CauseRecord | undefined;
  for (const record of records) {
    if (record.actor.kind !== 'owner') continue;
    held = record.act === 'stop' ? record : undefined;
  }
  return held;
}

/** The sentence a refused start or revive says: who it was, since when, and who may lift it. */
export function stickyStopSentence(stop: CauseRecord): string {
  return `you stopped this ferret at ${stop.at}, so nothing else starts it again: only you can start it again`;
}
