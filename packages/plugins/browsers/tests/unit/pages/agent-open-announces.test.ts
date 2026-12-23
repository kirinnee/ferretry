import { describe, it } from 'bun:test';
import should from 'should';
import { type FerretBrowserGuard, pageRoutes } from '../../../daemon/pages/routes.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { protectionWindows } from '../../../daemon/protection/windows.ts';
import { callOf } from '../../support/call.ts';
import { browserKernel } from '../../support/kernel.ts';
import { Tabs } from '../../support/tabs.ts';

/**
 * A page a FERRET opens through the act route (`fy browser open`, `fy browser page new`) is announced like the agent tool's:
 * the app learns of it WHEN IT HAPPENS, even while no Browser panel is mounted, so the person is told ("new") whichever way
 * the ferret opened it. A person's own act announces nothing (the daemon moves their screen).
 */
const OWNS_EVERY_PAGE: FerretBrowserGuard = {
  check: async () => undefined,
  owned: async (_ferret, _target, pages) => new Set(pages.map(page => page.id)),
};

async function world() {
  const tabs = new Tabs();
  const clock = { at: Date.parse('2026-12-23T10:00:00.000Z') };
  const protection = protectionWindows({
    now: () => clock.at,
    connections: () => ({
      advertisement: () =>
        ({
          advertisement: { kind: 'none', refusal: {} },
          appOrigin: 'https://app.example.test',
          allowedOrigins: ['https://app.example.test'],
        }) as never,
    }),
    windows: [],
  });
  const browser = new BrowserSessionService(
    { get: async id => (id === 's1' ? {} : undefined) },
    { launch: async () => tabs.automation },
    () => clock.at,
  );
  const first = await browser.openPage('s1', 'app', { url: 'https://app.example.test/' });
  const opened: { ferret: string; page: string }[] = [];
  const routes = pageRoutes(
    browserKernel().kernel as never,
    {} as never,
    browser,
    OWNS_EVERY_PAGE,
    protection,
    undefined,
    (ferret, page) => opened.push({ ferret, page }),
  );
  return { routes, opened, first };
}

/** The pages a route answered (its body is the JSON of the status). */
const pagesOf = (answer: { readonly body: string }): { id: string; openedBy?: { by: string } }[] =>
  (JSON.parse(answer.body) as { status: { pages: { id: string; openedBy?: { by: string } }[] } }).status.pages;

const request = (kind: 'agent' | 'host', body: unknown) => {
  const { call } = callOf({ method: 'POST', path: '/v1/ferrets/s1/browser', body, kind });
  (call as { params: unknown }).params = new Map([['ferretId', 's1']]);
  return call;
};

describe('a page a ferret opens through the act route', () => {
  it('should be announced once, with the new page, and an act that opens nothing announces nothing', async () => {
    // Arrange
    const { routes, opened, first } = await world();

    // Act
    const status = await routes['POST /v1/ferrets/:ferretId/browser'](
      request('agent', { action: 'new-page', url: 'https://app.example.test/b' }),
    );
    await routes['POST /v1/ferrets/:ferretId/browser'](request('agent', { action: 'activate-page', pageId: first.id }));

    // Assert
    const ids = pagesOf(status).map(page => page.id);
    const added = ids.filter(id => id !== first.id);
    should(added.length).equal(1);
    should(opened).eql([{ ferret: 's1', page: added[0] as string }]);
  });

  it('should say nothing when the PERSON opens the page', async () => {
    // Arrange
    const { routes, opened } = await world();

    // Act
    await routes['POST /v1/ferrets/:ferretId/browser'](
      request('host', { action: 'new-page', url: 'https://app.example.test/c' }),
    );

    // Assert
    should(opened).eql([]);
  });
});

describe('a ferret’s announcement is of ITS OWN open, never of whatever else changed meanwhile', () => {
  it('should not announce a page the person opened while the ferret’s write was in flight, and announce each of two overlapping ferret opens once', async () => {
    // Arrange
    const { routes, opened, first } = await world();
    const act = (kind: 'agent' | 'host', url: string) =>
      routes['POST /v1/ferrets/:ferretId/browser'](request(kind, { action: 'new-page', url }));

    // Act
    const answers = await Promise.all([
      act('agent', 'https://app.example.test/a1'),
      act('host', 'https://app.example.test/person'),
      act('agent', 'https://app.example.test/a2'),
    ]);

    // Assert
    const agentPages = pagesOf(answers[2] as { body: string }).filter(
      page => page.id !== first.id && page.openedBy?.by === 'agent',
    );
    should(opened.map(entry => entry.page).sort()).eql(agentPages.map(page => page.id).sort());
    should(opened.length).equal(new Set(opened.map(entry => entry.page)).size);
    should(opened.length).equal(2);
  });
});
