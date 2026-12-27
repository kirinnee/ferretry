import { afterEach, describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import type { Needer } from '@ferretry/kernel/manifest';
import type { TestHost } from '@ferretry/kernel/testing';
import { BrowsersPort } from '../../contract/port.ts';
import { SurfaceControl } from '../../daemon/tools/control.ts';
import { handoverHost } from '../support/handover-host.ts';

/** A needer of the Browsers port, named as the kernel names the plugin that asks (the Warden reads this port). */
const needer = (id: string): Needer => ({
  id,
  permissions: { network: [], spawn: [], secrets: [] } as unknown as Needer['permissions'],
  ownedSecretReferences: () => new Set(),
});

const FERRET = 'f1' as FerretId;

/**
 * `pagesWithOwner`: the ferret's LIVE pages that stand with the owner, asked or taken over. The Warden's move rule reads it so that a
 * page nobody was handed (a plain page) never holds a move.
 */
describe('BrowsersApi.pagesWithOwner', () => {
  let running: TestHost | undefined;
  afterEach(async () => {
    await running?.stop();
    running = undefined;
  });

  async function opened() {
    const world = await handoverHost();
    running = world.host;
    await world.host.tool('browser_open', { name: 'app', url: 'https://example.test/home' }, world.as('f1'));
    const port = world.host.provided(BrowsersPort, needer('warden'));
    const control = (action: 'takeover' | 'handback') =>
      world.host.request('POST', '/v1/ferrets/f1/surfaces/browser/control', { body: { action, key: 'app' } });
    const names = async () => (await port.pagesWithOwner?.(FERRET))?.map(page => page.name);
    return { ...world, port, control, names };
  }

  test('a page the ferret opened and never handed to anyone is listed by pagesOf and NOT by pagesWithOwner', async () => {
    const { port, names } = await opened();
    expect((await port.pagesOf(FERRET)).map(page => page.name)).toEqual(['app']);
    expect(await names()).toEqual([]);
  });

  test('a page the ferret asked the owner to look at is listed', async () => {
    const { host, as, names } = await opened();
    await host.tool('browser_ask_owner', { name: 'app', message: 'Your turn' }, as('f1'));
    expect(await names()).toEqual(['app']);
  });

  test('a page asked and then taken over is still listed (a takeover ends the ask)', async () => {
    const { host, as, control, names } = await opened();
    await host.tool('browser_ask_owner', { name: 'app', message: 'Your turn' }, as('f1'));
    expect((await control('takeover')).status).toBe(200);
    expect(await names()).toEqual(['app']);
  });

  test('a page taken over without being asked is listed', async () => {
    const { control, names } = await opened();
    await control('takeover');
    expect(await names()).toEqual(['app']);
  });

  test('a page handed back is gone from the list, and the list says nothing but an id and a name', async () => {
    const { host, as, port, control, names } = await opened();
    await host.tool('browser_ask_owner', { name: 'app', message: 'Your turn' }, as('f1'));
    await control('takeover');
    expect(Object.keys((await port.pagesWithOwner?.(FERRET))?.[0] ?? {}).sort()).toEqual(['id', 'name']);
    await control('handback');
    expect(await names()).toEqual([]);
  });

  test('a page that was closed is gone, with its ask', async () => {
    const { host, as, names } = await opened();
    await host.tool('browser_ask_owner', { name: 'app', message: 'Your turn' }, as('f1'));
    expect(await names()).toEqual(['app']);
    await host.tool('browser_close', { name: 'app' }, as('f1'));
    expect(await names()).toEqual([]);
  });

  test('another ferret’s page is not this ferret’s', async () => {
    const { port, control } = await opened();
    await control('takeover');
    expect(await port.pagesWithOwner?.('f2' as FerretId)).toEqual([]);
  });
});

describe('the control record behind pagesWithOwner', () => {
  test('a journal that cannot be read THROWS, it is never read as no page with the owner', async () => {
    const control = new SurfaceControl(
      {
        publish: async () => undefined,
        history: async () => {
          throw new Error('journal unreadable');
        },
      },
      { now: () => 0 },
    );
    await expect(control.view('f1', 'browser')).rejects.toThrow('journal unreadable');
  });
});
