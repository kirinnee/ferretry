/**
 * WHY A FERRET IS WHERE IT IS (Surfaces S4): a stopped ferret says who stopped it, a running one says which stuck-ladder step
 * it is on, or what its login is waiting on. Pure words over two reads the Warden half already makes: the ferret's own cause record (Ferrets'
 * `GET /v1/ferrets/:ferretId/causes`) and the ladder rows of `GET /v1/warden/status`. Both are parsed here, at the edge.
 *
 * Plain words, two to six a label: "Stopped by you", "Stopped by the Warden: <its reason>", "Stopped by a spend limit", "Checking", "Nudged",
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

/**
 * The one plugin that stops ferrets on purpose and has its own page for it: Usage, at a login's hard spend limit. Its stop says
 * who it was; what limit, how much and until when is Usage's own panel beside this chip (which reads its own budgets).
 */
const SPEND_LIMIT_ACTOR = 'usage';

/** What Ferrets says when its asker gave no reason (`NO_REASON_GIVEN`): never printed as if it were one. */
const NO_REASON = 'no reason was given';

/** The newest stop in a ferret's causes (oldest first), or none. A revive after it is the ferret's own business: the caller only asks while it is stopped. */
export const latestStop = (causes: readonly StopCause[]): StopCause | undefined =>
  causes.findLast(cause => cause.act === 'stop');

/** The ferret the chip is about, and the lead that started it when it has one: an actor that is either is not "another ferret". */
export interface StoppedSubject {
  readonly ferret: string;
  readonly parent?: string | undefined;
}

/** Who stopped it, in the owner's words. `signal done` stops a ferret with its own id as the actor: that is it finishing, not being stopped. */
export function stoppedWords(cause: StopCause, subject: StoppedSubject): string {
  const reason = cause.reason.trim() === NO_REASON ? '' : cause.reason.trim();
  switch (cause.actor.kind) {
    case 'owner':
      return 'Stopped by you';
    case 'warden':
      return reason === '' ? 'Stopped by the Warden' : `Stopped by the Warden: ${reason}`;
    case 'ferret':
      if (endedItself(cause, subject)) return 'Finished';
      return cause.actor.id !== undefined && cause.actor.id === subject.parent
        ? 'Stopped by its lead'
        : 'Stopped by another ferret';
    case 'plugin': {
      if (cause.actor.id === SPEND_LIMIT_ACTOR) return 'Stopped by a spend limit';
      // Any other plugin: the reason it gave, so a person is never left with only its name.
      const by = `Stopped by ${cause.actor.id ?? 'a plugin'}`;
      return reason === '' ? by : `${by}: ${reason}`;
    }
    case 'daemon':
      return 'Stopped by the daemon';
    case 'reboot':
      return 'Stopped by a restart';
  }
}

/** The ferret ended itself (`signal done`): the one stop whose actor is the subject. */
const endedItself = (cause: StopCause, subject: StoppedSubject): boolean =>
  cause.actor.kind === 'ferret' && cause.actor.id === subject.ferret;

/** What `data-stopped-by` says: the actor's kind, or `self` when the ferret finished on its own word. */
export const stoppedBy = (cause: StopCause, subject: StoppedSubject): string =>
  endedItself(cause, subject) ? 'self' : cause.actor.kind;

/** One chip for a ferret whose end nobody chose: why it ended, in the sentence `fy status` says. */
export const endedChip = (why: string): WardenChip => chip(`Ended: ${why}`, 'warn');

/** One chip for a stopped ferret. By you and finishing are calm; by the Warden is a warning, since it acted alone. */
export const stoppedChip = (cause: StopCause, subject: StoppedSubject): WardenChip =>
  chip(stoppedWords(cause, subject), cause.actor.kind === 'warden' ? 'warn' : 'pend');

const STEP_CHIPS: Readonly<Record<WardenLadderStep['step'], WardenChip>> = {
  checking: chip('Checking', 'pend', true),
  nudged: chip('Nudged', 'warn'),
  interrupted: chip('Interrupted', 'err'),
  login_renewed: chip('Login renewed: retry not sent', 'warn'),
  login_waiting: chip('Login lapsed: waiting on sign-in request', 'warn'),
  login_lapsed: chip('Login lapsed: not renewed', 'warn'),
  login_ended: chip('Login ended', 'err'),
};

/** One chip for a running ferret's ladder step. */
export const stepChip = (step: WardenLadderStep['step']): WardenChip => STEP_CHIPS[step];

/** This ferret's step among the status route's rows. Rows that do not parse are no step. */
export function ladderStepOf(rows: unknown, ferret: string): WardenLadderStep['step'] | undefined {
  const parsed = z.array(WardenLadderStepSchema).safeParse(rows);
  return parsed.success ? parsed.data.find(row => row.ferret === ferret)?.step : undefined;
}
