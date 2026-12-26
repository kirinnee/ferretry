import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'ZZ_PICS' });
const LOOK = 'theme=watercolour-dark&style=paint';
const PAGES: readonly [string, string][] = [
  ['home', '/d/ws'],
  ['projects', '/d/ws/projects'],
  ['settings', '/d/ws/settings'],
  ['settings-logins', '/d/ws/settings/logins/logins'],
  ['insights', '/d/ws/insights'],
];
describe('pictures', () => {
  for (const [width, height] of [[390, 844], [1440, 900]] as const)
    it(`${width}`, () =>
      sceneHost.open({ width, height, scheme: 'dark' }, async (page, run) => {
        for (const [name, path] of PAGES) {
          await run.goto(`${path}?${LOOK}`);
          await page.waitForSelector('[data-slot="main"]', { timeout: 60_000 });
          await page.waitForTimeout(1500);
          await settled(page, { within: 30_000 });
          await run.shot(page, `${width}-${name}`);
        }
        if (width === 390) {
          await run.goto(`/d/ws/ferrets?${LOOK}`);
          await page.waitForSelector('button[aria-label="Menu"]', { timeout: 60_000 });
          await settled(page, { within: 30_000 });
          await page.click('button[aria-label="Menu"]');
          await page.waitForSelector('.fy-nav--dock-icons .fy-nav__badge', { timeout: 30_000 });
          await settled(page, { within: 30_000 });
          await run.shot(page, `390-menu`);
        } else {
          await run.goto(`/d/ws/ferrets?${LOOK}`);
          await page.waitForSelector('[data-sbar-session]', { timeout: 60_000 });
          await settled(page, { within: 30_000 });
          await run.shot(page, `1440-ferrets`);
          await page.locator('[data-sbar-session]').nth(1).hover();
          await page.waitForTimeout(400);
          await run.shot(page, `1440-ferrets-hover`);
        }
        expect(run.errors).toEqual([]);
      }));
});
