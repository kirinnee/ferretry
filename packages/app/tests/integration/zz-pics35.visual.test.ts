/** THROWAWAY (never merged): the new look of the item, dark, 390 first. */
import { beforeAll, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(500_000);
const out = '/home/kirin/runs/marcell-pics35';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
let origin = '';
beforeAll(async () => { origin = sceneHost.origin(); await mkdir(out, { recursive: true }); }, 400_000);
it('pictures', async () => {
  const browser = await sharedChromium();
  for (const theme of ['dark', 'light'] as const) for (const width of [390, 1280]) for (const kind of ['cards-pick', 'gh-while', 'permission', 'merge']) {
    
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, isMobile: phone, colorScheme: theme });
    const tab = await context.newPage();
    try {
      await tab.goto(`${origin}/d/ws/agenda/zoe/A1?asks=1&cards=${kind}&theme=studio-${theme}`);
      await tab.waitForSelector('[data-ask-page]', { timeout: 60_000 });
      await tab.waitForTimeout(1_500); await settled(tab, { within: 20_000 }).catch(() => undefined);
      await tab.screenshot({ path: `${out}/${kind}-${width}-${theme}.png` });
      const facts = await tab.evaluate(() => { const b = (s: string) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r === undefined ? null : [Math.round(r.top), Math.round(r.height), Math.round(r.width)]; }; return { cards: [...document.querySelectorAll('[data-item-card]')].map(e => [e.getAttribute('data-item-card'), e.getAttribute('data-tone'), Math.round(e.getBoundingClientRect().height), getComputedStyle(e).backgroundColor]), tabs: [...document.querySelectorAll('[data-item-tab]')].map(e => e.textContent), now: [...document.querySelectorAll('.fy-now-part__name')].map(e => e.textContent), dock: b('.fy-dock-answers'), page: b('[data-ask-page]'), folds: [...document.querySelectorAll('[data-item-below-toggle]')].map(e => e.textContent), mode: document.documentElement.dataset.mode }; });
      if (kind === 'cards-pick') { await tab.locator('[data-form-field="pick"]').scrollIntoViewIfNeeded(); await tab.locator('[data-form-field="pick"] label').nth(1).click(); await tab.waitForTimeout(300); await tab.screenshot({ path: `${out}/${kind}-${width}-${theme}-picked.png` }); }
      console.log(`PIC ${kind} ${width} ${theme} ${JSON.stringify(facts)}`);
      if (kind === 'cards-spec' && theme === 'dark') {
        await tab.locator('[data-item-card-more]').first().click(); await tab.waitForTimeout(200);
        await tab.screenshot({ path: `${out}/${kind}-${width}-${theme}-more.png` });
        await tab.locator('[data-item-tab]').nth(1).click(); await tab.waitForTimeout(300);
        await tab.screenshot({ path: `${out}/${kind}-${width}-${theme}-tab.png` });
      }
    } catch (error) { console.log(`PIC ${kind} ${width} ${theme} error ${String(error).slice(0, 300)}`); await tab.screenshot({ path: `${out}/${kind}-${width}-${theme}.png` }).catch(() => undefined); }
    await context.close();
  }
});
