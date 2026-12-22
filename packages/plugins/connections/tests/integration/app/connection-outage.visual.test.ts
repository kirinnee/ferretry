/**
 * ONE MACHINE'S OUTAGE ON ITS CONNECTION CARD, in a real browser over fake data (`fixtures/connection-outage-scene.tsx`):
 * the lost-for time, the automatic attempt count and Retry now are on screen, on a phone (390) and a desktop (1280),
 * light and dark (S-0145).
 *
 * Set `FY_CONNECTION_OUTAGE_SHOTS_DIR` to keep the pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({
  entry: 'fixtures/connection-outage-scene.tsx',
  from: import.meta.dir,
  shots: 'CONNECTION_OUTAGE',
});
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_CONNECTION_OUTAGE_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

describe('one machine’s outage on its Connection card', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => THEMES.map(theme => ({ ...v, theme, scheme: theme.endsWith('dark') ? 'dark' : 'light' }))),
  )) {
    for (const theme of THEMES.filter(item => item === viewport.theme)) {
      it(`S-0145 shows how long, how many attempts and Retry now (${viewport.name}, ${theme})`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        await context.addInitScript(FILL_PAGE);
        const origin = visual.origin();
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?theme=${theme}`);
          const outage = tab.locator('[data-connection-outage]');
          await outage.waitFor({ state: 'visible' });
          expect(await tab.locator('[data-connection-meta]').innerText()).toBe(
            'Lost 2 minutes ago · 3 automatic attempts',
          );
          const retry = tab.locator('[data-connection-retry]');
          expect(await retry.innerText()).toBe('Retry now');
          // Reachable by a thumb on a phone, and nothing runs off the screen.
          expect((await retry.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-connection-outage.png`) });
        } finally {
          await context.close();
        }
      });
    }
  }
});
