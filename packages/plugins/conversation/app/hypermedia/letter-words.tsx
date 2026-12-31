import { ProvidedProse } from './hypermedia-prose.tsx';

/**
 * THE WORDS OF A LETTER IN THE CHAT: a message another ferret sent, one this ferret sent, and a long one handed over through a file. A
 * ferret writes Durian Markdown wherever it writes, so its letter is drawn by the same reader as its answer to a person, never as plain
 * Markdown with the parts left as code.
 *
 * IT IS LENT THE PAGE'S DOOR, NOT THE CHAT'S (`render/page-fences.ts`): a diagram, a chart and an inline picture draw. A picture by its
 * address, a map and a script do not: the letter may come from a ferret of another project, and nobody asked for it in this chat.
 */
export function LetterWords({ text, className }: { readonly text: string; readonly className: string }) {
  return <ProvidedProse className={className} illustrations text={text} />;
}
