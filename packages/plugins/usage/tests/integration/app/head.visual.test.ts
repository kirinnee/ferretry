/** THROWAWAY (never merged): pictures of the Insights head at 390 and 1280, light and dark, and where the first number stands. */
import { describe, it } from 'bun:test';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/head-scene.tsx', from: import.meta.dir, shots: 'HEAD' });
const LOOKS = [{ name: 'light', query: 'theme=studio-light', scheme: 'light' }, { name: 'dark', query: 'theme=studio-dark', scheme: 'dark' }] as const;

for (const width of [390, 1_280] as const)
  for (const look of LOOKS)
    describe(`head ${String(width)} ${look.name}`, () => {
      it('head, mark, options', () =>
        scene.open({ width, height: 900, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}`);
          await page.waitForSelector('header');
          await page.waitForSelector('.fy-together__num', { timeout: 30_000 });
          await settled(page);
          const m = await page.evaluate(() => {
            const head = (document.querySelector('[data-insights-head]') ?? document.querySelector('header')) as HTMLElement;
            const num = document.querySelector('.fy-together__num') as HTMLElement;
            return { mode: head.getAttribute('data-insights-head') ?? 'old', headBottom: Math.round(head.getBoundingClientRect().bottom), firstNumberTop: Math.round(num.getBoundingClientRect().top + window.scrollY), sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
          });
          console.log(`FIRSTNUM ${String(width)} ${look.name} ${JSON.stringify(m)}`);
          await run.shot(page, `ins-${String(width)}-${look.name}-1-head`);
          const button = page.locator('[data-view-options]');
          if ((await button.count()) === 0) return;
          await button.click();
          await page.waitForSelector('[data-view-options-body]');
          await settled(page);
          await run.shot(page, `ins-${String(width)}-${look.name}-2-options-open`);
          await page.locator('[data-segment="cool"]').first().click();
          await page.keyboard.press('Escape');
          await settled(page);
          await page.waitForSelector('[data-view-options-mark]');
          await run.shot(page, `ins-${String(width)}-${look.name}-3-with-mark`);
        }));
    });
