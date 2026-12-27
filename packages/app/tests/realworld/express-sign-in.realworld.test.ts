/**
 * EXPRESS, THE SIGN-IN PLAN, in a real browser over the REAL app and an invented machine (`?express=1`): a new computer with no AI tool.
 * The button rule of the plan pages: the tool is installed by ONE press (nothing before it), then the sign-in is READY as the page opens
 * with Open and Copy link as buttons in its line; the code is checked at the field (a wrong one is said there, the field emptied), and
 * once it is accepted both lines are ticked, "Signed in." is said and Next is lit. Claude takes a code, ChatGPT the address it ends on.
 * Every name, link and code is made up. With FY_SIGNIN_SHOTS_DIR a picture of each state is kept (a desktop one at 1280x720) and
 * `fit.txt` says how far the shell's main column is taller than its window (0 = no scrolling).
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled as pageSettledInTime, sharedChromium, visualScene } from '../support/browser/index.ts';
import { MACHINE_A, pairLinkOf } from '../integration/fixtures/onboarding-e2e-daemon.ts';
import { IDLE_FRAME_MS, loadAware } from '../integration/fixtures/onboarding-e2e-support.ts';

setDefaultTimeout(240_000);

const scene = new URL('../integration/fixtures/onboarding-e2e-scene.tsx', import.meta.url).pathname;
const shotsDir = process.env.FY_SIGNIN_SHOTS_DIR ?? '';
const sceneHost = visualScene({ entry: scene });
let origin = '';
beforeAll(async () => {
  origin = sceneHost.origin();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 120_000);

const LOOKS = [
  { name: '390-dark', width: 390, height: 844, dark: true },
  { name: '1280-light', width: 1280, height: 720, dark: false },
] as const;

/** The page's own clock is moved on by the hold the product puts on a main button, so a press counts at once. */
const settle = async (tab: Page): Promise<void> => {
  await tab.waitForSelector('[data-step-page]', { state: 'attached', timeout: 5_000 });
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await tab.clock.fastForward(600);
  await pageSettledInTime(tab);
};

const shot = async (tab: Page, width: number, name: string): Promise<void> => {
  if (shotsDir === '') return;
  await new Promise(resolve => setTimeout(resolve, 400));
  const over = await tab.evaluate(() => {
    const box = document.querySelector<HTMLElement>('.fy-main');
    return box === null ? -1 : box.scrollHeight - box.clientHeight;
  });
  await appendFile(`${shotsDir}/fit.txt`, `${width} ${name} over=${over}\n`);
  await tab.screenshot({ path: `${shotsDir}/express-${width}-${name}.png` });
};

describe('Express, the sign-in plan, end to end', () => {
  for (const look of LOOKS)
    it(`${look.name}: Claude takes a code, ChatGPT takes an address; Next is dark until it is accepted`, async () => {
      const browser = await sharedChromium();
      const phone = look.width < 600;
      const context = await browser.newContext({
        viewport: { width: look.width, height: look.height },
        colorScheme: look.dark ? 'dark' : 'light',
        deviceScaleFactor: phone ? 2 : 1,
        hasTouch: phone,
        isMobile: phone,
      });
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      await tab.clock.install();
      tab.setDefaultTimeout(loadAware(60_000, IDLE_FRAME_MS));
      const theme = `studio-${look.dark ? 'dark' : 'light'}`;
      await tab.goto(`${origin}/pair?theme=${theme}&latency=0&express=1`);
      await tab.waitForSelector('[data-slot="nav"], [data-slot="bottom"], .fy-main');
      await tab.evaluate(() => {
        history.pushState(null, '', '/');
        dispatchEvent(new PopStateEvent('popstate'));
      });
      await tab.waitForSelector('[data-pairing-stage="browse"]');
      await tab.getByLabel('Pairing link').fill(pairLinkOf(MACHINE_A, origin));
      await settle(tab);
      await tab.locator('[data-step-next]').click();
      await tab.locator('[data-pairing-stage="confirm"]').waitFor();
      await settle(tab);
      await tab.locator('[data-pairing-stage="confirm"] [data-step-next]').click();
      await tab.waitForURL(/\/onboarding\/setup\?phase=daemon&journey=add-daemon/u);
      await tab.locator('[data-express-go="express"]').click();

      // ── Claude ──
      await tab.locator('[data-express-go="claude"]').click();
      await tab.locator('[data-express-needs]').waitFor();
      expect(await tab.locator('[data-express-needs]').innerText(), 'the tool is not here: said first').toContain(
        'needed first',
      );
      expect(await tab.locator('[data-step-next]').isDisabled(), 'Next is dark').toBe(true);
      expect(await tab.locator('[data-sign-in-open]').count(), 'nothing is prepared before the tool is here').toBe(0);
      await tab.locator('[data-express-sign-in]').click();
      await tab.locator('[data-sign-in-open]:not([aria-disabled="true"])').waitFor();
      expect(await tab.locator('[data-sign-in-copy-link]').count(), 'Copy link beside Open').toBe(1);
      expect(await tab.locator('[data-step-next]').isDisabled(), 'Next stays dark').toBe(true);
      await shot(tab, look.width, '1-claude-ready');
      const [popup] = await Promise.all([
        tab.context().waitForEvent('page'),
        tab.locator('[data-sign-in-open]').click(),
      ]);
      await popup.close();
      await tab.locator('[data-sign-in-open]', { hasText: 'Open again' }).waitFor();
      await shot(tab, look.width, '2-claude-opened');
      await tab.locator('[data-express-key]').fill('WRONG-0000#fake');
      await tab.locator('[data-express-check]').click();
      await tab.locator('[data-express-problem]').waitFor();
      await shot(tab, look.width, '3-claude-wrong-code');
      await tab.locator('[data-express-key]').fill('FAKE-CODE-0001#fake');
      await tab.locator('[data-express-check]').click();
      await tab.locator('[data-express-signed-in]').waitFor();
      expect(await tab.locator('[data-step-next]').isDisabled(), 'Next is lit once the code is accepted').toBe(false);
      await shot(tab, look.width, '4-claude-accepted');

      // ── ChatGPT: back to the question, then the address it ends on ──
      await tab.locator('[data-step-back]').click();
      await tab.locator('[data-express-go="chatgpt"]').click();
      await tab.locator('[data-express-sign-in]').click();
      await tab.locator('[data-sign-in-open]:not([aria-disabled="true"])').waitFor();
      await shot(tab, look.width, '5-chatgpt-ready');
      await tab
        .locator('[data-express-key]')
        .fill('http://localhost:1455/auth/callback?code=FAKE-CODE-0002&state=fake-state');
      await tab.locator('[data-express-check]').click();
      await tab.locator('[data-express-signed-in]').waitFor();
      expect(await tab.locator('[data-step-next]').isDisabled(), 'Next is lit once the address is accepted').toBe(
        false,
      );
      await shot(tab, look.width, '6-chatgpt-accepted');
      await context.close();
    });
});
