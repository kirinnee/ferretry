/**
 * Our own starters stand still when the device asks for less motion (`world.still`): no animation, no glide, no wandering. A row for
 * each starter. The face's own code is run here with a tiny stand-in for the words, which is all a unit needs.
 */
import { describe, expect, test } from 'bun:test';

const ROOT = new URL('../../../../../../', import.meta.url);
const read = async (name: string): Promise<string> =>
  await Bun.file(new URL(`packages/app/src/face/kit/starters/${name}.html`, ROOT)).text();

const NAMES = ['Wren', 'Otter', 'Pip', 'Moss', 'Juniper', 'Basil'];
const STATES = ['working', 'needs-you', 'idle', 'waits', 'starting', 'stopped'];
const ferrets = Array.from({ length: 12 }, (_unused, at) => ({
  asks: 0,
  harness: 'claude',
  id: at + 1,
  minutes: at,
  name: at < NAMES.length ? (NAMES[at] as string) : `Ferret ${at + 1}`,
  state: STATES[at % STATES.length] as string,
}));

/** The HTML a starter draws for the world, after `steps` ticks of its own clock, with a glide that would move if asked to. */
const drawn = (text: string, still: boolean, steps: number): string => {
  const code = /<script type="fy\/face">([\s\S]*?)<\/script>/u.exec(text)?.[1] ?? '';
  let draw: (world: unknown) => string = () => '';
  const store = new Map<string, unknown>();
  const ticks: (() => void)[] = [];
  let glides = 0;
  const words = {
    face: (fn: typeof draw) => {
      draw = fn;
    },
    state: (name: string, start: unknown) => [
      store.has(name) ? store.get(name) : start,
      (next: unknown) =>
        store.set(name, typeof next === 'function' ? (next as (x: unknown) => unknown)(store.get(name) ?? start) : next),
    ],
    every: (_seconds: number, fn: () => void) => void ticks.push(fn),
    glide: (_name: string, target: number) => {
      glides += 1;
      return target + glides; // a glide that moves: using it while still shows up as a different drawing
    },
    steady: (word: string) => {
      let hash = 7;
      for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 100003;
      return (hash % 1000) / 1000;
    },
    tap: () => undefined,
    key: () => undefined,
    open: () => undefined,
    close: () => undefined,
    go: () => undefined,
  };
  new Function(...Object.keys(words), code)(...Object.values(words));
  for (let step = 0; step < steps; step += 1) for (const tick of ticks) tick();
  return draw({ dark: false, ferrets, height: 640, needsYou: 2, open: undefined, phone: true, still, width: 390 });
};

const LISTED = (await Bun.file(new URL('packages/app/src/face/kit/starters/starters.txt', ROOT)).text())
  .split(/\s+/u)
  .filter(word => word !== '');

describe('the starters stand still when the device asks for less motion', () => {
  for (const name of LISTED.filter(one => one !== 'garden')) {
    test(`${name}: nothing moves in its CSS`, async () => {
      const text = await read(name);
      expect(/animation|transition/u.test(/<style>([\s\S]*?)<\/style>/u.exec(text)?.[1] ?? '')).toBe(false);
    });
  }

  test.skipIf(!LISTED.includes('garden'))('garden: its animations are switched off by the still class, and no ferret walks or glides', async () => {
    const text = await read('garden');
    expect(text).toMatch(/\.still \* \{ animation: none; \}/u);
    const first = drawn(text, true, 0);
    expect(first).toMatch(/class="garden\s+still"/u);
    // The same drawing after the clock has ticked a few times: a still garden did not move anybody.
    expect(drawn(text, true, 3)).toBe(first);
    // The running is CSS now (no timer, no glide): a runner sits in a `run` group, and the still class is what stops it.
    // Not still, the drawing has runners and the garden has no `still` class, so the rule above does not reach them; still, it does.
    const moving = drawn(text, false, 0);
    expect(moving).toMatch(/class="run"/u);
    expect(moving).not.toMatch(/class="garden\s+still"/u);
    expect(first).toMatch(/class="run"/u);
    expect(/class="garden[^"]*still"/u.test(first)).toBe(true);
    // And nothing in it is drawn by a timer or a glide any more: ticks change nothing, in either world.
    expect(drawn(text, false, 3)).toBe(moving);
  });
});
