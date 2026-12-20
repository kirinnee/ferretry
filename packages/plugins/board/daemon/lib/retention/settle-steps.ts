/**
 * A FERRET'S ARCHIVE SETTLES THE CLASH QUEUE TOO (3487 fix round 7). Archiving a ferret's steps takes its OPEN private tasks out of
 * the board the queue and the merge gate read (`openWorking`: the open tasks), and reviving it gives them back: a task that leaves or
 * returns is a change like a written one, so the observer ends by settling when it moved any (the moved steps may claim).
 *
 * A closed task's archive (`boardTaskArchivable`) needs none: the gate's board reads a lead's closed children whether archived or
 * not (`childrenOf` filters only dropped ones), so archiving one changes nothing either of them reads
 * (`clash-settle-paths.test.ts`, "an ARCHIVED closed helper").
 */

/** What settling needs of the board: the clash queue settled inside the board-wide section. */
export interface StepSettling {
  readonly settle: () => Promise<void>;
}

/** A ferret-change observer with the clash queue settled after any step it archived or gave back (it answers how many). */
export const settlingSteps =
  (observe: (payload: unknown) => Promise<number>, board: StepSettling) =>
  async (payload: unknown): Promise<number> => {
    const moved = await observe(payload);
    if (moved > 0) await board.settle();
    return moved;
  };
