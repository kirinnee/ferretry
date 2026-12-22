/**
 * THE RELEASES SECTION in a real browser over fake data (`fixtures/releases-scene.tsx`), at 1280 and 390 wide, light and
 * dark: every state draws (a release with PRs waiting, nothing new, no release yet, a repository that could not be read, a
 * count that could not be read, an old check), it never scrolls sideways (even with one unbroken 100-character tag), and
 * stays calm.
 *
 * Set `FY_RELEASES_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({ entry: 'fixtures/releases-scene.tsx', from: import.meta.dir, shots: 'RELEASES' });
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_RELEASES_SHOTS_DIR ?? '';

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
/** The sample: phone-light and desktop-dark. FY_VISUAL_GRID=full runs every cell. Every state still runs in each. */
const CELLS = cells(VARIANTS);

describe('Releases section', () => {
  for (const kind of ['states', 'long'] as const) {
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
        tab.on('pageerror', error => problems.push(error.message));
        try {
          await tab.goto(`${visual.origin()}/?theme=studio-${variant.scheme}&case=${kind}`);
          await tab.waitForSelector('[data-releases]');
          const measured = await tab.evaluate(() => ({
            panels: document.querySelectorAll('[data-release-repo]').length,
            sideways: Math.max(
              document.documentElement.scrollWidth - document.documentElement.clientWidth,
              ...[...document.querySelectorAll<HTMLElement>('[data-release-repo]')].map(
                panel => panel.scrollWidth - panel.clientWidth,
              ),
            ),
            old: document.querySelectorAll('[data-release-checked="old"]').length,
            unread: document.querySelectorAll('[data-release-unread]').length,
            none: document.body.innerText.includes('No releases yet.'),
            nothingNew: document.body.innerText.includes('Nothing new on'),
          }));
          console.log(`releases measured ${kind} ${variant.name}: ${JSON.stringify(measured)}`);
          expect(measured.sideways).toBeLessThanOrEqual(0);
          if (kind === 'states') {
            expect(measured.panels).toBe(6);
            expect(measured.old).toBe(1);
            expect(measured.unread).toBe(2);
            expect(measured.none).toBe(true);
            expect(measured.nothingNew).toBe(true);
          } else {
            expect(measured.panels).toBe(1);
            // 30 waiting PRs are folded to five and a button; nothing is dropped.
            expect(await tab.locator('[data-release-pull]').count()).toBe(5);
            expect(await tab.locator('[data-release-more]').count()).toBe(1);
          }
          if (shotsDir !== '') {
            await tab.setViewportSize({ width: variant.width, height: variant.phone ? 2600 : 1600 });
            await tab.screenshot({ path: join(shotsDir, `${variant.name}-${kind}.png`) });
          }
          expect(problems).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});
