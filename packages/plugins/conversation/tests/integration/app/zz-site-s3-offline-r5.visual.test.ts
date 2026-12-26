/** THROWAWAY (website pictures): segment 3, ROUND 5, "On a bad connection". The real chat on a phone: a message typed while the line is down
 * (kept on this phone: one tick, "waiting for connection"), then the same chat after the line is back (sent once: one bubble).
 * 390 light + dark. The page believes it is Thursday Oct 29, 14:12 (a fixed clock), so the story has one day and one 24-hour clock. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s3-offline-r5-scene.tsx', from: import.meta.dir });
const H = 470;
const THEN = Date.parse('2026-10-29T14:12:00.000Z');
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
/** What the chat shows: every line of text a person reads (the hidden words for screen readers left out), and the row of the new message. */
const state = (page: Page): Promise<unknown> =>
  page.evaluate((words: string) => {
    const piece = document.querySelector('[data-piece]') as HTMLElement;
    const rp = piece.getBoundingClientRect();
    const round = (b: DOMRect): number[] => [b.left, b.top, b.right, b.bottom].map(n => Math.round(n));
    const lines: string[] = [];
    for (const block of piece.querySelectorAll<HTMLElement>('.fy-message, .fy-chat-input, [data-composer-send]')) {
      if (block.closest('.fy-message') !== null && !block.classList.contains('fy-message')) continue;
      lines.push(`${block.classList.contains('fy-message') ? 'MSG' : 'COMPOSER'} ${JSON.stringify(round(block.getBoundingClientRect()))} ${(block.innerText ?? '').replace(/\s+/g, ' ').slice(0, 90)}`);
    }
    const own = [...piece.querySelectorAll<HTMLElement>('.fy-message-user')].filter(el => (el.textContent ?? '').includes(words));
    const row = (own[0] ?? null) as HTMLElement | null;
    const receipt = row?.querySelector<HTMLElement>('.fy-receipt-line');
    const marks = row === null || receipt === null || receipt === undefined ? [] : [...receipt.querySelectorAll<HTMLElement | SVGElement>('[aria-label], [title]')].map(el => `${el.tagName}:${el.getAttribute('aria-label') ?? el.getAttribute('title')}`);
    const last = piece.querySelector<HTMLElement>('.fy-message:last-of-type');
    const composer = piece.querySelector<HTMLElement>('.fy-chat-input');
    return {
      clock: `${navigator.language} | ${new Intl.DateTimeFormat().resolvedOptions().locale} ${new Intl.DateTimeFormat().resolvedOptions().hourCycle ?? ''} | now ${new Date().toISOString()}`,
      lines,
      ownBubbles: own.length,
      receipt: receipt === null || receipt === undefined ? null : { box: round(receipt.getBoundingClientRect()), text: (receipt.innerText ?? '').replace(/\s+/g, ' '), title: receipt.getAttribute('title'), aria: receipt.getAttribute('aria-label'), marks },
      receiptHtml: receipt === null || receipt === undefined ? '' : receipt.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>').slice(0, 420),
      gapUnderLast: last === null || composer === null ? null : Math.round(composer.getBoundingClientRect().top - last.getBoundingClientRect().bottom),
      airTop: lines.length === 0 ? null : Math.round(rp.top),
      scrolled: [...piece.querySelectorAll<HTMLElement>('*')].filter(el => el.scrollHeight - el.clientHeight > 2).map(el => `${el.tagName}.${el.className.toString().slice(0, 36)} ${String(el.scrollHeight - el.clientHeight)}`).slice(0, 4),
    };
  }, WORDS);

const shoot = (scheme: 'light' | 'dark', tag: string, locale: string): Promise<void> =>
  scene.open({ width: 390, height: H, scheme }, async (page, run) => {
    await mkdir(OUT, { recursive: true });
    // the page's clock is the story's: Thursday Oct 29, 14:12 (timers keep running)
    const clock = (page as unknown as { clock?: { setFixedTime: (time: Date) => Promise<void> } }).clock;
    if (clock !== undefined) await clock.setFixedTime(new Date(THEN));
    await run.goto(`/?theme=studio-${scheme}`);
    await page.waitForSelector('[data-composer-send]', { timeout: 30_000 });
    await settled(page);
    await page.waitForTimeout(600);
    // the person types on the phone's real keyboard and presses the real Send button
    const field = page.locator('[data-session-input] [contenteditable="true"], [data-session-input] textarea').first();
    await field.click();
    await page.keyboard.type(WORDS);
    await page.waitForTimeout(300);
    await page.locator('[data-composer-send]').click();
    await page.waitForFunction(
      words => {
        const text = document.querySelector('[data-piece]')?.innerText ?? '';
        return text.includes('waiting for connection') && text.includes(words);
      },
      WORDS,
      { timeout: 20_000 },
    );
    await page.waitForTimeout(1_500);
    console.log(`WAITING ${tag} ${scheme} ${JSON.stringify(await state(page))}`);
    // the picture ends 12 px under the composer's own box: the room the real composer keeps under it for a phone's home bar is left out
    const cut = await page.evaluate(() => {
      const host = document.querySelector('[data-piece] .fy-chat-input') as HTMLElement;
      let bottom = 0;
      let what = '';
      for (const el of host.querySelectorAll<HTMLElement>('*')) {
        const cs = getComputedStyle(el);
        const b = el.getBoundingClientRect();
        if (b.height > 0 && b.width > 200 && cs.borderTopStyle !== 'none' && parseFloat(cs.borderTopWidth) > 0 && b.bottom > bottom) {
          bottom = b.bottom;
          what = `${el.tagName}.${el.className.toString().slice(0, 40)} top ${String(Math.round(b.top))} border ${cs.borderTopWidth} ${cs.borderTopColor} pad ${cs.padding}`;
        }
      }
      const hr = host.getBoundingClientRect();
      return { bottom, what, host: [Math.round(hr.top), Math.round(hr.bottom)], hostPadding: getComputedStyle(host).padding, first: Math.round((document.querySelector('[data-piece] .fy-message') as HTMLElement).getBoundingClientRect().top) };
    });
    console.log(`CUT ${tag} ${scheme} ${JSON.stringify(cut)}`);
    const box: Box = { x: 0, y: 0, width: 390, height: Math.min(H, Math.ceil(cut.bottom + 12)) };
    await save(page, `s3-offline-waiting-r5-${tag}390-${scheme}`, box);
    // the line is back: the outbox tries again, as it does when the machine can be reached once more; the machine takes the message once
    await page.evaluate(() => (window as unknown as { __line: (up: boolean) => void }).__line(true));
    await page.waitForFunction(() => !(document.querySelector('[data-piece]')?.innerText ?? '').includes('waiting for connection'), undefined, { timeout: 20_000 });
    await page.waitForTimeout(1_200);
    console.log(`SENT ${tag} ${scheme} ${JSON.stringify(await state(page))}`);
    await save(page, `s3-offline-sent-r5-${tag}390-${scheme}`, box);
    if (run.errors.length > 0) console.log(`ERRORS ${tag} ${scheme} ${run.errors.slice(0, 6).join(' | ').slice(0, 900)}`);
  }, { context: { deviceScaleFactor: 2, locale, timezoneId: 'UTC' } });

describe('a message written on a bad connection (round 5)', () => {
  for (const scheme of ['light', 'dark'] as const) {
    it(`390 ${scheme}`, () => shoot(scheme, '', 'en-GB'), 180_000);
  }
});
