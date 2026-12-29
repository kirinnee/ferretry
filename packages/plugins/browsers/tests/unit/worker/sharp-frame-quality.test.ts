/** The one picture a page sends once it has stood still is taken at the crisp quality, the moving ones at the ordinary one (invented page, fake Chrome). */
import { expect, it } from 'bun:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { BrowserCapture, MOVING_FRAME_QUALITY, SHARP_FRAME_QUALITY } from '../../../daemon/worker/capture/index.ts';
import { scanOf } from '../../support/capture-scan.ts';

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
  fields.scan = async () => scanOf();
  if (inspected) await capture.inspect([page]);
  return { capture, page, asked, fields };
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

it('says a picture of a guarded page is for persons alone unless nothing on it is hidden from ferrets', async () => {
  const { capture, page, fields } = await fakePage(true);
  expect(await capture.frame(page, 'native')).toBe('a-picture');
  expect(capture.isForPersons(page, 'a-picture')).toBe(false);
  // Never drawn here: not known, so not for a ferret.
  expect(capture.isForPersons(page, 'another-picture')).toBe(true);
  const other = await fakePage(true);
  const card = { ...scanOf([{ x: 1, y: 1, w: 9, h: 9 }]), hides: [], person: scanOf().person };
  other.fields.scan = async () => ({ ...card, person: { hides: [7], rects: [] } });
  expect(await other.capture.sharpFrame(other.page).catch(() => 'none')).toBeDefined();
  expect(other.capture.isForPersons(other.page, 'a-picture')).toBe(true);
  // A page whose fields can not be read gives nobody a picture.
  fields.scan = async () => {
    throw new Error('not read');
  };
  await expect(capture.frame(page, 'native')).rejects.toThrow('not read');
});

it('looks at the values of a page again once a person typed figures or pasted into it, and not for words', async () => {
  const { capture, page, fields } = await fakePage(false);
  let looks = 0;
  fields.figuresTyped = () => {
    looks += 1;
  };
  const key = { kind: 'key', type: 'keyDown', code: '' } as const;
  const after = (event: Parameters<typeof capture.personTypes>[1]) => {
    capture.personTypes(page, event);
    return looks;
  };
  expect(after({ kind: 'mouse', type: 'mousePressed', x: 4, y: 4 })).toBe(0);
  expect(after({ ...key, key: 'a', text: 'a' })).toBe(0);
  expect(after({ kind: 'insertText', text: 'words' })).toBe(0);
  expect(after({ ...key, key: '4', text: '4' })).toBe(1);
  expect(after({ kind: 'insertText', text: 'no 4' })).toBe(2);
  expect(after({ ...key, key: 'v', modifiers: 2 })).toBe(3);
  expect(after({ ...key, key: 'v', modifiers: 4 })).toBe(4);
});
