/**
 * THE FOOT OF THE CHAT, measured in a real browser over the real app (`fixtures/mobile-scene.tsx`, ferret "zoe"): T2, the empty room.
 * A plugin whose panel says nothing for this ferret leaves an EMPTY box in the slot above the message box, and the slot's flex gap is
 * paid for each of them; an empty panel takes no place now. Voice's `auto-read` panel holds a line for the screen reader only, so it is
 * never empty: it is out of the flow (no gap, no height) and its line still stands. The transcript's own bottom padding is 12 px.
 * Set FY_FOOT_SHOTS_DIR to keep pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'FOOT',
});

interface PanelRead {
  readonly id: string;
  readonly empty: boolean;
  readonly onlyForScreenReader: boolean;
  readonly display: string;
  readonly position: string;
  readonly height: number;
}
interface FootRead {
  readonly foot: number;
  readonly transcriptPadBottom: string;
  readonly panels: readonly PanelRead[];
}

const CELLS = [
  { name: '390', width: 390, height: 844 },
  { name: '1440', width: 1_440, height: 900 },
] as const;

describe('the foot of the chat: the empty room (T2)', () => {
  for (const cell of CELLS)
    it(`${cell.name}: an empty panel takes no place, the screen reader's line is out of the flow but alive, the transcript ends 12 px above the box`, () =>
      scene.open({ width: cell.width, height: cell.height, scheme: 'dark' }, async (page, run) => {
        await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        const read = await page.evaluate((): FootRead => {
          const input = document.querySelector('.fy-chat-input');
          const content = document.querySelector('.fy-transcript-content');
          if (input === null || content === null) throw new Error('no chat foot on the page');
          return {
            foot: input.getBoundingClientRect().height,
            transcriptPadBottom: getComputedStyle(content).paddingBottom,
            panels: [...input.querySelectorAll<HTMLElement>('.fy-slot > .fy-panel')].map(panel => {
              const style = getComputedStyle(panel);
              return {
                id: panel.dataset.panel ?? '',
                empty: panel.childElementCount === 0 && (panel.textContent ?? '') === '',
                onlyForScreenReader:
                  panel.childElementCount === 1 && panel.firstElementChild?.classList.contains('sr-only') === true,
                display: style.display,
                position: style.position,
                height: panel.getBoundingClientRect().height,
              };
            }),
          };
        });
        process.stdout.write(`FOOT ${cell.name}: ${read.foot} px; panels ${JSON.stringify(read.panels)}\n`);
        await run.shot(page, `foot-${cell.name}`);
        expect(read.panels.length, 'the slot above the box holds panels').toBeGreaterThan(0);
        for (const panel of read.panels.filter(p => p.empty)) {
          expect(panel.display, `${panel.id} is empty and takes no place`).toBe('none');
          expect(panel.height).toBe(0);
        }
        const reader = read.panels.find(p => p.id === 'voice.auto-read');
        expect(reader, 'voice.auto-read is mounted').toBeDefined();
        expect(reader?.onlyForScreenReader, 'it holds only its line for the screen reader').toBe(true);
        expect(reader?.position, 'out of the flow, not hidden').toBe('absolute');
        expect(await page.locator('[data-panel="voice.auto-read"] .sr-only[role="status"]').count()).toBe(1);
        expect(read.transcriptPadBottom).toBe('12px');
      }));
});
