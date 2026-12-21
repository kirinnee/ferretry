import { describe, it } from 'bun:test';
import should from 'should';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { Tabs } from '../../support/tabs.ts';

/** `secure` was started with `--secure-browser`; `plain` was not. */
function harness() {
  const tabs = new Tabs();
  const service = new BrowserSessionService(
    { get: async id => (id === 'secure' ? { name: 'Hadi', secureBrowser: true } : { name: 'Docs' }) },
    { launch: async () => tabs.automation },
    () => 0,
  );
  return { tabs, service };
}

describe('secure browser mode', () => {
  it('opens every page of a secure ferret in a throwaway context, with no option asked for', async () => {
    const { tabs, service } = harness();
    const page = await service.openPage('secure', 'one');
    should(tabs.pages.find(candidate => candidate.id === page.id)).match({ incognito: true });
    should(await service.profileOf('secure', page.id)).be.undefined();
  });

  for (const action of ['start', 'open', 'new-page'] as const)
    it(`keeps a secure ferret's "${action}" out of the shared profile`, async () => {
      const { tabs, service } = harness();
      const before = new Set(tabs.pages.map(page => page.id));
      await service.act('secure', { action, url: 'https://example.com/' });
      const opened = tabs.pages.filter(page => !before.has(page.id));
      should(opened).have.length(1);
      const id = opened[0]?.id;
      should(tabs.pages.find(page => page.id === id)).match({ incognito: true });
      should(await service.profileOf('secure', id as string)).be.undefined();
    });

  it('leaves another ferret on the shared profile', async () => {
    const { tabs, service } = harness();
    const secure = await service.openPage('secure', 'one');
    const plain = await service.openPage('plain', 'two');
    should(tabs.pages.find(page => page.id === plain.id)).match({ incognito: false });
    should(await service.profileOf('plain', plain.id)).equal('agent');
    should(await service.profileOf('secure', secure.id)).be.undefined();
  });

  it("keeps ONE throwaway context per secure ferret, so a second explicit tab shares the first one's storage", async () => {
    const { tabs, service } = harness();
    await service.openPage('secure', 'one');
    await service.openPage('secure', 'two');
    await service.openPage('plain', 'three');
    should(tabs.contexts).eql(['secure', 'secure', undefined]);
  });

  it("gives an ordinary ferret's explicit incognito page a context of its own, named by no key", async () => {
    const { tabs, service } = harness();
    await service.openPage('plain', 'one', { incognito: true });
    await service.openPage('plain', 'two', { incognito: true });
    should(tabs.contexts).eql([undefined, undefined]);
    should(tabs.pages.filter(page => page.incognito === true)).have.length(2);
  });

  it('discards the throwaway context with the page', async () => {
    const { tabs, service } = harness();
    await service.openPage('secure', 'one');
    await service.closePage('secure', 'one');
    should(tabs.pages.some(page => page.incognito === true)).be.false();
  });
});

it('gives an explicit incognito proof window a fresh context even for a secure ferret', async () => {
  const { tabs, service } = harness();
  await service.openPage('secure', 'existing');
  await service.openPage('secure', 'proof', { incognito: true });
  should(tabs.contexts).eql(['secure', undefined]);
});
