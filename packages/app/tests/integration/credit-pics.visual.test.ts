/** PICTURES ONLY (throwaway branch): Status and Home of the built app over the mobile scene with a Claude Pro and a Codex Pro (Pro 200) login. */
import { expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'CREDIT' });

for (const width of [390, 1280] as const) {
  it(`status at ${String(width)}`, () =>
    scene.open({ width, height: width === 390 ? 1500 : 1100, scheme: 'light' }, async (page, run) => {
      await run.goto('/d/ws/status?theme=studio-light');
      await page.waitForSelector('[data-status-credits]', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      console.log(
        `STATUS-${String(width)}-TEXT:`,
        (await page.locator('[data-status]').innerText()).replace(/\n+/gu, ' | '),
      );
      await run.shot(page, `status-${String(width)}`, { fullPage: true });
      expect(run.errors).toEqual([]);
    }));
  it(`home at ${String(width)}`, () =>
    scene.open({ width, height: width === 390 ? 1500 : 1100, scheme: 'light' }, async (page, run) => {
      await run.goto('/d/ws?theme=studio-light');
      await page.waitForSelector('text=left this week', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      console.log(
        `HOME-${String(width)}-TEXT:`,
        (await page.locator('body').innerText()).replace(/\n+/gu, ' | ').slice(0, 1500),
      );
      await run.shot(page, `home-${String(width)}`, { fullPage: true });
      expect(run.errors).toEqual([]);
    }));
}
