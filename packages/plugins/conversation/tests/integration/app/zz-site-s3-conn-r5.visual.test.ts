/** THROWAWAY (website pictures): segment 3, ROUND 5. The Connection card (relay), ended 12 px under its paragraph "Relay: your link to
 * Cloudflare plus the machine's link to Cloudflare, measured separately." — a whole line, no amber caveat under it. 390 light + dark. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s3-conn-r5-scene.tsx', from: import.meta.dir });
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

describe('the Connection card (round 5)', () => {
  for (const scheme of ['light' | 'dark'] as const)
    it(`390 ${scheme}`, () =>
      scene.open({ width: 390, height: 1_400, scheme }, async (page, run) => {
        await mkdir(OUT, { recursive: true });
        await run.goto(`/?theme=studio-${scheme}`);
        await page.waitForSelector('[data-active-carrier]', { timeout: 30_000 });
        await settled(page);
        // the tap that opens the card's details, as a person does; the button is then left as when nobody is on it
        await page.locator('[data-connection-details-toggle]').click();
        await page.mouse.move(2, 2);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.waitForSelector('[data-connection-stats]', { timeout: 15_000 });
        await page.waitForTimeout(800);
        const cut = await page.evaluate(() => {
          const round = (b: DOMRect): number[] => [b.left, b.top, b.right, b.bottom].map(Math.round);
          const card = document.querySelector('[data-active-carrier]') as HTMLElement;
          const details = card.querySelector('[data-connection-details]') as HTMLElement;
          const stats = card.querySelector('[data-connection-stats]') as HTMLElement;
          // the whole blocks after the figures (what each party can see, the amber caveat, the carrier choice, the runbook link) are left
          // out, so the card ends with its last line about this connection
          const after: string[] = [];
          for (let el = stats.nextElementSibling; el !== null; el = el.nextElementSibling) {
            (el as HTMLElement).style.display = 'none';
            after.push((el.textContent ?? '').replace(/\s+/g, ' ').slice(0, 50));
          }
          // the picture ends inside the card's own bottom padding: its bottom edge and corners are cleared so no line is cut
          card.style.setProperty('border-bottom-color', 'transparent', 'important');
          card.style.setProperty('border-bottom-left-radius', '0', 'important');
          card.style.setProperty('border-bottom-right-radius', '0', 'important');
          const paragraphs = [...stats.querySelectorAll<HTMLElement>('p')];
          const last = paragraphs[paragraphs.length - 1] as HTMLElement;
          const cs = getComputedStyle(card);
          const mask = [getComputedStyle(details), getComputedStyle(stats)].map(s => s.maskImage || s.webkitMaskImage || 'none').join(' / ');
          return {
            sentence: last.textContent ?? '',
            after,
            piece: round((document.querySelector('[data-piece]') as HTMLElement).getBoundingClientRect()),
            card: round(card.getBoundingClientRect()),
            last: round(last.getBoundingClientRect()),
            stats: round(stats.getBoundingClientRect()),
            borders: `${cs.borderTopWidth} ${cs.borderTopColor} | bottom ${cs.borderBottomWidth} ${cs.borderBottomColor} | radius ${cs.borderTopLeftRadius}`,
            padding: cs.padding,
            mask: `${mask} / card ${cs.maskImage || 'none'}`,
            lineCount: Math.round(last.getBoundingClientRect().height / parseFloat(cs.lineHeight || '20')),
          };
        });
        console.log(`CUT ${scheme} ${JSON.stringify(cut)}`);
        const text = await page.evaluate(() => (document.querySelector('[data-active-carrier]') as HTMLElement).innerText);
        console.log(`CARD ${scheme} text: ${text.replace(/\n/g, ' | ').slice(0, 600)}`);
        if (!cut.sentence.includes('measured separately')) throw new Error(`the card does not end on the relay sentence: ${cut.sentence}`);
        if (/not reachable|timed out|1006|cannot read/iu.test(text)) throw new Error('failure or caveat text in the connection card');
        const top = (cut.card[1] as number) - 12;
        const box: Box = { x: 0, y: Math.max(0, Math.floor(top)), width: 390, height: Math.ceil((cut.last[3] as number) + 12 - top) };
        await save(page, `s3-feat3-connection-r5-390-${scheme}`, box);
        if (run.errors.length > 0) console.log(`ERRORS ${scheme} ${run.errors.slice(0, 5).join(' | ').slice(0, 900)}`);
      }, { context: { deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'UTC' } }), 120_000);
});
