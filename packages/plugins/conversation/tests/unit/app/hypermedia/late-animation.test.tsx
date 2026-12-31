/**
 * DURIAN'S ANIMATION, drawn: from the fence a ferret writes to the stage on the page. It is drawn near the screen and while the page has time for
 * it (`app/hypermedia/animation-room.ts`), and one the engine refuses is the code it is.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { animationRoom } from '../../../../app/hypermedia/animation-room.ts';
import { ANIMATION_LIMITS } from '../../../../app/hypermedia/chart-limits.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { mustRead } from './must-read.ts';
import { nearScreen } from './near-screen.ts';
import { fixture, inShell } from './surface-fixture.tsx';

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
    const { container, stage, unmount } = await nearScreen(async () => {
      const shown = await show(<HypermediaProse text={TAP} />);
      await shown.drawn();
      return shown;
    });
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
    await settleUntil(() => container.querySelector('.fy-hm-animation-far') !== null, 'its place', interact);
    expect(stage()).toBeNull();
    globalThis.IntersectionObserver = real;
    await interact(() => tell([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    await drawn();
    await unmount();
  });

  it('is the code it is past what a text may hold, and the text around it stays', () => {
    const steps = Array.from({ length: ANIMATION_LIMITS.maxAnimSteps + 1 }, () => ['@step On.', 'highlight a']).flat();
    const things = Array.from(
      { length: ANIMATION_LIMITS.maxAnimEntities * 2 + 2 },
      (_, at) => `box b${String(at)} "x"`,
    );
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
      const { container, unmount } = await nearScreen(async () => {
        const shown = await show(<HypermediaProse text={fence('animation', ...body)} />);
        await settleUntil(() => shown.container.querySelector('.code-block') !== null, 'the code', interact);
        return shown;
      });
      for (const line of body) expect(container.querySelector('.code-block pre')?.textContent).toContain(line);
      expect(container.querySelector('.dh-error, .eng-stage')).toBeNull();
      await unmount();
    }
  });
});

describe('the time animations may take of the page', () => {
  it('is spent by what was drawn and comes back at a tenth of the time that passes', () => {
    let now = 0;
    const room = animationRoom(() => now);
    expect(room.free()).toBe(true);
    room.took(1_400);
    expect(room.free()).toBe(true);
    room.took(300);
    expect(room.free()).toBe(false);
    now += 1_900;
    expect(room.free()).toBe(false);
    now += 200;
    expect(room.free()).toBe(true);
    // Waiting long gives no more than the page had at first.
    now += 1_000_000;
    room.took(1_500);
    expect(room.free()).toBe(false);
  });
});
