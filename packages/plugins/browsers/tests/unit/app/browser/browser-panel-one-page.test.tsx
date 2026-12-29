/**
 * ONE SOURCE FOR THE PAGE ON SCREEN: the name in the bar and who may take over are those of the page the daemon last reported, the
 * one whose picture stands there and that gets the keys. A tab that was only asked for names nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, mount, must } from '@ferretry/app/testing';
import { BrowserPanel } from '../../../../app/features/browser/browser-panel.tsx';
import {
  rememberBrowserEngine,
  resetBrowserSurfaceSessions,
} from '../../../../app/features/browser/unified-browser-model.ts';
import { REMOTE_BROWSER_POLL_MS } from '../../../../app/hooks/use-remote-browser.ts';
import { browserSessionScope } from '../../../../app/lib/scope.ts';
import { PageChanged } from '../../../../contract/index.ts';
import type { BrowserStatus } from '../../../../contract/wire/browser.ts';
import type { SurfaceControlView } from '../../../../contract/wire/control.ts';
import { browserDaemon, refusal, socketClient } from '../../../support/app/client.ts';

ensureDom();
Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

let clock: ManualClock | null = null;
afterEach(() => {
  clock?.restore();
  clock = null;
  resetBrowserSurfaceSessions();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

const CONTROL: SurfaceControlView = {
  sessionId: 'session-a',
  driving: [],
  takeovers: [],
  handed: [],
  opened: [],
  asked: ['build', 'docs'].map(name => ({
    surface: 'browser',
    id: `page-${name}`,
    name,
    agentSessionId: 'kit',
    message: `look at ${name}`,
    at: new Date(0).toISOString(),
  })) as never,
};

/** A panel on the page "build", asked to show "docs"; the daemon answers that ask with `allows`. */
const askedForDocs = async (allows: boolean) => {
  clock = installManualClock();
  let active = 'page-build';
  const taken: unknown[] = [];
  const status = (): BrowserStatus =>
    ({
      sessionId: 'session-a',
      viewport: { width: 1280, height: 800 },
      viewers: 1,
      persistentProfile: true,
      idleTimeoutSeconds: 900,
      capacity: { running: 1, maximum: 3 },
      state: 'running',
      url: `https://example.test/${active}`,
      title: active,
      pages: ['build', 'docs'].map(name => ({
        id: `page-${name}`,
        name,
        url: `https://example.test/page-${name}`,
        title: name,
      })),
      activePageId: active,
      pageState: 'ready',
      canGoBack: false,
      canGoForward: false,
    }) as unknown as BrowserStatus;
  const sockets = socketClient((route, init) => {
    const body = init?.body as { action?: string; pageId?: string } | undefined;
    if (route === 'GET /v1/ferrets/:ferretId/surfaces/browser/control') return CONTROL;
    if (route === 'POST /v1/ferrets/:ferretId/surfaces/browser/control') {
      taken.push(body);
      return CONTROL;
    }
    if (route === 'GET /v1/ferrets/:ferretId/browser') return status();
    if (route !== 'POST /v1/ferrets/:ferretId/browser') return new Error(`no route ${route}`);
    if (body?.action !== 'activate-page') return { status: status() };
    if (!allows) return refusal(409, 'that page can not be shown');
    active = must(body.pageId, 'the page that was asked for');
    return { status: status() };
  });
  const daemon = browserDaemon(sockets.client);
  rememberBrowserEngine(browserSessionScope(daemon, 'session-a'), 'remote');
  const panel = (intent?: { id: number; action: string; target?: string }) => (
    <BrowserPanel daemon={daemon} sessionId="session-a" {...(intent === undefined ? {} : { intent })} />
  );
  const page = await mount(panel());
  await settle();
  await interact(() => {
    sockets.daemon.open();
    sockets.daemon.frame(JSON.stringify({ viewer: 'this-screen' }));
  });
  await settle();
  await page.render(panel({ id: 1, action: 'show-page', target: 'page-docs' }));
  await settle();
  const asks = () => sockets.calls.filter(call => (call.init?.body as { action?: string })?.action === 'activate-page');
  expect(asks().length, 'the tab was asked for').toBe(1);
  return {
    page,
    /** The host asks something of the panel. */
    hostAsks: async (intent: { id: number; action: string; target?: string }) => {
      await page.render(panel(intent));
      await settle();
    },
    taken,
    asks,
    /** Presses a page in the bar's own list. */
    press: async (id: string) => {
      const row = () => page.container.querySelector<HTMLElement>(`[data-browser-page="${id}"]`);
      if (row() === null)
        await interact(() =>
          must(page.container.querySelector<HTMLElement>('[data-browser-trigger="pages"]'), 'the list').click(),
        );
      await interact(() => must(row(), id).click());
      await settle();
    },
    /** The page the bar names, and the one whose hand-over is offered. */
    named: () =>
      /Browser pages — (.+)$/u.exec(
        page.container.querySelector('[data-browser-trigger="pages"]')?.getAttribute('aria-label') ?? '',
      )?.[1],
    offered: () => ['build', 'docs'].filter(name => (document.body.textContent ?? '').includes(`look at ${name}`)),
    /** Opens what stands behind "Your turn". */
    openTurn: () =>
      interact(() =>
        must(page.container.querySelector<HTMLElement>('[data-browser-trigger="chip"]'), 'Your turn').click(),
      ),
    takeOver: async () => {
      const button = [...document.body.querySelectorAll('button')].find(item => item.textContent === 'Take over');
      await interact(() => must(button, 'Take over').click());
      await settle();
    },
    /** The daemon puts this screen on another page by itself. */
    movesTo: async (id: string) => {
      active = id;
      await interact(() => sockets.heard.emit(PageChanged, { ferret: 'session-a', page: id, change: 'closed' }));
      await interact(async () => {
        // Past the picture's own next look at the daemon.
        clock?.advance(REMOTE_BROWSER_POLL_MS + 1);
      });
      await settle();
      await settle();
    },
  };
};

describe('the page the panel names', () => {
  it('should stay the one on screen when the tab that was asked for can not be shown, Take over included', async () => {
    const panel = await askedForDocs(false);
    expect(panel.named()).toBe('build');
    await panel.openTurn();
    expect(panel.offered()).toEqual(['build']);
    await panel.takeOver();
    expect(panel.taken).toEqual([{ action: 'takeover', key: 'build' }]);
    await panel.page.unmount();
  });

  it('should be the tab that was asked for once the daemon shows it, and the next one when the daemon moves on', async () => {
    const panel = await askedForDocs(true);
    expect(panel.named()).toBe('docs');
    await panel.openTurn();
    expect(panel.offered()).toEqual(['docs']);
    await panel.movesTo('page-build');
    expect(panel.named()).toBe('build');
    expect(panel.offered()).toEqual(['build']);
    await panel.page.unmount();
  });

  it('should follow every press in the list of pages, the same page pressed again included', async () => {
    const panel = await askedForDocs(true);
    await panel.press('page-build');
    expect(panel.named()).toBe('build');
    await panel.press('page-docs');
    expect(panel.named()).toBe('docs');
    await panel.press('page-docs');
    expect(panel.asks()).toHaveLength(4);
    await panel.page.unmount();
  });

  it('should not ask for an old press again once a newer ask of the host was followed', async () => {
    const panel = await askedForDocs(true);
    await panel.press('page-build');
    await panel.hostAsks({ id: 2, action: 'show-page', target: 'page-docs' });
    expect(panel.named()).toBe('docs');
    expect(panel.asks()).toHaveLength(3);
    await panel.hostAsks({ id: 3, action: 'new-page' });
    expect(panel.asks()).toHaveLength(3);
    expect(panel.named()).toBe('docs');
    await panel.page.unmount();
  });
});
