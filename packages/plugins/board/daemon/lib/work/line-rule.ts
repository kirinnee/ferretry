/**
 * MAY THE BOARD TELL A TASK'S FERRET WHAT THE OWNER DECIDED? One pure rule for every line that follows an answer to a plan.
 *
 * A line of the board reaches a ferret as the owner's own message, and that starts a stopped one and lifts any stop. A start costs money, so it is made only
 * where there is work in it: a yes and a change start the ferret again, also one the owner stopped, as an answer to an ordinary question does. "Not now", and
 * a yes that leaves its ferret nothing to do, start nobody. One the Warden stopped (a money or a time limit), or nobody can tell by whom, is started by the
 * owner and by no answer.
 */
import { type LeadStop, type StoppedLead, stopOf } from './lead-stop.ts';

export interface LineFacts {
  readonly verb: 'approve' | 'change' | 'park';
  /** The answer leaves this ferret nothing to do: the board itself starts the approved work, or the task is done with it. */
  readonly nothingToDo: boolean;
  /** The approved task still waits on another one: there is work in it only once that is done. */
  readonly waits: boolean;
  /** `unread`: whether it runs could not be read. */
  readonly lead: 'running' | 'unread' | StoppedLead;
  /** The answer is the owner's newest word on it: given now, or kept only because nobody could read the ferret. Once they were asked about a stop, it is not. */
  readonly newest: boolean;
  /** When the owner answered: a second ago, or hours for a yes that had to wait. A stop after it is the newer word. Absent: nobody knows. */
  readonly answeredAt?: string | undefined;
}

export type LineRule =
  | { readonly do: 'tell' }
  | { readonly do: 'note' }
  /** The line waits until it runs. With a stop the owner is asked; without one it is looked at again. */
  | { readonly do: 'hold'; readonly stop?: LeadStop };

/** The stops that are the owner's own: their next answer takes them back. */
const THEIR_OWN: readonly string[] = ['your-stop', 'closed'];

/** Whether the answer is newer than the stop it takes back; a stop without a time cannot be compared, so the owner is asked. */
const takesBack = (stop: LeadStop, newest: boolean, answeredAt: string | undefined): boolean => {
  if (!newest || !THEIR_OWN.includes(stop.code)) return false;
  const stoppedAt = stop.code === 'closed' ? stop.closedAt : stop.at;
  return answeredAt === undefined || (stoppedAt !== undefined && Date.parse(stoppedAt) <= Date.parse(answeredAt));
};

export const lineRule = ({ verb, nothingToDo, waits, lead, newest, answeredAt }: LineFacts): LineRule => {
  if (lead === 'running') return { do: 'tell' };
  const gone = lead !== 'unread' && lead.ended === 'gone';
  if (verb !== 'change' && nothingToDo) return { do: 'note' };
  if (verb === 'park') return { do: gone ? 'note' : 'hold' };
  if (lead === 'unread') return { do: 'hold' };
  if (gone) return { do: 'hold', stop: { code: 'gone', why: 'its ferret is gone and cannot go on' } };
  if (verb === 'approve' && waits) return { do: 'hold' };
  const stop = stopOf(lead);
  return stop === undefined || takesBack(stop, newest, answeredAt) ? { do: 'tell' } : { do: 'hold', stop };
};

/** Whether a yes given now starts this ferret again: what a page says before the press. */
export const yesWakes = (lead: LineFacts['lead']): boolean =>
  lead !== 'running' &&
  lineRule({ verb: 'approve', nothingToDo: false, waits: false, lead, newest: true }).do === 'tell';
