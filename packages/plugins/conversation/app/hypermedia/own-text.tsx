import { findReferences } from '@ferretry/app/references/grammar';
import type { ReactNode } from 'react';
import { ReferenceChip } from './reference-chip.tsx';
import { ReferenceProofProvider } from './reference-proof.tsx';

/**
 * THE PERSON'S OWN WORDS, LITERAL: no Markdown, line breaks and spaces kept (the bubble's own styling does that), exactly the
 * `<p>` there always was. TWO tokens are drawn as the chip every other message draws: an `%attachment:`, so the person sees the file's name where
 * they typed it ("what I mean" is a file, not a long id), and a `%pull:`, so the quote they have just sent leads to its lines from here too.
 * Every other sign stays plain text, as it always was: that is not this piece.
 *
 * No such token in the words is exactly the `<p>` of before: no provider, no read. With one, only those tokens are offered
 * to the proof, so no other kind starts a read.
 */
export function OwnText({ body }: { readonly body: string }) {
  const tokens = findReferences(body).filter(
    ({ reference }) =>
      reference.kind === 'pull' || (reference.kind === 'surface' && reference.surface === 'attachment'),
  );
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
