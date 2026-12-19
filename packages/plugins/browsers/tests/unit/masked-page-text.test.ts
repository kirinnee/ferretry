import { describe, expect, it } from 'bun:test';
import { LiveWindowLedger } from '@ferretry/std/live-window';
import { HIDDEN_FRAGMENT, withAddressRule } from '../../daemon/address-rule.ts';
import { pageMask } from '../../daemon/masked-text.ts';
import { BrowserSessionService } from '../../daemon/pages/service.ts';
import { type FerretBrowserGuard, pageRoutes } from '../../daemon/pages/routes.ts';
import { protectionWindows } from '../../daemon/protection/windows.ts';
import { callOf } from '../support/call.ts';
import { browserKernel } from '../support/kernel.ts';
import { slicedRedaction, type SlicedCalls } from '../support/sliced-redaction.ts';
import { Tabs } from '../support/tabs.ts';

/**
 * CORE-4c-4: a page's words (a read, up to 200,000 characters; the whole-page gate's text, up to 2,800,002) are masked by
 * the Vault's sliced `textAsync`, and the browsers address rule is on it too (it wraps BOTH doors of the scope).
 * FAKE material only.
 */
const SECRET = 'hunter2-page-secret';
const FAKE_PAIRING = '#v1;a=127.0.0.1:9;c=FAKEFAKE;fp=00';
const page = `the password is ${SECRET}, see https://x.test/pair${FAKE_PAIRING} and ${SECRET} again`;
const calls = (): SlicedCalls => ({ sync: [], sliced: [] });

describe('the whole-page gate mask', () => {
  it('equals the old synchronous result, address rule included, and never asks the synchronous door', async () => {
    // Arrange
    const old = calls();
    const now = calls();
    const before = await withAddressRule(slicedRedaction(SECRET, old)).read(scope => scope.text(page));

    // Act
    const after = await pageMask(withAddressRule(slicedRedaction(SECRET, now)))(page);

    // Assert
    expect(after).toBe(before);
    expect(after).not.toContain(SECRET);
    expect(after).toContain(HIDDEN_FRAGMENT);
    expect(after).not.toContain('FAKEFAKE');
    expect(now.sync).toEqual([]);
    expect(now.sliced).toEqual([page]);
  });

  it('masks through a scope with no sliced door (its own text), and a redaction that cannot open fails the read', async () => {
    const plain = calls();
    const redaction = slicedRedaction(SECRET, plain);
    const noSliced = {
      read: async (fn: Parameters<typeof redaction.read>[0]) =>
        await redaction.read(scope => fn({ text: scope.text, cells: scope.cells, lines: scope.lines })),
    } as typeof redaction;
    expect(await pageMask(withAddressRule(noSliced))(page)).toContain('*'.repeat(SECRET.length));
    const failing = {
      read: async () => {
        throw new Error('vault unavailable');
      },
    } as typeof redaction;
    await expect(pageMask(withAddressRule(failing))(page)).rejects.toThrow('vault unavailable');
  });
});

describe('the ferret browser route read op', () => {
  const OWNS_EVERY_PAGE: FerretBrowserGuard = {
    check: async () => undefined,
    owned: async (_ferret, _target, pages) => new Set(pages.map(each => each.id)),
  };

  async function world(redactions: SlicedCalls) {
    const tabs = new Tabs();
    const clock = { at: Date.parse('2026-11-13T10:00:00.000Z') };
    const protection = protectionWindows({
      now: () => clock.at,
      connections: () =>
        ({
          advertisement: () => ({
            advertisement: { kind: 'none', refusal: {} },
            appOrigin: 'https://app.example.test',
            allowedOrigins: ['https://app.example.test'],
          }),
        }) as never,
      windows: [() => new LiveWindowLedger(() => clock.at)],
    });
    const browser = new BrowserSessionService(
      { get: async id => (id === 's1' ? {} : undefined) },
      { launch: async () => tabs.automation },
      () => clock.at,
    );
    const app = await browser.openPage('s1', 'app', { url: 'https://app.example.test/' });
    await browser.act('s1', { action: 'activate-page', pageId: app.id });
    const read = tabs.automation.read;
    tabs.automation.read = async (...args) => ({ ...(await read(...args)), text: page });
    const kernel = {
      ...browserKernel().kernel,
      redaction: withAddressRule(slicedRedaction(SECRET, redactions)),
    } as never;
    return { routes: pageRoutes(kernel, {} as never, browser, OWNS_EVERY_PAGE, protection) };
  }

  const request = (kind: 'agent' | 'host') => {
    const { call } = callOf({ method: 'POST', path: '/v1/ferrets/s1/browser', body: { action: 'read' }, kind });
    (call as { params: unknown }).params = new Map([['ferretId', 's1']]);
    return call;
  };

  for (const kind of ['agent', 'host'] as const)
    it(`masks a ${kind}'s read text through the sliced door, with the address rule, and the rest through the sync one`, async () => {
      // Arrange
      const asked = calls();
      const { routes } = await world(asked);

      // Act
      const answer = await routes['POST /v1/ferrets/:ferretId/browser'](request(kind));

      // Assert
      const body = JSON.stringify(answer.body ?? answer);
      expect(body).not.toContain(SECRET);
      expect(body).toContain(`the password is ${'*'.repeat(SECRET.length)}`);
      expect(body).toContain(HIDDEN_FRAGMENT);
      expect(body).not.toContain('FAKEFAKE');
      expect(asked.sliced).toEqual([page]);
      expect(asked.sync.some(text => text.includes(SECRET))).toBe(false);
    });
});
