import type { Block, DiagramBlock, DrawnPart } from 'durian-markdown';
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
import { HELD_COMPONENT_BLOCKS } from './held-fences.tsx';
import { INTERACTIVE_COMPONENT_BLOCK } from './interactive-part.tsx';
import { LateAnimation, LateChart, LateDiagram, LatePart } from './late-part.tsx';
import { HumanSegment, UndrawnPart, withLlmText } from './llm-text.tsx';
import { MERGE_CARD_COMPONENT_BLOCK } from './merge-card-block.tsx';
import { HYPERMEDIA_SLOTS } from './slots.tsx';
import { TASK_BOX_COMPONENT_BLOCK } from './task-box-block.tsx';

/**
 * THE PARTS A MESSAGE DRAWS, and the policy each one is drawn under (r12 H4). `durian-markdown/react/strict` is the
 * only entry this plugin imports: its parts set no HTML string (no `dangerouslySetInnerHTML`, no `innerHTML`), so the
 * page's Trusted Types policy has nothing to refuse.
 *
 *   terminal, filetree, editor, tierlist, alignment   Durian's own: text nodes only, no file read, no process.
 *   tabs, accordion                                   Durian's own containers over the SAME renderer (`Blocks`), not
 *                                                     the legacy `Tabs` of `ui/parts`, which writes author HTML.
 *   human                                             ours (`llm-text.tsx`): the body is drawn whatever `llm=` says.
 *   chart                                             Durian's own, in a chunk of its own (`late-chart.tsx`): drawn near the screen and
 *                                                     while the page has time for it (`drawing-room.ts`); a chart past `chart-limits.ts`, or one that does not read as a
 *                                                     chart, is the code it is.
 *   animation                                         Durian's own, in a chunk of its own (`late-animation.tsx`), drawn near the screen and
 *                                                     while the page has time for it (`drawing-room.ts`); one its engine refuses is
 *                                                     the code it is.
 *   interactive                                       ours, a host block (`interactive-part.tsx`): the one part whose author's code runs, in a frame of its
 *                                                     own; the code it is in a stranger's text and in what a person typed.
 *   references                                        Durian's own list, only where the text cites it (`contract/cited-references.ts`).
 *   the words of `DRAWN_PART_WORDS`                   Durian's own, in a chunk they share (`late-part.tsx`), where the fence reads as
 *   (`@ferretry/std/drawn-parts`)                     the part with no mistake; else the code block it is.
 *   state, class, er                                  Durian's own, in a chunk of their own (`late-diagram.tsx`), drawn near the screen and while
 *                                                     the page has time for it; one that cannot be laid out is the code it is.
 *   codewalk                                          NOT drawn: its notes are set as HTML (`src/ui/parts.tsx`), which a
 *                                                     Trusted Types page refuses. Held as code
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
const diagramDrawing = withLlmText(LateDiagram) as FunctionComponent<{ readonly block: DiagramBlock }>;

export const HYPERMEDIA_PARTS: Required<Pick<Components, PartName>> = {
  terminal: withLlmText(heavyOnTap('terminal output', TerminalPart)),
  filetree: withLlmText(FileTreePart),
  editor: withLlmText(EditorPart),
  tierlist: withLlmText(TierListPart),
  alignment: withLlmText(AlignmentPart),
  tabs: withLlmText(TabsPart),
  accordion: withLlmText(AccordionPart),
  human: HumanSegment,
  chart: withLlmText(LateChart),
  animation: withLlmText(LateAnimation),
  references: withLlmText(ReferencesPart),
  compare: lateDrawing,
  diff: lateDrawing,
  sequence: lateDrawing,
  stats: lateDrawing,
  timeline: lateDrawing,
  calendar: lateDrawing,
  fishbone: lateDrawing,
  flame: lateDrawing,
  gantt: lateDrawing,
  graph: lateDrawing,
  http: lateDrawing,
  log: lateDrawing,
  math: lateDrawing,
  sankey: lateDrawing,
  stacktrace: lateDrawing,
  trace: lateDrawing,
  venn: lateDrawing,
  wardley: lateDrawing,
  weather: lateDrawing,
  audio: lateDrawing,
  'chart-kinds': lateDrawing,
  'compare-image': lateDrawing,
  downloads: lateDrawing,
  explore: lateDrawing,
  gallery: lateDrawing,
  glossary: lateDrawing,
  lottie: lateDrawing,
  map: lateDrawing,
  pdf: lateDrawing,
  video: lateDrawing,
  state: diagramDrawing,
  class: diagramDrawing,
  er: diagramDrawing,
  codewalk: UndrawnPart,
};

/** The host blocks a message is drawn with: the interactive part, a card for a pull request, a live task, and the parts held as code. Module-level: Durian keys its settings on the identity of this array. */
export const HYPERMEDIA_COMPONENT_BLOCKS = [
  INTERACTIVE_COMPONENT_BLOCK,
  MERGE_CARD_COMPONENT_BLOCK,
  TASK_BOX_COMPONENT_BLOCK,
  ...HELD_COMPONENT_BLOCKS,
] as const;

/** The slots a message is drawn with: ours, plus the heading. Module-level, like every slot object (Durian keys its settings on the identity of this and `HYPERMEDIA_PARTS`). */
export const HYPERMEDIA_PART_SLOTS: Slots = {
  ...HYPERMEDIA_SLOTS,
  Heading: HypermediaHeading,
};
