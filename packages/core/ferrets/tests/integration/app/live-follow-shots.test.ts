/** Scratch pictures of an open file following a ferret. FY_LIVE_SHOTS_DIR keeps `<scene>-<width>-<scheme>.png`. Never merged. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/follow-scene.tsx', from: import.meta.dir, shots: 'LIVE' });
const WIDTHS = [390, 1280] as const;
const SCHEMES = ['light', 'dark'] as const;
const V2 = 'b'.repeat(64);
// The ferret's change: line 9 (the constant) and the error text of line 29.
const THEIR_LINE = 'const MAX_BODY = 2_097_152; // 2 MiB, raised by the ferret';

const open = async (page: Page, run: { goto: (p: string) => Promise<void> }, query: string): Promise<void> => {
  await run.goto(query);
  await page.waitForSelector('[aria-label^="Open file server.ts"]', { timeout: 10_000 });
  await page.locator('[aria-label^="Open file server.ts"]').first().click();
  await page.waitForSelector('.kt-fs-code');
  await settled(page);
};
/** What the ferret writes: the file as it was with one line changed. */
const ferretWrites = async (page: Page, from: string, to: string): Promise<void> => {
  await page.evaluate(
    ([a, b, version]) => {
      const w = window as unknown as { __file: string; __setDisk: (c: string, v: string) => void };
      w.__setDisk(w.__file.replace(a as string, b as string), version as string);
    },
    [from, to, V2],
  );
};

for (const width of WIDTHS)
  for (const scheme of SCHEMES) {
    const cell = { width, scheme } as const;
    const theme = `studio-${scheme}`;
    const tag = `${width}-${scheme}`;
    describe(`live follow ${tag}`, () => {
      it('reading: updated', () =>
        scene.open(cell, async (page, run) => {
          await open(page, run, `/?theme=${theme}`);
          await ferretWrites(page, 'const MAX_BODY = 1_048_576; // 1 MiB', THEIR_LINE);
          await page.waitForSelector('[data-follow-updated]', { timeout: 30_000 });
          await settled(page);
          await run.shot(page, `read-updated-${tag}`);
        }));
      it('editing: merged', () =>
        scene.open(cell, async (page, run) => {
          await open(page, run, `/?theme=${theme}`);
          await page.locator('[data-fs-edit]').click();
          await page.waitForSelector('.cm-content');
          await page.locator('.cm-content').click();
          await page.keyboard.press('Control+End');
          await page.keyboard.type('// TODO: reject bodies above MAX_BODY\n');
          await ferretWrites(page, 'const MAX_BODY = 1_048_576; // 1 MiB', THEIR_LINE);
          await page.waitForSelector('[data-follow-followed="merged"]', { timeout: 30_000 });
          await page.waitForTimeout(150);
          await run.shot(page, `edit-merged-${tag}`);
        }));
      it('editing: the same lines', () =>
        scene.open(cell, async (page, run) => {
          await open(page, run, `/?theme=${theme}`);
          await page.locator('[data-fs-edit]').click();
          await page.waitForSelector('.cm-content');
          // The person edits the very line the ferret changes.
          await page.getByText('const MAX_BODY').first().click();
          await page.keyboard.press('End');
          await page.keyboard.type(' // mine');
          await ferretWrites(page, 'const MAX_BODY = 1_048_576; // 1 MiB', THEIR_LINE);
          await page.waitForSelector('[data-follow-overlap]', { timeout: 30_000 });
          await settled(page);
          await run.shot(page, `same-lines-${tag}`);
        }));
    });
  }
