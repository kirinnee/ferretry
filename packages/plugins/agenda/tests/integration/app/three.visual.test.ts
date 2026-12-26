import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'INBOX' });
for (const [width, height] of [[390, 844], [360, 640]] as const)
  for (const theme of ['theme=watercolour-light&style=paint', 'theme=studio-dark'])
    it(`three proofs ${width} ${theme}`, () =>
      scene.open({ width, height, scheme: 'light' } as never, async (page, run) => {
        await run.goto(`/?${theme}&full=1&place=inbox`);
        await page.waitForSelector('[data-place-group="requests"]');
        await settled(page);
        const m = await page.evaluate(() => {
          const all = [...document.querySelectorAll('.fy-inbox-head [data-inbox-filter], .fy-inbox-head [data-search-toggle], .fy-inbox-head [data-agenda-more]')].map(e => e.getBoundingClientRect());
          const f = document.querySelector('.fy-inbox-head__filters') as HTMLElement;
          return { touch: navigator.maxTouchPoints, w: innerWidth, head: document.querySelector('.fy-inbox-head')?.getBoundingClientRect().height, middles: [...new Set(all.map(r => Math.round(r.top + r.height / 2)))], n: all.length, low: Math.min(...all.map(r => r.height)), words: [...document.querySelectorAll('[data-inbox-filter]')].map(e => e.textContent), filters: [f.clientWidth, f.scrollWidth, f.dataset.more], page: document.documentElement.scrollWidth, list: Math.round(document.querySelector('[data-place-group="requests"]')?.getBoundingClientRect().top ?? -1) };
        });
        console.log('THREE line ' + width + ' ' + JSON.stringify(m));
        await run.shot(page, `three-${width}-${theme.includes('paint') ? 'paint' : 'dark'}`);
        expect(m.middles.length).toBe(1); expect(m.n).toBe(6); expect(m.head ?? 99).toBeLessThanOrEqual(50); expect(m.page).toBeLessThanOrEqual(width);
        // the last filter can be reached by sliding the line
        await page.locator('[data-inbox-filter="done"]').tap(); await page.waitForSelector('[data-ask="A30"]');
        await page.locator('[data-inbox-filter="needs"]').tap(); await page.waitForSelector('[data-ask="A1"]');
        const opened = () => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened.join(','));
        await page.locator('[data-ask="A3"] [data-request-open]').tap();
        console.log('THREE request ' + width + ' ' + (await opened())); expect(await opened()).toBe('A3');
        await page.locator('[data-ask="A1"] .fy-ask-row__more').tap();
        await page.locator('[data-menu-key="topic"]').tap(); await page.waitForTimeout(400);
        console.log('THREE topic by menu ' + width + ' ' + (await opened())); expect(await opened()).toBe('A3,A40');
        await page.locator('[data-search-toggle]').tap(); await page.locator('[data-place-search] input').fill('phone');
        await page.locator('[data-hit="ask:A41"] button').first().tap(); await page.waitForTimeout(300);
        console.log('THREE topic with no item by search ' + width + ' ' + (await opened())); expect(await opened()).toBe('A3,A40,A41');
        if ((await page.locator('[data-search-filter="state:closed"]').count()) === 0) { await page.locator('[data-search-toggle]').tap(); await page.locator('[data-place-search] input').fill('old'); }
        await page.locator('[data-search-filter="state:closed"]').tap();
        await page.locator('[data-hit="ask:A42"] button').first().tap(); await page.waitForTimeout(300);
        console.log('THREE archived topic by search ' + width + ' ' + (await opened())); expect(await opened()).toBe('A3,A40,A41,A42');
        expect(run.errors).toEqual([]);
      }));
