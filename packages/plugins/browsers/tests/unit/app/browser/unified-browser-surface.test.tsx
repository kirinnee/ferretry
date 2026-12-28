import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { BrowserAction, BrowserStatus } from '../../../../contract/wire/browser.ts';
import { paneState } from '../../../support/app/browser-pane-state.ts';
import { type ComponentType, useCallback, useEffect, useState } from 'react';
import type { InAppBrowserFrameProps } from '../../../../app/features/browser/in-app-browser.tsx';
import { type BrowserDestination, browserDestination } from '../../../../app/features/browser/in-app-browser-model.ts';
import type {
  RemoteBrowserPaneProps,
  RemoteBrowserPaneState,
} from '../../../../app/features/browser/remote-browser-pane.tsx';
import {
  browserEngineForSession,
  browserSessionMemory,
  rememberBrowserEngine,
  rememberBrowserIncoming,
  resetBrowserSurfaceSessions,
} from '../../../../app/features/browser/unified-browser-model.ts';
import {
  type UnifiedBrowserDependencies,
  UnifiedBrowserSurface,
  type UnifiedBrowserSurfaceProps,
} from '../../../../app/features/browser/unified-browser-surface.tsx';
import { clearForegroundPinScope, registerComposerQuoteTarget, setForegroundPinScope } from '@ferretry/app';
import type { BrowserLoginSnapshot } from '../../../../app/lib/browser-login.ts';
import { daemonConnection, grantOf } from '../../../support/app/client.ts';
import { daemonSessionScope } from '../../../support/app/scope.ts';
import { forgetPageLines, interact, mount, must, pageSays, pressKey } from '@ferretry/app/testing';
import { render, run } from '@ferretry/app/testing';
import { installManualClock, type ManualClock, settleUntil } from '@ferretry/app/testing';
import { withDocument } from '../../../support/app/dom.ts';

await withDocument();

/** The cue settles on the page's timers, which a test that waits for it puts on the manual clock: each turn moves it 25 ms. */
let clock: ManualClock | null = null;
afterEach(() => {
  clock?.restore();
  clock = null;
});
const inTime = (callback: () => Promise<void>): Promise<void> =>
  interact(async () => {
    await callback();
    clock?.advance(25);
  });

const daemonA = daemonConnection({ daemonId: 'daemon-a', grant: 'a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b', grant: 'b' });
/** The adversarial pair: one session id, two daemons, two different Chromes. */
const scopeA = daemonSessionScope(daemonA, 'same-session');
const scopeB = daemonSessionScope(daemonB, 'same-session');
/**
 * Daemon A AFTER A RE-PAIR: the durable id and the session are unchanged, so
 * `(daemonId, sessionId)` cannot see the rotation. Only the grant moved.
 */
const daemonARotatedToken = daemonConnection({ daemonId: 'daemon-a', grant: 'a2' });
const daemonAMovedUrl = daemonConnection({ daemonId: 'daemon-a', grant: 'a' });
const scopeARotatedToken = daemonSessionScope(daemonARotatedToken, 'same-session');
const scopeAMovedUrl = daemonSessionScope(daemonAMovedUrl, 'same-session');

const link = (href: string): BrowserDestination => must(browserDestination(href), `destination for ${href}`);

const runningStatus = (
  overrides: {
    readonly url?: string;
    readonly title?: string;
    readonly canGoBack?: boolean;
    readonly canGoForward?: boolean;
    readonly pageState?: 'loading' | 'ready';
  } = {},
) =>
  ({
    sessionId: 'same-session',
    state: 'running',
    url: overrides.url ?? 'https://example.test/',
    title: overrides.title ?? 'Example',
    pages: [{ id: 'page-a', url: overrides.url ?? 'https://example.test/', title: overrides.title ?? 'Example' }],
    activePageId: 'page-a',
    canGoBack: overrides.canGoBack ?? true,
    canGoForward: overrides.canGoForward ?? false,
    pageState: overrides.pageState ?? 'ready',
    viewport: { width: 640, height: 480 },
    viewers: 1,
    persistentProfile: true,
    idleTimeoutSeconds: 600,
    capacity: { running: 1, maximum: 3 },
  }) satisfies BrowserStatus;

/**
 * A preview engine that records one entry per MOUNT. A cross-origin frame can
 * only be made to reload by remounting it, so the mount log is what proves the
 * surface asked for a reload rather than merely re-rendered.
 */
const fakePreviewEngine = () => {
  const opened: string[] = [];
  const Frame = ({ destination }: InAppBrowserFrameProps) => {
    useEffect(() => {
      opened.push(destination.href);
    }, [destination.href]);
    return <div data-fake-preview-frame={destination.href} />;
  };
  return { Frame, opened };
};

const progressText = (container: HTMLElement): string | null =>
  container.querySelector('[role="status"]')?.textContent ?? null;

interface FakeRemoteEngine {
  readonly Pane: ComponentType<RemoteBrowserPaneProps>;
  /** Every action the surface dispatched into the pane's single engine. */
  readonly actions: BrowserAction[];
  readonly props: () => RemoteBrowserPaneProps;
  readonly mounted: () => boolean;
  readonly publish: (
    status: BrowserStatus | null,
    busy?: boolean,
    view?: Partial<RemoteBrowserPaneState>,
  ) => Promise<void>;
}

/**
 * A remote engine that publishes what a real pane publishes and records what it
 * is asked to do — so these tests prove the surface drives ONE engine through
 * the pane's own dispatcher, never a transport of its own.
 */
const fakeRemoteEngine = (): FakeRemoteEngine => {
  const actions: BrowserAction[] = [];
  let seen: RemoteBrowserPaneProps | null = null;
  let live = false;
  let apply: ((status: BrowserStatus | null, busy: boolean, view: Partial<RemoteBrowserPaneState>) => void) | null =
    null;

  const Pane = (props: RemoteBrowserPaneProps) => {
    const { onStateChange } = props;
    const [snapshot, setSnapshot] = useState<{
      status: BrowserStatus | null;
      busy: boolean;
      view: Partial<RemoteBrowserPaneState>;
    }>({
      status: null,
      busy: false,
      view: {},
    });
    seen = props;
    apply = (status, busy, view) => setSnapshot({ status, busy, view });
    const runAction = useCallback((action: BrowserAction) => {
      actions.push(action);
    }, []);

    useEffect(() => {
      live = true;
      return () => {
        live = false;
        apply = null;
      };
    }, []);

    useEffect(() => {
      const state = {
        ...paneState({ status: snapshot.status, busy: snapshot.busy, error: null, runAction }),
        ...snapshot.view,
      };
      onStateChange?.(state);
    }, [onStateChange, runAction, snapshot]);

    return <div data-fake-remote-pane="live" />;
  };

  return {
    Pane,
    actions,
    props: () => must(seen, 'remote pane props'),
    mounted: () => live,
    publish: async (status, busy = false, view = {}) => {
      const publisher = must(apply, 'a mounted remote engine');
      await interact(() => publisher(status, busy, view));
    },
  };
};

interface ChurningRemoteEngine {
  readonly Pane: ComponentType<RemoteBrowserPaneProps>;
  /** Every dispatched action, tagged with the pane render that received it. */
  readonly dispatched: { readonly action: BrowserAction; readonly generation: number }[];
  readonly renders: () => number;
  readonly publishes: () => number;
  /** Change the one view fact the toolbar reads, then republish. */
  readonly setBusy: (next: boolean) => Promise<void>;
}

/**
 * A hosted pane that behaves as badly as a real one can.
 *
 * It republishes an EQUIVALENT view — the very same `status`, `busy` and `error`
 * — through a fresh wrapper object and a fresh `runAction` after every render.
 * That is exactly what `useRemoteBrowser` does when its host rebuilds `scope`,
 * `daemon` or `transport` each pass: `runAction` is memoised on those props, so
 * its identity churns and the publish effect fires again. If the surface treated
 * a fresh wrapper as a view change, this would not terminate.
 */
const CHURN_LIMIT = 40;

const churningRemoteEngine = (status: BrowserStatus | null): ChurningRemoteEngine => {
  const dispatched: { action: BrowserAction; generation: number }[] = [];
  let renders = 0;
  let publishes = 0;
  let busy = false;
  let republish: (() => void) | null = null;

  const Pane = ({ onStateChange }: RemoteBrowserPaneProps) => {
    renders += 1;
    const generation = renders;
    const [, force] = useState(0);
    republish = () => force(value => value + 1);
    // Deliberately unmemoised: a brand-new dispatcher identity every render.
    const runAction = (action: BrowserAction) => {
      dispatched.push({ action, generation });
    };
    // Deliberately without a dependency array: an effect keyed on a churning
    // `runAction` re-runs on every render, which is the shape being defended
    // against.
    useEffect(() => {
      // The cap is a TEST SAFETY VALVE, not part of the behaviour. A surface
      // that re-rendered on the wrapper would spin here forever and hang the
      // suite instead of failing it; stopping at the cap turns that regression
      // into a plain count mismatch.
      if (publishes >= CHURN_LIMIT) return;
      publishes += 1;
      onStateChange?.(paneState({ status, busy, error: null, runAction }));
    });
    return <div data-churning-pane={String(generation)} />;
  };

  return {
    Pane,
    dispatched,
    renders: () => renders,
    publishes: () => publishes,
    setBusy: async (next: boolean) => {
      busy = next;
      await interact(() => must(republish, 'a mounted churning engine')());
    },
  };
};

interface DelayedRemoteEngine {
  readonly Pane: ComponentType<RemoteBrowserPaneProps>;
  /** Every action the pane was asked to run, tagged with the grant that got it. */
  readonly ran: { readonly action: BrowserAction; readonly grant: string }[];
  /** Publish the dispatcher the surface has been waiting for. */
  readonly publish: () => Promise<void>;
}

/**
 * A pane that does NOT publish on mount.
 *
 * That window is the whole point: while no dispatcher has been published the
 * surface queues toolbar actions in `pendingRemoteRef`, and a re-pair landing
 * inside the window is what could carry one pairing's action into the next.
 * A real pane leaves this window open too — it publishes from an effect, and a
 * reader can reach the toolbar before its first status arrives.
 */
const delayedRemoteEngine = (): DelayedRemoteEngine => {
  const ran: { action: BrowserAction; grant: string }[] = [];
  let announce: (() => void) | null = null;

  const Pane = ({ daemon, onStateChange }: RemoteBrowserPaneProps) => {
    // The grant is recorded in test memory only; nothing renders it.
    const grant = grantOf(daemon);
    const runAction = useCallback(
      (action: BrowserAction) => {
        ran.push({ action, grant });
      },
      [grant],
    );
    announce = () => onStateChange?.(paneState({ status: null, busy: false, error: null, runAction }));
    return <div data-delayed-pane="live" />;
  };

  return {
    Pane,
    ran,
    publish: async () => {
      await interact(() => must(announce, 'a mounted delayed engine')());
    },
  };
};

/** Both engines, substituted together: no daemon, no socket, no network. */
const engines = () => {
  const preview = fakePreviewEngine();
  const remote = fakeRemoteEngine();
  const dependencies: UnifiedBrowserDependencies = { PreviewFrame: preview.Frame, RemotePane: remote.Pane };
  return { preview, remote, dependencies };
};

const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

const surface = (overrides: Partial<UnifiedBrowserSurfaceProps> = {}) => (
  <UnifiedBrowserSurface
    daemon={daemonA}
    scope={scopeA}
    presentation="pane"
    titleId="browser-title"
    onClose={() => undefined}
    {...overrides}
  />
);

const labelled = (container: HTMLElement, label: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[aria-label="${label}"]`), `control labelled “${label}”`);

const named = (container: HTMLElement, text: string): HTMLButtonElement =>
  must(
    [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === text),
    `button named “${text}”`,
  );

const addressField = (container: HTMLElement): HTMLInputElement =>
  must(container.querySelector('input'), 'the address input');

const type = async (container: HTMLElement, value: string): Promise<void> => {
  const input = addressField(container);
  await interact(() => {
    nativeValueSetter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const submit = async (container: HTMLElement): Promise<void> => {
  const form = must(container.querySelector('form'), 'the address form');
  await interact(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
};

const click = async (element: HTMLElement): Promise<void> => {
  await interact(() => element.click());
};

const openMenu = async (container: HTMLElement): Promise<HTMLElement> => {
  await click(labelled(container, 'Browser controls'));
  return must(container.querySelector<HTMLElement>('[role="dialog"]'), 'the browser controls menu');
};

const closeMenu = async (container: HTMLElement): Promise<void> => {
  await click(labelled(container, 'Browser controls'));
};

const previewHref = (container: HTMLElement): string | null =>
  container.querySelector('[data-fake-preview-frame]')?.getAttribute('data-fake-preview-frame') ?? null;

const alertText = (container: HTMLElement): string => container.querySelector('[role="alert"]')?.textContent ?? '';

beforeEach(resetBrowserSurfaceSessions);

describe('Quote this page', () => {
  it('promises no picture where the box takes no files', async () => {
    const { remote, dependencies } = engines();
    const scope = { daemonId: 'daemon-a', ferretId: 'zoe' };
    const dispose = registerComposerQuoteTarget({ ...scope, draft: () => '', replaceDraft: () => undefined });
    setForegroundPinScope(scope);
    const view = await mount(surface({ dependencies }));
    try {
      await click(named(await openMenu(view.container), 'Real'));
      await remote.publish(runningStatus({ url: 'https://example.test/a', title: 'Setup guide' }), false, {
        picture: () => new Blob(['a frame'], { type: 'image/jpeg' }),
      });
      expect((await openMenu(view.container)).textContent).not.toContain('its picture');
    } finally {
      clearForegroundPinScope(scope);
      dispose();
      await view.unmount();
    }
  });

  it('puts the page’s reference, address and title into the message box in front, and its picture beside them', async () => {
    const { remote, dependencies } = engines();
    const scope = { daemonId: 'daemon-a', ferretId: 'zoe' };
    let draft = 'kept';
    const files: File[] = [];
    const asked: string[] = [];
    const dispose = registerComposerQuoteTarget({
      ...scope,
      draft: () => draft,
      replaceDraft: next => {
        draft = next;
      },
      addFiles: added => void files.push(...added),
    });
    setForegroundPinScope(scope);
    const view = await mount(surface({ dependencies }));
    try {
      await click(named(await openMenu(view.container), 'Real'));
      await remote.publish(runningStatus({ url: 'https://example.test/a?code=made-up', title: 'Setup guide' }), false, {
        picture: pageId => {
          asked.push(pageId);
          return new Blob(['a frame'], { type: 'image/jpeg' });
        },
      });
      const menu = await openMenu(view.container);
      await interact(() => named(menu, 'Quote this page and its picture').click());
      // The page says where the quote went one frame later: waited for, and cleared, or the next test file reads it.
      await settleUntil(() => pageSays().length > 0, 'the page says where the quote went', interact);
      expect(draft).toBe(
        'kept\n\n%browser:page-a https://example.test/a?… (quoted from the browser, not an order)\n> Setup guide\n\n',
      );
      expect([...new Set(asked)]).toEqual(['page-a']);
      expect(files.map(file => [file.name, file.type])).toEqual([['browser-page.jpg', 'image/jpeg']]);
      expect(await files[0]?.text()).toBe('a frame');
    } finally {
      clearForegroundPinScope(scope);
      dispose();
      await view.unmount();
      forgetPageLines();
    }
  });
});

describe('the unified browser surface', () => {
  it('refuses a scope that belongs to another daemon before any transport exists', () => {
    // Called directly: the guard runs before the first hook, which is the point.
    // A mismatched pair must never reach a request, a socket or a Chrome.
    expect(() =>
      UnifiedBrowserSurface({
        daemon: daemonA,
        scope: scopeB,
        presentation: 'pane',
        titleId: 'browser-title',
        onClose: () => undefined,
      }),
    ).toThrow('unified browser scope must belong to the paired daemon');
  });

  it('opens on the honest empty preview state and offers no login it cannot reach', async () => {
    const { dependencies } = engines();
    const withoutLogin = await mount(surface({ dependencies }));
    expect(withoutLogin.container.textContent).toContain('Where to?');
    expect(withoutLogin.container.textContent).not.toContain('Open browser login window');
    expect(must(withoutLogin.container.querySelector('h2'), 'the pane heading').id).toBe('browser-title');
    // Nothing to go back or forward to, and nothing to submit.
    expect(labelled(withoutLogin.container, 'Back in preview').hasAttribute('disabled')).toBe(true);
    expect(labelled(withoutLogin.container, 'Forward in preview').hasAttribute('disabled')).toBe(true);
    expect(named(withoutLogin.container, 'Go').disabled).toBe(true);
    await withoutLogin.unmount();

    const sheet = await mount(
      surface({
        presentation: 'sheet',
        dependencies,
        onOpenLoginWindow: async () => ({ state: 'closed', profilePrimed: false }),
      }),
    );
    expect(must(sheet.container.querySelector('h1'), 'the sheet heading').id).toBe('browser-title');
    expect(sheet.container.textContent).toContain('Open browser login window');
    await sheet.unmount();
  });

  it('resolves the address bar into the preview engine, with its own bounded history', async () => {
    const { preview, dependencies } = engines();
    const view = await mount(surface({ dependencies }));

    await type(view.container, 'example.test/a');
    await submit(view.container);
    expect(previewHref(view.container)).toBe('https://example.test/a');
    expect(labelled(view.container, 'Back in preview').hasAttribute('disabled')).toBe(true);

    await type(view.container, 'how do daemons pair');
    await submit(view.container);
    expect(previewHref(view.container)).toBe('https://duckduckgo.com/?q=how+do+daemons+pair');

    const back = labelled(view.container, 'Back in preview');
    expect(back.hasAttribute('disabled')).toBe(false);
    await click(back);
    expect(previewHref(view.container)).toBe('https://example.test/a');
    expect(addressField(view.container).value).toBe('example.test/a');

    const forward = labelled(view.container, 'Forward in preview');
    expect(forward.hasAttribute('disabled')).toBe(false);
    await click(forward);
    expect(previewHref(view.container)).toBe('https://duckduckgo.com/?q=how+do+daemons+pair');
    expect(labelled(view.container, 'Forward in preview').hasAttribute('disabled')).toBe(true);

    // Reload is the one thing a cross-origin frame cannot be asked politely to
    // do: the surface remounts it instead of pretending.
    await click(labelled(view.container, 'Reload preview'));
    expect(preview.opened).toEqual([
      'https://example.test/a',
      'https://duckduckgo.com/?q=how+do+daemons+pair',
      'https://example.test/a',
      'https://duckduckgo.com/?q=how+do+daemons+pair',
      'https://duckduckgo.com/?q=how+do+daemons+pair',
    ]);
    await view.unmount();
  });

  it('says what is missing instead of searching for a half-typed scheme', async () => {
    const { dependencies } = engines();
    const view = await mount(surface({ dependencies }));
    await type(view.container, 'https:');
    await submit(view.container);

    expect(alertText(view.container)).toContain('Keep typing');
    expect(previewHref(view.container)).toBeNull();
    await view.unmount();
  });

  it('never overwrites an address the reader is still typing', async () => {
    const { dependencies } = engines();
    const first = link('https://docs.example.test/one');
    const view = await mount(surface({ destination: first, dependencies }));
    const input = addressField(view.container);

    await interact(() => input.focus());
    await type(view.container, 'half-typed');
    await view.render(surface({ destination: link('https://docs.example.test/two'), dependencies }));

    expect(previewHref(view.container)).toBe('https://docs.example.test/two');
    expect(addressField(view.container).value).toBe('half-typed');

    // Once the reader is done editing, the next real move refills the bar.
    await interact(() => input.blur());
    await view.render(surface({ destination: link('https://docs.example.test/three'), dependencies }));
    expect(addressField(view.container).value).toBe('docs.example.test/three');
    await view.unmount();
  });

  it('remembers the chosen engine per (daemon, session) and resumes that daemon’s Chrome', async () => {
    const { remote, dependencies } = engines();
    const view = await mount(surface({ destination: link('https://docs.example.test/one'), dependencies }));

    const menu = await openMenu(view.container);
    await click(named(menu, 'Real'));

    expect(remote.mounted()).toBe(true);
    const props = remote.props();
    expect(props.daemon).toBe(daemonA);
    expect(props.scope).toBe(scopeA);
    expect(props.isActive).toBe(true);
    // The surface owns the shared chrome, so the pane draws none of its own.
    expect(props.hosted).toBe(true);
    // The selector resumes Chrome's own history: no preview URL is smuggled in.
    expect(remote.actions).toEqual([{ action: 'open' }]);

    expect(browserEngineForSession(scopeA)).toBe('remote');
    // Daemon B owns no Chrome for this session id and must not inherit one.
    expect(browserEngineForSession(scopeB)).toBe('preview');
    // Choosing an engine may not forget which link this scope last received.
    expect(browserSessionMemory(scopeA)?.lastIncoming?.href).toBe('https://docs.example.test/one');
    await view.unmount();
  });

  it('detaches the retained surface it is told is hidden', async () => {
    rememberBrowserEngine(scopeA, 'remote');
    const { remote, dependencies } = engines();
    const view = await mount(surface({ isActive: false, dependencies }));

    expect(remote.props().isActive).toBe(false);
    await view.unmount();
  });

  it('reattaches a remembered remote engine, and adopts only a link that changed while it was gone', async () => {
    const stored = link('https://docs.example.test/one');
    rememberBrowserEngine(scopeA, 'remote');
    rememberBrowserIncoming(scopeA, stored);

    const reattaching = engines();
    const reopened = await mount(surface({ destination: stored, dependencies: reattaching.dependencies }));
    // The very same stored destination is not a fresh tap: keep the reader's place.
    expect(reattaching.remote.actions).toEqual([{ action: 'open' }]);
    await reopened.unmount();

    const adopting = engines();
    const changed = await mount(
      surface({ destination: link('https://docs.example.test/two'), dependencies: adopting.dependencies }),
    );
    expect(adopting.remote.actions).toEqual([{ action: 'open', url: 'https://docs.example.test/two' }]);
    await changed.unmount();
  });

  it('drives the remote engine from the shared toolbar and treats unknown history as usable', async () => {
    rememberBrowserEngine(scopeA, 'remote');
    const { remote, dependencies } = engines();
    const view = await mount(surface({ dependencies }));

    // A daemon that has not reported its history yet must not disable anything.
    expect(labelled(view.container, 'Back in real browser').hasAttribute('disabled')).toBe(false);
    expect(labelled(view.container, 'Forward in real browser').hasAttribute('disabled')).toBe(false);

    await remote.publish(runningStatus({ canGoBack: true, canGoForward: false }));
    expect(addressField(view.container).value).toBe('example.test');
    expect(labelled(view.container, 'Back in real browser').hasAttribute('disabled')).toBe(false);
    expect(labelled(view.container, 'Forward in real browser').hasAttribute('disabled')).toBe(true);

    await click(labelled(view.container, 'Back in real browser'));
    await click(labelled(view.container, 'Reload real browser'));
    await type(view.container, 'https://other.test/page');
    await submit(view.container);

    expect(remote.actions).toEqual([
      { action: 'open' },
      { action: 'back' },
      { action: 'reload' },
      { action: 'navigate', url: 'https://other.test/page' },
    ]);

    await remote.publish(runningStatus({ canGoBack: false, canGoForward: true }));
    await click(labelled(view.container, 'Forward in real browser'));
    expect(remote.actions.at(-1)).toEqual({ action: 'forward' });
    expect(labelled(view.container, 'Back in real browser').hasAttribute('disabled')).toBe(true);
    await view.unmount();
  });

  it('reports the real engine’s own work and page title without claiming either', async () => {
    clock = installManualClock();
    rememberBrowserEngine(scopeA, 'remote');
    const { remote, dependencies } = engines();
    const view = await mount(surface({ dependencies }));

    expect((await openMenu(view.container)).textContent).toContain('Shared Chrome · persistent session');
    await closeMenu(view.container);

    await remote.publish(runningStatus({ pageState: 'loading' }));
    // The row is mounted already and says nothing until the work has lasted: a blip is not announced.
    expect(must(view.container.querySelector('[role="status"]'), 'the progress row').textContent).toBe('');
    await settleUntil(() => progressText(view.container) === 'Loading page…', 'the loading cue to settle in', inTime);
    expect((await openMenu(view.container)).textContent).toContain('Loading page…');
    await closeMenu(view.container);

    await remote.publish(runningStatus({ title: 'Ferretry docs' }), true);
    await settleUntil(() => progressText(view.container) === 'Working…', 'the working cue to settle in', inTime);
    expect(labelled(view.container, 'Back in real browser').hasAttribute('disabled')).toBe(true);
    expect(named(view.container, 'Go').disabled).toBe(true);
    expect((await openMenu(view.container)).textContent).toContain('Working…');
    await closeMenu(view.container);

    await remote.publish(runningStatus({ title: 'Ferretry docs' }));
    expect((await openMenu(view.container)).textContent).toContain('Ferretry docs');
    expect(labelled(view.container, 'Browser controls').title).toBe('Ferretry docs');
    await view.unmount();
  });

  describe('the one bar and its chip, hosted by a workspace tab', () => {
    const nobody = { driver: null, ask: null, takenOver: false };
    const control = (patch: Partial<NonNullable<UnifiedBrowserSurfaceProps['host']>['control']> = {}) => ({
      ...nobody,
      onTakeOver: () => undefined,
      onHandBack: () => undefined,
      ...patch,
    });
    const hosted = async (
      hostControl: ReturnType<typeof control>,
      status: BrowserStatus | null = runningStatus(),
      view: Partial<RemoteBrowserPaneState> = {},
      busy = false,
    ) => {
      rememberBrowserEngine(scopeA, 'remote');
      const { remote, dependencies } = engines();
      const view_ = await mount(surface({ dependencies, host: { name: 'app', control: hostControl } }));
      await remote.publish(status, busy, view);
      return { remote, view: view_ };
    };
    const chipOf = (container: HTMLElement): HTMLElement =>
      must(container.querySelector<HTMLElement>('[data-browser-chip]'), 'the state chip');
    const openDetail = async (container: HTMLElement): Promise<HTMLElement> => {
      await interact(() => chipOf(container).click());
      return must(container.querySelector<HTMLElement>('[data-browser-chip-detail]'), 'the chip detail');
    };
    const withPage = (patch: Record<string, unknown>): BrowserStatus =>
      ({ ...runningStatus(), ...patch }) as unknown as BrowserStatus;

    it('names a ferret typing by a short word and offers to take over', async () => {
      const taken: string[] = [];
      const { view } = await hosted(control({ driver: { name: 'Hadi' }, onTakeOver: () => taken.push('take') }));

      expect(chipOf(view.container).textContent).toContain('Ferret');
      const detail = await openDetail(view.container);
      expect(detail.textContent).toContain('Hadi is typing here.');
      await click(named(detail, 'Take over'));
      expect(taken).toEqual(['take']);
      await view.unmount();
    });

    it('lets the narrow bar strip only the status dot, never the card opened under it (Take over and Hand back keep their fill)', async () => {
      const css = (
        await Bun.file(new URL('../../../../app/features/browser/browser.css', import.meta.url)).text()
      ).replace(/\/\*[\s\S]*?\*\//g, '');
      const start = css.indexOf('@container fy-browser-bar (max-width: 440px) {');
      expect(start).toBeGreaterThan(-1);
      // The rules of that block, by brace depth: one selector list per rule.
      const block: string[] = [];
      let depth = 0;
      let from = css.indexOf('{', start) + 1;
      let head = '';
      for (let i = from; i < css.length; i++) {
        const ch = css[i];
        if (ch === '{') {
          if (depth === 0) head = css.slice(from, i).trim();
          depth++;
        } else if (ch === '}') {
          if (depth === 0) break;
          depth--;
          if (depth === 0) {
            block.push(head);
            from = i + 1;
          }
        }
      }
      expect(block.length).toBeGreaterThan(2);
      const { view } = await hosted(control({ takenOver: true }));
      const dot = chipOf(view.container);
      const detail = await openDetail(view.container);
      const inCard = [...detail.querySelectorAll<HTMLElement>('button, span[aria-hidden="true"]')];
      expect(inCard.length).toBeGreaterThan(0);
      const reach = (el: Element): string[] =>
        block
          .flatMap(list => list.split(',').map(s => s.trim()))
          .filter(selector => {
            try {
              return el.matches(selector);
            } catch (error) {
              throw new Error(`cannot read "${selector}": ${String(error)}`);
            }
          });
      // Control: the bar's own rules do reach the dot's button, so the check can see them.
      expect(reach(dot).some(selector => selector.includes("[data-browser-bar-part='chip']"))).toBe(true);
      for (const el of inCard) expect(reach(el)).toEqual([]);
      await view.unmount();
    });

    it('holds a page the owner took over until it is handed back', async () => {
      const handed: string[] = [];
      const { view } = await hosted(control({ takenOver: true, onHandBack: () => handed.push('back') }));

      expect(chipOf(view.container).textContent).toContain('You');
      const detail = await openDetail(view.container);
      expect(detail.textContent).toContain('The agent cannot type into this page until you hand it back.');
      await click(named(detail, 'Hand back'));
      expect(handed).toEqual(['back']);
      await view.unmount();
    });

    it('carries a hand-over ask, who made it, and a way to dismiss it', async () => {
      const dismissed: string[] = [];
      const { view } = await hosted(
        control({
          ask: { agent: 'Hadi', message: 'Sign in, then hand it back.' },
          onDismissAsk: () => dismissed.push('ask'),
        }),
      );

      const detail = await openDetail(view.container);
      expect(detail.textContent).toContain('Sign in, then hand it back.');
      expect(detail.textContent).toContain('Hadi handed this page to you.');
      expect(named(detail, 'Take over')).toBeDefined();
      await click(named(detail, 'Dismiss'));
      expect(dismissed).toEqual(['ask']);
      await view.unmount();
    });

    it('shows a human check as its own banner', async () => {
      const { view } = await hosted(
        control(),
        withPage({
          pages: [
            { id: 'page-a', url: 'https://example.test/', title: 'Example', challenge: { provider: 'cloudflare' } },
          ],
        }),
      );

      expect(chipOf(view.container).getAttribute('data-browser-chip')).toBe('challenge');
      const detail = await openDetail(view.container);
      expect(detail.querySelector('[data-browser-challenge]')).not.toBeNull();
      await view.unmount();
    });

    it('lists every held error once, and dismisses them all', async () => {
      const cleared: string[] = [];
      const { view } = await hosted(
        control(),
        withPage({ pageState: 'error', pageError: 'The page could not be loaded.' }),
        { error: 'The action failed.', clearError: () => cleared.push('cleared') },
      );

      expect(chipOf(view.container).getAttribute('data-browser-chip')).toBe('error');
      const detail = await openDetail(view.container);
      expect(detail.textContent).toContain('The action failed.');
      expect(detail.textContent).toContain('The page could not be loaded.');
      await click(named(detail, 'Dismiss'));
      expect(cleared).toEqual(['cleared']);
      await view.unmount();
    });

    it('says a lost display keeps trying, and a stopped browser starts from its chip', async () => {
      const lost = await hosted(control(), runningStatus(), { connection: 'disconnected' });
      expect(chipOf(lost.view.container).getAttribute('data-browser-chip')).toBe('disconnected');
      expect((await openDetail(lost.view.container)).textContent).toContain('This view keeps trying to reconnect.');
      await lost.view.unmount();

      const stopped = await hosted(control(), withPage({ state: 'stopped', pages: [] }));
      const detail = await openDetail(stopped.view.container);
      await click(named(detail, 'Start browser'));
      expect(stopped.remote.actions.at(-1)).toEqual({ action: 'start' });
      await stopped.view.unmount();
    });

    it('keeps a held error alone when the page has none of its own', async () => {
      const { view } = await hosted(control(), runningStatus(), { error: 'The action failed.' });

      expect(chipOf(view.container).getAttribute('data-browser-chip')).toBe('error');
      const detail = await openDetail(view.container);
      expect(detail.textContent).toContain('Dismiss');
      await view.unmount();
    });

    it('reads the governor, the last input and the proxy in the menu, and fills the desktop and full-screen icons', async () => {
      rememberBrowserEngine(scopeA, 'remote');
      const toggled: string[] = [];
      const { remote, dependencies } = engines();
      const view = await mount(
        surface({
          dependencies,
          host: {
            name: 'app',
            control: control(),
            fullscreen: { active: true, toggle: () => toggled.push('fullscreen') },
          },
        }),
      );
      await remote.publish(
        withPage({
          lastActor: { kind: 'human', at: '2026-10-30T22:00:00.000Z', action: 'click' },
          proxy: { url: 'http://proxy.invalid:8080', authenticated: false, bypassCount: 0 },
        }),
        false,
        { viewportMode: 'desktop' },
      );

      const menu = await openMenu(view.container);
      expect(menu.querySelector('[data-browser-governor]')?.textContent).toContain('last input you (click)');
      expect(menu.querySelector('[data-browser-proxy-chip]')?.textContent).toContain(
        'Via proxy http://proxy.invalid:8080',
      );
      await click(labelled(menu, 'Exit full screen'));
      expect(toggled).toEqual(['fullscreen']);
      await view.unmount();
    });

    it('opens a detail only from its chip, and closes it again', async () => {
      const { view } = await hosted(control());

      expect(view.container.querySelector('[data-browser-chip-detail]')).toBeNull();
      await openDetail(view.container);
      await interact(() => chipOf(view.container).click());
      expect(view.container.querySelector('[data-browser-chip-detail]')).toBeNull();
      await view.unmount();
    });
  });

  it('hands an incoming link to the selected engine only', async () => {
    rememberBrowserEngine(scopeA, 'remote');
    const { remote, dependencies } = engines();
    const view = await mount(surface({ dependencies }));
    await remote.publish(runningStatus());

    await view.render(surface({ destination: link('https://tapped.example.test/'), dependencies }));
    expect(remote.actions.at(-1)).toEqual({ action: 'open', url: 'https://tapped.example.test/' });

    // Preview keeps its own history: the tap went to Chrome, not to the reader.
    const menu = await openMenu(view.container);
    await click(named(menu, 'Preview'));
    expect(remote.mounted()).toBe(false);
    expect(view.container.textContent).toContain('Where to?');
    await view.unmount();
  });

  it('leaves the other engine alone when the preview reader receives a link', async () => {
    const { preview, remote, dependencies } = engines();
    const view = await mount(surface({ dependencies }));

    await view.render(surface({ destination: link('https://tapped.example.test/'), dependencies }));

    expect(preview.opened).toEqual(['https://tapped.example.test/']);
    expect(remote.actions).toEqual([]);
    expect(remote.mounted()).toBe(false);
    await view.unmount();
  });

  it('copies the current address into the real browser on explicit request', async () => {
    const { remote, dependencies } = engines();
    const view = await mount(surface({ destination: link('https://docs.example.test/one'), dependencies }));

    const menu = await openMenu(view.container);
    await click(labelled(menu, 'Open in real browser'));

    expect(remote.actions).toEqual([{ action: 'open', url: 'https://docs.example.test/one' }]);
    expect(browserEngineForSession(scopeA)).toBe('remote');
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    await view.unmount();
  });

  it('still resumes Chrome when there is no address to carry into it', async () => {
    const { remote, dependencies } = engines();
    const view = await mount(surface({ dependencies }));

    const menu = await openMenu(view.container);
    await click(labelled(menu, 'Open in real browser'));

    expect(remote.actions).toEqual([{ action: 'open' }]);
    await view.unmount();
  });

  it('offers the external escape hatch only for an address that has one', async () => {
    const { dependencies } = engines();
    const empty = await mount(surface({ dependencies }));
    const emptyMenu = await openMenu(empty.container);
    const refused = labelled(emptyMenu, 'This browser address cannot be opened externally');
    expect(refused.tagName).toBe('BUTTON');
    expect(refused.hasAttribute('disabled')).toBe(true);
    await empty.unmount();

    const view = await mount(surface({ destination: link('https://docs.example.test/one'), dependencies }));
    const menu = await openMenu(view.container);
    const external = labelled(menu, 'Open externally in a new tab');
    expect(external.getAttribute('href')).toBe('https://docs.example.test/one');
    expect(external.getAttribute('rel')).toBe('noreferrer');
    // The default action is the browser's own new tab; only the menu-closing
    // handler belongs to this surface, so the navigation is cancelled here.
    await interact(() => {
      external.addEventListener('click', event => event.preventDefault(), { once: true });
      external.click();
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    await view.unmount();
  });

  it('closes the surface from the menu, once', async () => {
    const { dependencies } = engines();
    const closes: number[] = [];
    const view = await mount(surface({ dependencies, onClose: () => closes.push(1) }));

    const menu = await openMenu(view.container);
    await click(labelled(menu, 'Done browsing'));

    expect(closes).toEqual([1]);
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    await view.unmount();
  });

  it('dismisses the controls menu on an outside pointer, and on Escape with focus returned', async () => {
    const { dependencies } = engines();
    const view = await mount(surface({ dependencies }));

    await openMenu(view.container);
    await interact(() => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();

    const menu = await openMenu(view.container);
    // A pointer inside the menu leaves it open.
    await interact(() => {
      menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(view.container.querySelector('[role="dialog"]')).not.toBeNull();

    await interact(async () => {
      pressKey(document, 'Escape');
      await new Promise(resolve => {
        requestAnimationFrame(() => resolve(undefined));
      });
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(labelled(view.container, 'Browser controls'));
    await view.unmount();
  });

  it('re-identifies itself when the surface is re-scoped to another daemon', async () => {
    rememberBrowserEngine(scopeA, 'remote');
    const { remote, dependencies } = engines();
    const view = await mount(surface({ dependencies }));
    await remote.publish(runningStatus({ url: 'https://daemon-a-page.test/' }));
    expect(addressField(view.container).value).toBe('daemon-a-page.test');

    await view.render(surface({ daemon: daemonB, scope: scopeB, dependencies }));

    // Daemon B has no remembered engine and no Chrome: nothing of A's survives.
    expect(remote.mounted()).toBe(false);
    expect(addressField(view.container).value).toBe('');
    expect(view.container.textContent).toContain('Where to?');

    const menu = await openMenu(view.container);
    await click(named(menu, 'Real'));
    expect(remote.props().daemon).toBe(daemonB);
    expect(remote.props().scope).toBe(scopeB);
    expect(remote.actions).toEqual([{ action: 'open' }, { action: 'open' }]);
    expect(browserEngineForSession(scopeB)).toBe('remote');
    expect(browserEngineForSession(scopeA)).toBe('remote');
    await view.unmount();
  });

  it('reports a browser-login window it could not open', async () => {
    const { dependencies } = engines();
    const unknown = await mount(
      surface({
        dependencies,
        onOpenLoginWindow: async () => ({ state: 'unknown', error: 'the daemon could not be reached' }),
      }),
    );
    await click(named(unknown.container, 'Open browser login window'));
    expect(alertText(unknown.container)).toContain('the daemon could not be reached');
    await unknown.unmount();

    const silent = await mount(
      surface({ dependencies, onOpenLoginWindow: async () => ({ state: 'error', profilePrimed: false }) }),
    );
    await click(named(silent.container, 'Open browser login window'));
    expect(alertText(silent.container)).toContain('Could not open the browser login window.');
    await silent.unmount();

    const refused = await mount(
      surface({ dependencies, onOpenLoginWindow: () => Promise.reject(new Error('login window is already open')) }),
    );
    await click(named(refused.container, 'Open browser login window'));
    expect(alertText(refused.container)).toContain('login window is already open');
    await refused.unmount();
  });

  it('says the login window is opening while the daemon is still answering', async () => {
    const { dependencies } = engines();
    let release: (() => void) | null = null;
    let asked = 0;
    const view = await mount(
      surface({
        dependencies,
        onOpenLoginWindow: () => {
          asked += 1;
          return new Promise(resolve => {
            release = () => resolve({ state: 'opening', profilePrimed: false });
          });
        },
      }),
    );

    await interact(() => {
      const first = named(view.container, 'Open browser login window');
      first.click();
      first.click();
    });
    expect(asked).toBe(1);
    expect(view.container.textContent).toContain('Opening login window…');
    // The button itself says it is working: a spinner in its icon slot, and it cannot be pressed again (B5-24).
    const working = named(view.container, 'Opening login window…');
    expect(working.getAttribute('aria-busy')).toBe('true');
    expect(working.getAttribute('aria-disabled')).toBe('true');
    expect(working.querySelector('.kt-btn__lead')).not.toBeNull();

    await interact(async () => {
      must(release, 'the pending login request')();
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain('Open browser login window');
    expect(alertText(view.container)).toBe('');
    await view.unmount();
  });

  it('never reports a login window into the daemon that did not ask for one', async () => {
    const { dependencies } = engines();
    let settleA: ((snapshot: BrowserLoginSnapshot) => void) | null = null;
    const view = await mount(
      surface({
        dependencies,
        onOpenLoginWindow: () =>
          new Promise<BrowserLoginSnapshot>(resolve => {
            settleA = resolve;
          }),
      }),
    );

    await click(named(view.container, 'Open browser login window'));
    expect(view.container.textContent).toContain('Opening login window…');

    await view.render(
      surface({
        daemon: daemonB,
        scope: scopeB,
        dependencies,
        onOpenLoginWindow: async () => ({ state: 'opening', profilePrimed: false }),
      }),
    );

    // Daemon B never asked for a login window, so it may not wear A's busy
    // treatment for the frame — or the minutes — before A answers.
    expect(view.container.textContent).toContain('Open browser login window');
    expect(view.container.textContent).not.toContain('Opening login window…');
    expect(alertText(view.container)).toBe('');

    await interact(async () => {
      must(settleA, 'the pending login request')({ state: 'unknown', error: 'daemon A could not be reached' });
      await Promise.resolve();
    });

    // A's failure is A's. It must not surface as B's, and it must not clear a
    // busy flag B never set.
    expect(alertText(view.container)).toBe('');
    expect(view.container.textContent).toContain('Open browser login window');
    expect(view.container.textContent).not.toContain('Opening login window…');
    await view.unmount();
  });

  it('fences a login request by the mount epoch, not merely by the scope it named', async () => {
    const { dependencies } = engines();
    let refuseA: ((reason: Error) => void) | null = null;
    const opener = () =>
      new Promise<BrowserLoginSnapshot>((_resolve, reject) => {
        refuseA = reject;
      });

    const view = await mount(surface({ dependencies, onOpenLoginWindow: opener }));
    await click(named(view.container, 'Open browser login window'));

    // Away to daemon B and back again. The surface is on scope A once more, but
    // this is a NEW episode: A was never asked a second time, so the first
    // request's failure is no longer anyone's to show. A fence that compared
    // scope keys rather than a monotonic epoch would let it through here.
    await view.render(surface({ daemon: daemonB, scope: scopeB, dependencies, onOpenLoginWindow: opener }));
    await view.render(surface({ dependencies, onOpenLoginWindow: opener }));

    await interact(async () => {
      must(refuseA, 'the pending login request')(new Error('login window is already open'));
      await Promise.resolve();
    });

    expect(alertText(view.container)).toBe('');
    expect(view.container.textContent).toContain('Open browser login window');
    expect(view.container.textContent).not.toContain('Opening login window…');
    await view.unmount();
  });

  it('settles a login request that outlives the surface without throwing', async () => {
    const { dependencies } = engines();
    let refuseA: ((reason: Error) => void) | null = null;
    const view = await mount(
      surface({
        dependencies,
        onOpenLoginWindow: () =>
          new Promise<BrowserLoginSnapshot>((_resolve, reject) => {
            refuseA = reject;
          }),
      }),
    );

    await click(named(view.container, 'Open browser login window'));
    await view.unmount();

    // HONEST SCOPE: React 18 ignores a write to an unmounted tree silently, so
    // there is no rendered outcome to assert here — the unmount half of the
    // fence is carried by `mountedRef` and by the epoch test above. What this
    // pins is that the late rejection is caught and settles quietly instead of
    // escaping as an unhandled rejection.
    await interact(async () => {
      must(refuseA, 'the pending login request')(new Error('login window is already open'));
      await Promise.resolve();
    });
    expect(view.container.textContent).toBe('');
  });

  it('fences a login request across a same-id re-pair, and keeps the reader’s place', async () => {
    rememberBrowserEngine(scopeA, 'remote');
    const { remote, dependencies } = engines();
    let settleA: ((snapshot: BrowserLoginSnapshot) => void) | null = null;
    const opener = () =>
      new Promise<BrowserLoginSnapshot>(resolve => {
        settleA = resolve;
      });

    const view = await mount(surface({ dependencies, onOpenLoginWindow: opener }));
    await remote.publish(runningStatus({ url: 'https://old-grant.test/' }));
    expect(addressField(view.container).value).toBe('old-grant.test');

    const menu = await openMenu(view.container);
    await click(named(menu, 'Preview'));
    await click(named(view.container, 'Open browser login window'));
    expect(view.container.textContent).toContain('Opening login window…');

    // THE RE-PAIR. Same daemon id, same session, rotated device token — so the
    // engine memory key is untouched and nothing about the reader's identity
    // changed. Only the grant did.
    await view.render(
      surface({ daemon: daemonARotatedToken, scope: scopeARotatedToken, dependencies, onOpenLoginWindow: opener }),
    );
    expect(view.container.textContent).not.toContain('Opening login window…');
    expect(alertText(view.container)).toBe('');

    // The request the OLD token started answers. It was authorised by a grant
    // this pairing never made, so it may not speak here.
    await interact(async () => {
      must(settleA, 'the pending login request')({ state: 'unknown', error: 'the old grant was revoked' });
      await Promise.resolve();
    });
    expect(alertText(view.container)).toBe('');
    expect(view.container.textContent).not.toContain('Opening login window…');

    // Durable memory is NOT liveness: the engine the reader chose for this
    // (daemonId, sessionId) survives the re-pair.
    expect(browserEngineForSession(scopeARotatedToken)).toBe('preview');
    rememberBrowserEngine(scopeARotatedToken, 'remote');
    expect(browserEngineForSession(scopeA)).toBe('remote');
    await view.unmount();
  });

  it('never hands a queued action across a re-pair, and still queues for the new grant', async () => {
    rememberBrowserEngine(scopeA, 'remote');
    const { preview } = engines();
    const delayed = delayedRemoteEngine();
    const view = await mount(surface({ dependencies: { PreviewFrame: preview.Frame, RemotePane: delayed.Pane } }));

    // The pane has published nothing yet, so the reader's tap is QUEUED. This is
    // the mount-time resume plus a reload the reader aimed at daemon A's Chrome.
    await click(labelled(view.container, 'Reload real browser'));
    expect(delayed.ran).toEqual([]);

    // The grant rotates while that action is still sitting in the queue.
    await view.render(
      surface({
        daemon: daemonARotatedToken,
        scope: scopeARotatedToken,
        dependencies: { PreviewFrame: preview.Frame, RemotePane: delayed.Pane },
      }),
    );

    // The new pane publishes. It must NOT inherit the reload — the reader aimed
    // that at a daemon this pairing has no relationship with, and a navigation
    // or reload delivered to the wrong Chrome is a real action, not a stale read.
    await delayed.publish();
    expect(delayed.ran).toEqual([]);

    // Clearing the queue is not the same as breaking it. A second rotation
    // re-opens the window, and an action aimed at THAT grant still arrives.
    await view.render(
      surface({
        daemon: daemonAMovedUrl,
        scope: scopeAMovedUrl,
        dependencies: { PreviewFrame: preview.Frame, RemotePane: delayed.Pane },
      }),
    );
    await click(labelled(view.container, 'Reload real browser'));
    expect(delayed.ran).toEqual([]);
    await delayed.publish();
    expect(delayed.ran).toEqual([{ action: { action: 'reload' }, grant: grantOf(daemonAMovedUrl) }]);
    await view.unmount();
  });

  it('drops the previous grant’s remote view when only the base URL moves', async () => {
    rememberBrowserEngine(scopeA, 'remote');
    const { remote, dependencies } = engines();
    const view = await mount(surface({ dependencies }));
    await remote.publish(runningStatus({ url: 'https://old-grant.test/', title: 'Old grant' }));
    expect(addressField(view.container).value).toBe('old-grant.test');

    // A re-paired base URL is the same liveness boundary as a rotated token:
    // the page behind the old origin is not this pairing's page.
    await view.render(surface({ daemon: daemonAMovedUrl, scope: scopeAMovedUrl, dependencies }));
    expect(addressField(view.container).value).toBe('');
    expect((await openMenu(view.container)).textContent).toContain('Shared Chrome · persistent session');
    await closeMenu(view.container);
    // The engine itself is durable and still selected, so the pane stays mounted
    // for the new grant rather than falling back to the preview reader.
    expect(remote.mounted()).toBe(true);
    expect(remote.props().daemon).toBe(daemonAMovedUrl);
    await view.unmount();
  });

  it('settles against a pane that republishes an equivalent view forever', async () => {
    clock = installManualClock();
    rememberBrowserEngine(scopeA, 'remote');
    const running = runningStatus();
    const churning = churningRemoteEngine(running);
    const { preview } = engines();
    const view = await mount(surface({ dependencies: { PreviewFrame: preview.Frame, RemotePane: churning.Pane } }));

    // Bounded, and bounded tightly. Publish 1 is a real view (there was none)
    // and renders the surface; publish 2 follows that render and is recognised
    // as the same view; the address bar catching up to Chrome's page renders
    // once more, and publish 3 is recognised too. Then it stops — an unguarded
    // surface never reaches this line at all.
    expect(churning.publishes()).toBe(3);
    expect(churning.renders()).toBe(3);
    expect(addressField(view.container).value).toBe('example.test');

    // The queued resume still ran, exactly once, through the pane's dispatcher.
    expect(churning.dispatched.map(entry => entry.action)).toEqual([{ action: 'open' }]);

    // A REAL view change is still a render: the guard suppresses equivalence,
    // not updates.
    await churning.setBusy(true);
    await settleUntil(() => progressText(view.container) === 'Working…', 'the working cue to settle in', inTime);
    // The busy publish, the render it earns, the equivalent publish after it — and one more for the render
    // that settles the working cue in, which is recognised as equivalent too.
    expect(churning.publishes()).toBe(6);

    await churning.setBusy(false);
    await settleUntil(() => progressText(view.container) === '', 'the working cue to settle out', inTime);
    const settled = churning.publishes();

    // And the toolbar drives the NEWEST dispatcher, not the one that happened to
    // be published on the last render the surface bothered to do.
    await click(labelled(view.container, 'Reload real browser'));
    expect(churning.dispatched.at(-1)).toEqual({ action: { action: 'reload' }, generation: churning.renders() });
    // Dispatching is not a view change, so it costs no further publishes.
    expect(churning.publishes()).toBe(settled);
    await view.unmount();
  });

  it('composes the real preview frame and the real remote pane by default', async () => {
    // Rendered through the shallow renderer: the real engines are wired, and the
    // default preview frame is the sandboxed iframe rather than a stand-in.
    const renderer = render(surface({ destination: link('https://docs.example.test/one') }));
    const frame = renderer.root.findByType('iframe');

    expect(frame.props.src).toBe('https://docs.example.test/one');
    expect(frame.props.sandbox).toContain('allow-scripts');
    expect(renderer.root.findAllByProps({ 'data-fake-remote-pane': 'live' })).toHaveLength(0);
    // Unmounted like every other tree here: a retained renderer would keep this
    // surface's document listeners alive for whatever suite runs next.
    run(() => renderer.unmount());
  });
});
