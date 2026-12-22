/**
 * THE ISSUES SECTION AND THE ISSUE PAGE in a real browser over fake data (`fixtures/issues-scene.tsx`), at 1280 and 390
 * wide, light and dark: every list state draws (issues with labels, comments and a card already made; none open; unread; an
 * old check; more on GitHub), nothing scrolls sideways (even with unbroken 100-character words and a bidi override), the page
 * draws the description and comments inert, and one press of "Make a task" shows "Task &F412".
 *
 * Set `FY_ISSUES_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({ entry: 'fixtures/issues-scene.tsx', from: import.meta.dir, shots: 'ISSUES' });
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_ISSUES_SHOTS_DIR ?? '';

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
/** The sample: phone-light and desktop-dark. FY_VISUAL_GRID=full runs every cell. Every state still runs in each. */
const CELLS = cells(VARIANTS);

describe('Issues section and issue page', () => {
  for (const kind of ['states', 'long', 'page', 'made'] as const) {
    for (const variant of CELLS) {
      it(`${kind} at ${variant.name}: draws, never scrolls sideways, no stray errors`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: variant.width, height: variant.height },
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
          colorScheme: variant.scheme,
        });
        await context.addInitScript(FILL_PAGE);
        const tab = await context.newPage();
        const problems: string[] = [];
        const requested: string[] = [];
        tab.on('pageerror', error => problems.push(error.message));
        tab.on('console', message => message.type() === 'error' && problems.push(message.text()));
        tab.on('request', request => requested.push(request.url()));
        try {
          await tab.goto(`${visual.origin()}/?theme=studio-${variant.scheme}&case=${kind}`);
          const page = kind === 'page' || kind === 'made';
          await tab.waitForSelector(page ? '[data-issue-header]' : '[data-issues]');
          const measure = async () =>
            await tab.evaluate(() => {
              const scrollers = [
                ...document.querySelectorAll<HTMLElement>('[data-issue-page], [data-issues-repo], main'),
              ];
              return {
                sideways: Math.max(
                  document.documentElement.scrollWidth - document.documentElement.clientWidth,
                  ...scrollers.map(each => each.scrollWidth - each.clientWidth),
                ),
                culprits: [...document.querySelectorAll<HTMLElement>('main *')]
                  .filter(each => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0)
                  .slice(0, 4)
                  .map(
                    each =>
                      `${each.tagName}.${String(each.className).slice(0, 60)}:${each.scrollWidth}/${each.clientWidth}`,
                  ),
                panels: document.querySelectorAll('[data-issues-repo]').length,
                rows: document.querySelectorAll('[data-issue-row]').length,
                old: document.querySelectorAll('[data-issues-checked="old"]').length,
                unread: document.querySelectorAll('[data-issues-unread]').length,
                cards: [...document.querySelectorAll('[data-issue-card]')].map(each => each.textContent),
                empty: document.body.innerText.includes('No open issues.'),
                moreOnGithub: document.body.innerText.includes('More open issues are on GitHub.'),
                button: document.querySelector('[data-issue-make-card]') !== null,
                entries: document.querySelectorAll('[data-pull-entry]').length,
                injected: document.querySelectorAll('[data-issue-conversation] script, [data-issue-conversation] img')
                  .length,
              };
            });
          const measured = await measure();
          console.log(`issues measured ${kind} ${variant.name}: ${JSON.stringify(measured)}`);
          expect(measured.sideways).toBeLessThanOrEqual(0);
          expect(measured.injected).toBe(0);
          if (kind === 'states') {
            expect(measured.panels).toBe(4);
            expect(measured.rows).toBe(4);
            expect(measured.old).toBe(1);
            expect(measured.unread).toBe(1);
            expect(measured.cards).toEqual(['Task &F312']);
            expect(measured.empty).toBe(true);
            expect(measured.moreOnGithub).toBe(true);
          } else if (kind === 'long') {
            expect(measured.panels).toBe(1);
            // 30 issues are folded to five and a button; nothing is dropped.
            expect(measured.rows).toBe(5);
            expect(await tab.locator('[data-issues-more]').count()).toBe(1);
          } else if (kind === 'page') {
            expect(measured.button).toBe(true);
            expect(measured.entries).toBe(4);
            await tab.click('[data-issue-make-card]');
            await tab.waitForSelector('[data-issue-card="F412"]');
            expect((await measure()).cards).toEqual(['Task &F412']);
            expect(await tab.locator('[data-issue-make-card]').count()).toBe(0);
          } else if (kind === 'made') {
            expect(measured.button).toBe(false);
            expect(measured.cards).toEqual(['Task &F412']);
          }
          if (shotsDir !== '') {
            await tab.setViewportSize({ width: variant.width, height: variant.phone ? 2600 : 1600 });
            await tab.screenshot({ path: join(shotsDir, `${variant.name}-${kind}.png`) });
          }
          // The page never asked for a stranger's picture or opened a network request of its own.
          expect(requested.filter(url => url.includes('evil.example'))).toEqual([]);
          expect(problems).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});
