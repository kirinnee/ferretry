/** THROWAWAY (never merged): the item's page from the Agenda and inside a chat. */
import { beforeAll, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(500_000);
const out = '/home/kirin/runs/marcell-pics30h';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
let origin = '';
beforeAll(async () => { origin = sceneHost.origin(); await mkdir(out, { recursive: true }); }, 400_000);
it('pictures', async () => {
  const browser = await sharedChromium();
  for (const width of [390, 1280]) for (const kind of ['item-choice']) for (const road of ['agenda', 'chat']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, isMobile: phone, colorScheme: 'light' });
    const tab = await context.newPage();
    if (road === 'chat') await tab.goto(`${origin}/d/ws/agenda/zoe/A1?asks=1&cards=${kind}&theme=studio-light`);
    else { await tab.goto(`${origin}/d/ws/agenda?asks=1&cards=${kind}&theme=studio-light`); await tab.locator('[data-ask="A1"] .fy-ask-row__open').first().click({ timeout: 60_000 }); }
    await tab.waitForSelector('[data-item-overview]', { timeout: 60_000 });
    await tab.waitForTimeout(1_500); await settled(tab, { within: 20_000 }).catch(() => undefined);
    await tab.screenshot({ path: `${out}/${kind}-${width}-${road}.png` });
    const measure = () => tab.evaluate(() => { const b = (s: string) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r === undefined ? null : [Math.round(r.top), Math.round(r.height), Math.round(r.width)]; }; return { head: b('.fy-ask-head'), words: b('.fy-ask-head__words'), overview: b('[data-item-overview]'), need: b('.fy-ask-need, [data-seg="need"]') }; });
    console.log(`PIC ${kind} ${width} ${road} ${JSON.stringify(await measure())}`);
    for (const [n, tag, cls, words] of [['name', 'p', 'fy-ask-page__meta', 'Willow'], ['press', 'button', 'kt-btn', 'Open the new item']] as const) {
      await tab.evaluate(([tag, cls, words]) => { const part = document.createElement(tag); part.className = cls; part.textContent = words; part.dataset.put = ''; document.querySelector('.fy-ask-state')?.append(part); }, [tag, cls, words] as const);
      await tab.waitForTimeout(300);
      await tab.screenshot({ path: `${out}/line-${n}-${width}-${road}.png`, clip: { x: 0, y: 0, width, height: 420 } });
      console.log(`PIC line-${n} ${width} ${road} ${JSON.stringify(await measure())}`);
      await tab.evaluate(() => document.querySelector('[data-put]')?.remove());
    }
    await context.close();
  }
});
