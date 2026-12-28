/**
 * What is typed over one identity's page never lands in another's: input waits for the new page's first painted frame.
 * And what one finger on that page means, with Chrome's own touch: up and down scrolls, everything else is the mouse.
 */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/browser-identity-switch-scene.tsx', from: import.meta.dir });
const FRAME =
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#789"/></svg>';
type Sent = { pageId?: string; type?: string; deltaY?: number; y?: number };
type Fixture = { sent: Sent[]; fit(): void; frame(p: string, n: string): void; show(p: string): void };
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

      await page.evaluate(() => (window as unknown as { fixture: Fixture }).fixture.fit());
      await page.locator('.fy-remote-browser-canvas[data-fit]').waitFor();
      const picture = (await page.locator('.fy-remote-browser-input').boundingBox()) ?? { x: 0, y: 0, height: 0 };
      const touch = await page.context().newCDPSession(page);
      /** One finger from the middle of the picture, in ten steps; answers what was sent for it. */
      const draw = async (across: number, down: number): Promise<Sent[]> => {
        const from = (await sentPages(page)).length;
        const at = (step: number) => ({
          x: picture.x + 150 + (across * step) / 10,
          y: picture.y + picture.height / 2 + (down * step) / 10,
        });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(0)] });
        for (let step = 1; step <= 10; step += 1)
          await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(step)] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        return await page.evaluate(n => (window as unknown as { fixture: Fixture }).fixture.sent.slice(n), from);
      };
      const up = await draw(0, -100);
      expect([...new Set(up.map(message => message.type))], 'a finger drawn up only scrolls').toEqual(['mouseWheel']);
      // The page is 300 high and its picture as high as it is on this screen: the page moves with the finger.
      const moved = up.reduce((sum, message) => sum + (message.deltaY ?? 0), 0);
      expect(Math.round((moved * picture.height) / 300)).toBe(100);
      const sideways = (await draw(60, 0)).map(message => message.type);
      expect([sideways[0], sideways.at(-1)]).toEqual(['mousePressed', 'mouseReleased']);
      expect(sideways).not.toContain('mouseWheel');
      expect((await draw(0, 0)).map(message => message.type)).toEqual(['mousePressed', 'mouseReleased']);
      expect(run.errors).toEqual([]);
    }));
});
