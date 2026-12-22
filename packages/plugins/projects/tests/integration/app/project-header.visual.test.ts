/**
 * The project page's header facts and "needs you" strip in a real browser: the REAL detail page over a scripted daemon
 * (fake names, no network), at 390 and 1280, light and dark, asserting the strip's words, 44 px targets and no sideways
 * scroll in each state.
 *
 *   both     2 asks and 1 red check: two buttons
 *   asks     only asks
 *   checks   only a red check
 *   failed   the PRs read failed: "Couldn’t check PRs" beside 2 asks (a failed read is never "nothing")
 *   none     nothing needs the owner: no strip at all
 *   bare     no account linked: the header says so
 *
 * Set `FY_PROJECT_HEADER_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: 'fixtures/project-header-scene.tsx',
  from: import.meta.dir,
  shots: 'PROJECT_HEADER',
  context: { reducedMotion: 'reduce' },
});

/** The phone-light row is first: the sample takes the first match. Every STATE (below) runs in the default run; only width x scheme is sampled. */
const GRID = [
  { name: '390', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280', width: 1_280, height: 900, phone: false, scheme: 'dark' },
] as const;

const STATES: readonly {
  name: string;
  query: string;
  strip: readonly string[];
  account: string;
  /** The line a failed source shows. */
  note?: string;
}[] = [
  { name: 'both', query: 'needs=both', strip: ['2 asks', '1 red check'], account: '@adelphi' },
  { name: 'asks', query: 'needs=asks', strip: ['2 asks'], account: '@adelphi' },
  { name: 'checks', query: 'needs=checks', strip: ['1 red check'], account: '@adelphi' },
  { name: 'failed', query: 'needs=failed', strip: ['2 asks'], account: '@adelphi', note: 'Couldn’t check PRs' },
  { name: 'none', query: 'needs=none', strip: [], account: '@adelphi' },
  { name: 'bare', query: 'needs=both&account=0', strip: ['2 asks', '1 red check'], account: 'No account linked' },
];

// One page per cell: each state is a navigation on it, not a new browser context.
for (const cell of cells(GRID)) {
  const live = scene.page(cell);
  describe(`project header and needs strip: ${cell.name} ${cell.scheme}`, () => {
    for (const state of STATES)
      it(state.name, async () => {
        const { page, run } = await live.get();
        await run.goto(`/?theme=studio-${cell.scheme}&${state.query}`);
        await page.waitForSelector('[data-project-facts]');
        await settled(page);
        await run.shot(page, `${cell.name}-${cell.scheme}-${state.name}`);
        expect(await page.locator('[data-project-facts]').textContent()).toContain(state.account);
        const buttons = await page.locator('[data-project-need]').allInnerTexts();
        expect(buttons).toEqual([...state.strip]);
        if (state.note !== undefined)
          expect(await page.locator('[data-project-need-note]').allInnerTexts()).toEqual([state.note]);
        if (state.strip.length === 0 && state.note === undefined)
          expect(await page.locator('[data-project-needs]').count()).toBe(0);
        for (const box of await page
          .locator('[data-project-need]')
          .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
          expect(box, 'a strip button is at least 44 px tall').toBeGreaterThanOrEqual(44);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
      });
  });
}
