/**
 * WHICH PAGES THE ANSWERS GIVEN SO FAR ALREADY LEAVE OUT OF THE COUNT (pure: no React, no storage, no clock).
 *
 * A page passes itself over (`StepHost.notNeeded`, contract rule 7) only when it MOUNTS, so a counter that learned of it one visit
 * at a time would move ("1 of 9" becoming "2 of 4" a click later). The counter reads this instead: the pages of a harness the
 * "Which AI" pick leaves out are named before they are reached.
 *
 * It is a counter's forecast, never a decision: a page still decides for itself when it mounts, and a page that is foreseen
 * but then shown is simply counted again (`progressOf` always counts the page on screen).
 */
import type { FlowStep } from '../../lib/index.ts';

/**
 * The pages of a harness the picker would leave out, until "Which AI" is answered: the pick ticked by default (`defaultOn`) is
 * counted, so the total changes when the person ticks another harness, never when they just press Next. A page on screen
 * always counts (`progressOf`).
 */
export function undecidedPages(
  pages: readonly FlowStep[],
  harnesses: ReadonlySet<string>,
  defaultOn: ReadonlySet<string>,
  pickPending: boolean,
): ReadonlySet<string> {
  const keys = new Set<string>();
  if (!pickPending) return keys;
  for (const page of pages)
    if (page.phase === 'daemon' && harnesses.has(page.plugin) && !defaultOn.has(page.plugin)) keys.add(page.key);
  return keys;
}

/**
 * The install page of a tool the machine already has: it passes itself over when it mounts, so it is left out of the count from the
 * start (the bar may lose a page it would never have shown, never gain one). Only a tool whose install fact says found counts; a tool
 * whose fact has not come yet leaves its page in.
 */
export function locatedPages(
  pages: readonly FlowStep[],
  harnesses: readonly { readonly key: string; readonly install?: { readonly found: boolean } | undefined }[],
): ReadonlySet<string> {
  const here = new Set(harnesses.filter(harness => harness.install?.found === true).map(harness => harness.key));
  return new Set(
    pages
      .filter(page => page.phase === 'daemon' && page.id === 'installed' && here.has(page.plugin))
      .map(page => page.key),
  );
}
