/** THROWAWAY: JPEG pictures of the real sign-in card. FY_SIGNIN_PICS=<dir>. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const dir = process.env.FY_SIGNIN_PICS ?? '';
const scene = visualScene({ entry: 'fixtures/sign-in-pictures-scene.tsx', from: import.meta.dir });
/** name, width, scheme, height, case, address */
const SHOTS = [
  ['390-dark-ask-short', 390, 'dark', 1400, 'ask', 'short'],
  ['390-dark-wrong-short', 390, 'dark', 1400, 'wrong', 'short'],
  ['390-dark-phone-short', 390, 'dark', 1400, 'phone', 'short'],
  ['390-dark-save-short', 390, 'dark', 2000, 'save', 'short'],
  ['390-dark-ask-long', 390, 'dark', 1400, 'ask', 'long'],
  ['390-dark-ask-430high-long', 390, 'dark', 430, 'ask', 'long'],
  ['390-dark-ask-430high-short', 390, 'dark', 430, 'ask', 'short'],
  ['390-dark-wrong-430high-short', 390, 'dark', 430, 'wrong', 'short'],
  ['390-light-ask-short', 390, 'light', 1400, 'ask', 'short'],
  ['1280-light-ask-short', 1280, 'light', 900, 'ask', 'short'],
  ['1280-light-save-short', 1280, 'light', 1100, 'save', 'short'],
] as const;

describe('sign-in card pictures', () => {
  for (const [name, width, scheme, height, kind, addr] of SHOTS)
    it(name, () =>
      scene.open(
        { width, height, scheme },
        async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&style=studio&case=${kind}&addr=${addr}`);
          await page.waitForSelector('[data-scene-ready] [data-sign-in-card]', { timeout: 15_000 });
          if (kind === 'ask') await page.locator('input[data-input-field="password"]').fill('made-up-password-0');
          await settled(page);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          const box = await page.locator('[data-sign-in-card]').boundingBox();
          const send = await page.locator('[data-input-send]').boundingBox().catch(() => null);
          console.log(`SIGNIN ${name} overflow=${overflow} errors=${run.errors.length} card=${JSON.stringify(box)} send=${JSON.stringify(send)}`);
          if (dir !== '') {
            mkdirSync(dir, { recursive: true });
            await page.screenshot({ path: `${dir}/${name}.jpg`, type: 'jpeg', quality: 78, fullPage: height > 430 });
          }
          expect(run.errors).toEqual([]);
        },
        { context: { deviceScaleFactor: 1 } },
      ));
});
