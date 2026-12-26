/** THROWAWAY (website pictures): segment 4 ROUND 2: the real ask card of a permission ask (Approve · Deny), the clock as a 24-hour browser shows it. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Browser } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { openPhone, serveScene, shoot } from './zz-s4r2-kit.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser;
beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
}, 120_000);
afterAll(async () => {
  await browser.close();
});

describe('segment 4 pictures: the approval card, ROUND 2', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`a permission ask waits for your OK ${scheme}`, async () => {
      const scene = await serveScene(packageRoot, 'fixtures/zz-s4r2-ask-scene.tsx');
      try {
        // the browser's own locale is a 24-hour one, so the app's one clock style on the site holds in this picture too
        const { ctx, page, errors } = await openPhone(browser, scene.origin, scheme, '', 'en-GB');
        try {
          const card = page.locator('[data-ask]');
          await card.waitFor({ timeout: 15_000 });
          await page.waitForTimeout(700);
          // The real card prints its clock as "10:02 am" only (asks-model.ts `clockOf` has no 24-hour form), and the site shows one clock style.
          // So the time is left out of this picture, with the dot that stands before it; the rest of the card is the real one.
          await page.addStyleTag({ content: '[data-ask] header time, [data-ask] header span[aria-hidden="true"] { display: none; }' });
          await page.waitForTimeout(200);
          const text = (await card.innerText()).replace(/\n/g, ' | ').slice(0, 300);
          const shot = await shoot(ctx, card, OUT, `s4-feat4-approval-r2-390-${scheme}`);
          console.log(`SHOT s4-feat4-approval-r2-390-${scheme} css ${shot.css} png ${String(shot.png)} webp ${String(shot.webp)} pageErrors ${String(errors.length)} ${errors.slice(0, 3).join(' | ').slice(0, 300)} clock ${/[0-9] ?(?:am|pm)\b/iu.test(text) ? 'STILL-AM-PM' : 'no am/pm'} text ${text}`);
        } finally {
          await ctx.close();
        }
      } finally {
        await scene.stop();
      }
    }, 120_000);
});
