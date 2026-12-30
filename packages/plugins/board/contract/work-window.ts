/**
 * THE END OF A WATCH WINDOW, TOLD TO THE BOARD (Work wiring E14). A watch is a task of kind `watch`; when its window ends the
 * loops daemon tells the board how it ended, and the board answers what that proves. It moves no task: the lead reads the answer and
 * says where both tasks go.
 *
 * A window proves the watch's PARENT when it passed with not one wake and checks that cover it (`canProve`, Part D's rule: 80% of the
 * grid), and the parent is a make task at `built` whose approved spec's `Proven check` names this watch.
 *
 * The facts are loops' (the counter lives there); the judgement is the board's (it owns the spec).
 */
import { z } from 'zod';

export const WINDOW_END_STATES = ['passed-quiet', 'passed-with-wakes', 'stopped'] as const;
export const WindowEndStateSchema = z.enum(WINDOW_END_STATES);
export type WindowEndState = z.infer<typeof WindowEndStateSchema>;

/** How a window ended, as the watch's own counter says: the state, Part D's `canProve`, and the two numbers behind it. */
export const WindowEndSchema = z
  .strictObject({
    state: WindowEndStateSchema,
    canProve: z.boolean(),
    checks: z.number().int().nonnegative(),
    expected: z.number().int().nonnegative(),
  })
  .refine(end => !end.canProve || end.state === 'passed-quiet', {
    message: 'only a window that passed quiet can prove',
    path: ['canProve'],
  });
export type WindowEnd = z.infer<typeof WindowEndSchema>;

/** What the window says of the make task: `proves` it, it was proven before (`already`), or nothing (`none`). */
export const PROOF_RESULTS = ['proves', 'already', 'none'] as const;

export const WindowEndedSchema = z.strictObject({
  proof: z.enum(PROOF_RESULTS),
  /** The task it is about (`proves`, `already`), else absent. */
  proved: z.string().optional(),
  /** For the lead: what is proven or why nothing is, and the commands that are its to run. Words of the board, never text of the spec. */
  reason: z.string().max(500),
});
export type WindowEnded = z.infer<typeof WindowEndedSchema>;

// The other thing the loops daemon tells the board about the end of a run: a round run's pass (kept beside the window's
// end so the contract barrel stays one line per feature).
export * from './work-round.ts';
