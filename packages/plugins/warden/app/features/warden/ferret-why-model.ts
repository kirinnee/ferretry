/**
 * WHY A FERRET IS WHERE IT IS (Surfaces S4): a stopped ferret says who stopped it, a running one says which stuck-ladder step
 * it is on. Pure words over two reads the Warden half already makes: the ferret's own cause record (Ferrets'
 * `GET /v1/ferrets/:ferretId/causes`) and the ladder rows of `GET /v1/warden/status`. Both are parsed here, at the edge.
 *
 * Plain words, two to six a label: "Stopped by you", "Stopped by the Warden: <its reason>", "Checking", "Nudged",
 * "Interrupted". A step nobody can prove is not drawn — an unreadable answer is no step, never a guess.
 */

import { z } from 'zod';
import { WardenLadderStepSchema } from '../../../contract/wire.ts';
import type { WardenLadderStep } from '../../wire.ts';
import { chip, type WardenChip } from './warden-vocabulary.ts';

/** The one cause line Ferrets writes before each start, stop or revive, narrowed to what this half reads. */
const CauseSchema = z.looseObject({
  at: z.string().min(1),
  act: z.enum(['start', 'stop', 'revive']),
  actor: z.looseObject({
    kind: z.enum(['owner', 'ferret', 'warden', 'plugin', 'daemon', 'reboot']),
    id: z.string().optional(),
  }),
  reason: z.string(),
});
export type StopCause = z.infer<typeof CauseSchema>;
export const CausesAnswerSchema = z.looseObject({ causes: z.array(CauseSchema) });

/** What Ferrets says when its asker gave no reason (`NO_REASON_GIVEN`): never printed as if it were one. */
const NO_REASON = 'no reason was given';

/** The newest stop in a ferret's causes (oldest first), or none. A revive after it is the ferret's own business: the caller only asks while it is stopped. */
export const latestStop = (causes: readonly StopCause[]): StopCause | undefined =>
  causes.findLast(cause => cause.act === 'stop');

/** Who stopped it, in the owner's words. */
export function stoppedWords(cause: StopCause): string {
  const reason = cause.reason.trim() === NO_REASON ? '' : cause.reason.trim();
  switch (cause.actor.kind) {
    case 'owner':
      return 'Stopped by you';
    case 'warden':
      return reason === '' ? 'Stopped by the Warden' : `Stopped by the Warden: ${reason}`;
    case 'ferret':
      return 'Stopped by another ferret';
    case 'plugin':
      return `Stopped by ${cause.actor.id ?? 'a plugin'}`;
    case 'daemon':
      return 'Stopped by the daemon';
    case 'reboot':
      return 'Stopped by a restart';
  }
}

/** One chip for a stopped ferret. By you is calm; by the Warden is a warning, since it acted alone. */
export const stoppedChip = (cause: StopCause): WardenChip =>
  chip(stoppedWords(cause), cause.actor.kind === 'warden' ? 'warn' : 'pend');

const STEP_CHIPS: Readonly<Record<WardenLadderStep['step'], WardenChip>> = {
  checking: chip('Checking', 'pend', true),
  nudged: chip('Nudged', 'warn'),
  interrupted: chip('Interrupted', 'err'),
};

/** One chip for a running ferret's ladder step. */
export const stepChip = (step: WardenLadderStep['step']): WardenChip => STEP_CHIPS[step];

/** This ferret's step among the status route's rows. Rows that do not parse are no step. */
export function ladderStepOf(rows: unknown, ferret: string): WardenLadderStep['step'] | undefined {
  const parsed = z.array(WardenLadderStepSchema).safeParse(rows);
  return parsed.success ? parsed.data.find(row => row.ferret === ferret)?.step : undefined;
}
