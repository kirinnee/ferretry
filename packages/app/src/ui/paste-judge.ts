/**
 * Whether a paste looks like the WHOLE answer of the sign-in that is running now, judged in the browser before anything is sent.
 *
 * A code belongs to the link it was made for: Claude's code ends in `#<state>`, and the state is also a query value of the link
 * the daemon published; a Codex or ChatGPT address carries `state=` the same way. So a paste whose state differs from the
 * running link's is an OLD one (a link that was started over) and is refused here, never sent. A link with no state to compare
 * judges "whole" by shape alone. The words never contain the pasted text: nothing pasted is ever put in a sentence.
 */

export type PasteKind = 'code' | 'address' | 'token';

export type PasteJudgement =
  | { readonly kind: 'whole' }
  | { readonly kind: 'not-whole'; readonly words: string }
  | { readonly kind: 'old'; readonly words: string };

/** The `state` value of a sign-in link, or nothing when the link has none (or is not an address). */
export function stateOfLink(link: string | undefined): string | undefined {
  if (link === undefined) return undefined;
  try {
    const state = new URL(link).searchParams.get('state');
    return state === null || state === '' ? undefined : state;
  } catch {
    return undefined;
  }
}

const OLD = 'That belongs to an earlier link. Use the link above, then copy the new one.';

export function judgePaste(kind: PasteKind, pasted: string, link: string | undefined): PasteJudgement {
  const text = pasted.trim();
  const mine = stateOfLink(link);
  if (kind === 'token') {
    // A code that carries nothing to compare (Google's): one whole word, long enough to be a code. What it belongs to is not asked.
    return /^\S{10,}$/.test(text)
      ? { kind: 'whole' }
      : { kind: 'not-whole', words: 'That does not look like the whole code. Copy all of it, up to the end.' };
  }
  if (kind === 'code') {
    const parts = text.split('#');
    const whole = parts.length === 2 && parts.every(part => part !== '' && !/\s/.test(part));
    if (!whole)
      return { kind: 'not-whole', words: 'That does not look like the whole code. Copy all of it, up to the end.' };
    return mine !== undefined && parts[1] !== mine ? { kind: 'old', words: OLD } : { kind: 'whole' };
  }
  let seen: URL;
  try {
    seen = new URL(text);
  } catch {
    return { kind: 'not-whole', words: 'That does not look like the whole address. Copy all of it, from http.' };
  }
  const code = seen.searchParams.get('code');
  const state = seen.searchParams.get('state');
  if (!/^https?:$/.test(seen.protocol) || code === null || code === '' || state === null || state === '')
    return { kind: 'not-whole', words: 'That does not look like the whole address. Copy all of it, from http.' };
  return mine !== undefined && state !== mine ? { kind: 'old', words: OLD } : { kind: 'whole' };
}
