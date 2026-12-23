/**
 * THE BROWSER PANEL'S INSTANCE TABS (T8 follow-up): each page is a workspace tab; its × is the page list's ✕ (T5's one ask,
 * only when a ferret opened or drives the page); a page that closed elsewhere stays as an "ended" tab and its × only clears it.
 * A DOM mount of the real panel over a scripted client: the ask is the shared Dialog drawn in `document.body`.
 */
import { writeAskBeforeClosing } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  mount,
  WorkspaceInstances,
  WorkspaceInstancesProvider,
} from '@ferretry/app/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { BrowserPanel } from '../../../../app/features/browser/browser-panel.tsx';
import { noteOpened } from '../../../../app/lib/unseen-pages.ts';
import { PageChanged } from '../../../../contract/index.ts';
import type { BrowserPageSummary, BrowserStatus } from '../../../../contract/wire/browser.ts';
import {
  browserEngineForSession,
  resetBrowserSurfaceSessions,
} from '../../../../app/features/browser/unified-browser-model.ts';
import { browserSessionScope } from '../../../../app/lib/scope.ts';
import { browserDaemon, recordingClient } from '../../../support/app/client.ts';

ensureDom();
// The page feed only reads while the tab is on screen.
Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

const STATUS = 'GET /v1/ferrets/:ferretId/browser';
const ACT = 'POST /v1/ferrets/:ferretId/browser';
const KIT: BrowserPageSummary = {
  id: 'p1',
  url: 'https://example.test/p1',
  title: 'build',
  openedBy: { by: 'agent', sessionId: 'kit' },
  ownerName: 'Kit',
};
const MINE: BrowserPageSummary = {
  id: 'p2',
  url: 'https://example.test/p2',
  title: 'docs',
  openedBy: { by: 'human', deviceId: 'phone' },
};

/** The panel's own identity key: the surface's remembered engine is read off it. */
const scope = browserSessionScope(browserDaemon(recordingClient(() => undefined).client), 'session-a');

let clock: ManualClock | null = null;
afterEach(() => {
  clock?.restore();
  clock = null;
  resetBrowserSurfaceSessions();
  globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
  writeAskBeforeClosing('on');
  globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};
const dialog = (): HTMLElement | null => document.body.querySelector('[role="dialog"]');
const press = async (selector: string): Promise<void> => {
  const button = document.body.querySelector<HTMLButtonElement>(selector);
  if (button === null) throw new Error(`no ${selector}`);
  await interact(() => button.click());
  await settle();
};

/** `sessionId`: the new-page ledger lives for the app session, so a test that reads it names a ferret of its own. */
const open = async (pageState: 'ready' | 'error' = 'ready', sessionId = 'session-a') => {
  clock ??= installManualClock(); // a test that opens two panels keeps one clock, so the real one comes back
  let pages: readonly BrowserPageSummary[] = [KIT, MINE];
  const closed: string[] = [];
  const { client, heard } = recordingClient((route, init) => {
    if (route === 'GET /v1/browser/state') return { state: 'stopped' };
    if (route === 'GET /v1/config/file') return { path: 'browsers.yaml', exists: true, text: '', etag: 'e' };
    if (route !== STATUS && route !== ACT) return new Error(`no route ${route}`);
    const body = init?.body as { action?: string; pageId?: string } | undefined;
    if (route === ACT && body?.action === 'close-page' && body.pageId !== undefined) {
      closed.push(body.pageId);
      pages = pages.filter(item => item.id !== body.pageId);
    }
    const status = {
      sessionId,
      viewport: { width: 1280, height: 800 },
      viewers: 1,
      persistentProfile: true,
      idleTimeoutSeconds: 900,
      capacity: { running: 1, maximum: 3 },
      state: 'running',
      url: pages[0]?.url,
      title: pages[0]?.title,
      pages,
      activePageId: pages[0]?.id,
      pageState,
      ...(pageState === 'error' ? { pageError: 'the page did not load' } : {}),
      canGoBack: false,
      canGoForward: false,
    } as unknown as BrowserStatus;
    return route === ACT ? { status } : status;
  });
  const store = new WorkspaceInstances();
  const page = await mount(
    <WorkspaceInstancesProvider store={store}>
      <BrowserPanel daemon={browserDaemon(client)} sessionId={sessionId} />
    </WorkspaceInstancesProvider>,
  );
  await interact(() => heard.live(true));
  await settle();
  return {
    store,
    page,
    closed,
    /** A ferret opened another page (its own `fy browser open`, which sends no event the app acts on): the panel reads the list again. */
    openElsewhere: async (added: BrowserPageSummary) => {
      pages = [...pages, added];
      await interact(() => heard.emit(PageChanged, { ferret: sessionId, page: added.id, change: 'updated' }));
      await interact(async () => {
        clock?.advance(320);
      });
      await settle();
      await settle();
    },
    /** The daemon closed a page without this reader asking, and says so. */
    closeElsewhere: async (id: string) => {
      pages = pages.filter(item => item.id !== id);
      await interact(() => heard.emit(PageChanged, { ferret: sessionId, page: id, change: 'closed' }));
      await interact(async () => {
        clock?.advance(320);
      });
      await settle();
      await settle();
    },
  };
};

const key = (id: string): string => `browsers.browser:${id}`;

describe('BrowserPanel instance tabs', () => {
  test('registers one tab per page with who opened it and whether a ferret is using it', async () => {
    const { store, page } = await open();
    expect(store.list().map(tab => [tab.key, tab.opener, tab.state, tab.inUse])).toEqual([
      [key('p1'), 'Kit', 'running', true],
      [key('p2'), 'You', 'running', false],
    ]);
    await page.unmount();
  });

  test('reads each tab’s status off the panel: idle by default, and a load error is an error on the page on show only', async () => {
    const quiet = await open();
    expect(quiet.store.list().map(tab => [tab.key, tab.status, tab.glyph])).toEqual([
      [key('p1'), 'idle', 'browser'],
      [key('p2'), 'idle', 'browser'],
    ]);
    await quiet.page.unmount();
    const broken = await open('error');
    expect(broken.store.list().map(tab => [tab.key, tab.status])).toEqual([
      [key('p1'), 'error'],
      [key('p2'), 'idle'],
    ]);
    await broken.page.unmount();
  });

  test('a page a ferret opens after the first read is new until its tab is selected; a person’s page and the pages already there are not', async () => {
    const { store, page, openElsewhere } = await open('ready', 'ferret-new');
    const status = (id: string): string | undefined => store.list().find(tab => tab.key === key(id))?.status;
    expect([status('p1'), status('p2')], 'listed at the start: nobody could have looked').toEqual(['idle', 'idle']);
    await openElsewhere({
      id: 'p3',
      url: 'https://example.test/p3',
      title: 'report',
      openedBy: { by: 'agent', sessionId: 'kit' },
      ownerName: 'Kit',
    });
    expect(status('p3')).toBe('new');
    expect(status('p1')).toBe('idle');
    await interact(() => store.select(key('p3')));
    await settle();
    expect(status('p3'), 'selecting its tab is looking at it').toBe('idle');
    await openElsewhere({
      id: 'p4',
      url: 'https://example.test/p4',
      title: 'mine',
      openedBy: { by: 'human', deviceId: 'phone' },
    });
    expect(status('p4'), 'a person’s own page is never marked').toBe('idle');
    await page.unmount();
  });

  test('× on a page a ferret opened asks once; Keep it leaves the tab and the page', async () => {
    const { store, page, closed } = await open();
    await interact(() => void store.close(key('p1')));
    await settle();
    expect(dialog()?.textContent).toContain('Kit opened this page');
    await press('[data-close-ask-keep]');
    expect(closed).toEqual([]);
    expect(store.list().map(tab => tab.key)).toContain(key('p1'));
    await page.unmount();
  });

  test('Close on that ask ends the page once and drops its tab', async () => {
    const { store, page, closed } = await open();
    await interact(() => void store.close(key('p1')));
    await settle();
    await press('[data-close-ask-close]');
    expect(closed).toEqual(['p1']);
    expect(store.list().map(tab => tab.key)).toEqual([key('p2')]);
    await page.unmount();
  });

  test('× on a page the person opened closes it at once, with no dialog', async () => {
    const { store, page, closed } = await open();
    await interact(() => void store.close(key('p2')));
    await settle();
    expect(dialog()).toBeNull();
    expect(closed).toEqual(['p2']);
    await page.unmount();
  });

  test('a page that closed elsewhere stays as an ended tab; its × clears it with no close and no ask', async () => {
    const { store, page, closed, closeElsewhere } = await open();
    await closeElsewhere('p1');
    expect(store.list().map(tab => [tab.key, tab.state, tab.inUse])).toEqual([
      [key('p1'), 'ended', false],
      [key('p2'), 'running', false],
    ]);
    await interact(() => void store.close(key('p1')));
    await settle();
    expect(dialog()).toBeNull();
    expect(closed).toEqual([]);
    expect(store.list().map(tab => tab.key)).toEqual([key('p2')]);
    await page.unmount();
  });

  test('keeps no page switcher of its own: the workspace tab strip is the only list, in the preview and the real browser', async () => {
    const { store, page } = await open();
    const inner = (): number =>
      document.body.querySelectorAll('[data-browser-trigger="pages"], [role="tablist"][aria-label="Chrome pages"]')
        .length;
    expect(inner(), 'preview').toBe(0);
    // Selecting a page takes the surface to the real browser, where the daemon's own page list used to fill the gap.
    await interact(() => store.select(key('p2')));
    await settle();
    expect(browserEngineForSession(scope)).toBe('remote');
    expect(inner(), 'real browser').toBe(0);
    await page.unmount();
  });

  describe('selecting an ended tab', () => {
    const ended = (): HTMLElement | null => document.body.querySelector('[data-browser-ended]');
    const live = (): HTMLElement | null => document.body.querySelector('[data-browser-live]');

    test('reads it locally: no activation for the closed page, and the live viewer is out of that view', async () => {
      const { store, page, closeElsewhere } = await open();
      await closeElsewhere('p1');
      expect(live()?.getAttribute('data-browser-live')).toBe('');

      await interact(() => store.select(key('p1')));
      await settle();

      expect(ended()?.textContent).toContain('This page was closed somewhere else');
      expect(ended()?.getAttribute('data-browser-ended')).toBe('p1');
      expect(
        live()?.getAttribute('data-browser-live'),
        'the live viewer is hidden, not left under the ended label',
      ).toBe('hidden');
      // A request to show a page is what switches the surface to the real browser and then activates that page on the daemon;
      // for a closed page that request is never made, so the surface stays where it was.
      expect(browserEngineForSession(scope), 'no show-page request reached the surface for a closed page').toBe(
        'preview',
      );

      // Back to a live tab: the ended view goes, the live viewer returns, and the live page is the one activated.
      await interact(() => store.select(key('p2')));
      await settle();
      expect(ended()).toBeNull();
      expect(live()?.getAttribute('data-browser-live')).toBe('');
      expect(browserEngineForSession(scope), 'a live tab still asks to be shown').toBe('remote');
      await page.unmount();
    });

    test('Clear (and the tab ×) forgets it with no close and no ask, and the live viewer returns', async () => {
      const { store, page, closed, closeElsewhere } = await open();
      await closeElsewhere('p1');
      await interact(() => store.select(key('p1')));
      await settle();
      await press('[data-browser-ended] button');
      expect(dialog()).toBeNull();
      expect(closed).toEqual([]);
      expect(ended()).toBeNull();
      expect(live()?.getAttribute('data-browser-live')).toBe('');
      expect(store.list().map(tab => tab.key)).toEqual([key('p2')]);

      await closeElsewhere('p2');
      await interact(() => store.select(key('p2')));
      await settle();
      expect(ended()).not.toBeNull();
      await interact(() => void store.close(key('p2')));
      await settle();
      expect(ended()).toBeNull();
      expect(closed).toEqual([]);
      await page.unmount();
    });
  });
});

describe('BrowserPanel new-page mark, whichever of the event, the list and the selection comes first', () => {
  const status = (store: WorkspaceInstances, id: string): string | undefined =>
    store.list().find(tab => tab.key === key(id))?.status;

  test('a page the app was told of before the panel ever read the list is new on the first read', async () => {
    noteOpened('daemon-a', 'ferret-early', 'p1');
    const { store, page } = await open('ready', 'ferret-early');
    expect(status(store, 'p1')).toBe('new');
    expect(status(store, 'p2'), 'a page nobody told the app about is the baseline').toBe('idle');
    await page.unmount();
  });

  test('the tab already looked at is never marked: an event that arrives for it is cleared at once', async () => {
    const { store, page } = await open('ready', 'ferret-late');
    await interact(() => store.select(key('p2')));
    await settle();
    await interact(() => noteOpened('daemon-a', 'ferret-late', 'p2'));
    await settle();
    expect(status(store, 'p2'), 'selected, so looked at, whichever came first').toBe('idle');
    await page.unmount();
  });
});
