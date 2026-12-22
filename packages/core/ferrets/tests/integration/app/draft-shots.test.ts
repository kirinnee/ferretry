/** Scratch pictures of a kept draft. FY_DRAFT_APP_SHOTS_DIR keeps `<scene>-<width>-<scheme>.png`. Never merged. */
import { describe, it } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/draft-scene.tsx', from: import.meta.dir, shots: 'DRAFT_APP' });
const dir = process.env.FY_DRAFT_APP_SHOTS_DIR ?? '';
const WIDTHS = [390, 1280] as const;
const SCHEMES = ['light', 'dark'] as const;
const measures: Record<string, unknown> = {};

const audit = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"]')) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30);
      if (box.height < 44) out.push(`h${Math.round(box.height)}x${Math.round(box.width)} ${name}`);
      if (box.right > width + 0.5) out.push(`OVERFLOW right=${Math.round(box.right)} ${name}`);
    }
    return { buttons: out, pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });

for (const width of WIDTHS)
  for (const scheme of SCHEMES) {
    const cell = { width, scheme } as const;
    const theme = `studio-${scheme}`;
    const tag = `${width}-${scheme}`;
    describe(`kept draft ${tag}`, () => {
      it('browse, file, conflict, removed', () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=${theme}&case=same`);
          await page.waitForSelector('[data-draft-offer]', { timeout: 10_000 });
          await settled(page);
          measures[`browse ${tag}`] = await audit(page);
          await run.shot(page, `draft-browse-${tag}`);
          await page.locator('[aria-label^="Open file server.ts"]').first().click();
          await page.waitForSelector('.kt-fs-code');
          await page.waitForSelector('[data-draft-offer]');
          await settled(page);
          measures[`file ${tag}`] = await audit(page);
          await run.shot(page, `draft-file-${tag}`);
          await page.locator('[data-draft-continue]').click();
          await page.waitForSelector('.cm-content');
          await page.waitForTimeout(600);
          await settled(page);
          await run.shot(page, `draft-continued-${tag}`);
          await run.goto(`/?theme=${theme}&case=conflict`);
          await page.waitForSelector('[data-draft-offer]', { timeout: 10_000 });
          await settled(page);
          await run.shot(page, `draft-browse-conflict-${tag}`);
          await page.locator('[data-draft-continue]').click();
          await page.waitForSelector('[data-conflict-mine]');
          await page.waitForSelector('.cm-mergeViewEditor, .cm-deletedChunk, .cm-content');
          await page.waitForTimeout(1200);
          await settled(page);
          await run.shot(page, `draft-conflict-${tag}`);
          await run.goto(`/?theme=${theme}&case=removed`);
          await page.waitForSelector('[data-draft-removed-ok]', { timeout: 10_000 });
          await settled(page);
          await run.shot(page, `draft-removed-${tag}`);
        }));
    });
  }

describe('write measurements', () => {
  it('writes them', () => {
    if (dir === '') return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/measurements.json`, JSON.stringify(measures, null, 2));
  });
});
