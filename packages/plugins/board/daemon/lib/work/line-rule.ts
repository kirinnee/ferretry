/**
 * MAY THE BOARD TELL A TASK'S FERRET WHAT THE OWNER DECIDED? One pure rule for every line that follows an answer to a plan.
 *
 * A line of the board reaches a ferret as the owner's own message, and that starts a stopped one and lifts any stop. So a ferret that does not run is told
 * only when it ended by itself and the answer means that it goes on. One that the owner or the Warden stopped (or nobody can tell) is started by the owner
 * and by no answer.
 */
import { type LeadStop, type StoppedLead, stopOf } from './lead-stop.ts';

export interface LineFacts {
  readonly verb: 'approve' | 'change' | 'park';
  /** Whether the board itself starts the approved work: its ferret then has nothing to go on with. */
  readonly boardStarts: boolean;
  /** `unread`: whether it runs could not be read. */
  readonly lead: 'running' | 'unread' | StoppedLead;
}

export type LineRule =
  | { readonly do: 'tell' }
  | { readonly do: 'note' }
  /** The line waits until it runs. With a stop the owner is asked; without one it is looked at again. */
  | { readonly do: 'hold'; readonly stop?: LeadStop };

export const lineRule = ({ verb, boardStarts, lead }: LineFacts): LineRule => {
  if (lead === 'running') return { do: 'tell' };
  if (verb === 'park' || (verb === 'approve' && boardStarts)) return { do: 'note' };
  if (lead === 'unread') return { do: 'hold' };
  if (lead.ended === 'gone') return { do: 'hold', stop: { code: 'gone', why: 'its ferret is gone and cannot go on' } };
  const stop = stopOf(lead);
  return stop === undefined ? { do: 'tell' } : { do: 'hold', stop };
};
