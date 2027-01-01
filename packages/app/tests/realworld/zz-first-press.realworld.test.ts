// A throwaway look, never committed: which button over the chat takes the FIRST tap while an item, or the list of them, is open (390, touch).
import { describe, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(400_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'FIRSTPRESS',
});
interface Spot { readonly name: string; readonly x: number; readonly y: number; readonly top: string; readonly inert: boolean }
const spots = (page: Page): Promise<Spot[]> =>
  page.evaluate(() => {
    const out: { name: string; x: number; y: number; top: string; inert: boolean }[] = [];
    for (const b of document.querySelectorAll<HTMLElement>('button, a[href], [role="tab"]')) {
      if (b.closest('[data-agenda-drawer], .fy-overlay, .fy-drawer') !== null) continue;
      const r = b.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      if (r.width < 8 || r.height < 8 || x < 0 || x > innerWidth || y < 0 || y > innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      const top = hit === null ? 'nothing' : b.contains(hit) ? 'ITSELF' : `${hit.tagName.toLowerCase()}.${String(hit.getAttribute('class') ?? '').slice(0, 40)}`;
      out.push({ name: (b.getAttribute('aria-label') ?? b.textContent ?? '').trim().slice(0, 44), x, y, top, inert: b.closest('[inert]') !== null });
    }
    return out;
  });
const state = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const open = [...document.querySelectorAll('[role="dialog"], [role="menu"], [data-context-menu], [aria-expanded="true"]')]
      .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.closest('[inert]') === null; })
      .map(e => `${e.getAttribute('role') ?? 'x'}:${(e.getAttribute('aria-label') ?? '').slice(0, 30)}`);
    const sel = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(e => (e.textContent ?? '').trim().slice(0, 14));
    return JSON.stringify({ path: location.pathname + location.search, open, sel, focus: (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? '').slice(0, 30) });
  });
describe('first press', () => {
  for (const safari of [false, true])
    for (const asks of [1, 3])
      it(`asks ${asks} safari ${safari}`, () =>
        scene.open({ width: 390, height: 844, scheme: 'dark' }, async (page, run) => {
          if (safari) await page.addInitScript(() => { delete (window as unknown as { CloseWatcher?: unknown }).CloseWatcher; });
          const cdp = await page.context().newCDPSession(page);
          await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
          const tap = async (x: number, y: number): Promise<void> => {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
            await page.waitForTimeout(70);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          };
          const start = async (open: boolean): Promise<void> => {
            await run.goto(`/d/ws/ferrets/zoe/chat?asks=${asks}`);
            await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
            await page.waitForSelector('[data-agenda-line]', { timeout: 60_000 });
            await settled(page, { within: 30_000 });
            if (!open) return;
            await page.locator('[data-agenda-line]').click();
            await page.waitForSelector(asks === 1 ? '.fy-overlay' : '[data-agenda-drawer]', { timeout: 30_000 });
            await settled(page, { within: 30_000 });
          };
          const tag = `FP asks=${asks} safari=${safari}`;
          await start(true);
          await run.shot(page, `open-${asks}-${safari}`);
          const all = await spots(page);
          const what = await state(page);
          console.log(tag, 'OPEN', what);
          for (const s of all) console.log(tag, 'SPOT', s.name, `| ${Math.round(s.x)},${Math.round(s.y)} | top: ${s.top} | inert ${s.inert}`);
          for (const s of all.filter(each => each.y < 620)) {
            await start(true);
            await tap(s.x, s.y);
            await page.waitForTimeout(700);
            const withOpen = await state(page);
            await start(false);
            await tap(s.x, s.y);
            await page.waitForTimeout(700);
            console.log(tag, 'TAP', s.name, '\n   over it:', withOpen, '\n   without:', await state(page));
          }
        }));
});
