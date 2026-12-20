import type { ProseProps } from '@ferretry/app';
import { HypermediaProse } from './hypermedia-prose.tsx';
import { useWarmedDurianReader } from './use-durian-reading.ts';

/**
 * What Conversation hands the shell as `shell.prose`: this, for a surface that is not the chat's (the agenda). A plain
 * function, because the shell calls it as a view; `copyable` and `demoteHeadings` are Markdown's and a part has its own
 * copy, so they are not read. Headings are the surface's to restyle (`.dh-doc h1…h6`), as the agenda card does.
 * `postProcessing` names the kind of text (`agenda-text`) that plugins of the machine may change on screen.
 */
export function ProvidedProse({ text, className, terms, postProcessing }: ProseProps) {
  // A Work view is entered: the worker that reads its text is started now, if it is not already (the app also does at idle).
  useWarmedDurianReader();
  return (
    <HypermediaProse
      text={text}
      {...(className === undefined ? {} : { className })}
      {...(terms === undefined ? {} : { terms })}
      {...(postProcessing === undefined ? {} : { plugins: postProcessing })}
    />
  );
}
