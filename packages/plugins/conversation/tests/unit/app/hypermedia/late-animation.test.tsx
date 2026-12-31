/**
 * DURIAN'S ANIMATION, drawn: from the fence a ferret writes to the stage on the page. It is drawn near the screen and while the page has time for
 * it (`app/hypermedia/drawing-room.ts`), and one the engine refuses is the code it is.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { drawingRoom } from '../../../../app/hypermedia/drawing-room.ts';
import { PART_LIMITS } from '../../../../contract/durian-fences.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import LateAnimation from '../../../../app/hypermedia/late-animation.tsx';
import type { AnimationBlock } from 'durian-markdown';
import { mustRead } from './must-read.ts';
import { drawAtOnce } from './near-screen.ts';
import { fixture, inShell } from './surface-fixture.tsx';

drawAtOnce();

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
const typesOf = (text: string): readonly string[] => mustRead(text, 'p-').doc.blocks.map(block => block.type);
const TAP = fence(
  'animation',
  'box tap "tap"',
  'box bed "bed"',
  'tap -> bed',
  '@start The tap is closed.',
  '@step Water runs to the bed.',
  'send "a litre" tap -> bed',
  '@step The bed is wet.',
  'set bed tone=good',
);

const show = async (node: ReactNode) => {
  const mounted = await mount(
    inShell(<ReferenceSurfaceProvider surface={fixture().surface}>{node}</ReferenceSurfaceProvider>) as never,
  );
  await interact(() => Promise.resolve());
  const stage = () => mounted.container.querySelector('[data-fy-animation] .eng-stage');
  return { ...mounted, stage, drawn: () => settleUntil(() => stage() !== null, 'the animation', interact) };
};

describe('an animation', () => {
  it('is drawn as a stage with its words and its steps, and shows no code and no error', async () => {
    expect(typesOf(`Before.\n\n${TAP}\n\nAfter.`)).toEqual(['markdown', 'animation', 'markdown']);
    const { container, stage, drawn, unmount } = await show(<HypermediaProse text={TAP} />);
    await drawn();
    expect(stage()?.querySelector('svg')).not.toBeNull();
    expect(container.textContent).toContain('The tap is closed.');
    expect(container.querySelector('.code-block, .dh-error, [data-lazy-piece-failed], canvas')).toBeNull();
    await unmount();
  });

  it('waits until it is near the screen', async () => {
    const real = globalThis.IntersectionObserver;
    let tell: IntersectionObserverCallback = () => undefined;
    globalThis.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        tell = callback;
      }
      observe(): void {}
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
    const { container, stage, drawn, unmount } = await show(<HypermediaProse text={TAP} />);
    await settleUntil(() => container.querySelector('.fy-hm-drawing-far') !== null, 'its place', interact);
    expect(stage()).toBeNull();
    globalThis.IntersectionObserver = real;
    await interact(() => tell([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    await drawn();
    await unmount();
  });

  it('is the code it is past what a text may hold, and the text around it stays', () => {
    const steps = Array.from({ length: PART_LIMITS.maxAnimSteps + 1 }, () => ['@step On.', 'highlight a']).flat();
    const things = Array.from({ length: PART_LIMITS.maxAnimEntities * 2 + 2 }, (_, at) => `box b${String(at)} "x"`);
    // The code stands in the words around it.
    for (const body of [
      ['box a "a"', ...steps],
      [...things, '@step One', 'highlight b1', '@step Two', 'highlight b2'],
    ])
      expect(typesOf(`Before.\n\n${fence('animation', ...body)}\n\n${TAP}`)).toEqual(['markdown', 'animation']);
  });

  it('is the code it is when only the engine that draws it finds it wrong', async () => {
    for (const body of [
      ['box a "a"', '@step One', 'highlight a'],
      ['box a "a"', '@start Still.', '@step It jumps.', 'jump a', '@step It rests.', 'highlight a'],
      ['an old message', 'that means code'],
    ]) {
      const { container, unmount } = await show(<HypermediaProse text={fence('animation', ...body)} />);
      await settleUntil(() => container.querySelector('.code-block') !== null, 'the code', interact);
      for (const line of body) expect(container.querySelector('.code-block pre')?.textContent).toContain(line);
      expect(container.querySelector('.dh-error, .eng-stage')).toBeNull();
      await unmount();
    }
  });
});

/** A room where every drawing takes a second: the clock jumps when the page breathes after one, and not when the next is let in. */
function slowRoom() {
  let now = 0;
  let drawing = true;
  const waiting: (() => void)[] = [];
  const room = drawingRoom(
    () => now,
    run => void waiting.push(run),
  );
  return {
    room,
    /** What waits for the page to breathe runs. Whether anything did. */
    breathe: () => {
      const run = waiting.shift();
      if (run === undefined) return false;
      if (drawing) now += 1_000;
      drawing = !drawing;
      run();
      return true;
    },
  };
}

describe('the time animations may take of the page', () => {
  it('lets one in at a time, and those that find no room are the button', async () => {
    const [block] = mustRead(TAP, 'p-').doc.blocks as readonly AnimationBlock[];
    if (block === undefined) throw new Error('no animation was read');
    const { room, breathe } = slowRoom();
    const { container, unmount } = await show(
      <div>
        {['a', 'b', 'c', 'd', 'e'].map(name => (
          <LateAnimation block={block} key={name} room={room} />
        ))}
      </div>,
    );
    const standing = () => [
      container.querySelectorAll('[data-fy-animation]').length,
      container.querySelectorAll('.fy-hm-drawing-far').length,
      container.querySelectorAll('[data-fy-drawing-full]').length,
    ];
    expect(standing()).toEqual([1, 4, 0]);
    const breath = async () => {
      let went = false;
      await interact(() => {
        went = breathe();
      });
      return went;
    };
    // The first is counted, and only then the second is let in.
    await breath();
    expect(standing()).toEqual([1, 4, 0]);
    await breath();
    expect(standing()).toEqual([2, 3, 0]);
    while (await breath());
    expect(standing()).toEqual([2, 0, 3]);
    // A press draws it all the same.
    await interact(() => container.querySelector<HTMLButtonElement>('[data-fy-drawing-full]')?.click());
    expect(standing()).toEqual([3, 0, 2]);
    await unmount();
  });

  it('is spent by what was drawn, comes back at a tenth of the time that passes, and is never more than at first', () => {
    let now = 0;
    const room = drawingRoom(
      () => now,
      run => run(),
    );
    const asks = () => {
      let free: boolean | undefined;
      const turn = room.ask(answer => {
        free = answer;
      });
      return { free: () => free, turn };
    };
    const first = asks();
    const second = asks();
    expect([first.free(), second.free()]).toEqual([true, undefined]);
    first.turn.took(1_000);
    expect(second.free()).toBe(true);
    const third = asks();
    second.turn.took(1_000);
    expect(third.free()).toBe(false);
    now += 4_900;
    expect(asks().free()).toBe(false);
    now += 200;
    const later = asks();
    expect(later.free()).toBe(true);
    // One that goes before it was drawn gives its turn to the next, and one that waits leaves the line.
    const gone = asks();
    const next = asks();
    gone.turn.leave();
    later.turn.leave();
    expect([gone.free(), next.free()]).toEqual([undefined, true]);
    next.turn.leave();
    now += 1_000_000;
    room.took(1_500);
    expect(asks().free()).toBe(false);
  });

  it('is not spent again on a new reading that says the same', async () => {
    const read = () => (mustRead(TAP, 'p-').doc.blocks as readonly AnimationBlock[])[0] as AnimationBlock;
    const { room, breathe } = slowRoom();
    const view = await mount(inShell(<LateAnimation block={read()} room={room} />) as never);
    await interact(() => {
      while (breathe());
    });
    const stage = view.container.querySelector('.eng-stage');
    expect(stage).not.toBeNull();
    await view.render(inShell(<LateAnimation block={read()} room={room} />) as never);
    expect(view.container.querySelector('.eng-stage')).toBe(stage);
    // Nothing waits to be counted.
    expect(breathe()).toBe(false);
    await view.unmount();
  });
});
