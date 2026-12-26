/** THROWAWAY (burrell, 2026-12-26): the chat's agenda list and a Request's grey line, Paint dark. Not part of any branch. */
import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const host = visualScene({ entry: scene, shots: 'SUN1226' });
beforeAll(async () => {
  await sharedChromium();
}, 400_000);
const OUT = process.env.FY_SUN1226_SHOTS_DIR ?? '/tmp';
const CELLS: Array<readonly [number, 'light' | 'dark']> = [[390, 'dark'], [1280, 'dark']];

const proveLook = async (page: import('playwright').Page, mode: string) => {
  const proof = await page.evaluate(() => {
    const bright = (node: Element | null) => {
      for (let n = node; n !== null; n = n.parentElement) {
        const [r = 255, g = 255, b = 255, al = 1] = (getComputedStyle(n).backgroundColor.match(/[\d.]+/gu) ?? []).map(Number);
        if (al > 0.5) return Math.round(((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * 100) / 100;
      }
      return 1;
    };
    const images = ['html', 'body', '.fy-frame', '.fy-columns', '.fy-main'].map(s => {
      const el = document.querySelector(s);
      return el !== null && getComputedStyle(el).backgroundImage !== 'none';
    });
    return { look: { ...document.documentElement.dataset }, ground: bright(document.body), painted: images.some(Boolean) };
  });
  if (proof.look.style !== 'paint' || proof.look.mode !== mode || proof.look.theme !== 'watercolour-' + mode)
    throw new Error('the look is not Paint ' + mode + ': ' + JSON.stringify(proof.look));
  if (mode === 'dark' ? proof.ground >= 0.35 : proof.ground <= 0.65) throw new Error('the ground is not ' + mode + ': ' + proof.ground);
  if (!proof.painted) throw new Error('no painted ground is drawn');
  return proof;
};

describe('sun', () => {
  for (const [width, mode] of CELLS) {
    it.concurrent(`chat drawer ${width} paint ${mode}`, async () => {
      await host.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/d/ws/ferrets/zoe/chat?style=paint&palette=watercolour&mode=${mode}`);
        await page.waitForSelector('[data-agenda-line]', { timeout: 60_000 });
        await settled(page);
        await page.click('[data-agenda-line]');
        await page.waitForSelector('[data-agenda-drawer] [data-ask]', { timeout: 30_000 });
        await page.waitForTimeout(800);
        await settled(page);
        const proof = await proveLook(page, mode);
        const rows = await page.evaluate(() =>
          [...document.querySelectorAll('[data-agenda-drawer] [data-ask]')].slice(0, 8).map(row => ({
            h: Math.round(row.getBoundingClientRect().height * 10) / 10,
            meta: row.querySelector('.fy-ask-row__meta')?.textContent ?? '',
            kind: row.querySelector('.fy-ask-row__kind') !== null,
            state: row.querySelector('[data-row-state]')?.textContent ?? null,
          })),
        );
        appendFileSync(`${OUT}/sun.jsonl`, JSON.stringify({ cell: 'drawer', width, mode, proof, rows }) + '\n');
        await run.shot(page, `drawer-${width}-${mode}`);
      });
    });
    it.concurrent(`requests line ${width} paint ${mode}`, async () => {
      await host.open({ width, scheme: mode }, async (page, run) => {
        await run.goto(`/d/ws/ferrets?style=paint&palette=watercolour&mode=${mode}&inbox=req`);
        await page.waitForSelector('[data-sbar-session]', { timeout: 60_000 });
        await page.evaluate(() => {
          window.history.pushState({}, '', '/d/ws/agenda');
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await page.waitForSelector('.fy-request-row', { timeout: 60_000 });
        await page.waitForTimeout(800);
        await settled(page);
        const proof = await proveLook(page, mode);
        const metas = await page.evaluate(() => [...document.querySelectorAll('.fy-request-row')].map(row => row.querySelector('.fy-ask-row__meta, [data-request-clock]')?.parentElement?.textContent ?? row.textContent ?? ''));
        appendFileSync(`${OUT}/sun.jsonl`, JSON.stringify({ cell: 'requests', width, mode, proof, metas }) + '\n');
        await run.shot(page, `requests-${width}-${mode}`);
      });
    });
  }
});
