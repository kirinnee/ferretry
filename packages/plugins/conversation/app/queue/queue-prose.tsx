import { WrittenBy } from '@ferretry/app';
import { LetterWords } from '../hypermedia/letter-words.tsx';
import { OwnText } from '../hypermedia/own-text.tsx';

/**
 * A QUEUED MESSAGE'S WORDS, as they will stand in the chat: a person's own keep every letter they typed (`own-text.tsx`), and those of a ferret or of the
 * program are the Durian Markdown they were written as.
 */
export function QueueProse({
  text,
  own,
  from,
}: {
  readonly text: string;
  readonly own: boolean;
  /** The ferret that wrote it, by its id: the files its words show are its own. */
  readonly from: string | undefined;
}) {
  return own ? (
    <OwnText body={text} />
  ) : (
    <WrittenBy ferret={from}>
      <LetterWords className="min-w-0" text={text} {...(from === undefined ? {} : { by: 'ferret' as const })} />
    </WrittenBy>
  );
}
