import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { type ListOnPage, useListOfNow } from '../../../src/home/list-of-now.ts';
import { interact, mount } from '../../support/dom.ts';

const MIN = 60_000;
const real = globalThis.setInterval;
let looks: (() => void)[] = [];
beforeEach(() => {
  looks = [];
  globalThis.setInterval = ((look: () => void, every: number) => {
    if (every !== 30_000) return real(look, every);
    looks.push(look);
    return 0;
  }) as never;
});
afterEach(() => {
  globalThis.setInterval = real;
  Reflect.deleteProperty(document, 'visibilityState');
});

/** A page with a list read at 0, whose reads answer or fail by hand; `pass` lets time go by and the page look at its clock. */
const page = async (start: ListOnPage = { readAt: 0 }) => {
  const world = { at: 0, reads: 0, down: false, draws: 0, quiet: [] as boolean[], list: start };
  let draw: () => void = () => undefined;
  function Page() {
    world.draws += 1;
    const [, again] = useState(0);
    draw = () => again(count => count + 1);
    useListOfNow(
      world.list,
      async call => {
        world.reads += 1;
        world.quiet.push(call.quiet);
        const leftAt = world.at;
        if (world.down) throw new Error('down');
        world.list = { readAt: leftAt };
        draw();
      },
      () => world.at,
    );
    return null;
  }
  const view = await mount(<Page />);
  const pass = async (ms: number) => {
    world.at += ms;
    await interact(async () => {
      for (const look of looks) look();
      await Promise.resolve();
    });
    return world.reads;
  };
  const tab = async (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
    return world.reads;
  };
  return { world, pass, tab, unmount: () => view.unmount(), redraw: () => interact(() => draw()) };
};

describe('a page left open keeps its list of now', () => {
  test('reads once when the list is 15 minutes old, quietly, and again 15 minutes after that read', async () => {
    const p = await page();
    expect(await p.pass(15 * MIN - 1)).toBe(0);
    expect(await p.pass(1)).toBe(1);
    expect(await p.pass(30_000)).toBe(1);
    expect(await p.pass(14 * MIN)).toBe(1);
    expect(await p.pass(30_000)).toBe(2);
    expect(p.world.quiet).toEqual([true, true]);
    await p.unmount();
  });

  test('draws again every half minute without a read, with one timer however often the page is drawn', async () => {
    const p = await page();
    const before = p.world.draws;
    expect(await p.pass(30_000)).toBe(0);
    expect(p.world.draws).toBeGreaterThan(before);
    await p.redraw();
    await p.redraw();
    expect(looks).toHaveLength(1);
    await p.unmount();
  });

  test('tries a failed read again a minute later, not sooner and not in a circle', async () => {
    const p = await page();
    p.world.down = true;
    expect(await p.pass(15 * MIN)).toBe(1);
    expect(await p.pass(30_000)).toBe(1);
    expect(await p.pass(30_000)).toBe(2);
    expect(await p.pass(30_000)).toBe(2);
    p.world.down = false;
    expect(await p.pass(30_000)).toBe(3);
    expect(await p.pass(5 * MIN)).toBe(3);
    await p.unmount();
  });

  test('a first read that failed is tried again a minute later, and one that is still out is not', async () => {
    const failed = await page({ failedAt: 0 });
    expect(await failed.pass(30_000)).toBe(0);
    expect(await failed.pass(30_000)).toBe(1);
    await failed.unmount();
    looks = [];
    const out = await page({});
    expect(await out.pass(20 * MIN)).toBe(0);
    await out.unmount();
  });

  test('asks nothing while the tab is hidden, and at once when it is shown again', async () => {
    const p = await page();
    expect(await p.tab('hidden')).toBe(0);
    expect(await p.pass(40 * MIN)).toBe(0);
    expect(await p.tab('visible')).toBe(1);
    await p.unmount();
  });
});
