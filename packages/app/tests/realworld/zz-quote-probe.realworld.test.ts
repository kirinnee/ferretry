import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTEPROBE',
});

describe('probe: when does the quote bar come', () => {
  for (let run = 0; run < 30; run++)
    it(`390 run ${String(run)}`, () =>
      scene.open({ width: 390, height: 844, scheme: 'dark' }, async (page, r) => {
        await r.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        await page.locator('.fy-composer-input-layer .fy-live-editor').click();
        await page.keyboard.type('> a quoted line');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('# a big heading');
        const t0 = Date.now();
        const seen: string[] = [];
        for (let i = 0; i < 15; i++) {
          const s = await page.evaluate(() => {
            const q = document.querySelector<HTMLElement>('.fy-composer-input-layer .fy-live-editor [data-block="quote"]');
            return q === null ? 'noquote' : getComputedStyle(q).borderLeftWidth;
          });
          seen.push(`${String(Date.now() - t0)}ms:${s}`);
          await page.waitForTimeout(100);
        }
        process.stdout.write(`PROBE ${String(run)}: ${seen.filter((x, i) => i === 0 || x.split(':')[1] !== seen[i - 1]?.split(':')[1]).join(' ')}\n`);
        if (seen[seen.length - 1]?.endsWith('noquote') === true) {
          const dump = await page.evaluate(() => {
            const e = document.querySelector<HTMLElement>('.fy-composer-input-layer .fy-live-editor');
            return JSON.stringify({ html: e?.innerHTML.slice(0, 400), text: e?.innerText, focused: document.activeElement === e });
          });
          process.stdout.write(`NOQUOTE ${String(run)}: ${dump}\n`);
        }
        expect(seen.length).toBe(15);
      }));
});
