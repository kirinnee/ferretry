/**
 * MAY THE PAGE SAY "NO PUBLIC TASKS HERE"? Only when it can know it: private tasks are filtered out, the view reads
 * every lane (a phone narrowed to one lane sees only that lane), and every machine of every read the view uses has
 * answered. A machine that failed or has not answered has told the page nothing, so its tasks are unknown, not absent.
 */

import type { BoardLoadStatus } from './board-store.ts';

/** One read the view depends on, as `useBoard` reports it. */
export interface OfferRead {
  readonly machines: readonly { readonly status: BoardLoadStatus }[];
}

export const mayClaimNoPublicTasks = (input: {
  readonly privateShown: boolean;
  readonly oneLane: boolean;
  readonly reads: readonly OfferRead[];
}): boolean =>
  !input.privateShown &&
  !input.oneLane &&
  input.reads.every(read => read.machines.length > 0 && read.machines.every(machine => machine.status === 'ready'));
