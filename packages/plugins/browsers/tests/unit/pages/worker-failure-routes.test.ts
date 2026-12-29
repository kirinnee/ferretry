import { describe, expect, it } from 'bun:test';
import { failureResponse } from '@ferretry/kernel/host';
import { LiveWindowLedger } from '@ferretry/std/live-window';
import { refusedByBrowser } from '../../../app/lib/remote-browser.ts';
import type { BrowserAction } from '../../../contract/wire/browser.ts';
import { type FerretBrowserGuard, pageRoutes } from '../../../daemon/pages/routes.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { protectionWindows } from '../../../daemon/protection/windows.ts';
import { BrowserTransportError } from '../../../daemon/worker/protocol.ts';
import { WORKER_REFUSALS } from '../../../daemon/worker/refusals.ts';
import { callOf, type CallerKind } from '../../support/call.ts';
import { browserKernel } from '../../support/kernel.ts';
import { Tabs } from '../../support/tabs.ts';

/**
 * What a caller is answered when the browser worker refuses or does not answer: its own status and code, in one fixed
 * sentence. The worker's words can quote the page, so none of them come out. FAKE material only.
 */
const PAGE_WORDS = 'your one-time code is 481 516';
const OWNS_EVERY_PAGE: FerretBrowserGuard = {
  check: async () => undefined,
  owned: async (_ferret, _target, pages) => new Set(pages.map(each => each.id)),
};

/** The answer of the real route, over the real service, as the kernel puts it on the wire. */
async function answer(failure: Error, action: BrowserAction, kind: CallerKind) {
  const tabs = new Tabs();
  const now = () => Date.parse('2026-12-22T10:00:00.000Z');
  const browser = new BrowserSessionService(
    { get: async id => (id === 's1' ? {} : undefined) },
    { launch: async () => tabs.automation },
    now,
  );
  const page = await browser.openPage('s1', 'app', { url: 'https://app.example.test/' });
  await browser.act('s1', { action: 'activate-page', pageId: page.id });
  const refuse = async (): Promise<never> => {
    throw failure;
  };
  tabs.automation.resize = refuse;
  tabs.automation.reload = refuse;
  // No pairing screen is up, so its guard lets every act through.
  const protection = protectionWindows({
    now,
    connections: () =>
      ({
        advertisement: () => ({
          advertisement: { kind: 'none', refusal: {} },
          appOrigin: 'https://ferretry.example.test',
          allowedOrigins: ['https://ferretry.example.test'],
        }),
      }) as never,
    windows: [() => new LiveWindowLedger(now)],
  });
  const routes = pageRoutes(browserKernel().kernel as never, {} as never, browser, OWNS_EVERY_PAGE, protection);
  const { call } = callOf({ method: 'POST', path: '/v1/ferrets/s1/browser', body: action, kind });
  (call as { params: unknown }).params = new Map([['ferretId', 's1']]);
  const thrown = await routes['POST /v1/ferrets/:ferretId/browser'](call).then(
    () => undefined,
    (error: unknown) => error,
  );
  const response = failureResponse(thrown);
  return { status: response.status, ...(JSON.parse(String(response.body)) as { error: string; code: string }) };
}

describe('a browser act the worker could not do', () => {
  for (const kind of ['host', 'device', 'agent'] as const)
    for (const action of [{ action: 'resize', width: 640, height: 480 }, { action: 'reload' }] as const)
      it(`answers a ${kind} a refused ${action.action} as 502, and none of the page’s words come out`, async () => {
        const refused = new BrowserTransportError('upstream_failed', `browser action failed: ${PAGE_WORDS}`, 502);

        const said = await answer(refused, action, kind);

        expect(said).toEqual({ status: 502, error: 'The browser could not do that.', code: 'upstream_failed' });
        // The screen reads exactly this as "the browser goes on asking" when it asked for a stopped picture.
        expect(refusedByBrowser(said)).toBe(true);
      });

  for (const kind of ['host', 'device', 'agent'] as const)
    it(`answers a ${kind} an act the worker never replied to as 504, and says that it may have been done all the same`, async () => {
      const silent = new BrowserTransportError('upstream_failed', `browser resize timed out: ${PAGE_WORDS}`, 504);

      const said = await answer(silent, { action: 'resize', width: 640, height: 480 }, kind);

      expect(said).toEqual({
        status: 504,
        error: 'The browser did not answer in time. It may still have done it: look at the page before trying again.',
        code: 'upstream_failed',
      });
      // The screen does not take it for a picture that is still being asked for.
      expect(refusedByBrowser(said)).toBe(false);
    });

  for (const kind of ['host', 'device', 'agent'] as const)
    it(`tells a ${kind} why nothing of the page is shown, when that is the reason`, async () => {
      const refused = new BrowserTransportError(
        'upstream_failed',
        `browser action failed: ${PAGE_WORDS}`,
        502,
        'frame-unread',
      );

      const said = await answer(refused, { action: 'reload' }, kind);

      expect(said).toEqual({ status: 502, error: WORKER_REFUSALS['frame-unread'], code: 'upstream_failed' });
      expect(refusedByBrowser(said)).toBe(true);
    });

  it('answers an act for a worker that has gone as not running, and a defect of our own as the bare 500 it is', async () => {
    const gone = new BrowserTransportError('not_running', 'browser worker is closed', 409);
    expect(await answer(gone, { action: 'reload' }, 'host')).toEqual({
      status: 409,
      error: 'The browser could not do that.',
      code: 'not_running',
    });
    expect(await answer(new TypeError(PAGE_WORDS), { action: 'reload' }, 'host')).toMatchObject({
      status: 500,
      error: 'the daemon failed to handle this request',
    });
  });
});
