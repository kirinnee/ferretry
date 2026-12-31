import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(170_000);
const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'MENU_LIST' });
const SIZES = [
  [390, 844, 0],
  [390, 844, 336],
  [757, 800, 0],
  [844, 390, 0],
  [1280, 800, 0],
] as const;
const PATHS = [
  ['light', '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&rules=1&theme=studio-light'],
  ['dark', '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&rules=1&theme=studio-dark'],
] as const;
describe('measure', () => {
  it('measures', async () => {
    for (const [mode, path] of PATHS)
      for (const [width, height, keyboard] of SIZES)
        await scene.open({ width, height: height - keyboard, mode }, async (page, run) => {
          await run.goto(path);
          await page.waitForSelector('#root *');
          await settled(page, { within: 30_000 }).catch(() => {});
          await new Promise(r => setTimeout(r, 1500));
          if (keyboard > 0) await page.locator('textarea, [contenteditable="true"]').first().focus().catch(() => {});
          const out = await page.evaluate(() => {
            const sel = (s: string) => document.querySelector(s);
            const box = (s: string) => {
              const el = sel(s);
              if (el === null) return null;
              const r = el.getBoundingClientRect();
              return { top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width) };
            };
            const scrollers = [...document.querySelectorAll('*')]
              .filter(el => {
                const s = getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return /(auto|scroll)/.test(s.overflowY) && r.height > 80 && el.scrollHeight > el.clientHeight + 4;
              })
              .map(el => ({ tag: el.tagName, cls: String(el.className).slice(0, 50), data: [...el.attributes].filter(a => a.name.startsWith('data-')).map(a => a.name).join(','), h: Math.round(el.getBoundingClientRect().height), top: Math.round(el.getBoundingClientRect().top) }));
            return {
              win: [innerWidth, innerHeight],
              path: location.pathname,
              overlay: box('.fy-overlay__panel'),
              phoneTitle: box('.fy-phone-title'),
              chatMenu: box('[data-chat-menu]'),
              ferretHeader: box('[data-ferret-header]'),
              tabRow: box('[data-phone-tab-row]'),
              askHead: box('.fy-ask-head'),
              askFoot: box('.fy-ask-foot'),
              askSheet: box('.fy-ask-sheet'),
              replyBox: box('[data-ask-reply]'),
              composer: box('[data-composer-send]'),
              rules: box("[data-rules-toggle]"),
              scrollers: scrollers.map(x => `${x.cls.split(' ')[0]}@${x.top}:${x.h}`).join(' '),
              answers: box('[data-item-acts], [data-ask-acts], .fy-ask-acts'),
              approve: [...document.querySelectorAll('button')].filter(b => /Approve|Not now/.test(b.textContent ?? '')).map(b => { const r = b.getBoundingClientRect(); return `${(b.textContent ?? '').slice(0, 12)}@${Math.round(r.top)}`; }).join(' '),
              rulesText: [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /rule you gave|rules you gave/.test(e.textContent ?? '')).map(e => Math.round(e.getBoundingClientRect().top)).join(','),
            };
          });
          console.log('MEASURE', mode, width, height, keyboard, JSON.stringify(out));
          await run.shot(page, `m-${mode}-${width}x${height}-k${keyboard}`);
          if (mode === 'light' && width === 390 && keyboard === 0) {
            const inset = await page.evaluate(() => {
              document.documentElement.style.setProperty('--inset-top', '59px');
              return new Promise<unknown>(done => requestAnimationFrame(() => requestAnimationFrame(() => {
                const r = (s: string) => { const e = document.querySelector(s); return e === null ? null : Math.round(e.getBoundingClientRect().top); };
                done({ frame: r('.fy-frame'), ferretHeader: r('[data-ferret-header]'), overlay: r('.fy-overlay__panel'), askHead: r('.fy-ask-head') });
              })));
            });
            console.log('INSET59', JSON.stringify(inset));
            await run.shot(page, 'm-390x844-inset59-' + mode);
          }
          
        });
  });
});
