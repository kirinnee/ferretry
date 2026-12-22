/** What is typed over one identity's page never lands in another's: input waits for the new page's first painted frame. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/browser-identity-switch-scene.tsx', from: import.meta.dir });
const FRAME =
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#789"/></svg>';
type Fixture = { sent: { pageId?: string }[]; frame(p: string, n: string): void; show(p: string): void };
const sentPages = (page: import('playwright-core').Page) =>
  page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.sent.map(message => message.pageId));
describe('a display handed from one identity’s page to another’s (phone)', () => {
  it('sends no input to the new page until its frame is painted, then names it', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      let release: () => void = () => undefined;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      let asked: () => void = () => undefined;
      const askedForB = new Promise<void>(resolve => {
        asked = resolve;
      });
      // Every frame whose load event was handled: the viewer names its page to input from that event on.
      await page.addInitScript(() => {
        const loaded: string[] = [];
        Object.assign(window, { __loaded: loaded });
        document.addEventListener(
          'load',
          event => {
            if (event.target instanceof HTMLImageElement) loaded.push(event.target.getAttribute('src') ?? '');
          },
          true,
        );
      });
      const painted = (name: string) =>
        page.waitForFunction(
          src => (window as unknown as { __loaded: string[] }).__loaded.includes(src),
          `/frames/${name}.svg`,
        );
      await page.context().route('**/frames/*.svg', async route => {
        if (route.request().url().endsWith('/frames/b.svg')) {
          asked();
          await held;
        }
        await route.fulfill({ body: FRAME, contentType: 'image/svg+xml' });
      });
      await run.goto('/');
      await page.waitForSelector('.fy-remote-browser-canvas', { state: 'attached' });
      await page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.frame('p1', 'a'));
      await painted('a');
      const box = (await page.locator('.fy-remote-browser-canvas').boundingBox()) ?? { x: 0, y: 0 };
      await page.mouse.click(box.x + 40, box.y + 40);
      const whileA = await sentPages(page);
      await page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.show('work-p1'));
      await page.evaluate(
        async () => await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      await page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.frame('work-p1', 'b'));
      await page.waitForSelector('.fy-remote-browser-input', { state: 'attached' });
      await askedForB;
      const before = (await sentPages(page)).length;
      await page.mouse.click(box.x + 40, box.y + 40);
      await page.locator('.fy-remote-browser-sink').focus();
      await page.keyboard.type('hello');
      // Nothing may be sent in the gap: the shortest window that still catches a viewer that sends before the frame is painted.
      await page.waitForTimeout(150);
      expect((await sentPages(page)).length).toBe(before);
      release();
      await painted('b');
      await page.mouse.click(box.x + 40, box.y + 40);
      const after = await sentPages(page);
      expect(new Set(whileA)).toEqual(new Set(['p1']));
      expect(new Set(after.slice(before))).toEqual(new Set(['work-p1']));
      expect(after.length).toBeGreaterThan(before);
      expect(run.errors).toEqual([]);
    }));
});
