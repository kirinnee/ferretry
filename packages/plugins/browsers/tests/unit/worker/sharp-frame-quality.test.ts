/** The one picture a page sends once it has stood still is taken at the crisp quality (invented page, fake Chrome). */
import { expect, it } from 'bun:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { BrowserCapture, SHARP_FRAME_QUALITY } from '../../../daemon/worker/capture/index.ts';

it('takes the still page at quality 80, higher than the moving pictures (50)', async () => {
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
        return { data: 'a-crisp-picture' };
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
  await capture.inspect([page]);

  expect(await capture.sharpFrame(page)).toBe('a-crisp-picture');
  expect(SHARP_FRAME_QUALITY).toBe(80);
  expect(asked).toEqual([{ format: 'jpeg', quality: 80, fromSurface: true }]);
});
