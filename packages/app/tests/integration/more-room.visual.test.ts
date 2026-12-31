/**
 * MORE ROOM FOR AN OPEN ITEM, in a real browser over the REAL app (`fixtures/mobile-scene.tsx`, a design to read with one rule given): an
 * open item is the item and the message box, nothing else. At 390x844, 757x800, 844x390 and 1280x800 (light, and dark at two of them) the
 * sheet starts at the top of the ferret's column (its head and tabs are covered), the "1 rule you gave" strip over the message box is gone,
 * the item's head is ONE line. The head's "…" menu and the sliding title are in `more-room-head.visual.test.ts` (a file may take 30 s).
 * The numbers are the page's own heights; the base's were measured by the same page on the previous head: the sheet was 573 px high at
 * 390x844 (now at least 700), and 632 at 1280x800 (now at least 700).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'MENU_LIST' });

const CELLS = [
  { width: 390, height: 844, mode: 'light', minSheet: 700 },
    { width: 757, height: 800, mode: 'light', minSheet: 650 },
  { width: 844, height: 390, mode: 'light', minSheet: 300 },
    { width: 1280, height: 800, mode: 'dark', minSheet: 700 },
] as const;
const theme = (mode: 'light' | 'dark') => (mode === 'light' ? 'studio-light' : 'studio-dark');

describe('an open item has the room', () => {
  it('starts at the top, takes no rules strip, and has one head line', async () => {
    for (const cell of CELLS) {
      const where = `${String(cell.width)}x${String(cell.height)} ${cell.mode}`;
      await scene.open({ width: cell.width, height: cell.height, mode: cell.mode }, async (page, run) => {
        await run.goto(`/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&rules=1&theme=${theme(cell.mode)}`);
        await page.waitForSelector('.fy-ask-head');
        // The sheet takes the chat's column once the chat is measured.
        await page.waitForSelector('.fy-overlay--over-chat');
        await settled(page, { within: 30_000 });
        const read = await page.evaluate(() => {
          const rect = (selector: string) => {
            const element = document.querySelector(selector);
            if (element === null) return null;
            const box = element.getBoundingClientRect();
            return { top: Math.round(box.top), height: Math.round(box.height) };
          };
          return {
            sheet: rect('.fy-overlay__panel'),
            head: rect('.fy-ask-head'),
            strip: document.querySelector('[data-rules-toggle]') !== null,
            words: /rules? you gave/u.test(document.body.innerText),
            steps: document.querySelector('.fy-ask-head [data-ask-before]') !== null,
            clock: document.querySelector('.fy-ask-head [data-ask-later]') !== null,
          };
        });
        expect(read.sheet?.top, `${where}: the sheet covers the ferret's head and tabs`).toBe(0);
        expect(read.sheet?.height ?? 0, `${where}: the sheet's height`).toBeGreaterThanOrEqual(cell.minSheet);
        expect(read.strip || read.words, `${where}: no "rule you gave" strip`).toBe(false);
        expect(read.head?.height ?? 99, `${where}: the head is one line`).toBeLessThanOrEqual(56);
        if (cell.width < 768) {
          expect(read.steps || read.clock, `${where}: no arrows and no clock in a phone's head`).toBe(false);
        }
        await run.shot(page, `more-room-${String(cell.width)}x${String(cell.height)}-${cell.mode}`);
      });
    }
  });
});
