/** ONE PART OF THE TAB "NOW": a bold name and its words, no frame and no colour (those are the cards' over the tabs). "Latest update", "What each answer does", "After your answer". */
import { plainWords } from '@ferretry/std';
import type { ReactNode } from 'react';
import './now-part.css';

export function NowPart({
  part,
  name,
  children,
}: {
  readonly part: 'need' | 'update' | 'answers' | 'after' | 'context';
  readonly name: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={name} className="fy-now-part" data-now-part={part}>
      <h2 className="fy-now-part__name">{name}</h2>
      {children}
    </section>
  );
}

/** What follows the answer: the last part of "Now", and of a tab that is answered in itself. `heavy`: it deletes, costs money or goes public (`saysHeavy`). */
export const AfterPart = ({ words, heavy = false }: { readonly words: string; readonly heavy?: boolean }) => (
  <NowPart name="After your answer" part="after">
    <p className="fy-now-part__line" data-agenda-after="" data-ask-yes={heavy ? '' : undefined}>
      {plainWords(words.replace(/^Then: /u, ''))}
    </p>
  </NowPart>
);
