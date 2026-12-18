/**
 * THE ONE CONTEXT-WINDOW FUNCTION (Warden piece 19; the rule is the Warden design's "windows" page).
 *
 * Every reader that asks "how much room does this model have" — a launch's compact-at check, a move's downgrade check,
 * the move screen — gets its answer here, from the same order, and none keeps a number of its own:
 *
 *   1. the OWNER's own number for that model (an `ownContext` he sets on a model-list entry) — it wins over everything;
 *   2. the number the HARNESS reports each turn (Codex: 475,000 for gpt-6.1/6.2-sol);
 *   3. the shared model LIST (`context` on the entry; a `[1m]` selector states the million-token variant);
 *   4. otherwise UNKNOWN. There is no default number: a guessed 200,000 made a 1M model read five times too full.
 *
 * Each answer keeps the FULL window and the USABLE part. Codex compacts at 95 % of what a model holds (475,000 of
 * 500,000), so on that harness a listed window is usable at 95 %; everywhere else the usable part is the whole window.
 * The owner's number and a harness report already ARE the number to use, so for them full and usable agree. Every
 * reader uses `usable`.
 *
 * The model list's data lives in Logins (`packages/plugins/logins/daemon/data/models/*.yaml`) and is the one place a
 * listed number is written; this file is the rule over it, in the contract because Runtimes (which reads the list) and
 * Ferrets (which plans a move) both import it and Ferrets may not import a plugin.
 */

/** Where a window came from. */
export type WindowSource = 'owner' | 'harness' | 'list';

/** A model's window: what it holds, and the part a reader may plan to use. */
export interface ContextWindow {
  readonly full: number;
  readonly usable: number;
  readonly source: WindowSource;
}

/** What is known about one model's window. Every field is optional: absent is "not known from there". */
export interface WindowFacts {
  /** The harness key (`claude-code`, `codex`) or its family (`claude`, `codex`): the usable share depends on it. */
  readonly harness: string;
  /** The owner's own number for this model. Wins. */
  readonly owner?: number;
  /** What the harness reported for this model, usable already. */
  readonly reported?: number;
  /** The model list's window for this model (the full window). */
  readonly listed?: number;
  /** The launch selector names the million-token variant (`[1m]`). */
  readonly extended?: boolean;
}

/** The window a `[1m]` selector states. */
export const EXTENDED_CONTEXT_WINDOW = 1_000_000;

/** The percent of a listed window each harness lets a conversation use. Codex compacts at 95 %. */
const USABLE_PERCENT: Readonly<Record<string, number>> = { codex: 95 };

/** The usable part of a LISTED full window on `harness`. Integer arithmetic, so 500,000 is exactly 475,000. */
export const usableOf = (harness: string, full: number): number =>
  Math.floor((full * (USABLE_PERCENT[harness] ?? 100)) / 100);

/** One model's window by the order above, or `undefined` when no source knows it. Pure and total. */
export function windowOf(facts: WindowFacts): ContextWindow | undefined {
  if (facts.owner !== undefined) return { full: facts.owner, usable: facts.owner, source: 'owner' };
  const listed = facts.extended === true ? EXTENDED_CONTEXT_WINDOW : facts.listed;
  if (facts.reported !== undefined)
    return { full: Math.max(listed ?? 0, facts.reported), usable: facts.reported, source: 'harness' };
  if (listed === undefined) return undefined;
  return { full: listed, usable: usableOf(facts.harness, listed), source: 'list' };
}
