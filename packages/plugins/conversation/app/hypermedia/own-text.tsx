import { findReferences } from '@ferretry/app/references/grammar';
import type { ReactNode } from 'react';
import { asTyped } from './as-typed.ts';
import { LetterWords } from './letter-words.tsx';
import { ReferenceChip } from './reference-chip.tsx';
import { ReferenceProofProvider } from './reference-proof.tsx';

/**
 * What Durian Markdown would draw as something else than the letters it is: a mark in a line (code, bold, a line through, a link, an address), or a
 * line that opens a heading, a list, a quote, a table, a fence or a container.
 */
const MARKS =
  /`[^`]|~~\S|(?<![\p{L}\p{N}])(\*{1,3}|_{1,3})(?=[^\s*_])[^\n]{0,400}?[^\s*_]\1(?![\p{L}\p{N}])|\]\(\S|https?:\/\/\S|^\s{0,3}(?:#{1,6}\s\S|[-*+]\s+\S|\d{1,9}[.)]\s+\S|>|~~~|:::\w|\|.*\|)/mu;

/**
 * THE PERSON'S OWN WORDS. With a mark of Durian Markdown in them they are drawn as every other text of the app is (`letter-words.tsx`); Copy, Edit
 * and what the ferret gets stay what was typed, letter by letter. WITHOUT ONE THEY ARE LITERAL ({@link LiteralText}).
 */
export function OwnText({ body, ...drawn }: { readonly body: string; readonly door?: 'page' | 'surface' }) {
  const literal = <LiteralText body={body} />;
  return MARKS.test(body) ? (
    <LetterWords className="fy-own-words" meanwhile={literal} text={asTyped(body)} {...drawn} />
  ) : (
    literal
  );
}

/**
 * Line breaks and spaces kept (the bubble's own styling does that), exactly the `<p>` there always was, with every sign in the words drawn as the
 * chip every other message draws: what they pointed at can be pressed from their own message too. A sign nothing proves, and one written with a
 * backslash before it, stays the letters it is.
 *
 * No sign in the words is exactly the `<p>` of before: no provider, no read. With one, only the signs are offered to the
 * proof, so nothing else in the words starts a read.
 */
function LiteralText({ body }: { readonly body: string }) {
  const tokens = findReferences(body);
  if (tokens.length === 0) return <p>{body}</p>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of tokens) {
    if (match.start > at) parts.push(body.slice(at, match.start));
    parts.push(<ReferenceChip data={{ reference: match.reference }} key={match.start} text={match.raw} />);
    at = match.end;
  }
  if (at < body.length) parts.push(body.slice(at));
  return (
    <ReferenceProofProvider text={tokens.map(match => match.raw).join(' ')}>
      <p>{parts}</p>
    </ReferenceProofProvider>
  );
}
