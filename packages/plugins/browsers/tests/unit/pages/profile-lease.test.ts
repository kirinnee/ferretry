import { describe, it } from 'bun:test';
import should from 'should';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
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

/** Drain the deterministic driver/event continuations; no clock or real process. */
async function drain(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

describe('profile lease close reconciliation', () => {
  for (const path of ['native', 'daemon'] as const)
    it(`keeps a popup first observed during its opener ${path} close`, async () => {
      const { tabs, service } = harness();
      const opener = await service.openPage('s1', 'opener');
      tabs.pages.push({ id: 'popup', openerId: opener.id, url: 'about:blank', title: '' });
      if (path === 'daemon') {
        const originalClose = tabs.automation.closePage;
        Object.assign(tabs.automation, {
          closePage: async (id: string) => {
            const result = await originalClose(id);
            // The close reply predates the popup; only the subsequent live listing contains it.
            return { ...result, pages: result.pages.filter(page => page.id !== 'popup') };
          },
        });
      }

      if (path === 'native') {
        tabs.chromeClose(opener.id);
        await drain();
      } else await service.closePage('s1', opener.id);

      should(tabs.calls).not.containEql('close');
      should(service.ownsId('s1', 'popup')).equal(true);
      should((await service.status('s1')).pages.map(page => page.id)).deepEqual(['popup']);
      await service.closePage('s1', 'popup');
      should(tabs.calls.filter(call => call === 'close')).have.length(1);
    });

  it('keeps opener ownership when the native close reconciliation precedes the popup in the close reply', async () => {
    const { tabs, service } = harness();
    const opener = await service.openPage('s1', 'opener');
    const originalClose = tabs.automation.closePage;
    Object.assign(tabs.automation, {
      closePage: async (id: string) => {
        tabs.chromeClose(id);
        await drain();
        // The native event's list has already forgotten the opener when this later reply observes the popup.
        if (id === opener.id) tabs.pages.push({ id: 'popup', openerId: id, url: 'about:blank', title: '' });
        return await originalClose(id);
      },
    });
    await service.closePage('s1', opener.id);
    should(tabs.calls).not.containEql('close');
    should(service.ownsId('s1', 'popup')).equal(true);
    await service.closePage('s1', 'popup');
  });
});
