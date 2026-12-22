/**
 * SETTINGS › CONNECTION IN A REAL BROWSER over fake data (`fixtures/connection-settings-scene.tsx`): the tab shows the
 * live connection figures for the machine, and nothing scrolls sideways at phone width.
 *
 * Set `FY_CONNECTION_SETTINGS_SHOTS_DIR` to keep the pictures (1280 and 390, light and dark; `before-` is the tab with no
 * stats source, `after-` with it).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const visual = visualScene({
  entry: 'fixtures/connection-settings-scene.tsx',
  from: import.meta.dir,
  shots: 'CONNECTION_SETTINGS',
});
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_CONNECTION_SETTINGS_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

describe('Settings › Connection', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => THEMES.map(theme => ({ ...v, theme, scheme: theme.endsWith('dark') ? 'dark' : 'light' }))),
  ))
    for (const theme of THEMES.filter(item => item === viewport.theme))
      it(`shows the live connection figures (${viewport.name}, ${theme})`, async () => {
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
        const noSideScroll = async () =>
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        try {
          await tab.goto(`${origin}/?theme=${theme}&stats=off`);
          await tab.locator('[data-connection-preference]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-connection-stats]').count()).toBe(0);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `before-settings-${viewport.name}-${theme}.png`) });

          await tab.goto(`${origin}/?theme=${theme}`);
          const block = tab.locator('[data-connection-preference] [data-connection-stats]');
          await block.waitFor({ state: 'visible' });
          const read = async (id: string) => await block.locator(`[data-stat="${id}"] dd`).innerText();
          expect(await read('carrier')).toBe('Relay');
          expect(await read('ping')).toMatch(/^\d+ ms$/u);
          expect(await read('missed')).toBe('4%');
          expect(await read('in')).toBe('3.8 KB/s');
          await noSideScroll();
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `after-settings-${viewport.name}-${theme}.png`) });
        } finally {
          await context.close();
        }
      });
});
