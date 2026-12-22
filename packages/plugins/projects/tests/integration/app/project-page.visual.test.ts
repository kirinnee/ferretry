/**
 * The project page in a real browser, over fake data: the header facts, the "needs you" strip and the tabs, at 390 and
 * 1280 px, light and dark. Each view sits inside the screen (no sideways scroll; the tab bar may scroll inside itself),
 * every tab and strip button is a 44 px target. Set `FY_PROJECT_PAGE_SHOTS_DIR` to keep `<viewport>-<scheme>-<view>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/project-page-scene.tsx', from: import.meta.dir, shots: 'PROJECT_PAGE' });

/** The phone-light row is first: the sample takes the first match. Every VIEW (state) runs in the default run; only width x scheme is sampled. */
const GRID = [
  { name: '390', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'dark' },
] as const;

/** Each view: its query, what must be on screen first, and what the page must say. */
const VIEWS: Readonly<Record<string, { query: string; ready: string; says: string }>> = {
  board: { query: 'tab=board', ready: '[data-project-tabpanel="board"] section', says: 'Fix the flaky retry' },
  prs: { query: 'tab=prs', ready: '[data-project-tabpanel="prs"] section', says: 'PRs & CI' },
  ferrets: { query: 'tab=ferrets', ready: '[data-project-agents="ready"]', says: 'hayden' },
  files: { query: 'tab=files', ready: '[data-project-tabpanel="files"] section', says: 'Files' },
  runs: { query: 'tab=runs', ready: '[data-project-tabpanel="runs"] section', says: 'Runs' },
  more: { query: 'tab=more', ready: '[data-project-tabpanel="more"]', says: 'Provenance' },
  'failed-strip': { query: 'tab=board&needs=failed', ready: '[data-project-needs]', says: 'Couldn’t check PRs' },
  'asks-only': { query: 'tab=board&needs=asks', ready: '[data-project-needs]', says: '2 asks' },
  quiet: { query: 'tab=ferrets&needs=none', ready: '[data-project-agents="ready"]', says: 'nitroso' },
  'own-plugins-only': { query: 'plugins=none', ready: '[data-project-tabpanel="ferrets"]', says: 'Active ferrets' },
};

// One page per cell: each view is a navigation on it, not a new browser context.
describe('the project page', () => {
  for (const cell of cells(GRID)) {
    const live = scene.page(cell);
    for (const [name, view] of Object.entries(VIEWS)) {
      it(`${name} sits inside the screen with 44 px targets (${cell.name}, ${cell.scheme})`, async () => {
        const { page: tab, run } = await live.get();
        await run.goto(`/?theme=studio-${cell.scheme}&${view.query}`);
        await tab.waitForSelector(view.ready, { timeout: 15_000 });
        await settled(tab);
        const m = await tab.evaluate(() => {
          const scene = document.querySelector('[data-scene-ready]') as HTMLElement;
          const bar = scene.querySelector('[role="tablist"]');
          // The tab bar scrolls inside itself, so what it holds is measured by the bar's own edge, not by each tab.
          const widest = [...scene.querySelectorAll<HTMLElement>('*')]
            .filter(node => bar === null || !bar.contains(node) || node === bar)
            .reduce((right, node) => Math.max(right, node.getBoundingClientRect().right), 0);
          const smallTargets = [
            ...scene.querySelectorAll<HTMLElement>('[role="tab"], [data-project-need], [data-project-start]'),
          ]
            .map(node => ({ what: node.textContent?.trim() ?? '', height: node.getBoundingClientRect().height }))
            .filter(target => target.height < 43.5);
          return {
            text: scene.textContent ?? '',
            widest,
            viewportWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            tabs: [...scene.querySelectorAll('[role="tab"]')].map(node => node.textContent),
            selected: scene.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? null,
            strip: scene.querySelector('[data-project-needs]')?.textContent ?? null,
            facts: scene.querySelector('[data-project-facts]')?.textContent ?? '',
            smallTargets,
          };
        });
        expect(m.text).toContain(view.says);
        expect(m.widest).toBeLessThanOrEqual(m.viewportWidth + 0.5);
        expect(m.scrollWidth).toBeLessThanOrEqual(cell.width);
        expect(m.smallTargets).toEqual([]);
        expect(m.facts).toContain('@fake-octo');
        expect(m.facts).toContain('zinc');
        expect(m.facts).toContain('active');
        if (name === 'board') {
          expect(m.tabs).toEqual(['Board', 'PRs', 'Ferrets', 'Files', 'Runs', 'More']);
          expect(m.selected).toBe('Board');
          expect(m.strip).toContain('2 asks');
          expect(m.strip).toContain('1 red check');
        }
        if (name === 'more') {
          // The links to screens that exist, each a 44 px target inside the screen.
          const links = await tab.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>('[data-project-more-link]')].map(node => ({
              id: node.dataset.projectMoreLink,
              height: node.getBoundingClientRect().height,
              right: node.getBoundingClientRect().right,
            })),
          );
          expect(links.map(link => link.id)).toEqual(['releases', 'issues', 'limits']);
          for (const link of links) {
            expect(link.height).toBeGreaterThanOrEqual(43.5);
            expect(link.right).toBeLessThanOrEqual(cell.width);
          }
        }
        if (name === 'failed-strip') expect(m.strip).toContain('Couldn’t check PRs');
        if (name === 'quiet') expect(m.strip).toBeNull();
        if (name === 'own-plugins-only') expect(m.tabs).toEqual(['Ferrets', 'Files', 'More']);
        console.info(
          `[project-page] ${name} ${cell.name} ${cell.scheme}: widest ${m.widest.toFixed(1)} of ${m.viewportWidth}, scrollWidth ${m.scrollWidth}`,
        );

        await run.shot(tab, `${cell.name}-${cell.scheme}-${name}`, { fullPage: true });
        if (name === 'more') {
          // The page scrolls inside its own box: shoot it scrolled to the "Elsewhere" links.
          await tab.evaluate(() =>
            document.querySelector('[data-project-more-links]')?.scrollIntoView({ block: 'center' }),
          );
          await settled(tab);
          await run.shot(tab, `${cell.name}-${cell.scheme}-${name}-bottom`);
        }
      });
    }
  }
});
