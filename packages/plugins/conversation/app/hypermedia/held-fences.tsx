import type { BlockDef, HostBlock } from 'durian-markdown';
import type { ComponentType } from 'react';
import { type HeldFenceData, HELD_BLOCKS } from './held-fence-parse.ts';
import { authorTextBeside, LlmOnlyText } from './llm-text.tsx';
import { HypermediaCode } from './slots.tsx';

/**
 * WHAT IS HELD AS THE CODE IT IS, BEFORE DURIAN READS IT: a code walk and an animation (r12 H4 review R1). This file is the
 * renderer half; the parser half, which renames the fences and carries their source as data, is `held-fence-parse.ts`
 * (it runs inside the Durian worker, so it has no React in it).
 *
 * ```codewalk (G1). It is not drawn (its notes are set as HTML, which the page's Trusted Types policy refuses), and a
 * Durian block keeps no source: with an author's `:::llm` after it, the fence's own text was nowhere on the page. Held,
 * its source and notes are drawn as code, and the `:::llm` text is the disclosure beside them.
 *
 * `HYPERMEDIA_PARTS` still names a component for both (its type requires one per part); none is reachable.
 */

/** The fence as the code it is, then the author's `:::llm` text as the usual disclosure. */
const heldPart =
  (lang: string): ComponentType<{ block: HostBlock; data: HeldFenceData }> =>
  ({ block, data }) => {
    const text = authorTextBeside(block, data.generated);
    return (
      <>
        <HypermediaCode lang={lang} meta="" text={data.body} />
        {text === null ? null : <LlmOnlyText text={text} />}
      </>
    );
  };

/** The renderer half, module-level and never rebuilt (Durian keys its settings on the identity of the `blocks` array). */
export const HELD_COMPONENT_BLOCKS: readonly BlockDef<
  HeldFenceData,
  ComponentType<{ block: HostBlock; data: HeldFenceData }>
>[] = HELD_BLOCKS.map(([lang, name]) => ({
  name,
  Component: heldPart(lang),
}));
