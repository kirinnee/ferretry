/**
 * MAY THE BOARD TELL A TASK'S FERRET WHAT THE OWNER DECIDED? One pure rule for every line that follows an answer to a plan, in every mode.
 *
 * A line of the board reaches a ferret as the owner's own message, and that starts a stopped one and lifts any stop. So a ferret that does not run is told
 * only when it ended by itself and the answer means that work goes on. One that the owner or the Warden stopped (or nobody can tell) is started by the
 * owner's press on Start and by no answer.
 */
import type { GoesOn } from './rounds-orders.ts';
import { type StoppedLead, stopOf } from './lead-resume.ts';

export interface LineFacts {
  readonly verb: 'approve' | 'change' | 'park';
  readonly goesOn: GoesOn;
  /** Whether the answer came from a device that may start ferrets, or one nothing is known about. */
  readonly wakes: boolean;
  /** `unread`: whether it runs could not be read. */
  readonly lead: 'running' | 'unread' | Pick<StoppedLead, 'ended' | 'causes'>;
}

/** Why its ferret is not started by the answer: a word that never changes, and since when where it can come again. */
export interface LineTrouble {
  readonly code: string;
  readonly why: string;
  readonly at?: string;
}

export type LineRule =
  | { readonly do: 'tell' }
  /** The start of the rounds says it: the ferret is resumed with words of its own. */
  | { readonly do: 'nothing' }
  | { readonly do: 'note' }
  /** The line waits until it runs. With a trouble the owner is asked; without one it is looked at again. */
  | { readonly do: 'hold'; readonly trouble?: LineTrouble };

export const lineRule = ({ verb, goesOn, wakes, lead }: LineFacts): LineRule => {
  if (lead === 'running') return { do: 'tell' };
  if (verb === 'park') return { do: 'note' };
  if (verb === 'approve' && goesOn === 'board') return { do: 'nothing' };
  if (lead === 'unread') return { do: 'hold' };
  if (lead.ended === 'gone')
    return { do: 'hold', trouble: { code: 'gone', why: 'its ferret is gone and cannot go on' } };
  const stop = stopOf(lead);
  if (stop !== undefined) return { do: 'hold', trouble: stop };
  return wakes
    ? { do: 'tell' }
    : {
        do: 'hold',
        trouble: { code: 'device', why: 'its ferret has ended, and the device you answered on may not start it' },
      };
};
