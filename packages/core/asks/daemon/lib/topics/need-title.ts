import { NOT_NEEDED } from '../../../contract/v2/index.ts';

/**
 * "WHAT I NEED FROM YOU" THAT ONLY SAYS THE TITLE AGAIN (owner, 27 Dec 2026, 3:52 PM: "what i need from you doesn't make sense at all"). A ferret that writes the title, or a few
 * of its words, as the ask has asked nothing: the card would repeat the head of the page. The item goes back to the ferret ONCE with one sentence; the same item sent again
 * goes through WITHOUT that part (`not-needed`), so a wrong judgement costs one try and never a lost item. A plain program, no model: equal words, one a start of the other,
 * or at least three quarters of the words the same.
 */
const STOP = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'to',
  'of',
  'in',
  'on',
  'for',
  'and',
  'or',
  'it',
  'this',
  'that',
  'you',
  'your',
  'me',
  'my',
]);
const words = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter(word => !STOP.has(word));

/** Whether the ask only says the title again. */
export function needRepeatsTitle(title: string, need: string): boolean {
  if (need === NOT_NEEDED) return false;
  const ask = words(need);
  const head = words(title);
  if (ask.length === 0) return true;
  const joined = ask.join(' ');
  const titled = head.join(' ');
  if (titled.startsWith(joined) || joined.startsWith(titled)) return true;
  const inTitle = new Set(head);
  const shared = ask.filter(word => inTitle.has(word)).length;
  return shared / ask.length >= 0.75 && shared / Math.max(head.length, 1) >= 0.6;
}

export const NEED_IS_TITLE =
  'need says what the title says: write what you ask of them that the title does not, or the word not-needed (or null) when you ask nothing. Send the same item once more and it goes through without that part';

/** The items sent back once, bounded and held in memory: a restart forgets, which lets one more through. */
export class NeedSentBack {
  readonly #seen = new Set<string>();
  constructor(private readonly limit = 500) {}
  first(key: string): boolean {
    if (this.#seen.has(key)) return false;
    if (this.#seen.size >= this.limit) this.#seen.delete(this.#seen.values().next().value as string);
    this.#seen.add(key);
    return true;
  }
}
