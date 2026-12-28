import type { FerretWaiting } from '../../../contract/index.ts';

/**
 * Whether a declared wait names nothing that could end it: no time, no condition, and no other ferret. Its own LEAD does not count
 * as one: the lead sits in `fy wait` for this very ferret, so the two would wait for each other.
 */
export const isOpenWait = (waiting: FerretWaiting, lead: string | undefined): boolean =>
  waiting.until === undefined &&
  waiting.condition === undefined &&
  (waiting.peer === undefined || waiting.peer === lead);
