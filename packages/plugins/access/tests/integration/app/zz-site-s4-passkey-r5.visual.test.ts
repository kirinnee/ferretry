/** THROWAWAY (website pictures): segment 4, ROUND 5. The passkey sheet (StepUpDialog) as the app draws it on a phone — the bottom 390 x 345 of the
 * screen, the sheet over the real Settings page — and, as a spare, the sheet alone with 12 px of air (s4-feat1-passkey-r5-alone). */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s4-passkey-r5-scene.tsx', from: import.meta.dir });
const PHONE_H = 844;
const PICTURE_H = 345;
type Box = { x: number; y: number; width: number; height: number };

async function save(page: Page, name: string, box: Box): Promise<void> {
  const png = await page.screenshot({ clip: box });
  const conv = await page.context().newPage();
  const b64 = await conv.evaluate(async (data: string) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.92).split(',')[1] as string;
  }, png.toString('base64'));
  await conv.close();
  const webp = Buffer.from(b64, 'base64');
  await writeFile(join(OUT, `${name}.png`), png);
  await writeFile(join(OUT, `${name}.webp`), webp);
  console.log(`SHOT ${name} css ${String(box.width)}x${String(box.height)} webp ${String(webp.length)}`);
}
const look = (page: Page): Promise<unknown> =>
  page.evaluate(() => {
    const round = (b: DOMRect): number[] => [b.left, b.top, b.right, b.bottom].map(Math.round);
    const dialog = document.querySelector('[data-step-up-dialog]') as HTMLElement;
    const wrap = dialog.parentElement as HTMLElement;
    const behind = document.querySelector('[data-r5-page]');
    let lowest = 0;
    let lowestText = '';
    if (behind !== null)
      for (const el of behind.querySelectorAll<HTMLElement>('p, h1, h2, h3, li, button, span, dt, dd')) {
        const b = el.getBoundingClientRect();
        if (b.height > 0 && (el.textContent ?? '').trim() !== '' && b.bottom > lowest && el.children.length === 0) {
          lowest = b.bottom;
          lowestText = (el.textContent ?? '').trim().slice(0, 50);
        }
      }
    return {
      dialog: round(dialog.getBoundingClientRect()),
      wrap: round(wrap.getBoundingClientRect()),
      scrim: getComputedStyle(wrap).backgroundColor,
      wrapPadding: getComputedStyle(wrap).padding,
      dialogRadius: `${getComputedStyle(dialog).borderRadius} border ${getComputedStyle(dialog).border} bg ${getComputedStyle(dialog).backgroundColor}`,
      page: behind === null ? null : round(behind.getBoundingClientRect()),
      pageLowestLine: behind === null ? null : [Math.round(lowest), lowestText],
      vh: document.documentElement.clientHeight,
      scroll: dialog.scrollHeight - dialog.clientHeight,
      text: (dialog.innerText ?? '').replace(/\n/g, ' | ').slice(0, 300),
    };
  });

describe('the passkey sheet (round 5)', () => {
  for (const scheme of ['light' | 'dark'] as const) {
    it(`sheet over the page, 390 x 345 ${scheme}`, () =>
      scene.open({ width: 390, height: PHONE_H, scheme }, async (page, run) => {
        await mkdir(OUT, { recursive: true });
        await run.goto(`/?theme=studio-${scheme}`);
        await page.waitForSelector('[data-step-up-dialog]', { timeout: 20_000 });
        await settled(page);
        await page.waitForTimeout(900);
        const info = await look(page);
        console.log(`SHEET ${scheme} ${JSON.stringify(info)}`);
        await save(page, `s4-feat1-passkey-r5-390-${scheme}`, { x: 0, y: PHONE_H - PICTURE_H, width: 390, height: PICTURE_H });
        if (run.errors.length > 0) console.log(`ERRORS ${scheme} ${run.errors.slice(0, 5).join(' | ').slice(0, 900)}`);
      }, { context: { deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'UTC' } }), 120_000);

    it(`alone with 12 px of air ${scheme}`, () =>
      scene.open({ width: 382, height: 700, scheme }, async (page, run) => {
        await run.goto(`/?theme=studio-${scheme}&alone=1`);
        await page.waitForSelector('[data-step-up-dialog]', { timeout: 20_000 });
        await settled(page);
        await page.waitForTimeout(600);
        // the sheet's own dimming of the page is cleared for this spare only: with no page behind it, the air is the page's own colour
        await page.evaluate(() => ((document.querySelector('[data-step-up-dialog]') as HTMLElement).parentElement as HTMLElement).style.setProperty('background', 'transparent', 'important'));
        await page.waitForTimeout(200);
        const info = await look(page);
        console.log(`ALONE ${scheme} ${JSON.stringify(info)}`);
        const [l, t, r, b] = (info as { dialog: number[] }).dialog;
        const box: Box = { x: (l as number) - 12, y: (t as number) - 12, width: (r as number) - (l as number) + 24, height: (b as number) - (t as number) + 24 };
        await save(page, `s4-feat1-passkey-r5-alone-390-${scheme}`, box);
        if (run.errors.length > 0) console.log(`ERRORS alone ${scheme} ${run.errors.slice(0, 5).join(' | ').slice(0, 900)}`);
      }, { context: { deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'UTC' } }), 120_000);
  }
});
