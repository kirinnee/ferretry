/**
 * THE "SCREENS FERRETRY CLEARS" TASK in a real browser over a FIXED FAKE screen (`fixtures/warden-dialog-rules-scene.tsx`): a
 * proposed rule (the row it would press marked, the owner's yes offered) and a held one (shown, never saved), on a phone (390)
 * and a desktop (1280), light and dark. No real pane, ferret or secret is drawn.
 * Set `FY_WARDEN_DIALOG_RULES_SHOTS_DIR` to keep the pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({
  entry: 'fixtures/warden-dialog-rules-scene.tsx',
  from: import.meta.dir,
  shots: 'WARDEN_DIALOG_RULES',
});
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_WARDEN_DIALOG_RULES_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

const STATES = [
  { name: 'proposal', expects: 'the rule would press this', saves: true },
  { name: 'held', expects: 'it is held', saves: false },
] as const;

describe('the screens Ferretry clears, over a fake screen', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => THEMES.map(theme => ({ ...v, theme, scheme: theme.endsWith('dark') ? 'dark' : 'light' }))),
  )) {
    for (const theme of THEMES.filter(item => item === viewport.theme)) {
      for (const state of STATES) {
        it(`shows ${state.name} (${viewport.name}, ${theme})`, async () => {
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
            await tab.goto(`${origin}/?theme=${theme}&state=${state.name === 'held' ? 'held' : 'proposal'}`);
            const task = tab.locator('[aria-label="Screens Ferretry clears"]');
            await task.waitFor({ state: 'visible' });
            const text = await task.innerText();
            expect(text).toContain(state.expects);
            expect(text.includes('Save this rule')).toBe(state.saves);
            // No horizontal scroll on a phone: the card fits the width it is given.
            expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
            if (shotsDir !== '')
              await tab.screenshot({
                path: join(shotsDir, `${viewport.name}-${theme}-dialog-rules-${state.name}.png`),
                fullPage: true,
              });
          } finally {
            await context.close();
          }
        });
      }
    }
  }
});
