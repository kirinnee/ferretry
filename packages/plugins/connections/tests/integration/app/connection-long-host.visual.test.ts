/**
 * A LONG TUNNEL HOSTNAME BREAKS INSIDE THE CONNECTION CARD, in a real browser over fake data
 * (`fixtures/long-host-scene.tsx`): the hostname has no break point of its own, so at a phone (390), a Fold (884)
 * and a desktop (1280), and at enlarged text, the status line must wrap and nothing may leave the card or the screen.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({ entry: 'fixtures/long-host-scene.tsx', from: import.meta.dir });
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '884', width: 884, height: 900, phone: false },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;
const TEXT_SIZES = [
  { name: 'normal', size: '' },
  { name: 'enlarged', size: '150%' },
] as const;

describe('a long tunnel hostname on the Connection card', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => TEXT_SIZES.map(text => ({ ...v, text, scheme: text.endsWith('dark') ? 'dark' : 'light' }))),
  )) {
    for (const text of TEXT_SIZES.filter(item => item === viewport.text)) {
      it(`stays inside the card (${viewport.name}, ${text.name} text)`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: 1,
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
          await tab.goto(`${origin}/?text=${text.size}`);
          const status = tab.locator('[data-connection-status]');
          await status.waitFor({ state: 'visible' });
          expect(await status.innerText()).toContain('egvpbmmijxzmrri7.ferretry.stream');
          const card = await tab.locator('[data-active-carrier]').boundingBox();
          const line = await status.boundingBox();
          expect(card).not.toBeNull();
          expect(line).not.toBeNull();
          // Nothing leaves the card on the right, and nothing leaves the screen.
          expect((line?.x ?? 0) + (line?.width ?? 0)).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0) + 0.5);
          // The hostname itself (the muted span) ends inside the card, which a box wider than its text would hide.
          const spanRight = await status.evaluate(element => {
            const span = element.querySelector('span');
            const range = document.createRange();
            if (span === null) return Number.POSITIVE_INFINITY;
            range.selectNodeContents(span);
            return Math.max(...Array.from(range.getClientRects(), rect => rect.right));
          });
          expect(spanRight).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0) + 0.5);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        } finally {
          await context.close();
        }
      });
    }
  }
});
