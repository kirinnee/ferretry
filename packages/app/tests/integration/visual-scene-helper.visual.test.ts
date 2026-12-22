/**
 * THE SHARED VISUAL-TEST HELPER (`tests/support/browser/visual-scene.ts`, `visual-cells.ts`): `cells` samples a matrix,
 * `visualScene` owns the server, context and page, `settled` waits for the page to stop changing without waiting on an endless
 * spinner or a long fade. Over a tiny scene (`fixtures/visual-scene-probe.tsx`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { cells, sceneOrigin, settled, sharedChromium, visualScene } from '../support/browser/index.ts';

const MATRIX = [
  { name: '1280-dark', width: 1_280, scheme: 'dark' },
  { name: '390-dark', width: 390, scheme: 'dark' },
  { name: '1280-light', width: 1_280, scheme: 'light' },
  { name: '390-light', width: 390, scheme: 'light' },
] as const;

describe('cells', () => {
  const grid = process.env.FY_VISUAL_GRID;
  beforeEach(() => {
    delete process.env.FY_VISUAL_GRID;
  });
  afterEach(() => {
    if (grid === undefined) delete process.env.FY_VISUAL_GRID;
    else process.env.FY_VISUAL_GRID = grid;
  });

  it('takes the first phone-light and the first desktop-dark row, phone first', () => {
    expect(cells(MATRIX).map(row => row.name)).toEqual(['390-light', '1280-dark']);
  });

  it('takes every row when the nightly grid is asked for', () => {
    process.env.FY_VISUAL_GRID = 'full';
    expect(cells(MATRIX)).toHaveLength(4);
  });

  it('reads a viewport spelled as a name, a number or a size, and a mode for a scheme', () => {
    const rows = [
      { viewport: '1440', mode: 'dark' },
      { viewport: { width: 390 }, mode: 'light' },
    ];
    expect(cells(rows)).toEqual([rows[1], rows[0]]);
  });

  it('gives the nearest row when the list has no phone-light or no desktop-dark row, and never nothing', () => {
    const darkOnly = [
      { width: 390, scheme: 'dark' },
      { width: 1_280, scheme: 'dark' },
    ];
    expect(cells(darkOnly)).toEqual(darkOnly);
    const one = [{ width: 800, scheme: 'light' }];
    expect(cells(one)).toEqual(one);
  });

  it('throws, in sample and in full mode, when two rows of one width and scheme differ in a state it would drop', () => {
    const states = [
      { width: 390, scheme: 'light', state: 'empty' },
      { width: 390, scheme: 'light', state: 'filled' },
      { width: 1_280, scheme: 'dark', state: 'empty' },
    ];
    expect(() => cells(states)).toThrow('call cells() once per state, or name what may be dropped');
    process.env.FY_VISUAL_GRID = 'full';
    expect(() => cells(states)).toThrow('differ in state');
  });

  it('lets a named key be dropped on purpose, and still throws for any other that differs', () => {
    const looks = [
      { name: 'a', height: 800, width: 390, scheme: 'light', look: 'genz' },
      { name: 'b', height: 800, width: 390, scheme: 'light', look: 'studio' },
      { name: 'c', height: 800, width: 1_280, scheme: 'dark', look: 'genz' },
    ];
    expect(cells(looks, { sample: ['look'] }).map(row => row.name)).toEqual(['a', 'c']);
    process.env.FY_VISUAL_GRID = 'full';
    expect(cells(looks, { sample: ['look'] })).toHaveLength(3);
    expect(() => cells(looks)).toThrow('differ in look');
    // A shorter window of the same width (a keyboard open) is a different state, not a label.
    const shorter = [
      { width: 390, height: 844, scheme: 'light' },
      { width: 390, height: 500, scheme: 'light' },
    ];
    expect(() => cells(shorter)).toThrow('differ in height');
    const both = [
      { width: 390, scheme: 'light', look: 'genz', state: 'x' },
      { width: 390, scheme: 'light', look: 'studio', state: 'y' },
    ];
    expect(() => cells(both, { sample: ['look'] })).toThrow('differ in state');
  });

  it('refuses an empty matrix: no cell would run, so the test would pass for nothing', () => {
    expect(() => cells([])).toThrow('empty');
  });
});

describe('visualScene', () => {
  const scene = visualScene({ entry: 'fixtures/visual-scene-probe.tsx', from: import.meta.dir });

  it('opens a cell at its width and scheme, on its own origin only', async () => {
    await scene.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto('/?theme=studio-dark');
      await page.waitForSelector('[data-probe]');
      expect(await page.evaluate(() => window.innerWidth)).toBe(390);
      expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
      const outside = await page.evaluate(() =>
        fetch('https://example.com/').then(
          () => 'reached',
          () => 'blocked',
        ),
      );
      expect(outside).toBe('blocked');
    });
  });

  it('draws the scene on a deep route (scenes open /d/ws/settings/...) and answers 404 for a missing asset', async () => {
    await scene.open({ width: 1_280, scheme: 'light' }, async (page, run) => {
      await run.goto('/d/ws/settings/plugin/tab');
      await page.waitForSelector('[data-probe]');
      expect((await fetch(`${run.origin}/nope.png`)).status).toBe(404);
      expect((await fetch(`${run.origin}/d/ws/settings/plugin/tab`)).status).toBe(200);
    });
  });

  it('closes the context even when the body throws, and names the page errors it saw', async () => {
    const browser = await sharedChromium();
    const before = browser.contexts().length;
    await expect(
      scene.open({ width: 1_280, scheme: 'light' }, async (page, run) => {
        await run.goto('/');
        await page.waitForSelector('[data-probe]');
        throw new Error('the body failed');
      }),
    ).rejects.toThrow('the body failed');
    expect(browser.contexts().length).toBe(before);
  });

  describe('one page for a block', () => {
    const live = scene.page({ width: 1_280, scheme: 'dark' });
    it('is the same page every time it is asked for', async () => {
      const first = await live.get();
      await first.run.goto('/');
      const second = await live.get();
      expect(second.page).toBe(first.page);
      await second.page.waitForSelector('[data-probe]');
    });
  });
});

describe('settled', () => {
  const scene = visualScene({ entry: 'fixtures/visual-scene-probe.tsx', from: import.meta.dir });

  it('finishes a 30 s fade at once and does not wait for an endless spinner', async () => {
    await scene.open({ width: 1_280, scheme: 'light' }, async (page, run) => {
      await run.goto('/');
      await page.waitForSelector('[data-probe-fade]');
      const started = performance.now();
      await settled(page);
      expect(performance.now() - started).toBeLessThan(3_000);
      expect(
        await page.evaluate(() => getComputedStyle(document.querySelector('[data-probe-fade]') as Element).opacity),
      ).toBe('1');
      const running = await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length);
      expect(running, 'the spinner still runs').toBe(1);
    });
  });
  it('waits for content that arrives late, so it is judged with its content', async () => {
    await scene.open({ width: 1_280, scheme: 'light' }, async (page, run) => {
      await run.goto('/?late=400');
      await page.waitForSelector('[data-probe]');
      await settled(page);
      expect(await page.locator('[data-probe-content]').count(), 'the content is drawn once settled returns').toBe(1);
      expect(await page.locator('[data-loading]').count()).toBe(0);
    });
  });

  it('throws, naming what is still loading, when the content never arrives', async () => {
    await scene.open({ width: 1_280, scheme: 'light' }, async (page, run) => {
      await run.goto('/?stuck=1');
      await page.waitForSelector('[data-probe]');
      await expect(settled(page, { within: 600 })).rejects.toThrow(/still loading.*data-loading|div "Loading/s);
    });
  });

  it('throws on a region that stays aria-busy, and returns at once for a test that judges a loading state on purpose', async () => {
    await scene.open({ width: 1_280, scheme: 'light' }, async (page, run) => {
      await run.goto('/?stuck=1&busy=1');
      await page.waitForSelector('[data-probe]');
      await expect(settled(page, { within: 600 })).rejects.toThrow('still loading');
      await settled(page, { loading: true, within: 600 });
    });
  });
});

describe('one scene server for every entry of a process', () => {
  const first = new URL('./fixtures/visual-scene-probe.tsx', import.meta.url).pathname;
  const second = new URL('./fixtures/visual-scene-probe-b.tsx', import.meta.url).pathname;
  const scene = visualScene({ entry: first, server: true });

  it('gives each entry an origin of its own, the same one every time, and draws each entry on its own origin', async () => {
    const [a, b, again] = await Promise.all([sceneOrigin(first), sceneOrigin(second), sceneOrigin(first)]);
    expect(a).not.toBe(b);
    expect(again).toBe(a);
    const browser = await sharedChromium();
    for (const [origin, selector] of [
      [a, '[data-probe]'],
      [b, '[data-probe-b]'],
    ] as const) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.goto(`${origin}/`);
        await page.waitForSelector(selector, { timeout: 30_000 });
      } finally {
        await context.close();
      }
    }
  });

  it('opens a cell of a server scene through visualScene', async () => {
    await scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/');
      await page.waitForSelector('[data-probe]', { timeout: 30_000 });
    });
  });
});
