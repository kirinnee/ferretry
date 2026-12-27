/** THROWAWAY: JPEG pictures of the real sign-in card. FY_SIGNIN_PICS=<dir>. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const dir = process.env.FY_SIGNIN_PICS ?? '';
const scene = visualScene({ entry: 'fixtures/sign-in-pictures-scene.tsx', from: import.meta.dir });
/** name, width, scheme, height, case, address */
const SHOTS = [
  ['390-dark-ask-xn', 390, 'dark', 1400, 'ask', 'xn'],
] as const;

describe('sign-in card in the real Dialog', () => {
  for (const [kind, height] of [['save', 520], ['ask', 420]] as const)
    it(`measures the pair at the foot of the dialog: ${kind} in ${String(height)} px`, () =>
      scene.open(
        { width: 390, height, scheme: 'dark' },
        async (page, run) => {
          await run.goto(`/?theme=studio-dark&style=studio&case=${kind}&dialog=1&addr=short`);
          await page.waitForSelector('[data-scene-ready] [data-sign-in-card]', { timeout: 15_000 });
          await settled(page);
          const pair = kind === 'save' ? '[data-sign-in-not-now]' : '[data-input-cancel]';
          const measure = async (where: 'top' | 'bottom') =>
            await page.evaluate(
              ([place, selector]) => {
                const body = document.querySelector('.fy-dialog__body') as HTMLElement;
                body.scrollTop = place === 'top' ? 0 : body.scrollHeight;
                const box = (document.querySelector(selector as string) as HTMLElement).getBoundingClientRect();
                const frame = body.getBoundingClientRect();
                return {
                  scrolls: body.scrollHeight > body.clientHeight,
                  seen: box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1,
                  bottomGap: Math.round(frame.bottom - box.bottom),
                };
              },
              [where, pair] as const,
            );
          const top = await measure('top');
          const bottom = await measure('bottom');
          console.log(`DIALOG ${kind} ${String(height)} top=${JSON.stringify(top)} bottom=${JSON.stringify(bottom)}`);
          if (dir !== '') {
            mkdirSync(dir, { recursive: true });
            await page.screenshot({ path: `${dir}/390-dark-${kind}-dialog-${String(height)}.jpg`, type: 'jpeg', quality: 78 });
          }
          expect(top.scrolls).toBe(true);
          expect(top.seen).toBe(true);
          expect(bottom.seen).toBe(true);
          expect(run.errors).toEqual([]);
        },
        { context: { deviceScaleFactor: 1 } },
      ));
});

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
