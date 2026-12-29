/** THROWAWAY: JPEG pictures of the real sign-in card. FY_SIGNIN_PICS=<dir>. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const dir = process.env.FY_SIGNIN_PICS ?? '';
const scene = visualScene({ entry: 'fixtures/sign-in-pictures-scene.tsx', from: import.meta.dir });
const SHOTS = [
  ['390-dark-all', 390, 'dark', 844, 'all', 'short'],
  ['390-light-all', 390, 'light', 844, 'all', 'short'],
  ['390-dark-all-long', 390, 'dark', 844, 'all', 'long'],
  ['390-dark-all-email', 390, 'dark', 844, 'all-email', 'short'],
  ['390-dark-saved', 390, 'dark', 844, 'saved', 'short'],
  ['390-dark-saved-long', 390, 'dark', 844, 'saved-made', 'long'],
  ['1280-light-all', 1280, 'light', 800, 'all', 'short'],
  ['1280-light-saved', 1280, 'light', 800, 'saved-made', 'short'],
] as const;

describe('sign-in card pictures, in the real dialog', () => {
  for (const [name, width, scheme, height, kind, addr] of SHOTS)
    it(name, () =>
      scene.open(
        { width, height, scheme },
        async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&style=studio&case=${kind}&addr=${addr}&dialog=1`);
          await page.waitForSelector('[data-sign-in-card]', { timeout: 15_000 });
          await settled(page);
          const facts = await page.evaluate(() => {
            const body = document.querySelector('.fy-dialog__body') as HTMLElement;
            const r = (s: string) => { const e = document.querySelector(s); if (e === null) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
            return { sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, scrolls: body.scrollHeight - body.clientHeight, keep: r('[data-sign-in-keep]'), send: r('[data-input-send]'), saved: r('[data-sign-in-with-saved]'), instead: r('[data-sign-in-type-instead]'), stop: r('[data-input-cancel]') };
          });
          console.log(`SIGNIN ${name} errors=${run.errors.length} ${JSON.stringify(facts)}`);
          mkdirSync(dir, { recursive: true });
          await page.screenshot({ path: `${dir}/${name}.jpg`, type: 'jpeg', quality: 70 });
          if (facts.scrolls > 0) {
            await page.evaluate(() => { const b = document.querySelector('.fy-dialog__body') as HTMLElement; b.scrollTop = b.scrollHeight; });
            await page.screenshot({ path: `${dir}/${name}-end.jpg`, type: 'jpeg', quality: 70 });
          }
          expect(run.errors).toEqual([]);
          expect(facts.sideways).toBe(0);
        },
        { context: { deviceScaleFactor: 1 } },
      ));
});
