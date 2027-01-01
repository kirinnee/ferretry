import type { WhoseWords } from '@ferretry/app';
import type { ReactNode } from 'react';
import { lazyModule } from './lazy-module.ts';

/**
 * The pages' reader comes by `import()`: the transcript's first load holds the chat's alone. Until it is here, and if it never comes, the letter is the text it is.
 */
const useProvidedProse = lazyModule(() => import('./provided-prose.tsx'), 'the drawing of a letter');

/**
 * THE WORDS OF A LETTER IN THE CHAT: a message another ferret sent, one this ferret sent, a long one handed over through a file, a line of the program's,
 * a person's own message with marks in it (`own-text.tsx`), and one that waits in the queue. They are Durian Markdown like everything else
 * here, so they are drawn by the same reader as an answer to a person, never as plain Markdown with the parts left as code.
 *
 * It is drawn as every page is (`ProvidedProse`): all of Durian's parts, and nothing by the chat's own door.
 */
export function LetterWords({
  text,
  className,
  typed,
  meanwhile,
  by,
}: {
  readonly text: string;
  readonly className: string;
  /** What a person typed, where `text` is made of it for the reader: it is what stands there whenever the text cannot be drawn. */
  readonly typed?: string;
  /** Drawn until the reader is here. Absent: the text it is. */
  readonly meanwhile?: ReactNode;
  /** Whose words they are (`ProseProps.by`). Absent: the program's, or nobody knows. */
  readonly by?: WhoseWords;
}) {
  const prose = useProvidedProse(true);
  if (prose === null) return meanwhile ?? <div className={`${className} whitespace-pre-wrap`}>{typed ?? text}</div>;
  return (
    <prose.ProvidedProse
      className={className}
      text={text}
      {...(typed === undefined ? {} : { typed })}
      {...(by === undefined ? {} : { by })}
    />
  );
}
