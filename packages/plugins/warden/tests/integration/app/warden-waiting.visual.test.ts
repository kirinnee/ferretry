/**
 * THE WARDEN STEP WHILE ITS READ IS HELD, in a real browser over fake data (`fixtures/warden-waiting-scene.tsx`): it says what
 * it waits for (a passkey confirmation) instead of drawing nothing, on a phone (390) and a desktop (1280), light and dark.
 *
 * Set `FY_WARDEN_WAITING_SHOTS_DIR` to keep the pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({
  entry: 'fixtures/warden-waiting-scene.tsx',
  from: import.meta.dir,
  shots: 'WARDEN_WAITING',
});
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_WARDEN_WAITING_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

describe('the Warden step while its read is held', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => THEMES.map(theme => ({ ...v, theme, scheme: theme.endsWith('dark') ? 'dark' : 'light' }))),
  )) {
    for (const theme of THEMES.filter(item => item === viewport.theme)) {
      it(`says what it is waiting for (${viewport.name}, ${theme})`, async () => {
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
          const note = tab.locator('[aria-label="Reading the Warden settings"]');
          await note.waitFor({ state: 'visible' });
          expect(await note.innerText()).toContain('confirm');
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-warden-waiting.png`) });
        } finally {
          await context.close();
        }
      });
    }
  }
});
