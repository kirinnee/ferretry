import type { BlockDef, HostBlock } from 'durian-markdown';
import type { ComponentType } from 'react';
import { type HeldFenceData, HELD_BLOCKS } from './held-fence-parse.ts';
import { authorTextBeside, LlmOnlyText } from './llm-text.tsx';
import { HypermediaCode } from './slots.tsx';

/**
 * WHAT IS HELD AS THE CODE IT IS: a `:::tabs` or `:::accordion` Durian cannot read, and a code walk that says more on its opening line. This file is the
 * renderer half; the parser half, which carries its source as data, is `held-fence-parse.ts` (it runs inside the Durian worker, so it has no
 * React in it).
 */

/** The part as the code it is, then the author's `:::llm` text as the usual disclosure. */
const HeldPart: ComponentType<{ block: HostBlock; data: HeldFenceData }> = ({ block, data }) => {
  const text = authorTextBeside(block, data.generated);
  return (
    <>
      <HypermediaCode lang={data.lang} meta="" text={data.body} />
      {text === null ? null : <LlmOnlyText text={text} />}
    </>
  );
};

/** The renderer half, module-level and never rebuilt (Durian keys its settings on the identity of the `blocks` array). */
export const HELD_COMPONENT_BLOCKS: readonly BlockDef<
  HeldFenceData,
  ComponentType<{ block: HostBlock; data: HeldFenceData }>
>[] = HELD_BLOCKS.map(name => ({ name, Component: HeldPart }));
