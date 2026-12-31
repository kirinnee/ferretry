import type { AnimationBlock } from 'durian-markdown';
import { AnimationPart } from 'durian-markdown/react/animation';
import 'durian-markdown/chart-styles.css';
import 'durian-markdown/animation-styles.css';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DrawingRoom } from './drawing-room.ts';
import { DrawnInTurn, useSameBlock } from './drawn-in-turn.tsx';
import { HypermediaCode } from './slots.tsx';

/** The fence as it was written: Durian keeps its lines before the first step, and each step's words and lines. */
const sourceOf = ({ anim }: AnimationBlock): string =>
  [
    anim.head,
    anim.start === undefined ? '' : `@start ${anim.start.words}`,
    ...anim.steps.map(step => `@step ${step.title}\n${step.raw}`),
  ]
    .map(part => part.replace(/\n+$/u, ''))
    .filter(part => part !== '')
    .join('\n');

/** The block with the words of its steps as the text a screen reader is given, where the author wrote none: the parser makes none here. */
const spoken = (block: AnimationBlock): AnimationBlock =>
  block.llm !== null && block.llm !== ''
    ? block
    : { ...block, llm: block.anim.steps.map((step, at) => `${String(at + 1)}. ${step.title}`).join('\n') };

/** Durian's drawing. `refused` is told when Durian drew its own error in its place. */
function Drawing({ block, refused }: { readonly block: AnimationBlock; readonly refused: () => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const read = useMemo(() => spoken(block), [block]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first drawing of a block says whether it can be drawn
  useLayoutEffect(() => {
    if (box.current?.querySelector(':scope > .dh-error') != null) refused();
  }, [block]);
  return (
    <div data-fy-animation="" ref={box}>
      <AnimationPart block={read} />
    </div>
  );
}

/**
 * DURIAN'S ANIMATION, with its engine: a chunk of its own, asked for by the first text that holds one (`late-part.tsx`), and its 3D stage another,
 * asked for by the first scene opened in 3D. Shapes and text: no HTML string, no address asked. It is drawn in its turn (`drawn-in-turn.tsx`).
 *
 * WHAT DURIAN CANNOT DRAW IS THE CODE IT IS: only its engine knows, and it says so with an error box, which nobody sees.
 */
export default function LateAnimation({
  block: given,
  room,
}: {
  readonly block: AnimationBlock;
  readonly room?: DrawingRoom;
}) {
  const block = useSameBlock(given, ({ anim, llm }) => [anim.head, anim.start, anim.steps, anim.info, llm]);
  const [refused, setRefused] = useState<AnimationBlock | null>(null);
  if (refused === block) return <HypermediaCode lang="animation" meta="" text={sourceOf(block)} />;
  return (
    <DrawnInTurn of={block} room={room} what="animation">
      <Drawing block={block} refused={() => setRefused(block)} />
    </DrawnInTurn>
  );
}
