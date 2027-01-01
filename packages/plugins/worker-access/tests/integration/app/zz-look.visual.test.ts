import { mkdirSync } from 'node:fs';
import { expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: './fixtures/zz-look-scene.tsx', from: import.meta.dir });
mkdirSync('/tmp/wc-look', { recursive: true });
for (const width of [390, 1280] as const)
  for (const view of ['card', 'refused', 'panel'])
    it(`${view} ${width}`, () =>
      scene.open({ width, scheme: width === 390 ? 'light' : 'dark' }, async (page, run) => {
        await run.goto(`/?theme=${width === 390 ? 'studio-light' : 'studio-dark'}&view=${view}`);
        await page.waitForTimeout(600);
        for (const each of await page.locator('summary').all()) await each.click();
        await page.waitForTimeout(300);
        if (view === 'refused') { await page.getByText('Allow with passkey').click(); await page.waitForTimeout(500); }
        console.log('ends', view, width, await page.evaluate(() => { const c = document.querySelector('[data-worker-ask]'); return c === null ? '' : JSON.stringify([...c.querySelectorAll('dl, li')].map(e => Math.round(e.getBoundingClientRect().bottom - c.getBoundingClientRect().top))); }));
        await page.screenshot({ path: `/tmp/wc-look/${view}-${width}.png`, fullPage: true });
        const over = await page.evaluate(() => [...document.querySelectorAll('main *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).map(e => e.tagName + ' ' + (e.textContent ?? '').slice(0, 40)).slice(0, 5));
        console.log(view, width, 'side', await page.evaluate(() => document.documentElement.scrollWidth), 'over', JSON.stringify(over), 'errors', JSON.stringify(run.errors));
        const small = await page.evaluate(() => [...document.querySelectorAll('main button')].map(e => `${e.textContent}:${Math.round(e.getBoundingClientRect().height)}`));
        console.log('heights', JSON.stringify(small));
        expect(over).toEqual([]);
      }));
