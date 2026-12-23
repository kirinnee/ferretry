/**
 * WHEN AN ANSWER IS ONLY PART OF THE PICTURE. The daemon says `live: false` for a running ferret it has not read to its end, so a
 * page cannot tell from `live` alone that it should look again soon; these say it. A partial answer is read again after 5 s, like a
 * failed one, whatever the event feed does.
 */
import type { TimeAnalysis, TimeCalls, TimePack, TimePackCalls } from '../../../contract/index.ts';

/** The timeline's end was not read, so its last stretch is missing. */
export const isPartialTime = (analysis: TimeAnalysis): boolean => analysis.status === 'partial';

export const isPartialCalls = (calls: TimeCalls): boolean => calls.status === 'partial';

/** A lane read in part (its end not read) or not reached at all (the read limit came first). */
export const isPartialPack = (pack: TimePack): boolean =>
  pack.lanes.some(lane => lane.status === 'partial' || lane.status === 'unread');

export const isPartialPackCalls = (calls: TimePackCalls): boolean =>
  calls.ferrets.partial > 0 || calls.ferrets.unread > 0;
