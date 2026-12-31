import { useReferenceSurface } from '@ferretry/app';
import type { ReactNode } from 'react';
import { lazyModule } from './lazy-module.ts';

/**
 * The page's reader with its door comes by `import()`: the transcript's first load holds the chat's reader alone, and the door brings the whole
 * `fy-render` grammar. Until it is here, and if it never comes, the letter is the text it is.
 */
const useProvidedProse = lazyModule(() => import('./provided-prose.tsx'), 'the drawing of a letter');

/**
 * THE WORDS OF A LETTER IN THE CHAT: a message another ferret sent, one this ferret sent, a long one handed over through a file, a person's own
 * message with marks in it (`own-text.tsx`), and one that waits in the queue. They are Durian Markdown like everything else here, so they are drawn
 * by the same reader as an answer to a person, never as plain Markdown with the parts left as code.
 *
 * IT IS LENT THE PAGE'S DOOR, NOT THE CHAT'S (`render/page-fences.ts`): a diagram, a chart and an inline picture draw. A picture by its
 * address, a map and a script do not: the letter may come from a ferret of another project, and nobody asked for it in this chat.
 *
 * `door="surface"`: where the surface it stands on lends a door of its own (one ferret's Queue panel has the chat's), it keeps that one.
 */
export function LetterWords({
  text,
  className,
  door = 'page',
  meanwhile,
}: {
  readonly text: string;
  readonly className: string;
  readonly door?: 'page' | 'surface';
  /** Drawn until the reader is here. Absent: the text it is. */
  readonly meanwhile?: ReactNode;
}) {
  const lent = useReferenceSurface().fences !== undefined;
  const prose = useProvidedProse(true);
  if (prose === null) return meanwhile ?? <div className={`${className} whitespace-pre-wrap`}>{text}</div>;
  return <prose.ProvidedProse className={className} illustrations={door === 'page' || !lent} text={text} />;
}
