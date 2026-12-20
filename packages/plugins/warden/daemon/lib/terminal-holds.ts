/**
 * WHO IS LOOKING AT A FERRET'S TERMINALS, for every act that must leave a person's screen alone. Two reads, both total and both
 * `undefined` when they cannot be proved; the caller treats `undefined` as held.
 *
 * - the SIDE terminals it opened. Terminals' `of` answers a failed read with an empty list, so the list is believed only when it holds at
 *   least as many as Terminals' own machine-wide count says the ferret has;
 * - its OWN pane: the app's Console on it, or a person's `tmux attach`. A ferret whose runner is no pane has none to look at.
 */

/** A tmux pane id: the handle of a ferret that runs in a pane. */
const PANE_HANDLE = /^%\d+$/u;

/** What these reads need of Terminals (`TerminalsApi` satisfies it). */
export interface TerminalHoldReads<Id extends string> {
  of(ferret: Id): Promise<readonly { readonly viewers: number }[]>;
  holders(): Promise<{ readonly holders: readonly { readonly sessionId: string; readonly count: number }[] }>;
  paneWatchers(
    ferret: Id,
  ): Promise<{ readonly kind: 'read'; readonly watchers: number } | { readonly kind: 'unreadable' }>;
}

/** How many people have one of its side terminals open; `undefined` when that could not be proved. */
export async function sideTerminalViewers<Id extends string>(
  terminals: TerminalHoldReads<Id> | undefined,
  ferret: Id,
): Promise<number | undefined> {
  if (terminals === undefined) return undefined;
  try {
    const open = await terminals.of(ferret);
    const counted = (await terminals.holders()).holders.find(holder => holder.sessionId === ferret)?.count ?? 0;
    return open.length < counted ? undefined : open.reduce((sum, terminal) => sum + terminal.viewers, 0);
  } catch {
    return undefined;
  }
}

/** How many people have its own pane open; `undefined` when that could not be proved. */
export async function ownPaneViewers<Id extends string>(
  terminals: TerminalHoldReads<Id> | undefined,
  ferret: Id,
  handle: (ferret: Id) => Promise<string | undefined>,
): Promise<number | undefined> {
  if (terminals === undefined) return undefined;
  try {
    const read = await terminals.paneWatchers(ferret);
    if (read.kind === 'read') return read.watchers;
    const runsIn = await handle(ferret);
    return runsIn !== undefined && !PANE_HANDLE.test(runsIn) ? 0 : undefined;
  } catch {
    return undefined;
  }
}
