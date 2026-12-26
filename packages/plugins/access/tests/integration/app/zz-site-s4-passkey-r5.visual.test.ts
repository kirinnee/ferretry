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
    const cs = getComputedStyle(wrap);
    const d = getComputedStyle(dialog);
    return {
      dialog: round(dialog.getBoundingClientRect()),
      scrim: cs.backgroundColor,
      wrapPadding: cs.padding,
      sheet: `radius ${d.borderRadius} border ${d.border} shadow ${d.boxShadow.slice(0, 90)}`,
      vh: document.documentElement.clientHeight,
      scroll: dialog.scrollHeight - dialog.clientHeight,
      text: (dialog.innerText ?? '').replace(/\n/g, ' | ').slice(0, 320),
    };
  });
/** Scrolls the page behind the sheet to where a person may have left it when no line of it is cut by the picture's top edge and none ends
 * right under the sheet. Says what then stands in the band above the sheet. */
const stand = (page: Page, cropTop: number): Promise<unknown> =>
  page.evaluate((top: number) => {
    const behind = document.querySelector('[data-r5-page]') as HTMLElement;
    const sheetTop = (document.querySelector('[data-step-up-dialog]') as HTMLElement).getBoundingClientRect().top;
    const base = window.scrollY;
    const lines: { top: number; bottom: number; text: string }[] = [];
    const walker = document.createTreeWalker(behind, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? '').trim() === '') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects())
        if (r.height > 0) lines.push({ top: r.top + base, bottom: r.bottom + base, text: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) });
    }
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const judge = (y: number): { cut: number; under: number; first: number } => {
      let cut = 0;
      let under = 0;
      let first = Number.MAX_SAFE_INTEGER;
      for (const line of lines) {
        const at = line.top - y;
        const end = line.bottom - y;
        if (at < top + 1 && end > top + 1) cut += 1;
        if (end > sheetTop - 14 && at < sheetTop + 4) under += 1;
        if (at >= top + 1 && at < sheetTop - 14) first = Math.min(first, at);
      }
      return { cut, under, first };
    };
    let best = { y: 0, score: Number.MAX_SAFE_INTEGER };
    for (let y = 0; y <= max; y += 2) {
      const j = judge(y);
      // worst: a line sliced by the picture's top edge; then a line under the sheet's edge; then empty room above the first line
      const score = j.cut * 1000 + j.under * 10 + (j.first === Number.MAX_SAFE_INTEGER ? 6 : (j.first - top) / 100);
      if (score < best.score) best = { y, score };
    }
    window.scrollTo(0, best.y);
    const j = judge(best.y);
    return {
      scrollY: best.y,
      max,
      lines: lines.length,
      cutAtTop: j.cut,
      underSheet: j.under,
      band: lines.map(line => ({ top: Math.round(line.top - best.y), bottom: Math.round(line.bottom - best.y), text: line.text })).filter(line => line.bottom > top && line.top < sheetTop + 4),
      firstBelowTop: j.first === Number.MAX_SAFE_INTEGER ? null : Math.round(j.first - top),
      sheetTopInPicture: Math.round(sheetTop - top),
    };
  }, cropTop);

describe('the passkey sheet (round 5)', () => {
  for (const scheme of ['light', 'dark'] as const) {
    it(`sheet over the page, 390 x 345 ${scheme}`, () =>
      scene.open({ width: 390, height: PHONE_H, scheme }, async (page, run) => {
        await mkdir(OUT, { recursive: true });
        await run.goto(`/?theme=studio-${scheme}`);
        await page.waitForSelector('[data-step-up-dialog]', { timeout: 20_000 });
        await settled(page);
        await page.waitForTimeout(900);
        console.log(`SHEET ${scheme} ${JSON.stringify(await look(page))}`);
        const stood = await stand(page, PHONE_H - PICTURE_H);
        await page.waitForTimeout(400);
        console.log(`STAND ${scheme} ${JSON.stringify(stood)}`);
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
