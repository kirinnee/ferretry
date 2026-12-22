import { describe, it } from 'bun:test';
import should from 'should';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { Tabs } from '../../support/tabs.ts';

/** A service that is told what the worker says: a page's title, address or icon moved. */
function world() {
  const changes: string[] = [];
  const tabs = new Tabs();
  const pages = new BrowserSessionService(
    { get: async () => ({ name: 'fixture' }) },
    { launch: async () => tabs.automation },
    () => 0,
    undefined,
    undefined,
    { closed: () => undefined, changed: (sessionId, pageId) => changes.push(`${sessionId}:${pageId}`) },
  );
  return { changes, tabs, pages };
}

describe('a page whose name, address or icon moved inside Chrome', () => {
  it('tells the session that holds it, without a list being read', async () => {
    const { changes, tabs, pages } = world();
    const page = await pages.openPage('s1', 'app');
    const reads = tabs.calls.length;

    tabs.chromeChange(page.id, { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/en-US/' });

    should(changes).deepEqual([`s1:${page.id}`]);
    should(tabs.calls.length).equal(reads);
    // And the next read carries what moved.
    should((await pages.status('s1')).pages.find(each => each.id === page.id)?.title).equal('MDN Web Docs');
  });

  it('says nothing of a page no session holds, or one that has closed', async () => {
    const { changes, tabs, pages } = world();
    const page = await pages.openPage('s1', 'app');
    tabs.pages.push({ id: 'stranger', url: 'about:blank', title: '' });

    tabs.chromeChange('stranger');
    tabs.chromeClose(page.id);
    tabs.chromeChange(page.id);

    should(changes).deepEqual([]);
  });

  it('keeps working when the one who hears it throws', async () => {
    const tabs = new Tabs();
    const pages = new BrowserSessionService(
      { get: async () => ({ name: 'fixture' }) },
      { launch: async () => tabs.automation },
      () => 0,
      undefined,
      undefined,
      {
        closed: () => undefined,
        changed: () => {
          throw new Error('the feed is down');
        },
      },
    );
    const page = await pages.openPage('s1', 'app');

    tabs.chromeChange(page.id);

    should((await pages.status('s1')).pages).have.length(1);
  });
});
