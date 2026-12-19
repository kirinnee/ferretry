import { bestCodeBoxes, type PageFieldFacts } from '@ferretry/core-vault/contract';
import type { InputLocator } from './fields.ts';

/** What the code-box search needs from the page, handed in so this file never imports the code that calls it. */
export interface CodeBoxSearch {
  /** The page's inputs: every `<input>` of the page's own frame. */
  readonly inputs: InputLocator;
  /** The card's field the search is for (its facts name the frame origin and the purpose to look for). */
  readonly want: PageFieldFacts;
  /** The most inputs the search looks at; more than this is a disturbed search. */
  readonly maxCandidates: number;
  /** Looks at one input as the card's field: its facts, `undefined` when it holds none, a throw when its identity cannot be proved. */
  readonly observe: (input: InputLocator) => Promise<PageFieldFacts | undefined>;
  /** Whether two facts name the same node. */
  readonly sameNode: (left: PageFieldFacts, right: PageFieldFacts) => boolean;
}

/**
 * Every visible, non-hidden input of the page's own frame (a hidden one, a CSRF field, is not counted) that could be the code box the card showed, found by what it is FOR
 * (`bestCodeBoxes`: purpose, then role, then attributes, then form) and not by being the same element: a page that redrew its
 * code box with other attributes is still found. Those tied for the best score are returned; one is a clear winner. The search
 * is `disturbed` as a look-alike search is: too many inputs, or one that could not be proved.
 */
export async function codeBoxes(
  search: CodeBoxSearch,
): Promise<{ readonly matches: PageFieldFacts[]; readonly disturbed: boolean }> {
  const { inputs, want, maxCandidates, observe, sameNode } = search;
  const count = await inputs.count().catch(() => 0);
  let disturbed = count > maxCandidates;
  const seen: PageFieldFacts[] = [];
  for (let index = 0; index < Math.min(count, maxCandidates); index += 1) {
    const found = await observe(inputs.nth(index)).catch(() => undefined);
    if (found === undefined || seen.some(other => sameNode(other, found))) disturbed = true;
    else seen.push(found);
  }
  const own = seen.filter(found => found.visible && found.frameOrigin === want.frameOrigin);
  return { matches: bestCodeBoxes(want.field, own), disturbed };
}
