/** THROWAWAY (website pictures): segment 5, ROUND 5. "What is left" with the new all-logins-together block over four made-up logins:
 * the whole card (s5-feat4-plans-r5) and, as a spare, the card down to its last refresh row (…-kinds). 390 light + dark, PNG and WebP. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s5-r5-scene.tsx', from: import.meta.dir });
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

describe('what is left, all logins together (round 5)', () => {
  for (const scheme of ['light' | 'dark'] as const)
    it(`390 ${scheme}`, () =>
      scene.open({ width: 390, height: 1_400, scheme }, async (page, run) => {
        await mkdir(OUT, { recursive: true });
        await run.goto(`/?theme=studio-${scheme}`);
        await page.waitForSelector('.fy-hm__logins li', { timeout: 20_000 });
        await settled(page);
        await page.waitForTimeout(700);
        // A press on the card's own button, as a person does: every refresh is then listed (the state Insights draws by itself).
        const more = page.locator('.fy-together__more');
        if ((await more.count()) > 0) {
          console.log(`MORE ${scheme} pressed: ${await more.innerText()}`);
          await more.click();
          await page.mouse.move(2, 2);
          await page.waitForTimeout(500);
        }
        const info = await page.evaluate(() => {
          const round = (b: DOMRect): number[] => [b.left, b.top, b.right, b.bottom].map(Math.round);
          const piece = document.querySelector('[data-piece]') as HTMLElement;
          const pr = piece.getBoundingClientRect();
          let top = Infinity;
          let bottom = 0;
          let left = Infinity;
          let right = 0;
          for (const el of piece.querySelectorAll<HTMLElement>('*')) {
            const b = el.getBoundingClientRect();
            if (b.height <= 0 || (el.textContent ?? '').trim() === '') continue;
            top = Math.min(top, b.top);
            bottom = Math.max(bottom, b.bottom);
            left = Math.min(left, b.left);
            right = Math.max(right, b.right);
          }
          const card = (document.querySelector('.fy-together') as HTMLElement).parentElement as HTMLElement;
          const kinds = (document.querySelector('.fy-together__kinds') as HTMLElement).getBoundingClientRect();
          const title = document.querySelector('.fy-together')?.closest('section, article, aside, div[class*="card"]');
          const scroller = [...piece.querySelectorAll<HTMLElement>('*')].filter(el => el.scrollHeight - el.clientHeight > 2).map(el => `${el.tagName}.${el.className.toString().slice(0, 40)} ${String(el.scrollHeight - el.clientHeight)}`);
          return {
            piece: round(pr),
            air: { left: Math.round(left - pr.left), top: Math.round(top - pr.top), right: Math.round(pr.right - right), bottom: Math.round(pr.bottom - bottom) },
            card: round(card.getBoundingClientRect()),
            end: round(((document.querySelector('.fy-together__note') ?? document.querySelector('.fy-together__kinds')) as HTMLElement).getBoundingClientRect()),
            kinds: round(kinds),
            title: title === null ? null : `${title.tagName}.${title.className.toString().slice(0, 60)}`,
            scroller,
            text: (piece.innerText ?? '').replace(/\n/g, ' | ').slice(0, 1_100),
          };
        });
        console.log(`CARD ${scheme} ${JSON.stringify(info)}`);
        if (run.errors.length > 0) console.log(`ERRORS ${scheme} ${run.errors.slice(0, 5).join(' | ').slice(0, 900)}`);
        const whole: Box = { x: 0, y: info.piece[1] as number, width: 390, height: (info.piece[3] as number) - (info.piece[1] as number) };
        await save(page, `s5-feat4-plans-r5-390-${scheme}`, whole);
        // the spare: the card's own top edge down to 12 px under the last refresh row
        const spare: Box = { x: 0, y: (info.card[1] as number) - 12, width: 390, height: (info.end[3] as number) + 12 - ((info.card[1] as number) - 12) };
        await save(page, `s5-feat4-plans-r5-kinds-390-${scheme}`, spare);
      }, { context: { deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'UTC' } }), 120_000);
});
