import { findReferences } from '@ferretry/app/references/grammar';
import { type ReactNode, useMemo } from 'react';
import { asTyped } from './as-typed.ts';
import { LetterWords } from './letter-words.tsx';
import { ReferenceChip } from './reference-chip.tsx';
import { ReferenceProofProvider } from './reference-proof.tsx';

/**
 * THE PERSON'S OWN WORDS. Where they hold a mark of Durian Markdown they are drawn as every other text of the app is (`letter-words.tsx`), and lose no letter by it
 * (`as-typed.ts`); Copy, Edit and what the ferret gets stay what was typed. WITHOUT A MARK THEY ARE LITERAL ({@link LiteralText}).
 */
export function OwnText({ body }: { readonly body: string }) {
  const { source, marks } = useMemo(() => asTyped(body), [body]);
  const literal = <LiteralText body={body} />;
  return marks ? (
    <LetterWords by="person" className="fy-own-words" meanwhile={literal} text={source} typed={body} />
  ) : (
    literal
  );
}

/**
 * Line breaks and spaces kept (the bubble's own styling does that), exactly the `<p>` there always was, with every sign in the words drawn as the chip
 * every other message draws: what they pointed at can be pressed from their own message too. A sign nothing proves, and one written with a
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
