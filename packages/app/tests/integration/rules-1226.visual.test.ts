/** THROWAWAY (burrell, 2026-12-26): the ferret's rules panel, shut and open, Paint dark and light. Not part of any branch. */
import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const host = visualScene({ entry: scene, shots: 'RULES1226' });
beforeAll(async () => {
  await sharedChromium();
}, 400_000);
const OUT = process.env.FY_RULES1226_SHOTS_DIR ?? '/tmp';
const CELLS: Array<readonly [number, 'light' | 'dark']> = [[390, 'dark'], [1280, 'dark'], [390, 'light'], [1280, 'light']];
describe('rules panel', () => {
  for (const [width, mode] of CELLS)
    it.concurrent(`${width} paint ${mode}`, async () => {
      await host.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/d/ws/ferrets/zoe/chat?style=paint&palette=watercolour&mode=${mode}`);
        await page.waitForSelector('[data-ferret-rules]', { timeout: 60_000 });
        await settled(page);
        const look = await page.evaluate(() => ({ ...document.documentElement.dataset }));
        if (look.style !== 'paint' || look.mode !== mode) throw new Error('the look is not Paint ' + mode + ': ' + JSON.stringify(look));
        const rect = await page.evaluate(() => {
          const b = document.querySelector('[data-ferret-rules]')?.getBoundingClientRect();
          return b === undefined ? null : { top: Math.round(b.top), h: Math.round(b.height), w: Math.round(b.width) };
        });
        appendFileSync(`${OUT}/rules.jsonl`, JSON.stringify({ width, mode, look, shut: rect }) + '\n');
        await run.shot(page, `rules-${width}-${mode}-1-shut`);
        await page.click('[data-rules-toggle]');
        await page.waitForSelector('[data-rule]');
        await settled(page);
        const open = await page.evaluate(() => ({ panel: Math.round((document.querySelector('[data-ferret-rules]')?.getBoundingClientRect().height ?? 0) * 10) / 10, rules: [...document.querySelectorAll('[data-rule]')].map(r => Math.round(r.getBoundingClientRect().height * 10) / 10), buttons: [...document.querySelectorAll('[data-rule] button')].slice(0, 2).map(b => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }) }));
        appendFileSync(`${OUT}/rules.jsonl`, JSON.stringify({ width, mode, open }) + '\n');
        await run.shot(page, `rules-${width}-${mode}-2-open`);
        if (width === 390) {
          for (const id of ['R1', 'R5']) {
            await page.click(`[data-rule="${id}"] [data-rule-more]`);
            await page.waitForSelector('[role="menu"]');
            await settled(page);
            const menu = await page.evaluate(() => {
              const m = document.querySelector('[role="menu"]')?.getBoundingClientRect();
              return m === undefined ? null : { top: Math.round(m.top), bottom: Math.round(m.bottom), left: Math.round(m.left), right: Math.round(m.right), vh: window.innerHeight, vw: window.innerWidth, items: [...document.querySelectorAll('[role="menuitem"]')].map(i => (i.textContent ?? '').trim() + ':' + Math.round(i.getBoundingClientRect().height)) };
            });
            appendFileSync(`${OUT}/rules.jsonl`, JSON.stringify({ width, mode, id, menu }) + '\n');
            await run.shot(page, `rules-${width}-${mode}-menu-${id}`);
            if (id === 'R1') {
              await page.keyboard.press('Escape');
              await page.waitForSelector('[role="menu"]', { state: 'detached' });
              await page.click(`[data-rule="R1"] [data-rule-more]`);
              await page.waitForSelector('[role="menu"]');
              await page.click('[role="menuitem"]:has-text("Change R1")');
              await settled(page);
              await page.waitForTimeout(500);
              const focus = await page.evaluate(() => ({ tag: document.activeElement?.tagName ?? null, label: document.activeElement?.getAttribute('aria-label') ?? null }));
              appendFileSync(`${OUT}/rules.jsonl`, JSON.stringify({ width, mode, afterChange: focus }) + '\n');
              await run.shot(page, `rules-${width}-${mode}-after-change`);
              return;
            }
            await page.keyboard.press('Escape');
            await page.waitForSelector('[role="menu"]', { state: 'detached' });
          }
        }
      });
    });
});
