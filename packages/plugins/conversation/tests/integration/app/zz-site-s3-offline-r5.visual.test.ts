/** THROWAWAY (website pictures): segment 3, ROUND 5, "On a bad connection". The real chat on a phone: a message typed while the line is down
 * (kept on this phone: one tick, "waiting for connection"), then the same chat after the line is back (sent once: one bubble). 390 light + dark. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s3-offline-r5-scene.tsx', from: import.meta.dir });
const H = 540;
type Box = { x: number; y: number; width: number; height: number };
const WORDS = 'Add a test for the empty email too.';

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
/** What the chat shows for the message: how many bubbles carry its words, and the names of the marks on its row. */
const state = (page: Page): Promise<unknown> =>
  page.evaluate((words: string) => {
    const piece = document.querySelector('[data-piece]') as HTMLElement;
    const bubbles = [...piece.querySelectorAll<HTMLElement>('.kt-bubble')].filter(el => (el.textContent ?? '').includes(words));
    const row = (bubbles[0]?.closest('[data-ledger-placement]') ?? bubbles[0]?.parentElement ?? null) as HTMLElement | null;
    const marks = row === null ? [] : [...row.querySelectorAll<HTMLElement | SVGElement>('[aria-label], [title]')].map(el => `${el.tagName}:${el.getAttribute('aria-label') ?? el.getAttribute('title')}`);
    const bubble = bubbles[0];
    const rb = bubble?.getBoundingClientRect();
    const rp = piece.getBoundingClientRect();
    return {
      bubbles: bubbles.length,
      marks,
      foot: bubble === undefined ? '' : (bubble.innerHTML ?? '').replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>').replace(/^[\s\S]*?<\/p>/, '').slice(0, 520),
      bubble: rb === undefined ? null : [rb.left, rb.top, rb.right, rb.bottom].map(n => Math.round(n - 0)),
      piece: [rp.left, rp.top, rp.right, rp.bottom].map(Math.round),
      scrolledAway: rb === undefined ? null : rb.bottom - rp.bottom,
      scrollers: [...piece.querySelectorAll<HTMLElement>('*')].filter(el => el.scrollHeight - el.clientHeight > 2).map(el => `${el.tagName}.${el.className.toString().slice(0, 36)} ${String(el.scrollHeight - el.clientHeight)}`).slice(0, 5),
      text: (piece.innerText ?? '').replace(/\n/g, ' | ').slice(0, 600),
    };
  }, WORDS);

describe('a message written on a bad connection (round 5)', () => {
  for (const scheme of ['light' | 'dark'] as const)
    it(`390 ${scheme}`, () =>
      scene.open({ width: 390, height: H, scheme }, async (page, run) => {
        await mkdir(OUT, { recursive: true });
        await run.goto(`/?theme=studio-${scheme}`);
        await page.waitForSelector('[data-composer-send]', { timeout: 30_000 });
        await settled(page);
        await page.waitForTimeout(600);
        // the person types on the phone's real keyboard and presses the real Send button
        const field = page.locator('[data-session-input] [contenteditable="true"], [data-session-input] textarea').first();
        console.log(`FIELD ${scheme} count ${String(await field.count())}`);
        await field.click();
        await page.keyboard.type(WORDS);
        await page.waitForTimeout(300);
        await page.locator('[data-composer-send]').click();
        await page.waitForFunction(
          words => (document.querySelector('[data-piece]')?.innerText ?? '').includes('waiting for connection') && (document.querySelector('[data-piece]')?.innerText ?? '').includes(words),
          WORDS,
          { timeout: 20_000 },
        );
        await page.waitForTimeout(1_500);
        console.log(`WAITING ${scheme} ${JSON.stringify(await state(page))}`);
        const box: Box = { x: 0, y: 0, width: 390, height: H };
        await save(page, `s3-offline-waiting-r5-390-${scheme}`, box);
        // the line is back: the outbox tries again by itself and the machine takes the message once
        await page.evaluate(() => (window as unknown as { __line: (up: boolean) => void }).__line(true));
        await page.waitForFunction(() => !(document.querySelector('[data-piece]')?.innerText ?? '').includes('waiting for connection'), undefined, { timeout: 20_000 });
        await page.waitForTimeout(1_200);
        console.log(`SENT ${scheme} ${JSON.stringify(await state(page))}`);
        await save(page, `s3-offline-sent-r5-390-${scheme}`, box);
        if (run.errors.length > 0) console.log(`ERRORS ${scheme} ${run.errors.slice(0, 6).join(' | ').slice(0, 900)}`);
      }, { context: { deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'UTC' } }), 180_000);
});
