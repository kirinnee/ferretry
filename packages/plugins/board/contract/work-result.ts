/**
 * THE RESULT A LOOP HANDS THE BOARD (`work.loopResult`): when it passes, and again when the one ferret that repairs its small notes is
 * through. The Board raises the owner's result item from it, at once, before the task is built. The item is keyed by the time in the
 * record (`at`), so a hand-in told twice (a crash, a retry) is one item; a repair has a time of its own, never the pass's.
 * What the owner reads under it are the loop's words, the checks that were green and the small notes; with notes there is a second
 * press, "Repair them all", which the Board gives to whoever repairs (`ResultRepair`, in `hooks.ts`).
 */
import { z } from 'zod';

const Line = (max: number) => z.string().trim().min(1).max(max);

export const LoopResultSchema = z.strictObject({
  /** When the loop passed (ms): the same for every telling of this pass. */
  at: z.number().int().positive(),
  /** What the pass says, in plain words. */
  words: Line(2_000),
  /** The checks that were green on the passed commit. */
  checks: z.array(Line(300)).max(30),
  /** The small notes, one line each; none: no second press. */
  notes: z.array(Line(400)).max(50),
  /**
   * Set only by the result of a REPAIR of the small notes: its commit is on the loop's branch (`landed`) or is not (`not-landed`). Absent: a
   * pass. No other ferret reviewed a repair, so the item never says one did.
   */
  repair: z.enum(['landed', 'not-landed']).optional(),
});
export type LoopResult = z.infer<typeof LoopResultSchema>;

/** What a hand-in did: `raised: false` says why not in a sentence (the task is not the owner's own ask, or is not there). */
export type LoopResultHanded = { readonly raised: true } | { readonly raised: false; readonly why: string };

/** What the press "Repair them all" came to, as the repairer answers it. */
export type RepairPressed =
  | { readonly kind: 'started'; readonly ferret: string }
  /** Taken, but nothing may start now (`why`: all loops are stopped, no room): it starts by itself. */
  | { readonly kind: 'waits'; readonly why: string }
  | { readonly kind: 'nothing'; readonly why: string }
  | { readonly kind: 'refused'; readonly why: string };
