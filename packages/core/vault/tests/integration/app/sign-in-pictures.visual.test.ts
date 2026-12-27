/** THROWAWAY: JPEG pictures of the real sign-in card. FY_SIGNIN_PICS=<dir>. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const dir = process.env.FY_SIGNIN_PICS ?? '';
const scene = visualScene({ entry: 'fixtures/sign-in-pictures-scene.tsx', from: import.meta.dir });
const CELLS = [
  { name: '390-dark', width: 390, scheme: 'dark' },
  { name: '390-light', width: 390, scheme: 'light' },
  { name: '1280-light', width: 1280, scheme: 'light' },
] as const;
const CASES = ['ask', 'wrong', 'phone', 'save'] as const;

describe('sign-in card pictures', () => {
  for (const cell of CELLS)
    for (const kind of CASES)
      it(`${cell.name} ${kind}`, () =>
        scene.open({ width: cell.width, scheme: cell.scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${cell.scheme}&style=studio&case=${kind}`);
          await page.waitForSelector('[data-scene-ready] [data-sign-in-card]', { timeout: 15_000 });
          if (kind === 'ask') {
            await page.locator('input[data-input-field="password"]').fill('made-up-password-0');
          }
          await settled(page);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          console.log(`SIGNIN ${cell.name} ${kind} overflow=${overflow} errors=${run.errors.length}`);
          if (dir !== '') {
            mkdirSync(dir, { recursive: true });
            await page.screenshot({ path: `${dir}/${cell.name}-${kind}.jpg`, type: 'jpeg', quality: 78, fullPage: true });
          }
          expect(run.errors).toEqual([]);
        }, { context: { deviceScaleFactor: 1 } }));
});
