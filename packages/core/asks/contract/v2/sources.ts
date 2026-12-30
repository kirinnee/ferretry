import type { ApplyingAnswer } from './answers.ts';

/**
 * What a raiser registers (`AsksApiV2.registerSource`) so the owner's answer reaches ITS world before the ask is marked
 * answered (the #1552 order: the card moves first). v1's `AskSourceSpec.apply`, in v2's words. The registration is keyed by the
 * caller id of the view that made it, which is also the id its raises carry: a raiser's `apply` runs only for the asks it
 * raised. (A port method rather than a kernel hook: a hook offered before a plugin takes it is an unwired seam, and the
 * consumers that take it arrive in C1–C6.)
 */
export interface AskSourceV2 {
  /**
   * Applies the owner's answer in the raiser's own world BEFORE the ask is marked answered. A refusal leaves the ask open
   * and is the sentence the owner is told. Absent (or never registered), the answer is owed: the raiser reads it back with
   * `answers` and applies each once by `answerId`.
   */
  readonly apply?: (answer: ApplyingAnswer) => Promise<'applied' | { readonly refused: string }>;
  /**
   * The answers of the question under this raise key that take the owner's typed words along, by their ids. The item's page sends words only with these; with any
   * other it says that they stay. Absent or empty: none (words sent with one would be lost, and nobody would say so).
   */
  readonly wordsWith?: (raiseKey: string) => readonly string[];
  /**
   * An answer of the owner's to a question the raiser had WITHDRAWN a moment before. `applied`: the raiser took it, and it counts. `ask`: the raiser asked the
   * same again, and the answer goes to that one. `undefined` (or absent): the question is closed, and the owner is told so.
   */
  readonly late?: (answer: ApplyingAnswer) => Promise<'applied' | { readonly ask: string } | undefined>;
}
