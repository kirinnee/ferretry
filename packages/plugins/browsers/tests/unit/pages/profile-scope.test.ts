import { describe, it } from 'bun:test';
import should from 'should';
import { normalizeWorkerActionSnapshot } from '../../../daemon/worker/protocol.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { withheldPageStatus } from '../../../daemon/worker/capture/index.ts';
import { Tabs } from '../../support/tabs.ts';

function harness() {
  const tabs = new Tabs();
  const service = new BrowserSessionService(
    { get: async () => ({}) },
    { launch: async () => tabs.automation },
    () => 0,
  );
  return { tabs, service };
}

describe('trusted profile context', () => {
  it('refuses shared login scope when the page context is unknown', async () => {
    const { tabs, service } = harness();
    const originalOpen = tabs.automation.newPage;
    Object.assign(tabs.automation, {
      newPage: async () => {
        const opened = await originalOpen({});
        return { ...opened, pages: opened.pages.map(({ incognito: _context, ...page }) => page) };
      },
    });
    const page = await service.openPage('s1', 'unknown');
    should(await service.profileOf('s1', page.id)).be.undefined();
  });

  for (const incognito of [undefined, false, true])
    it(`preserves ${incognito === undefined ? 'unknown' : incognito ? 'incognito' : 'profile'} context and popup lineage in a first withheld reply`, async () => {
      const { tabs, service } = harness();
      const originalOpen = tabs.automation.newPage;
      Object.assign(tabs.automation, {
        newPage: async () => {
          const opened = await originalOpen({ incognito });
          const identities = [
            { id: opened.actedPageId, incognito },
            { id: 'popup', incognito, openerId: opened.actedPageId },
          ];
          const normalized = normalizeWorkerActionSnapshot(withheldPageStatus(opened.actedPageId, identities));
          if (!normalized.ok) throw new Error(normalized.message);
          return normalized.value;
        },
      });
      const page = await service.openPage('s1', 'withheld', { incognito });
      const expected = incognito === false ? 'agent' : undefined;
      should(service.ownsId('s1', 'popup')).equal(true);
      should(await service.profileOf('s1', page.id)).equal(expected);
      should(await service.profileOf('s1', 'popup')).equal(expected);
    });

  it('keeps known incognito context on both the page and popup when a later observation omits it', async () => {
    const { tabs, service } = harness();
    const page = await service.openPage('s1', 'private', { incognito: true });
    tabs.pages.push({ id: 'popup', incognito: true, openerId: page.id, url: 'about:blank', title: '' });
    await service.status('s1');
    const originalRead = tabs.automation.read;
    Object.assign(tabs.automation, {
      read: async (id: string) => {
        const read = await originalRead(id);
        return { ...read, pages: read.pages.map(({ incognito: _context, openerId: _opener, ...page }) => page) };
      },
    });
    await service.actOnPage('s1', page.id, { action: 'read' });
    should(service.ownsId('s1', 'popup')).equal(true);
    should(await service.profileOf('s1', page.id)).be.undefined();
    should(await service.profileOf('s1', 'popup')).be.undefined();
  });
});
