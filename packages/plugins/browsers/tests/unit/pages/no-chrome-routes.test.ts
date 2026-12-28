import { describe, expect, it } from 'bun:test';
import { failureResponse } from '@ferretry/kernel/host';
import { LiveWindowLedger } from '@ferretry/std/live-window';
import { BROWSER_NO_CHROME_CODE } from '../../../contract/index.ts';
import { type FerretBrowserGuard, pageRoutes } from '../../../daemon/pages/routes.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { protectionWindows } from '../../../daemon/protection/windows.ts';
import { BrowserControlError, RemoteLaunchFailed } from '../../../daemon/worker/control/index.ts';
import { callOf, type CallerKind } from '../../support/call.ts';
import { browserKernel } from '../../support/kernel.ts';

/** What a person's panel is answered when its browser could not be started: the same words and 503, and a code of its own only for no Chrome. */
const OWNS_EVERY_PAGE: FerretBrowserGuard = {
  check: async () => undefined,
  owned: async (_ferret, _target, pages) => new Set(pages.map(each => each.id)),
};
const SENTENCE = 'Chrome is not installed on this machine: open Settings, Computer tools.';

async function answer(failure: Error, noChrome: (() => boolean) | undefined, kind: CallerKind = 'host') {
  const now = () => Date.parse('2026-12-22T10:00:00.000Z');
  const browser = new BrowserSessionService(
    { get: async id => (id === 's1' ? {} : undefined) },
    {
      launch: async () => {
        throw failure;
      },
    },
    now,
  );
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
  const routes = pageRoutes(
    browserKernel().kernel as never,
    {} as never,
    browser,
    OWNS_EVERY_PAGE,
    protection,
    undefined,
    noChrome,
  );
  const { call } = callOf({
    method: 'POST',
    path: '/v1/ferrets/s1/browser',
    body: { action: 'open', url: 'https://app.example.test/' },
    kind,
  });
  (call as { params: unknown }).params = new Map([['ferretId', 's1']]);
  const thrown = await routes['POST /v1/ferrets/:ferretId/browser'](call).then(
    () => undefined,
    (error: unknown) => error,
  );
  const response = failureResponse(thrown);
  return { status: response.status, ...(JSON.parse(String(response.body)) as { error: string; code: string }) };
}

describe('a person’s browser that could not be started', () => {
  it('says no_chrome, with the same words and 503, when the look made now finds no Chrome', async () => {
    const said = await answer(new BrowserControlError('launch_failed', SENTENCE), () => true);
    expect(said).toEqual({ status: 503, error: SENTENCE, code: BROWSER_NO_CHROME_CODE });
  });

  it('keeps launch_failed when a Chrome IS there (a crash, a taken port, a proxy), and when no look is given', async () => {
    const failure = new BrowserControlError('launch_failed', 'Chrome exited with status 1 before it was ready');
    expect(await answer(failure, () => false)).toMatchObject({ status: 503, code: 'launch_failed' });
    expect(await answer(failure, undefined)).toMatchObject({ status: 503, code: 'launch_failed' });
  });

  it('keeps launch_failed for a launch on ANOTHER computer, whatever this computer’s Chrome', async () => {
    const remote = new RemoteLaunchFailed(new BrowserControlError('launch_failed', SENTENCE));
    expect(await answer(remote, () => true)).toEqual({ status: 503, error: SENTENCE, code: 'launch_failed' });
  });

  it('asks the look at the moment of the failure, not once', async () => {
    let missing = true;
    const failure = new BrowserControlError('launch_failed', SENTENCE);
    expect(await answer(failure, () => missing)).toMatchObject({ code: BROWSER_NO_CHROME_CODE });
    missing = false;
    expect(await answer(failure, () => missing)).toMatchObject({ code: 'launch_failed' });
  });
});
