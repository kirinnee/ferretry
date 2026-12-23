import { describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: 'fixtures/zz-ask-cards-scene.tsx', from: import.meta.dir });
const OUT = process.env.W3_OUT ?? '/tmp/work3-shots';
mkdirSync(OUT, { recursive: true });
const NAMES: Record<string, string> = {
  a: 'a-watch-pending', b: 'b-watch-approved-no-folder', c: 'c-watch-unreadable',
  d: 'd-held-readable', e: 'e-held-sent-unreadable', f: 'f-held-unknown-write', g: 'g-watch-bidi',
};
const metrics: unknown[] = [];

for (const state of Object.keys(NAMES))
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      describe(`${NAMES[state]} ${width} ${scheme}`, () => {
        it('draws', () =>
          scene.open({ width, scheme }, async (page, run) => {
            await run.goto(`/?theme=studio-${scheme}&state=${state}`);
            await page.waitForSelector('[data-ask-card]:not([data-watch-state="reading"]):not([data-held-state="reading"])', { timeout: 30_000 });
            if (state === 'e' || state === 'f') {
              await page.fill('[data-held-words]', 'try the cedar plan');
              await page.click('[data-held-choice="more-rounds"]');
              await page.waitForSelector('[data-held-state="unreadable"]', { timeout: 30_000 });
            }
            await page.waitForTimeout(300);
            const m = await page.evaluate(() => {
              const root = document.querySelector('[data-ask-card]') as HTMLElement;
              const box = root.getBoundingClientRect();
              const small = [...root.querySelectorAll<HTMLElement>('button, textarea, a')].map(el => {
                const r = el.getBoundingClientRect();
                return { tag: el.tagName, text: (el.textContent ?? '').trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height) };
              });
              const colour = (el: Element) => getComputedStyle(el).color + ' on ' + getComputedStyle(el).backgroundColor;
              const esc = [...root.querySelectorAll('[data-escape]')].map(e => ({ text: e.textContent, style: colour(e), border: getComputedStyle(e).borderColor }));
              return {
                sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                card: { w: Math.round(box.width), h: Math.round(box.height), bg: getComputedStyle(root).backgroundColor, border: getComputedStyle(root).borderColor, radius: getComputedStyle(root).borderRadius },
                pageBg: getComputedStyle(document.body).backgroundColor,
                small, esc,
                text: root.textContent,
              };
            });
            // keyboard focus ring: Tab to the first control and read its outline
            await page.keyboard.press('Tab');
            const ring = await page.evaluate(() => {
              const el = document.activeElement as HTMLElement | null;
              if (el === null || el === document.body) return null;
              const s = getComputedStyle(el);
              return { tag: el.tagName, text: (el.textContent ?? '').trim().slice(0, 20), outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`, shadow: s.boxShadow };
            });
            const file = `${NAMES[state]}-${width}-${scheme}`;
            await page.screenshot({ path: join(OUT, `${file}.jpg`), type: 'jpeg', quality: 85, fullPage: true });
            metrics.push({ file, ...m, ring });
            writeFileSync(join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 1));
            if (run.errors.length > 0) console.log('PAGE ERRORS', file, run.errors);
          }));
      });
