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

/** A room where every drawing takes a second: the clock jumps when the page breathes after one, and by what a wait asked for. */
function slowRoom() {
  let now = 0;
  let drawing = true;
  const waiting: { readonly run: () => void; readonly ms: number }[] = [];
  const room = drawingRoom(
    () => now,
    (run, ms) => void waiting.push({ run, ms }),
  );
  return {
    room,
    /** What waits for the page to breathe runs, or what waits for room. How long it waited, or nothing where nothing did. */
    breathe: (): number | undefined => {
      const next = waiting.shift();
      if (next === undefined) return undefined;
      now += next.ms;
      if (next.ms === 0) {
        if (drawing) now += 1_000;
        drawing = !drawing;
      }
      next.run();
      return next.ms;
    },
  };
}

describe('the time animations may take of the page', () => {
  it('lets one in at a time, and those that find no room are drawn by themselves when there is some', async () => {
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
      container.querySelectorAll('[data-fy-drawing-waits]').length,
    ];
    const breath = async () => {
      let waited: number | undefined;
      await interact(() => {
        waited = breathe();
      });
      return waited;
    };
    expect(standing()).toEqual([1, 4, 0]);
    // The first is counted, and only then the second is let in.
    await breath();
    expect(standing()).toEqual([1, 4, 0]);
    await breath();
    expect(standing()).toEqual([2, 3, 0]);
    await breath();
    await breath();
    // No room for the other three: each keeps its place, and has a button meanwhile.
    expect(standing()).toEqual([2, 3, 3]);
    // A press draws one at once.
    await interact(() => container.querySelector<HTMLButtonElement>('[data-fy-drawing-waits]')?.click());
    expect(standing()).toEqual([3, 2, 2]);
    // Nobody presses the others.
    let longest = 0;
    for (let waited = await breath(); waited !== undefined; waited = await breath())
      longest = Math.max(longest, waited);
    expect(standing()).toEqual([5, 0, 0]);
    expect(longest).toBeGreaterThan(1_000);
    expect(longest).toBeLessThanOrEqual(15_001);
    await unmount();
  });

  it('is spent by what was drawn, and comes back at a tenth of the time that passes, never more than at first', () => {
    let now = 0;
    const later: { readonly run: () => void; readonly ms: number }[] = [];
    const room = drawingRoom(
      () => now,
      (run, ms) => (ms === 0 ? run() : void later.push({ run, ms })),
    );
    const asks = () => {
      const told: boolean[] = [];
      return { told, turn: room.ask(free => void told.push(free)) };
    };
    /** Time passes until what waits runs. */
    const pass = () => {
      const next = later.shift();
      now += next?.ms ?? 0;
      next?.run();
      return next?.ms;
    };
    const first = asks();
    const second = asks();
    expect([first.told, second.told]).toEqual([[true], []]);
    first.turn.took(1_000);
    expect(second.told).toEqual([true]);
    const third = asks();
    const fourth = asks();
    second.turn.took(1_000);
    expect([third.told, fourth.told]).toEqual([[false], [false]]);
    // One that leaves the line is told nothing more.
    third.turn.leave();
    expect(pass()).toBe(5_001);
    expect([third.told, fourth.told]).toEqual([[false], [false, true]]);
    // One that goes while it is drawn gives its turn to the next.
    const fifth = asks();
    fourth.turn.leave();
    expect(fifth.told).toEqual([true]);
    // A wait of less than a moment is told to nobody.
    fifth.turn.took(50);
    const sixth = asks();
    expect(sixth.told).toEqual([]);
    expect(pass()).toBeLessThan(1_000);
    expect(sixth.told).toEqual([true]);
    sixth.turn.leave();
    now += 1_000_000;
    room.took(1_500);
    expect(asks().told).toEqual([]);
    pass();
  });

  it('counts no more than fifteen seconds of waiting for one drawing, whatever the clock of a page that was put away says', () => {
    let now = 0;
    const room = drawingRoom(
      () => now,
      (run, ms) => (ms === 0 ? run() : undefined),
    );
    const told: boolean[] = [];
    const ask = () => room.ask(free => void told.push(free));
    const first = ask();
    now += 600_000;
    first.took(600_000);
    const second = ask();
    now += 20_000;
    second.leave();
    ask();
    expect(told).toEqual([true, false, true]);
  });

  it('is not spent again on a new reading that says the same', async () => {
    const read = () => (mustRead(TAP, 'p-').doc.blocks as readonly AnimationBlock[])[0] as AnimationBlock;
    const { room, breathe } = slowRoom();
    const view = await mount(inShell(<LateAnimation block={read()} room={room} />) as never);
    await interact(() => {
      while (breathe() !== undefined);
    });
    const stage = view.container.querySelector('.eng-stage');
    expect(stage).not.toBeNull();
    await view.render(inShell(<LateAnimation block={read()} room={room} />) as never);
    expect(view.container.querySelector('.eng-stage')).toBe(stage);
    // Nothing waits to be counted.
    expect(breathe()).toBeUndefined();
    await view.unmount();
  });
});
