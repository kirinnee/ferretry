import type { AnimationBlock } from 'durian-markdown';
import { AnimationPart } from 'durian-markdown/react/animation';
import 'durian-markdown/chart-styles.css';
import 'durian-markdown/animation-styles.css';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { animationRoom } from './animation-room.ts';
import { HypermediaCode } from './slots.tsx';

/** How near to the screen an animation is drawn. */
const NEAR = '600px';
const room = animationRoom();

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

/** Durian's drawing, and what it took. `refused` is told when Durian drew its own error in its place. */
function Drawing({ block, refused }: { readonly block: AnimationBlock; readonly refused: () => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const read = useMemo(() => spoken(block), [block]);
  const began = performance.now();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the first drawing is the dear one, and the one that says whether it can be drawn
  useLayoutEffect(() => {
    room.took(performance.now() - began);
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
 * asked for by the first scene opened in 3D. Shapes and text: no HTML string, no address asked.
 *
 * It is drawn when it comes near the screen and only while the page has room for it (`animation-room.ts`). WHAT DURIAN CANNOT DRAW IS THE CODE
 * IT IS: only its engine knows, and it says so with an error box, which nobody sees.
 */
export default function LateAnimation({ block }: { readonly block: AnimationBlock }) {
  const place = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<'far' | 'drawn' | 'full'>('far');
  const [refused, setRefused] = useState<AnimationBlock | null>(null);
  useEffect(() => {
    const element = place.current;
    if (state !== 'far' || element === null) return undefined;
    const come = (): void => setState(room.free() ? 'drawn' : 'full');
    if (typeof IntersectionObserver === 'undefined') return come();
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) come();
      },
      { rootMargin: NEAR },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [state]);
  if (refused === block) return <HypermediaCode lang="animation" meta="" text={sourceOf(block)} />;
  if (state === 'drawn') return <Drawing block={block} refused={() => setRefused(block)} />;
  if (state === 'far') return <div className="fy-hm-animation-far" ref={place} />;
  return (
    <button className="btn btn-s" data-fy-animation-full="" onClick={() => setState('drawn')} type="button">
      Draw the animation
    </button>
  );
}
