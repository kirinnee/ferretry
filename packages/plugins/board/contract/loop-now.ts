import { z } from 'zod';
import { CardIdSchema } from './refs.ts';

/**
 * WHERE A TASK'S LOOP IS NOW, told to the Board (the line "now" on a card, and the lane Doing while a loop runs).
 * Loops runs the rounds; Board never imports Loops, so Board DECLARES this source (the hook `board.loop-now`) and Loops
 * contributes it. It is the WHOLE present state of one task's run, never a difference: whatever the Board holds for the
 * task is replaced by the newer one. An older `generation`, or the same one with an older `at`, never overwrites a newer
 * one. An unknown `role` must not break a card: the Board says "Round 2 runs".
 */
export const LoopNowStateSchema = z.discriminatedUnion('kind', [
  /** The loop began: no round is running yet. */
  z.strictObject({ kind: z.literal('began') }),
  /** A round runs: which one, of how many, who works in it (the ferrets' ids), and what it waits for, in words, when it does. */
  z.strictObject({
    kind: z.literal('working'),
    round: z.number().int().min(1),
    /** The most rounds the loop may run, as the loop's own breaker counts them; absent when the source does not know it (a card then says `Round 2`, never a number it cannot stand behind). */
    of: z.number().int().min(1).optional(),
    role: z.string().min(1),
    ferrets: z.array(z.string().min(1)).max(32),
    waitsFor: z.string().min(1).max(200).optional(),
  }),
  /** The loop ended: it passed, it was stopped, or it asked the owner; `words` say so in a sentence. */
  z.strictObject({
    kind: z.literal('ended'),
    how: z.enum(['passed', 'stopped', 'asked']),
    words: z.string().min(1).max(300),
  }),
]);
export type LoopNowState = z.infer<typeof LoopNowStateSchema>;

export const LoopNowSchema = z.strictObject({
  task: CardIdSchema,
  /** Which run of the task this is: a later run has a larger one. */
  generation: z.number().int().min(0),
  /** `today`: the loop of this build; `rebuild`: the rebuild loop. */
  loop: z.enum(['today', 'rebuild']),
  /** When Loops wrote this state (an instant, ISO 8601). */
  at: z.string().min(1),
  now: LoopNowStateSchema,
});
export type LoopNow = z.infer<typeof LoopNowSchema>;

/**
 * What Loops contributes. `all` is the present state of EVERY loop that is going on or ended in the last 24 hours (the Board asks it at boot
 * and at its own tick, which heals a push that was lost): a task it does not name has no loop. It throws when it cannot say, and the Board then
 * keeps what it held. `subscribe` is how a change reaches the Board at once: Loops calls the listener with the whole present state of ONE task
 * after each change; it returns the function that stops it. `at` is the moment BEFORE Loops read its rows, so a slow read never beats a newer one.
 */
export interface LoopNowSource {
  all(): Promise<readonly LoopNow[]>;
  subscribe?(listener: (now: LoopNow) => void): () => void;
}
