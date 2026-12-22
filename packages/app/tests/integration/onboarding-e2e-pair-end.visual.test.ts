/**
 * THE END PAGE OF A PAIR JOURNEY, in a real browser (the second half of what onboarding-e2e.visual.test.ts used to hold; split from it so
 * each file stays inside the 30 s a browser test file may take, with every step and every assertion kept in one of the two): Access is
 * paused on the machine, the person pairs a second machine, and the closing page still has exactly one primary, "Open this machine", which
 * opens it. Same scene and fake machines as the first-run journey (`fixtures/onboarding-e2e-scene.tsx`); the pairing code is the fixed fake one.
 *
 *   FY_ONBOARDING_E2E_VARIANTS   comma list of `<width>-<light|dark>` (default `390-dark`); only the phone widths run here
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { watchPageProblems } from '../support/browser/page-problems.ts';
import { sharedChromium, visualScene, pageSettled } from '../support/browser/index.ts';
import { MACHINE_B, pairLinkOf } from './fixtures/onboarding-e2e-daemon.ts';
import { IDLE_FRAME_MS, loadAware, reach, VARIANTS } from './fixtures/onboarding-e2e-support.ts';

setDefaultTimeout(280_000);

const scene = new URL('./fixtures/onboarding-e2e-scene.tsx', import.meta.url).pathname;
let origin = '';
const sceneHost = visualScene({ entry: scene, server: true });
beforeAll(() => {
  origin = sceneHost.origin();
}, 120_000);

describe('the End page of a Pair journey', () => {
  for (const variant of VARIANTS.filter(candidate => candidate.width < 600))
    it(`${variant.name}: Access paused: the one primary still opens the machine`, async () => {
      const browser = await sharedChromium();
      const phone = variant.width < 600;
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        colorScheme: variant.dark ? 'dark' : 'light',
        deviceScaleFactor: phone ? 2 : 1,
        hasTouch: phone,
        isMobile: phone,
      });
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      // This device already set Appearance, Layout and Voice, so the Pair journey has nothing else to ask once Access is off.
      await context.addInitScript(
        ({ key, daemon }) =>
          window.localStorage.setItem(
            key,
            JSON.stringify({
              format: 1,
              steps: Object.fromEntries(
                ['onboarding.appearance', 'layouts.layout', 'voice.voice'].map(step => [
                  step,
                  { at: '2026-11-20T10:00:00.000Z', daemons: [daemon] },
                ]),
              ),
            }),
          ),
        { key: 'fy:onboarding:client', daemon: MACHINE_B.id },
      );
      const tab = await context.newPage();
      tab.setDefaultTimeout(loadAware(60_000, IDLE_FRAME_MS));
      const problems = watchPageProblems(tab);
      try {
        await tab.goto(`${origin}/pair?theme=studio-${variant.dark ? 'dark' : 'light'}&paused=access`);
        await tab.getByLabel('Pairing link').fill(pairLinkOf(MACHINE_B, origin));
        await pageSettled(tab);
        await tab.locator('[data-step-next]').click();
        await tab.locator('[data-pairing-stage="confirm"]').waitFor();
        await pageSettled(tab);
        await tab.locator('[data-pairing-stage="confirm"] [data-step-next]').click();
        const offer = tab.locator('[data-first-passkey-offer]');
        if (
          await offer.waitFor({ timeout: 4_000 }).then(
            () => true,
            () => false,
          )
        )
          await tab.getByRole('button', { name: 'Not now' }).click();
        // The paired machine (already set up) opens on its home; the Pair journey is opened for what only it carries.
        await tab.waitForURL(/\/d\/fy_daemon_b+$/u);
        await tab.evaluate(path => {
          history.pushState(null, '', path);
          dispatchEvent(new PopStateEvent('popstate'));
        }, `/d/${MACHINE_B.id}/onboarding/setup?phase=client&journey=pair`);
        await reach(tab, 'end');
        expect(await tab.locator('[data-flow-end]').count(), 'the End page is drawn').toBe(1);
        expect(await tab.locator('[data-variant="primary"]:visible').count(), 'exactly one primary button').toBe(1);
        expect(await tab.locator('[data-step-footer] [data-variant="primary"]').innerText()).toBe('Open this machine');
        await pageSettled(tab);
        await tab.locator('[data-step-next]').click();
        await tab.waitForURL(url => url.pathname === `/d/${MACHINE_B.id}`);
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    });
});
