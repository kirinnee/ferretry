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

describe('pending profile closes', () => {
  it('reconciles a popup before Stop after a native close listing failed', async () => {
    const { tabs, service } = harness();
    const opener = await service.openPage('s1', 'opener');
    tabs.pages.push({ id: 'popup', openerId: opener.id, url: 'about:blank', title: '' });
    const location = tabs.automation.location;
    let listings = 0;
    tabs.automation.location = async () => {
      listings += 1;
      if (listings === 2) throw new Error('the final list is temporarily unavailable');
      const result = await location();
      return { ...result, pages: result.pages.filter(page => page.id !== 'popup') };
    };
    tabs.chromeClose(opener.id);
    await drain();
    tabs.automation.location = location;

    await service.act('s2', { action: 'stop' });

    should(tabs.calls).not.containEql('close');
    should(service.ownsId('s1', 'popup')).equal(true);
    await service.closePage('s1', 'popup');
  });

  it('keeps the worker until a pending Close replies even when another session requests Stop', async () => {
    const { tabs, service } = harness();
    const page = await service.openPage('s1', 'app');
    const entered = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    const order: string[] = [];
    const originalClose = tabs.automation.closePage;
    Object.assign(tabs.automation, {
      closePage: async (id: string) => {
        tabs.chromeClose(id);
        entered.resolve();
        await reply.promise;
        order.push('reply');
        return await originalClose(id);
      },
      close: async () => {
        order.push('worker exit');
      },
    });
    const closing = service.closePage('s1', page.id);
    try {
      await entered.promise;
      await drain();
      await service.act('s2', { action: 'stop' });
      should(order).deepEqual([]);
    } finally {
      reply.resolve();
      await closing;
    }
    should(order).deepEqual(['reply', 'worker exit']);
  });

  for (const heard of ['before', 'after'] as const)
    it(`keeps a browser asked to stay when Chrome tells of the close ${heard} the reply, and when an open then fails`, async () => {
      const { tabs, service } = harness();
      const page = await service.openPage('s1', 'window');
      const originalClose = tabs.automation.closePage;
      Object.assign(tabs.automation, {
        closePage: async (id: string) => {
          if (heard === 'before') {
            tabs.chromeClose(id);
            await drain();
          }
          return await originalClose(id);
        },
      });

      await service.closePage('s1', page.id, undefined, true);
      if (heard === 'after') tabs.chromeClose(page.id);
      await drain();
      should(tabs.calls).not.containEql('close');

      Object.assign(tabs.automation, {
        newPage: async () => {
          throw new Error('the new window failed');
        },
      });
      await service.openPage('s2', 'docs').catch(() => undefined);
      await drain();
      should(tabs.calls).not.containEql('close');
    });
});
