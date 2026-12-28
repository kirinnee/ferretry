/** The one picture a page sends once it has stood still is taken at the crisp quality, the moving ones at the ordinary one (invented page, fake Chrome). */
import { expect, it } from 'bun:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { BrowserCapture, MOVING_FRAME_QUALITY, SHARP_FRAME_QUALITY } from '../../../daemon/worker/capture/index.ts';

/** A page whose fake Chrome notes what each screenshot asked for; `inspected` is whether the field guard looked at it first. */
async function fakePage(inspected: boolean) {
  const context = {
    pages: () => [page],
    on: () => undefined,
    newCDPSession: async () => session,
  } as unknown as BrowserContext;
  const page = { context: () => context, isClosed: () => false, on: () => undefined } as unknown as Page;
  const asked: Record<string, unknown>[] = [];
  const session = {
    async send(method: string, params?: Record<string, unknown>) {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } };
      if (method === 'Page.captureScreenshot') {
        asked.push(params ?? {});
        return { data: 'a-picture' };
      }
      return {};
    },
    on: () => undefined,
  } as unknown as CDPSession;
  const capture = new BrowserCapture(
    async () => session,
    async () => {
      throw new Error('nothing is painted over a page without a sensitive field');
    },
    work => work,
    () => Date.now(),
    milliseconds => Bun.sleep(milliseconds),
  );
  const fields = capture.of(page);
  fields.captureSessions = async () => [];
  fields.hasKnownNodes = () => true;
  fields.scan = async () => ({ rects: [], filled: false, hides: [] });
  if (inspected) await capture.inspect([page]);
  return { capture, page, asked };
}

it('takes the still page at quality 80 and a moving one at 50', async () => {
  expect([SHARP_FRAME_QUALITY, MOVING_FRAME_QUALITY]).toEqual([80, 50]);
  const { capture, page, asked } = await fakePage(true);
  expect(await capture.sharpFrame(page)).toBe('a-picture');
  expect(await capture.frame(page, 'native')).toBe('a-picture');
  expect(asked.map(each => each.quality)).toEqual([80, 50]);
});

it('takes the still page at quality 80 also when the page was not looked at by the field guard first', async () => {
  const { capture, page, asked } = await fakePage(false);
  await capture.sharpFrame(page).catch(() => undefined);
  expect(asked.length, 'a picture was asked for').toBeGreaterThan(0);
  expect(asked.map(each => each.quality).every(quality => quality === 80)).toBe(true);
});
