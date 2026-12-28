import { expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(120_000);
const host = visualScene({ entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'LIMITS_LOOK' });
for (const state of ['on', 'outside', 'off'])
  for (const width of [390, 1280])
    it(state + ' at ' + width, () => host.open({ width, scheme: 'light' }, async (page, run) => {
      await run.goto('/d/ws/settings/terminals/limits?theme=studio-light&style=studio&limits=' + state);
      await page.waitForSelector('[data-testid="limits-card"]', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      process.stdout.write('TEXT ' + state + ' ' + width + ' over ' + (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) + ' ' + (await page.locator('[data-testid="limits-card"]').innerText()).replaceAll('\n', ' | ').slice(0, 420) + '\n');
      await run.shot(page, width + '-' + state);
      expect(run.errors).toEqual([]);
    }));
