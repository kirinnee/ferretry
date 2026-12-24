/**
 * THE NEXT STEP OF A STORED ORDER TO START A TASK'S ROUNDS (`rounds` intent). Pure and total, like `nextStep` for the other kinds: the
 * reconciler reads the facts afresh and does the one step.
 *
 * - A run that is there is recorded FIRST, whatever else moved: the order went out and the daemon ended before it was written down, or
 *   somebody started it by hand meanwhile. Either way this version had its rounds.
 * - "Not now" CLOSES the order with the time to look again, so a task that waits (for money, for a login) never keeps one of the few
 *   places another task could use.
 * - Nothing here starts a ferret: `begin` asks Loops, through its one door; `resume` is the same lead again, once for each yes.
 */
import type { RoundsAnswer } from '../../../contract/index.ts';
import type { LeadResume } from './lead-resume.ts';
import type { RoundsStart } from './rounds-start.ts';

/** How long a start waits when nobody can say until when. */
export const LOOK_AGAIN_MS = 5 * 60_000;

/** How long a wait with no end of its own may stand before the owner is told, once. */
export const TELL_AFTER_MS = 24 * 60 * 60_000;

/** What ends by itself (a login that comes back) is looked at again after the usual wait. */
export const lookAgain = (why: string, now: number): LaterStep => ({ step: 'later', until: now + LOOK_AGAIN_MS, why });

/** What cannot be done or read now is looked at again too, but nothing says that it ever ends. */
export const lookLater = (why: string, now: number): LaterStep => ({ ...lookAgain(why, now), open: true });

export interface RoundsFacts {
  readonly now: number;
  readonly switchOn: boolean;
  /** Whether the settings are still the ones the order was decided on. */
  readonly sameConfig: boolean;
  /** The version the order was made for. */
  readonly version: number;
  /** Whether a run of that version is there, started by this order or by hand. */
  readonly run: 'none' | 'had' | 'unknown';
  /** What the ONE rule says of the task now, its lead taken as running. */
  readonly may: RoundsStart;
  /** The lead: it runs, or what the rule about a stopped one says. */
  readonly lead: 'running' | LeadResume;
}

/** What the owner is asked about: the lead (one that runs again answers it), one only they can start, one that is gone, or the start itself. */
export type AskedAbout = 'lead' | 'own' | 'gone' | 'start';

/** What stands in the way and the owner is asked about. */
export interface Trouble {
  readonly why: string;
  readonly about: AskedAbout;
  /** The name of the question carries this and never its sentence, since that may hold an amount or a time. */
  readonly code: string;
  /** When it began, where the same trouble can come a second time (a new stop, a new wait). */
  readonly at?: string;
}

/** Close the order until `until`: it takes no place meanwhile. `open`: the wait has no end of its own, so a day of it is told. */
export interface LaterStep {
  readonly step: 'later';
  readonly until: number;
  readonly why: string;
  readonly open?: true;
}

export type RoundsStep =
  /** Write down that this version had its rounds, and close the order. */
  | { readonly step: 'record' }
  /** Ask Loops to start them, under the order's key. */
  | { readonly step: 'begin' }
  /** Resume the same lead, written down before it is done. */
  | { readonly step: 'resume' }
  /** Close the order: the task no longer wants it. */
  | { readonly step: 'cancel'; readonly why: string }
  | LaterStep
  /** Close the order and ask the owner, in one item. */
  | ({ readonly step: 'ask' } & Trouble);

/** A step that is only written down: it starts and resumes nobody. */
export type SettledStep = Exclude<RoundsStep, { readonly step: 'begin' | 'resume' }>;

export const roundsStep = (facts: RoundsFacts): RoundsStep => {
  if (facts.run === 'had') return { step: 'record' };
  if (facts.run === 'unknown' && facts.switchOn)
    return lookLater('whether it already had rounds could not be read', facts.now);
  if (!facts.switchOn) return { step: 'cancel', why: 'starting by itself was switched off' };
  if (!facts.may.start) return { step: 'cancel', why: facts.may.why };
  if (facts.may.version !== facts.version) return { step: 'cancel', why: 'its plan has a newer version' };
  if (!facts.sameConfig) return { step: 'cancel', why: 'the settings changed since it was decided' };
  if (facts.lead === 'running') return { step: 'begin' };
  switch (facts.lead.do) {
    case 'resume':
      return { step: 'resume' };
    case 'wait':
      return (facts.lead.open === true ? lookLater : lookAgain)(facts.lead.why, facts.now);
    case 'ask': {
      const { do: _ask, ...trouble } = facts.lead;
      return { step: 'ask', ...trouble };
    }
  }
};

/** What an answer makes of the order. A time that is over, or none, is looked at again after the usual wait, never at once. */
export const afterBegin = (answer: RoundsAnswer, now: number): SettledStep => {
  switch (answer.said) {
    case 'started':
      return { step: 'record' };
    case 'later':
      return answer.until === undefined
        ? lookLater(answer.why, now)
        : { ...lookAgain(answer.why, now), until: Math.max(answer.until, now + LOOK_AGAIN_MS) };
    case 'unknown':
      return lookLater(answer.why, now);
    case 'needs-yes':
    case 'refused':
      return { step: 'ask', why: answer.why, about: 'start', code: answer.code ?? answer.said };
  }
};
