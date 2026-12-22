/**
 * New ferret on a machine with projects and no ferret history, on a phone: the projects are listed, picking one fills the Works in
 * field, and the start is exact. This is the page's ONE browser test, so it also holds what only a browser can see: Start is inside
 * the window with no scrolling, the three pickers share left edge, right edge and height, Runtime sits below them across the same
 * edges, the page title is read once (the top bar's), and nothing scrolls sideways.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const must = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new Error(`expected ${what}`);
  return value;
};

const scene = visualScene({ entry: 'fixtures/new-ferret-projects-scene.tsx', from: import.meta.dir });
const phone = { width: 390, scheme: 'light' } as const;
const FOLDER = '#fy-new-ferret-folder';
const ROWS = '[data-new-ferret-project-row]';
/** The row of three, one height; Runtime is a full-width field BELOW it (even typed) and shares the row's edges. */
const PICKERS = ['#fy-new-ferret-folder', '#fy-new-ferret-model', '#fy-new-ferret-mode'] as const;
const RUNTIME = '#fy-new-ferret-runtime';
const PHONE_HEIGHT = 844;

describe('New ferret with projects and no ferret history (phone)', () => {
  it('lists the projects, picking one fills the Folder box, and the start sends it exactly', async () => {
    await scene.open(phone, async (page, run) => {
      await run.goto('/?theme=studio-light');
      await page.waitForSelector(FOLDER);
      await settled(page);
      expect(await page.locator(ROWS).count(), 'two projects, two rows').toBe(2);
      const body = await page.evaluate(() => document.body.innerText);
      expect(body, 'the old picker copy is gone').not.toContain(
        'No ferret on this daemon has been started in a folder yet',
      );
      expect(body, 'the page draws no folder box of its own beside the panel').not.toContain('No recent folders');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      ).toBe(true);
      // Start is where a thumb finds it without scrolling anything, and the page has not been scrolled.
      const start = must(await page.getByRole('button', { name: 'Start ferret' }).boundingBox(), 'the Start button');
      expect(start.y, 'Start is not above the window').toBeGreaterThanOrEqual(0);
      expect(start.y + start.height, 'Start is inside the window').toBeLessThanOrEqual(PHONE_HEIGHT);
      expect(
        await page.evaluate(
          () => (document.scrollingElement?.scrollTop ?? 0) + (document.querySelector('main')?.scrollTop ?? 0),
        ),
        'nothing was scrolled to get there',
      ).toBe(0);
      // The pickers are one column on a phone: the same left edge, the same right edge and the same height.
      const boxes = await Promise.all(
        PICKERS.map(async selector => must(await page.locator(selector).boundingBox(), selector)),
      );
      const spread = (values: readonly number[]): number => Math.max(...values) - Math.min(...values);
      expect(spread(boxes.map(box => box.x)), 'one left edge').toBeLessThanOrEqual(1);
      expect(spread(boxes.map(box => box.x + box.width)), 'one right edge').toBeLessThanOrEqual(1);
      expect(spread(boxes.map(box => box.height)), 'one height').toBeLessThanOrEqual(1);
      // Runtime is the field below them, across the same edges (here its typed spelling: no picker is contributed).
      const runtime = must(await page.locator(RUNTIME).boundingBox(), RUNTIME);
      const row = boxes.at(0);
      expect(runtime.y, 'Runtime is below the row').toBeGreaterThan(
        Math.max(...boxes.map(box => box.y + box.height)) - 1,
      );
      expect(Math.abs(runtime.x - (row?.x ?? 0)), 'Runtime shares the left edge').toBeLessThanOrEqual(1);
      expect(
        Math.abs(runtime.x + runtime.width - ((row?.x ?? 0) + (row?.width ?? 0))),
        'and the right edge',
      ).toBeLessThanOrEqual(1);
      // A phone rule once cut the prompt box to one line: it stays a box a few lines can be written in.
      const prompt = must(await page.locator('#fy-new-ferret-prompt').boundingBox(), 'the prompt box');
      expect(prompt.height, 'the prompt box is at least 120px tall').toBeGreaterThanOrEqual(120);
      // The top bar already says "New ferret": the page's own heading is there for a screen reader only.
      const heading = must(await page.locator('#new-ferret-heading').boundingBox(), 'the heading');
      expect(Math.max(heading.width, heading.height), 'no visible title under the top bar').toBeLessThanOrEqual(1);
      // Picking project 2 fills the box with its folder, exactly as registered (it ends in a space).
      await page.locator(ROWS).nth(1).click();
      expect(await page.locator(FOLDER).inputValue()).toBe('/fake/p2 ');
      await page.fill('#fy-new-ferret-runtime', 'claude-auto-loge');
      await page.fill('#fy-new-ferret-prompt', 'Port the page');
      // The runtime named a login with a model catalog: its select box and ONE quiet line (never a second row) now stand there.
      await page.waitForSelector('[data-live-model-list]');
      expect(await page.locator('[data-live-model-list]').count(), 'one quiet line under the model').toBe(1);
      await page.getByRole('button', { name: 'Start ferret' }).click();
      await page.waitForFunction(() => (window as unknown as { __navigated: string[] }).__navigated.length > 0);
      const starts = await page.evaluate(() =>
        (
          window as unknown as {
            __calls: { route: string; headers?: Record<string, string>; body: { folder?: string } }[];
          }
        ).__calls.filter(call => call.route === 'POST /v1/ferrets'),
      );
      expect(starts, 'one start').toHaveLength(1);
      expect(starts[0]?.body.folder, 'the registered path, untrimmed').toBe('/fake/p2 ');
      expect(starts[0]?.headers?.['x-fy-request-id'] ?? '', 'a request id travels with the start').not.toBe('');
      expect(run.errors).toEqual([]);
    });
    // The same page at the same width with a MOUSE (no 44px touch floor): the quiet lines must not pull the fields together. The pull
    // follows the link's own floor, not the width, so the gap from a quiet line to the next label is the same as with a finger.
    await scene.open(
      phone,
      async (page, run) => {
        await run.goto('/?theme=studio-light');
        await page.waitForSelector(FOLDER);
        await settled(page);
        await page.fill('#fy-new-ferret-runtime', 'claude-auto-loge');
        await page.waitForSelector('[data-live-model-list]');
        const line = must(await page.locator('[data-live-model-list]').boundingBox(), 'the model line');
        const next = must(await page.locator('label[for="fy-new-ferret-mode"]').boundingBox(), 'the Mode label');
        expect(
          next.y - (line.y + line.height),
          'from the quiet line to the next label, at least 12px',
        ).toBeGreaterThanOrEqual(12);
        expect(run.errors).toEqual([]);
      },
      { context: { hasTouch: false, isMobile: false } },
    );
  });
});
