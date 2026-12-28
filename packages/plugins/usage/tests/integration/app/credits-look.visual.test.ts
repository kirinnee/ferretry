/** THROWAWAY LOOK (never merged): the real Status block in credits, invented logins, beside a hand sum. */
import { expect, it } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/credits-look-scene.tsx', from: join(import.meta.dir), shots: 'CREDITS' });
const dir = process.env.FY_CREDITS_SHOTS_DIR ?? '';

for (const width of [390, 1_280] as const)
  it(`${String(width)}: Status says credits left, what comes back and the bars in credits`, () =>
    scene.open({ width, height: 1_400, scheme: 'light' }, async (page, run) => {
      if (dir !== '') await mkdir(dir, { recursive: true });
      await run.goto('/?theme=studio-light');
      await page.locator('[data-status-credits]').locator('visible=true').first().waitFor({ timeout: 15_000 });
      await settled(page);
      const info = await page.evaluate(() => ({
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        text: (document.querySelector('main') as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 1_400),
      }));
      const note = `${String(width)} sideways=${String(info.sideways)} text=${info.text}`;
      console.log('CREDITSLOOK ' + note);
      if (dir !== '') await appendFile(`${dir}/notes.txt`, note + '\n');
      await run.shot(page, `credits-${String(width)}-hour`);
      await page.locator('[data-status-steps] label', { hasText: '15 min' }).locator('visible=true').first().click();
      await settled(page);
      await run.shot(page, `credits-${String(width)}-quarter`);
      await page.locator('[data-status-steps] label', { hasText: 'Day' }).locator('visible=true').first().click();
      await settled(page);
      await run.shot(page, `credits-${String(width)}-day`);
      expect(info.sideways).toBe(0);
      expect(info.text).toContain('13 of 25 credits left, 52 %');
      expect(info.text).toContain('Tue 12:00 PM +5 (20 %)');
      expect(info.text).toContain('Wed 12:00 PM +7 (28 %)');
      expect(info.text).toContain('0.5 of 1 credit left, 50 %');
      expect(info.text).toContain('1 credit = a week of Pro');
      expect(info.text).toContain('1 credit = a week of Plus');
    }));
