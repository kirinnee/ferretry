/**
 * "Folder not found" in a real browser, over fake data: the recovery panel a project page shows when its folder was moved.
 * Five states, at 390 and 1280 px, light and dark: the panel, the picker it opens, the daemon's refusal, the home-folder
 * question, and the different-repository question. Each must sit inside the viewport with no sideways scroll and read at WCAG AA. Set `FY_FOLDER_MISSING_SHOTS_DIR` to
 * keep `<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const scene = visualScene({
  entry: 'fixtures/folder-missing-scene.tsx',
  from: import.meta.dir,
  shots: 'FOLDER_MISSING',
});

/** The phone-light row is first: the sample takes the first match. Every STATE (READY below) runs in the default run; only width x scheme is sampled. */
const GRID = [
  { name: '390', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'dark' },
] as const;

/** The state's own marker: what must be on screen before the page is judged. */
const READY: Readonly<Record<string, string>> = {
  start: '[data-folder-missing-move]',
  picker: '[data-explorer-state="ready"]',
  refused: '[data-folder-missing-refusal]',
  home: '[data-home-folder-warning]',
  different: '[data-folder-different-repo]',
  report: '[data-moved-note]',
  uncertain: '[data-moved-note]',
};

// One page per cell: each state is a navigation on it, not a new browser context.
describe('"Folder not found" on a project page', () => {
  for (const cell of cells(GRID)) {
    const live = scene.page(cell);
    for (const state of Object.keys(READY)) {
      it(`${state} sits inside the screen, readable (${cell.name}, ${cell.scheme})`, async () => {
        const { page: tab, run } = await live.get();
        await run.goto(`/?theme=studio-${cell.scheme}&view=${state}`);
        await tab.waitForSelector(READY[state] as string, { timeout: 15_000 });
        await settled(tab);
        const m = await tab.evaluate(() => {
          const panel = document.querySelector('[data-folder-missing], [data-moved-note]') as HTMLElement;
          const box = panel.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            viewportWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            title: panel.querySelector('h2')?.textContent ?? panel.textContent ?? '',
            proseWordBreak: getComputedStyle(panel.querySelector('p') ?? panel).wordBreak,
            pathWrap:
              panel.querySelector('[data-moved-path]') === null
                ? ''
                : getComputedStyle(panel.querySelector('[data-moved-path]') as Element).overflowWrap,
            commands: panel.querySelectorAll('pre code').length,
            copyButtons: panel.querySelectorAll('button[aria-label^="Copy repair command"]').length,
          };
        });
        expect(m.title).toContain(state === 'report' || state === 'uncertain' ? 'Moved.' : 'Folder not found');
        if (state === 'uncertain') {
          expect(m.title).toContain('belongs to another repository');
          expect(m.title).not.toContain('git --git-dir');
        }
        if (state === 'report' || state === 'uncertain') {
          expect(m.proseWordBreak).toBe('normal');
          expect(m.pathWrap).toBe('anywhere');
          expect(m.commands).toBe(state === 'report' ? 1 : 0);
          expect(m.copyButtons).toBe(state === 'report' ? 1 : 0);
        }
        expect(m.left).toBeGreaterThanOrEqual(0);
        expect(m.right).toBeLessThanOrEqual(m.viewportWidth + 0.5);
        expect(m.scrollWidth).toBeLessThanOrEqual(cell.width);
        if (state === 'report') {
          const command = tab.locator('[data-moved-note] pre');
          expect(await command.evaluate(node => getComputedStyle(node).overflowX)).toBe('auto');
          expect(await command.getAttribute('tabindex')).toBe('0');
          await command.focus();
          await tab.keyboard.press('ArrowRight');
          await tab.waitForFunction(() => (document.querySelector('[data-moved-note] pre')?.scrollLeft ?? 0) > 0);
        }
        console.info(
          `[move] ${state} ${cell.name} ${cell.scheme}: x ${m.left.toFixed(1)}..${m.right.toFixed(1)} of ${m.viewportWidth}, scrollWidth ${m.scrollWidth}`,
        );

        await run.shot(tab, `${cell.name}-${cell.scheme}-${state}`, { fullPage: true });
      });
    }
  }
});
