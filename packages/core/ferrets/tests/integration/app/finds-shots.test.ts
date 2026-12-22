/** Scratch pictures of the conflict view in a side pane (never merged). FY_FINDS_SHOTS_DIR keeps `<scene>-<scheme>.png`. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/finds-scene.tsx', from: import.meta.dir, shots: 'FINDS' });
const SCHEMES = ['light', 'dark'] as const;

const toConflict = async (page: Page, run: { goto: (p: string) => Promise<void> }, theme: string, pane: number) => {
  await run.goto(`/?theme=${theme}&conflict=1&pane=${pane}`);
  await page.waitForSelector('[aria-label^="Open file server.ts"]', { timeout: 10_000 });
  await page.locator('[aria-label^="Open file server.ts"]').first().click();
  await page.waitForSelector('.kt-fs-code');
  await settled(page);
  await page.locator('[data-fs-edit]').click();
  await page.waitForSelector('.cm-content');
  await page.waitForTimeout(600);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('// TODO: reject bodies above MAX_BODY\n');
  await page.waitForTimeout(300);
  await page.locator('[data-fs-save]').click();
  await page.waitForSelector('[data-conflict-mine]');
  await page.waitForSelector('.kt-fs-merge');
  await page.waitForTimeout(1500);
  await settled(page);
};
const widthOf = (page: Page) =>
  page.evaluate(() => Math.round((document.querySelector('.kt-fs-merge') as HTMLElement).getBoundingClientRect().width));
const columns = (page: Page) => page.evaluate(() => document.querySelectorAll('.cm-mergeViewEditor').length);
const resizeTo = async (page: Page, px: number) => {
  await page.evaluate(width => {
    (document.getElementById('pane') as HTMLElement).style.width = `${width}px`;
  }, px);
  await page.waitForTimeout(1500);
  await settled(page);
};

for (const scheme of SCHEMES)
  describe(`finds ${scheme}`, () => {
    it('conflict in a 380 px pane, then expanded, then back', () =>
      scene.open({ width: 1280, scheme }, async (page, run) => {
        await toConflict(page, run, `studio-${scheme}`, 380);
        console.log('FACT', scheme, 'narrow pane', await widthOf(page), 'columns', await columns(page));
        await run.shot(page, `conflict-380-${scheme}`);
        await page.locator('[data-conflict-merge]').click();
        await page.waitForSelector('[data-conflict-save-merged]');
        await page.waitForTimeout(1500);
        await settled(page);
        await run.shot(page, `merge-380-${scheme}`);
        await resizeTo(page, 960);
        console.log('FACT', scheme, 'expanded pane', await widthOf(page), 'columns', await columns(page));
        console.log(
          'FACT',
          scheme,
          'typed kept',
          await page.evaluate(() => document.querySelector('.kt-fs-merge')?.textContent?.includes('TODO: reject bodies') ?? false),
        );
        console.log(
          'FACT',
          scheme,
          'arrow names',
          await page.evaluate(() =>
            [...document.querySelectorAll('.cm-merge-revert button')].map(b => b.getAttribute('aria-label')).join('|'),
          ),
        );
        await run.shot(page, `merge-expanded-${scheme}`);
        await resizeTo(page, 380);
        console.log('FACT', scheme, 'back narrow', await widthOf(page), 'columns', await columns(page));
      }));
    it('conflict in a wide pane from the start', () =>
      scene.open({ width: 1280, scheme }, async (page, run) => {
        await toConflict(page, run, `studio-${scheme}`, 960);
        console.log('FACT', scheme, 'wide from the start', await widthOf(page), 'columns', await columns(page));
        await run.shot(page, `conflict-expanded-${scheme}`);
      }));
  });
