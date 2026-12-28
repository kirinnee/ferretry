/** Throwaway: the agenda entry at the bottom right of a ferret's page, as it stands (pictures only). */
import { describe, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'AGENDABADGE',
});
const CELLS = [
  { name: '390', width: 390, height: 844 },
  { name: '1280', width: 1_280, height: 900 },
] as const;
const LOOKS = [
  { name: 'dark', query: 'theme=studio-dark&style=paint&palette=watercolour&mode=dark', scheme: 'dark' },
  { name: 'light', query: 'theme=studio-light&style=paint&palette=watercolour&mode=light', scheme: 'light' },
] as const;
const CHAT = '/d/ws/ferrets/zoe/chat';

describe('the agenda entry today', () => {
  for (const look of LOOKS)
    for (const cell of CELLS)
      it(`${look.name} ${cell.name}`, () =>
        scene.open({ width: cell.width, height: cell.height, scheme: look.scheme }, async (page: Page, run) => {
          await run.goto(`${CHAT}?${look.query}`);
          await page.waitForSelector('[data-agenda-line]', { timeout: 60_000 });
          await settled(page);
          const dir = process.env.FY_PICS_DIR ?? '/tmp/agendapics';
          await page.screenshot({ path: `${dir}/page-${look.name}-${cell.name}.png` });
          await page
            .locator('.fy-chat-input')
            .first()
            .screenshot({ path: `${dir}/foot-${look.name}-${cell.name}.png` });
          const read = await page.evaluate(() => {
            const button = document.querySelector<HTMLElement>('[data-agenda-line]') as HTMLElement;
            const box = button.getBoundingClientRect();
            return {
              label: button.getAttribute('aria-label'),
              tone: button.getAttribute('data-tone'),
              w: Math.round(box.width),
              h: Math.round(box.height),
              text: button.textContent,
            };
          });
          process.stdout.write(`AB ${look.name} ${cell.name}: ${JSON.stringify(read)}\n`);
        }));
});
