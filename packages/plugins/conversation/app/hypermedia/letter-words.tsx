import { lazyModule } from './lazy-module.ts';

/**
 * The pages' reader comes by `import()`: the transcript's first load holds the chat's alone. Until it is here, and if it never comes, the letter is the text it is.
 */
const useProvidedProse = lazyModule(() => import('./provided-prose.tsx'), 'the drawing of a letter');

/**
 * THE WORDS OF A LETTER IN THE CHAT: a message another ferret sent, one this ferret sent, and a long one handed over through a file. A
 * ferret writes Durian Markdown wherever it writes, so its letter is drawn by the same reader as its answer to a person, never as plain
 * Markdown with the parts left as code.
 *
 * It is drawn as every page is (`ProvidedProse`): all of Durian's parts, and nothing by the chat's own door.
 */
export function LetterWords({ text, className }: { readonly text: string; readonly className: string }) {
  const prose = useProvidedProse(true);
  if (prose === null) return <div className={`${className} whitespace-pre-wrap`}>{text}</div>;
  return <prose.ProvidedProse className={className} text={text} />;
}
