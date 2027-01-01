import type { BlockDef, HostBlock } from 'durian-markdown';
import { Play } from 'lucide-react';
import { type ComponentType, createContext, type ReactNode, useContext, useState } from 'react';
import { INTERACTIVE_BLOCK_NAME } from '../../contract/interactive-name.ts';
import { TapToLoad } from '../features/tap-to-load/tap-to-load.tsx';
import { lazyPiece } from '../lazy-piece.tsx';
import type { InteractiveData } from './interactive-parse.ts';
import { authorTextBeside, LlmOnlyText } from './llm-text.tsx';
import { HypermediaCode } from './slots.tsx';

/** What runs it (`late-interactive.tsx`): a chunk of its own, asked for by the first text that holds such a part. */
const LateInteractive = lazyPiece<{ readonly page: string; readonly title: string; readonly fallback: string }>(
  () => import('./late-interactive.tsx'),
  { fallback: <span className="fy-hm-later" />, what: 'this interactive part' },
);

/**
 * WHOSE CODE MAY RUN: a ferret's, on every page that draws its text. Where nobody said whose words they are it WAITS FOR A PRESS: a file (a cloned
 * project), a line of the program's, and a new page that forgot to say it. Never a stranger's (a pull request, an issue), and never what a person
 * typed or pasted: there the part is the code it is. The place that draws the text says it (`ProseProps.by`).
 */
export type PartRuns = 'at once' | 'on a press' | 'never';
export const MayRun = createContext<PartRuns>('on a press');

function OnPress({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const [pressed, setPressed] = useState(false);
  if (pressed) return children;
  return (
    <button className="btn btn-s" data-fy-interactive="asks" onClick={() => setPressed(true)} type="button">
      <Play aria-hidden="true" size={12} /> {title === '' ? 'Run this interactive part' : `Run “${title}”`}
    </button>
  );
}

function InteractivePart({ block, data }: { readonly block: HostBlock; readonly data: InteractiveData }) {
  const runs = useContext(MayRun);
  const { read, body, title, generated } = data;
  const text = authorTextBeside(block, generated);
  const part = read.ok ? (
    <TapToLoad what="interactive part">
      <LateInteractive fallback={read.fallback} page={read.page} title={title} />
    </TapToLoad>
  ) : null;
  return (
    <>
      {part === null || runs === 'never' ? (
        <HypermediaCode lang="interactive" meta="" text={body} />
      ) : runs === 'at once' ? (
        part
      ) : (
        <OnPress title={title}>{part}</OnPress>
      )}
      {text === null ? null : <LlmOnlyText text={text} />}
    </>
  );
}

/** The renderer half, module-level and never rebuilt (Durian keys its settings on the identity of the `blocks` array). */
export const INTERACTIVE_COMPONENT_BLOCK: BlockDef<
  InteractiveData,
  ComponentType<{ block: HostBlock; data: InteractiveData }>
> = { name: INTERACTIVE_BLOCK_NAME, Component: InteractivePart };
