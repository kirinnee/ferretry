/** THROWAWAY: the word that the picture stopped, at 390 and 1280, in the real viewer in a real browser. Never in a PR. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/zz-stopped-scene.tsx', from: import.meta.dir, shots: 'STOPPED' });
const FRAME =
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#789"/></svg>';
type Fixture = {
  sent: unknown[];
  reloads: { count: number };
  stop(p: string): void;
  frame(p: string, n: string): void;
};
const fx = (page: import('playwright-core').Page) => ({
  frame: (name: string) => page.evaluate(n => (window as unknown as { fixture: Fixture }).fixture.frame('p1', n), name),
  stop: () => page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.stop('p1')),
  reloads: () => page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.reloads.count),
  sent: () => page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.sent.length),
});
const say = (text: string) => console.log(`WALK ${text}`);

for (const width of [390, 1280])
  describe(`the picture stopped at ${String(width)}`, () => {
    it('shows the word with one button that works, takes no clicks meanwhile, and goes by itself when a picture arrives', () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await page.context().route('**/frames/*.svg', async route => {
          await route.fulfill({ body: FRAME, contentType: 'image/svg+xml' });
        });
        await run.goto('/');
        await page.waitForSelector('.fy-remote-browser-canvas', { state: 'attached' });
        const f = fx(page);
        await f.frame('a');
        await page.waitForSelector('[data-interactive]', { timeout: 10_000 });
        say(
          `${String(width)} live: interactive=${String(await page.locator('[data-interactive]').count())} word=${String(await page.locator('[data-remote-browser-stopped]').count())}`,
        );
        // still for a while, no word comes by itself
        await Bun.sleep(3_000);
        say(
          `${String(width)} still 3 s, no message: word=${String(await page.locator('[data-remote-browser-stopped]').count())}`,
        );
        await run.shot(page, `${String(width)}-1-live`);

        await f.stop();
        await page.waitForSelector('[data-remote-browser-stopped]', { timeout: 5_000 });
        const button = page.getByRole('button', { name: 'Reload it' });
        const box = await button.boundingBox();
        const view = page.viewportSize();
        say(
          `${String(width)} stopped: word=${String(await page.getByText('The live picture stopped.').count())} interactive=${String(await page.locator('[data-interactive]').count())} button=${JSON.stringify(box)} viewport=${JSON.stringify(view)} inView=${String(box !== null && view !== null && box.y >= 0 && box.y + box.height <= view.height && box.x >= 0 && box.x + box.width <= view.width)}`,
        );
        await run.shot(page, `${String(width)}-2-stopped`);
        const before = await f.sent();
        const canvas = (await page.locator('.fy-remote-browser-canvas').boundingBox()) ?? { x: 0, y: 0 };
        await page.mouse.click(canvas.x + 20, canvas.y + 20).catch(() => undefined);
        await page.keyboard.press('a');
        say(`${String(width)} clicks and keys while stopped sent ${String((await f.sent()) - before)} messages`);

        await button.click();
        await Bun.sleep(300);
        say(
          `${String(width)} after press: reloads=${String(await f.reloads())} buttonDisabled=${String(await button.isDisabled().catch(() => 'gone'))}`,
        );
        await run.shot(page, `${String(width)}-3-pressed`);

        await f.frame('b');
        await page.waitForFunction(() => document.querySelector('[data-remote-browser-stopped]') === null, undefined, {
          timeout: 5_000,
        });
        say(
          `${String(width)} a picture arrived: word=${String(await page.locator('[data-remote-browser-stopped]').count())} interactive=${String(await page.locator('[data-interactive]').count())}`,
        );
        await run.shot(page, `${String(width)}-4-back`);
        expect(run.errors).toEqual([]);
      }));
  });
