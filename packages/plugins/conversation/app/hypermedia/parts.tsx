import type { Block, DrawnPart } from 'durian-markdown';
import type { FunctionComponent } from 'react';
import {
  AccordionPart,
  AlignmentPart,
  EditorPart,
  FileTreePart,
  type Components,
  type Slots,
  TabsPart,
  TerminalPart,
  TierListPart,
} from 'durian-markdown/react/strict';
import { ReferencesPart } from 'durian-markdown/react/parts';
import { heavyOnTap } from '../features/tap-to-load/tap-to-load.tsx';
import { HypermediaHeading } from './demoted-heading.tsx';
import { FY_RENDER_COMPONENT_BLOCK, FY_RENDER_SLOTS } from './fy-render-host.tsx';
import { HELD_COMPONENT_BLOCKS } from './held-fences.tsx';
import { LatePart } from './late-part.tsx';
import { HumanSegment, UndrawnPart, withLlmText } from './llm-text.tsx';
import { MERGE_CARD_COMPONENT_BLOCK } from './merge-card-block.tsx';
import { MERMAID_COMPONENT_BLOCK } from './mermaid-slot.tsx';

/**
 * THE PARTS A MESSAGE DRAWS, and the policy each one is drawn under (r12 H4). `durian-markdown/react/strict` is the
 * only entry this plugin imports: its parts set no HTML string (no `dangerouslySetInnerHTML`, no `innerHTML`), so the
 * page's Trusted Types policy has nothing to refuse.
 *
 *   terminal, filetree, editor, tierlist, alignment   Durian's own: text nodes only, no file read, no process.
 *   tabs, accordion                                   Durian's own containers over the SAME renderer (`Blocks`), not
 *                                                     the legacy `Tabs` of `ui/parts`, which writes author HTML.
 *   human                                             ours (`llm-text.tsx`): the body is drawn whatever `llm=` says.
 *   chart                                             NOT drawn by Durian (r12 H4 review R1): its formulas have no bound on
 *                                                     their work, so a ```chart fence is held as code before Durian parses
 *                                                     it (`held-fences.tsx`) and this component is `UndrawnPart`, never
 *                                                     reached, until upstream bounds the evaluator. Durian's chart renderer
 *                                                     is NOT imported here (r12 H8: it and the evaluator were ~9 KB of every
 *                                                     first load), and the build resolves the parser's own chart reader to a
 *                                                     stub (`durian-shims/held-engines.ts`). Our `fy-render` chart is the chart
 *                                                     that draws.
 *   animation                                         Held as code before parsing, like chart and codewalk.
 *   mermaid                                           OURS, a host block (`mermaid-slot.tsx`): Durian has no such part since 0.7.0.
 *   references                                        Durian's own list, only where the text cites it (`contract/cited-references.ts`).
 *   compare, diff, sequence, stats, timeline          Durian's own, each with a chunk they share (`late-part.tsx`), where the fence reads as
 *                                                     the part with no mistake; else the code block it is.
 *   every other part Durian has                       NOT drawn: its fence is the plain code block it was before Durian made a part of
 *                                                     the word (`contract/durian-fences.ts`), so none of them reaches this map.
 *   codewalk                                          NOT drawn: its notes are set as HTML (`src/ui/parts.tsx`), which a
 *                                                     Trusted Types page refuses. Held as code like `chart`
 *                                                     (`held-fences.tsx`): its source and notes are drawn, and its `:::llm`
 *                                                     text is the disclosure beside them. `UndrawnPart` is the type's
 *                                                     required component and is not reached.
 *
 * Every part but `codewalk` goes through {@link withLlmText}: an author's `:::llm` text is the collapsed "LLM-only text"
 * disclosure beside it, never poured into the part's place (decision C7).
 *
 * A TYPE THAT NAMES EVERY PART THAT CAN REACH A DOCUMENT, so one that is let through is a type error here, not a part drawn by Durian's
 * own default (whose fallback prints an author's `:::llm` text as if it were the part).
 */
type PartName = Exclude<Block['type'], 'markdown' | 'toc' | 'error' | 'host'>;

/** One component for every part that comes late: what it draws is the block's own type. */
const lateDrawing = withLlmText(LatePart) as FunctionComponent<{ readonly block: DrawnPart }>;

export const HYPERMEDIA_PARTS: Required<Pick<Components, PartName>> = {
  terminal: withLlmText(heavyOnTap('terminal output', TerminalPart)),
  filetree: withLlmText(FileTreePart),
  editor: withLlmText(EditorPart),
  tierlist: withLlmText(TierListPart),
  alignment: withLlmText(AlignmentPart),
  tabs: withLlmText(TabsPart),
  accordion: withLlmText(AccordionPart),
  human: HumanSegment,
  chart: UndrawnPart,
  animation: UndrawnPart,
  references: withLlmText(ReferencesPart),
  compare: lateDrawing,
  diff: lateDrawing,
  sequence: lateDrawing,
  stats: lateDrawing,
  timeline: lateDrawing,
  codewalk: UndrawnPart,
};

/** The host blocks a message is drawn with: `fy-render`, mermaid, and the parts held as code. Module-level: Durian keys its settings on the identity of this array. */
export const HYPERMEDIA_COMPONENT_BLOCKS = [
  FY_RENDER_COMPONENT_BLOCK,
  MERGE_CARD_COMPONENT_BLOCK,
  MERMAID_COMPONENT_BLOCK,
  ...HELD_COMPONENT_BLOCKS,
] as const;

/** The slots a message is drawn with: the `fy-render` ones, plus the heading. Module-level, like every slot object (Durian keys its settings on the identity of this and `HYPERMEDIA_PARTS`). */
export const HYPERMEDIA_PART_SLOTS: Slots = {
  ...FY_RENDER_SLOTS,
  Heading: HypermediaHeading,
};
