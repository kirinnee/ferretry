import { lazyModule } from './lazy-module.ts';

/**
 * The page's reader with its door comes by `import()`: the transcript's first load holds the chat's reader alone, and the door brings the whole
 * `fy-render` grammar. Until it is here, and if it never comes, the letter is the text it is.
 */
const useProvidedProse = lazyModule(() => import('./provided-prose.tsx'), 'the drawing of a letter');

/**
 * THE WORDS OF A LETTER IN THE CHAT: a message another ferret sent, one this ferret sent, and a long one handed over through a file. A
 * ferret writes Durian Markdown wherever it writes, so its letter is drawn by the same reader as its answer to a person, never as plain
 * Markdown with the parts left as code.
 *
 * IT IS LENT THE PAGE'S DOOR, NOT THE CHAT'S (`render/page-fences.ts`): a diagram, a chart and an inline picture draw. A picture by its
 * address, a map and a script do not: the letter may come from a ferret of another project, and nobody asked for it in this chat.
 */
export function LetterWords({ text, className }: { readonly text: string; readonly className: string }) {
  const prose = useProvidedProse(true);
  if (prose === null) return <div className={`${className} whitespace-pre-wrap`}>{text}</div>;
  return <prose.ProvidedProse className={className} illustrations text={text} />;
}
