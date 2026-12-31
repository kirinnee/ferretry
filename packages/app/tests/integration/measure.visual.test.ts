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
  ['light', 'light', '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&rules=1&theme=studio-light'],
  ['dark', 'dark', '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&rules=1&theme=studio-dark'],
  ['steps', 'light', '/d/ws/agenda/zoe/A1?asks=1&crowd=3&cards=cards-design&rules=1&theme=studio-light'],
] as const;
describe('measure', () => {
  it('measures', async () => {
    for (const [label, mode, path] of PATHS)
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
              stepsRow: document.querySelector('.fy-ask-steps') === null ? 'no' : 'yes:' + Math.round(document.querySelector('.fy-ask-steps')!.getBoundingClientRect().top),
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
          const b = (x: { top: number; h: number } | null) => (x === null ? '-' : x.top + ':' + x.h);
          console.log('MEAS', label, width + 'x' + height, 'kb' + keyboard, 'overlay', b(out.overlay), 'head', b(out.askHead), 'sheet', b(out.askSheet), 'reply', b(out.replyBox), 'chatHead', b(out.ferretHeader), 'tabs', b(out.tabRow), 'strip', b(out.rules), 'steps', out.stepsRow, 'approve', out.approve);
          await run.shot(page, `m-${label}-${width}x${height}-k${keyboard}`);
          if (label === 'light' && width === 390 && keyboard === 0) {
            const inset = await page.evaluate(() => {
              document.documentElement.style.setProperty('--inset-top', '59px');
              document.documentElement.style.setProperty('--inset-bottom', '34px');
              return new Promise<unknown>(done => requestAnimationFrame(() => requestAnimationFrame(() => {
                const r = (s: string) => { const e = document.querySelector(s); return e === null ? null : Math.round(e.getBoundingClientRect().top); };
                const st = document.querySelector('.fy-status');
                const bg = (e: Element | null) => (e === null ? '-' : getComputedStyle(e).backgroundColor);
                const fr = document.querySelector('.fy-frame')?.getBoundingClientRect();
                done({ frame: r('.fy-frame'), frameH: Math.round(fr?.height ?? 0), innerH: innerHeight, ferretHeader: r('[data-ferret-header]'), overlay: r('.fy-overlay__panel'), askHead: r('.fy-ask-head'), status: st === null ? null : { h: Math.round(st.getBoundingClientRect().height), kids: st.childElementCount, html: st.innerHTML.slice(0, 80), pad: getComputedStyle(st).padding, disp: getComputedStyle(st).display }, bgHtml: bg(document.documentElement), bgBody: bg(document.body), bgFrame: bg(document.querySelector('.fy-frame')), bgShell: bg(document.querySelector('.kt-shell')), bodyH: Math.round(document.body.getBoundingClientRect().height), appH: getComputedStyle(document.documentElement).getPropertyValue('--app-h') });
              })));
            });
            console.log('INSET59', JSON.stringify(inset));
            await run.shot(page, 'm-390x844-inset59-' + mode);
          }
          
        });
  });
});
