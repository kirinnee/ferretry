/**
 * THE PRS & CI SCREEN in a real browser over fake data (`fixtures/pulls-list-scene.tsx`), at 1280 and 390 wide, light
 * and dark: it draws, never scrolls sideways (even with one unbroken 100-character title), and stays calm.
 *
 * Set `FY_PULLS_LIST_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/pulls-list-scene.tsx', from: import.meta.dir, shots: 'PULLS_LIST' });
const shotsDir = process.env.FY_PULLS_LIST_SHOTS_DIR ?? '';

/** The page fills the window, as the screen does in the app. */
const FILL = 'html, body, #root { height: 100%; margin: 0; }';
const open = async (tab: Page, origin: string, query: string): Promise<void> => {
  await tab.goto(`${origin}/?${query}`);
  await tab.addStyleTag({ content: FILL });
};

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
/** The sample: phone-light and desktop-dark. FY_VISUAL_GRID=full runs all four. Every state (case) still runs in each cell. */
const CELLS = cells(VARIANTS);

const WAIT_FOR: Record<string, string> = {
  empty: '[data-pulls-needs-account]',
  mixed: '[data-pull-row]',
  running: '[data-pull-ci="running"]',
  paused: '[data-pulls-paused]',
  long: '[data-pull-row]',
  failing: '[data-pull-row]',
  'tab-failing': '[data-pull-row]',
};

describe('PRs & CI screen', () => {
  for (const variant of CELLS) {
    // One page per cell: every case below is a fresh load of the scene on it.
    const live = scene.page(variant);
    for (const kind of ['empty', 'mixed', 'running', 'paused', 'long', 'failing', 'tab-failing'] as const) {
      it(`${kind} at ${variant.name}: draws, never scrolls sideways, no stray errors`, async () => {
        const { page: tab, run } = await live.get();
        const seen = run.errors.length;
        // `failing` and `tab-failing` open on the red count's link: the Failing filter, in the address.
        const filter = kind === 'failing' || kind === 'tab-failing' ? '&filter=failing' : '';
        await open(tab, run.origin, `theme=studio-${variant.scheme}&case=${kind}${filter}`);
        await tab.waitForSelector(WAIT_FOR[kind] as string);
        await settled(tab);
        if (kind === 'mixed' || kind === 'long') await tab.locator('[data-pulls-filter="all"]').click();
        const sideways = await tab.evaluate(() => {
          const main = document.querySelector('[data-pulls-list]');
          return Math.max(
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
            main === null ? 0 : main.scrollWidth - main.clientWidth,
          );
        });
        expect(sideways).toBeLessThanOrEqual(0);
        if (kind === 'long') {
          // 24 routine PRs and two odd ones are folded to a page, and the rest is one press away.
          expect(await tab.locator('[data-pull-row]').count()).toBe(20);
        }
        if (kind === 'failing' || kind === 'tab-failing') {
          // Two old red PRs behind 25 newer healthy ones: exactly the red ones are drawn, the chip says so, and All brings the rest.
          expect(await tab.locator('[data-pull-row]').count()).toBe(2);
          expect(await tab.locator('[data-pull-ci="failing"]').count()).toBe(2);
          expect(await tab.locator('[data-pulls-filter="failing"]').getAttribute('aria-pressed')).toBe('true');
          await tab.locator('[data-pulls-filter="all"]').click();
          expect(await tab.locator('[data-pull-row]').count()).toBe(20);
          await tab.locator('[data-pulls-filter="failing"]').click();
          expect(await tab.locator('[data-pull-row]').count()).toBe(2);
        }
        if (shotsDir !== '') {
          await run.shot(tab, `${variant.name}-${kind}`, { fullPage: true });
          if (kind === 'mixed') {
            // The notify choices, open: the one part of the screen a closed disclosure hides.
            await tab.locator('[data-pulls-notify] summary').first().click();
            await run.shot(tab, `${variant.name}-${kind}-notify`, { fullPage: true });
          }
        }
        expect(run.errors.slice(seen)).toEqual([]);
      });
    }
  }
});

/**
 * r11 S7, the owner's line: "I don't understand 'Watch this project's pull requests'. If a GitHub account is linked,
 * watch by default and show the PRs; the checkbox becomes a quiet 'Stop watching'". Computed geometry and DOM, in real
 * Chromium, over a client that decides like the daemon (see the scene). The measured numbers go in the PR body.
 */
describe('r11 S7: PRs are watched by default when an account is linked', () => {
  for (const variant of CELLS) {
    const live = scene.page(variant);
    it(`project with a linked account at ${variant.name}: PRs show, only a quiet Stop watching, one PATCH to stop, ticks keep the watch`, async () => {
      const { page: tab, run } = await live.get();
      const seen = run.errors.length;
      await open(tab, run.origin, `theme=studio-${variant.scheme}&case=default&project=A`);
      await tab.waitForSelector('[data-pull-row]');
      await settled(tab);

      // (a) PR rows with no setup; no watch checkbox; a quiet button, not a full row.
      const measured = await tab.evaluate(() => {
        const labelOf = (input: Element): string => (input.closest('label')?.textContent ?? '').trim();
        const watchBoxes = [...document.querySelectorAll('input[type="checkbox"]')].filter(box =>
          /watch/i.test(labelOf(box)),
        );
        const stops = [...document.querySelectorAll('button')].filter(button =>
          /^Stop watching/.test(button.textContent ?? ''),
        );
        const card = document.querySelector('[data-pulls-project]') as HTMLElement;
        const stop = stops[0] as HTMLElement | undefined;
        return {
          rows: document.querySelectorAll('[data-pull-row]').length,
          watchBoxes: watchBoxes.length,
          stops: stops.length,
          cardWidth: card.getBoundingClientRect().width,
          stopWidth: stop?.getBoundingClientRect().width ?? 0,
          stopHeight: stop?.getBoundingClientRect().height ?? 0,
          stopTop: stop?.getBoundingClientRect().top ?? 0,
          lastRowBottom: Math.max(
            ...[...document.querySelectorAll('[data-pull-row]')].map(row => row.getBoundingClientRect().bottom),
          ),
          text: document.body.innerText.includes('Watch this project'),
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      console.log(`S7 measured ${variant.name}: ${JSON.stringify(measured)}`);
      expect(measured.rows).toBeGreaterThanOrEqual(1);
      expect(measured.watchBoxes).toBe(0);
      expect(measured.text).toBe(false);
      expect(measured.stops).toBe(1);
      expect(measured.stopWidth).toBeLessThan(measured.cardWidth * 0.5);
      expect(measured.stopHeight).toBeGreaterThanOrEqual(44);
      // The PRs come first; the control sits after them.
      expect(measured.stopTop).toBeGreaterThan(measured.lastRowBottom);
      expect(measured.sideways).toBeLessThanOrEqual(0);

      // (d) ticking one event sends notify only, and the read after it still has the watch on.
      await tab.locator('[data-pulls-notify] summary').click();
      expect(await tab.locator('[data-pulls-notify-hint]').innerText()).toBe('Pick what should notify your phone.');
      const unticked = await tab
        .locator('[data-pulls-notify-event]')
        .evaluateAll(boxes => boxes.filter(box => (box as HTMLInputElement).checked).length);
      expect(unticked).toBe(0);
      await tab.locator('[data-pulls-notify-event="ciPassed"]').click();
      await tab.waitForFunction(() => (window as unknown as { __patches: unknown[] }).__patches.length === 1);
      await tab.waitForFunction(
        () =>
          (document.querySelector('[data-pulls-notify-event="ciPassed"]') as HTMLInputElement | null)?.checked === true,
      );
      expect(await tab.evaluate(() => (window as unknown as { __patches: unknown[] }).__patches)).toEqual([
        { notify: { ciPassed: true } },
      ]);
      expect(await tab.locator('[data-pulls-stop]').count()).toBe(1);
      expect(await tab.locator('[data-pull-row]').count()).toBeGreaterThanOrEqual(1);

      if (shotsDir !== '') {
        await run.shot(tab, `${variant.name}-default-watched`, { fullPage: true });
      }

      // (b) Stop: exactly one more PATCH {watch:false}; the rows go; "Watch again" shows.
      await tab.locator('[data-pulls-stop]').click();
      await tab.waitForSelector('[data-pulls-watch-again]');
      expect(await tab.evaluate(() => (window as unknown as { __patches: unknown[] }).__patches)).toEqual([
        { notify: { ciPassed: true } },
        { watch: false },
      ]);
      expect(await tab.locator('[data-pull-row]').count()).toBe(0);
      expect(await tab.locator('[data-pulls-watch-again]').innerText()).toBe('Watch again');
      expect(await tab.locator('[data-pulls-empty="watch-off"]').innerText()).toContain(
        'You stopped watching this project.',
      );
      if (shotsDir !== '') await run.shot(tab, `${variant.name}-default-stopped`, { fullPage: true });
      expect(run.errors.slice(seen)).toEqual([]);
    });

    it(`project with NO account at ${variant.name}: no GitHub look at all, and it says so in plain words`, async () => {
      const { page: tab, run } = await live.get();
      await open(tab, run.origin, `theme=studio-${variant.scheme}&case=default&project=B`);
      await tab.waitForSelector('[data-pulls-empty="no-reader"]');
      expect(await tab.locator('[data-pulls-empty="no-reader"]').innerText()).toBe(
        'No GitHub account linked to this project.',
      );
      expect(await tab.locator('[data-pull-row]').count()).toBe(0);
      expect(await tab.locator('[data-pulls-stop]').count()).toBe(0);
      // No dead link: the project page only shows linked accounts and cannot link one, so the words are plain text.
      expect(await tab.locator('[data-pulls-empty="no-reader"] a, [data-pulls-empty="no-reader"] button').count()).toBe(
        0,
      );
      expect(await tab.getByRole('link', { name: /Link a GitHub account/ }).count()).toBe(0);
      if (shotsDir !== '') await run.shot(tab, `${variant.name}-default-no-account`, { fullPage: true });
    });
  }
});
