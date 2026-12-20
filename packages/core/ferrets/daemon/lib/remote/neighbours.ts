/**
 * THE NEIGHBOURS OF LINK-STATE THAT ARE NOT BUILT YET (FT-24 part a): the attempt ledger (FT-13), the approvals lane and the
 * Tail mirror of a linked host. Each is a port link-state already codes against; until the neighbour exists, this stands in
 * and SAYS what it could not do, so nothing is silently skipped (`ports-pending/link-state-neighbours-ft-13.txt`).
 *
 *  - No ledger: a held send is always wanted (nothing can show it moot), a drop and a return mark nothing, and an attempt
 *    link-state could not hand over or settles refused is said, not recorded.
 *  - No approvals lane for a linked host and no mirror of its tails: a return raises and resumes nothing.
 */
import type { ApprovalRaising, AttemptSettling, MirrorResuming } from '../link-state/index.ts';

export interface Neighbours {
  readonly attempts: AttemptSettling;
  readonly approvals: ApprovalRaising;
  readonly mirror: MirrorResuming;
}

export function unbuiltNeighbours(say: (line: string) => void): Neighbours {
  return {
    attempts: {
      dropped: async () => undefined,
      returned: async () => undefined,
      wanted: async () => true,
      failed: async (request, reason) =>
        say(`link-state: send ${request.sendId} #${request.attempt.n} could not be handed over: ${reason}`),
      refused: async (request, reason) =>
        say(`link-state: send ${request.sendId} #${request.attempt.n} refused: ${reason}`),
    },
    approvals: { raiseAgain: async () => undefined },
    mirror: { resume: async () => undefined },
  };
}
