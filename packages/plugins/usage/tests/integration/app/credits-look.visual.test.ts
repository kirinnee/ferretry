/** THROWAWAY LOOK (never merged): Status and Home in credits, three cases, two widths. */
import { expect, it } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/credits-look-scene.tsx', from: join(import.meta.dir), shots: 'CREDITS' });
const dir = process.env.FY_CREDITS_SHOTS_DIR ?? '';

for (const which of ['claude', 'codexpro', 'mixed'] as const)
  for (const width of [390, 1_280] as const)
    it(`${which} ${String(width)}`, () =>
      scene.open({ width, height: 1_700, scheme: 'light' }, async (page, run) => {
        if (dir !== '') await mkdir(dir, { recursive: true });
        await run.goto(`/?theme=studio-light&case=${which}`);
        await page.locator('[data-look="home"]').locator('visible=true').first().waitFor({ timeout: 15_000 });
        await settled(page);
        const info = await page.evaluate(() => ({
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          text: (document.querySelector('main') as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 2_400),
        }));
        const note = `${which} ${String(width)} sideways=${String(info.sideways)} text=${info.text}`;
        console.log('CREDITSLOOK ' + note);
        if (dir !== '') await appendFile(`${dir}/notes.txt`, note + '\n');
        await run.shot(page, `${which}-${String(width)}`);
        expect(info.sideways).toBe(0);
      }));
