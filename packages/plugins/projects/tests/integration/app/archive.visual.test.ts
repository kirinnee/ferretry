/**
 * Archiving in a real browser, over fake data: the list with a project set aside (muted card, chip, "Archived" filter), the
 * Archive section and its cleanup offer, an archived project's page line, "Bring back <name>'s board" and the "deleted" page.
 * Each at 390 and 1280 px, light and dark: inside the viewport, no sideways scroll. Set `FY_ARCHIVE_SHOTS_DIR` to keep
 * `<viewport>-<scheme>-<view>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/archive-scene.tsx', from: import.meta.dir, shots: 'ARCHIVE' });

/** The phone-light row is first: the sample takes the first match. Every VIEW (state) runs in the default run; only width x scheme is sampled. */
const GRID = [
  { name: '390', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'dark' },
] as const;

/** Each view's own marker: what must be on screen before the page is judged, and what it must say. */
const VIEWS: Readonly<Record<string, { ready: string; says: string }>> = {
  list: { ready: '[data-projects-filter-archived]', says: 'Archived (1)' },
  archived: { ready: '[data-project-archived-chip]', says: 'old-docs' },
  ask: { ready: '[data-archive-cleanup]', says: 'merged pull request' },
  'ask-pending': { ready: '[data-archive-count-pending]', says: 'Checking running ferrets' },
  'archived-section': { ready: '[data-unarchive]', says: 'is archived' },
  banner: { ready: '[data-project-archived]', says: 'read-only' },
  offer: { ready: '[data-bring-back]', says: 'old-board' },
  gone: { ready: '[data-project-detail="gone"]', says: 'never used again' },
};

// One page per cell: each view is a navigation on it, not a new browser context.
describe('archiving a project', () => {
  for (const cell of cells(GRID)) {
    const live = scene.page(cell);
    for (const [name, view] of Object.entries(VIEWS)) {
      it(`${name} sits inside the screen, readable (${cell.name}, ${cell.scheme})`, async () => {
        const { page: tab, run } = await live.get();
        await run.goto(`/?theme=studio-${cell.scheme}&view=${name}`);
        await tab.waitForSelector(view.ready, { timeout: 15_000 });
        await settled(tab);
        const m = await tab.evaluate(() => {
          const scene = document.querySelector('[data-scene-ready]') as HTMLElement;
          const widest = [...scene.querySelectorAll<HTMLElement>('*')].reduce(
            (right, node) => Math.max(right, node.getBoundingClientRect().right),
            0,
          );
          return {
            text: scene.textContent ?? '',
            widest,
            viewportWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
          };
        });
        expect(m.text).toContain(view.says);
        expect(m.widest).toBeLessThanOrEqual(m.viewportWidth + 0.5);
        expect(m.scrollWidth).toBeLessThanOrEqual(cell.width);
        console.info(
          `[archive] ${name} ${cell.name} ${cell.scheme}: widest ${m.widest.toFixed(1)} of ${m.viewportWidth}, scrollWidth ${m.scrollWidth}`,
        );

        await run.shot(tab, `${cell.name}-${cell.scheme}-${name}`, { fullPage: true });
      });
    }
  }
});
