import { LetterWords } from '../hypermedia/letter-words.tsx';
import { OwnText } from '../hypermedia/own-text.tsx';

/**
 * A QUEUED MESSAGE'S WORDS, as they will stand in the chat: a person's own keep every letter they typed (`own-text.tsx`), and those of a ferret or of the
 * program are the Durian Markdown they were written as.
 */
export function QueueProse({ text, own }: { readonly text: string; readonly own: boolean }) {
  return own ? <OwnText body={text} /> : <LetterWords className="min-w-0" text={text} />;
}
