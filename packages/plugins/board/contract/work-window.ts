/**
 * THE END OF A WATCH WINDOW, TOLD TO THE BOARD (Work wiring E14). A watch is a task of kind `watch`; when its window ends the
 * loops daemon tells the board how it ended, and the BOARD decides what that does to tasks (a watch never acts on a task
 * itself). The board does two things and nothing else:
 *
 * - the watch task is `done` (a window that passed, or a watch somebody stopped, is finished work);
 * - when the window passed with not one wake and checks that cover it (`canProve`, Part D's rule: 80% of the grid), and the
 *   watch's PARENT is a make task at `built` whose approved spec's `Proven check` names this watch, that task moves
 *   built → proven → done.
 *
 * The facts are loops' (the counter lives there); the decision is the board's (it owns the stage table and the spec).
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

/** What happened to the watch task. `kept`: it could not be moved (it is not at `work`), and the reason says where it is. */
export const WATCH_RESULTS = ['done', 'already-done', 'kept'] as const;
/** What happened to the make task: `proven` (built → proven → done), `already` (it was proven before), `none` (nothing to prove). */
export const PROOF_RESULTS = ['proven', 'already', 'none'] as const;

export const WindowEndedSchema = z.strictObject({
  watch: z.enum(WATCH_RESULTS),
  proof: z.enum(PROOF_RESULTS),
  /** The task that was proven (`proven`, `already`), else absent. */
  proved: z.string().optional(),
  /** One sentence for the lead: why nothing was proven, or what was. Words of the board, never text of the spec. */
  reason: z.string().max(500),
});
export type WindowEnded = z.infer<typeof WindowEndedSchema>;

// The other thing the loops daemon tells the board about the end of a run: a round run's pass or trip (kept beside the window's
// end so the contract barrel stays one line per feature).
export * from './work-round.ts';
export * from './work-loop-run.ts';
