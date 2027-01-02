import type { TaskId } from '../../../contract/index.ts';

/** The task a message of the Board is about, and whether its words hand work over (a stopped ferret is then started again) or are only a word (a note on the task). */
export interface AlertAbout {
  readonly task: TaskId;
  readonly start: boolean;
  /** To this very ferret: whoever sends it chose who hears it already, so a lead that has a lead itself is not passed over. */
  readonly exactly?: true;
  /** News of a change: it goes to the ONE ferret the hearing rule names (`hearerOf`), never to the ferret it is about just because that is a helper. */
  readonly news?: true;
}
