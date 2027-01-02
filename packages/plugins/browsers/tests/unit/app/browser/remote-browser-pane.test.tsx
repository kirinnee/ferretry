import { afterEach, describe, expect, it } from 'bun:test';
import type {
  BrowserAction,
  BrowserActionResult,
  BrowserInputEvent,
  BrowserStatus,
} from '../../../../contract/wire/browser.ts';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import {
  type RemoteBrowserDelay,
  RemoteBrowserPane,
  type RemoteBrowserPaneState,
  type RemoteBrowserSizeObserver,
  type RemoteContainerSize,
} from '../../../../app/features/browser/remote-browser-pane.tsx';
import type { RemoteBrowserSocket } from '../../../../app/features/browser/remote-browser-viewer.tsx';
import type { RemoteBrowserScheduler, RemoteBrowserTransport } from '../../../../app/hooks/use-remote-browser.ts';
import type { BrowserDaemon as DaemonConnection } from '../../../../app/lib/scope.ts';
import { daemonConnection, grantOf, recordingClient } from '../../../support/app/client.ts';
import type { BrowserSessionScope as DaemonSessionScope } from '../../../../app/lib/scope.ts';
import { daemonSessionScope } from '../../../support/app/scope.ts';
import { render, run, runAsync } from '@ferretry/app/testing';
import { installAppViewport, type AppViewportEnvironment } from '@ferretry/app/ui';
import { withDocument } from '../../../support/app/dom.ts';

await withDocument();

const daemonA = daemonConnection({ daemonId: 'daemon-a', grant: 'a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b', grant: 'b' });
const scopeA = daemonSessionScope(daemonA, 'same-session');
const scopeB = daemonSessionScope(daemonB, 'same-session');
/** Daemon A after a re-pair: durable id and session, a rotated device grant. */
const daemonARepaired = daemonConnection({ daemonId: 'daemon-a', grant: 'a2' });
const scopeARepaired = daemonSessionScope(daemonARepaired, 'same-session');

const runningStatus = (viewportWidth = 640) =>
  ({
    sessionId: 'same-session',
    state: 'running',
    pages: [
      { id: 'page-a', url: 'https://example.test/', title: 'Example' },
      { id: 'page-b', url: 'https://other.test/', title: 'Other' },
    ],
    activePageId: 'page-a',
    url: 'https://example.test/',
    title: 'Example',
    canGoBack: true,
    canGoForward: false,
    pageState: 'ready',
    viewport: { width: viewportWidth, height: 480 },
    viewers: 1,
    persistentProfile: true,
    idleTimeoutSeconds: 600,
    capacity: { running: 1, maximum: 3 },
  }) satisfies BrowserStatus;

const stoppedStatus = () =>
  ({
    sessionId: 'same-session',
    state: 'stopped',
    pages: [],
    viewport: { width: 640, height: 480 },
    viewers: 0,
    persistentProfile: true,
    idleTimeoutSeconds: 600,
    capacity: { running: 0, maximum: 3 },
  }) satisfies BrowserStatus;

const pageErrorStatus = () =>
  ({
    ...runningStatus(),
    pageState: 'error',
    pageError: 'The page could not be loaded.',
  }) satisfies BrowserStatus;

const loadingStatus = () =>
  ({
    ...runningStatus(),
    pageState: 'loading',
  }) satisfies BrowserStatus;

const unavailableStatus = () =>
  ({
    ...stoppedStatus(),
    state: 'error',
    error: 'Chromium is unavailable on this daemon.',
  }) satisfies BrowserStatus;

/** A daemon transport that records every request against its own scope. */
class FakeTransport implements RemoteBrowserTransport {
  readonly reads: DaemonSessionScope[] = [];
  readonly actions: { readonly scope: DaemonSessionScope; readonly action: BrowserAction }[] = [];
  failure: Error | null = null;

  constructor(public status: BrowserStatus) {}

  readStatus = async (_daemon: DaemonConnection, scope: DaemonSessionScope): Promise<BrowserStatus> => {
    this.reads.push(scope);
    if (this.failure !== null) throw this.failure;
    return this.status;
  };

  runAction = async (
    _daemon: DaemonConnection,
    scope: DaemonSessionScope,
    action: BrowserAction,
  ): Promise<BrowserActionResult> => {
    this.actions.push({ scope, action });
    if (this.failure !== null) throw this.failure;
    return { status: this.status };
  };

  /** The actions dispatched so far, in order. */
  dispatched(): BrowserAction[] {
    return this.actions.map(entry => entry.action);
  }
}

class FakeSocket implements RemoteBrowserSocket {
  readyState = 0;
  binaryType: BinaryType = 'blob';
  readonly listeners = new Map<string, ((event: Event) => void)[]>();
  readonly closes: { code?: number; reason?: string }[] = [];
  readonly sent: string[] = [];

  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  inputs(): BrowserInputEvent[] {
    // Each carries the page it is meant for (`pageId`); these tests are about what was typed, not where.
    return this.sent.map(entry => {
      const { pageId: _page, ...input } = JSON.parse(entry) as BrowserInputEvent & { pageId?: string };
      return input as BrowserInputEvent;
    });
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
    this.readyState = 3;
  }

  emit(type: 'open' | 'message' | 'close' | 'error', event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

/** A container observation seam that hands the callback back to the test. */
const sizeObserver = () => {
  const observed: ((size: RemoteContainerSize) => void)[] = [];
  let stopped = 0;
  const observeSize: RemoteBrowserSizeObserver = (_element, onResize) => {
    observed.push(onResize);
    return () => {
      stopped += 1;
    };
  };
  return {
    observeSize,
    attached: () => observed.length,
    stopped: () => stopped,
    resize: (size: RemoteContainerSize) => {
      const notify = observed.at(-1);
      if (notify === undefined) throw new Error('nothing is observing the container');
      notify(size);
    },
  };
};

/** A debounce seam, so the test decides when the delayed action actually runs. */
const delaySeam = () => {
  const pending: { callback: () => void; delayMs: number; cancelled: boolean; fired: boolean }[] = [];
  const delay: RemoteBrowserDelay = (callback, delayMs) => {
    const entry = { callback, delayMs, cancelled: false, fired: false };
    pending.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };
  const live = () => pending.filter(entry => !entry.cancelled && !entry.fired);
  return {
    delay,
    pending,
    live,
    fire: () => {
      const entry = live().at(-1);
      if (entry === undefined) throw new Error('no delayed work is pending');
      entry.fired = true;
      entry.callback();
    },
  };
};

/** A poll seam, so no test depends on a real 2.5s interval. */
const pollSeam = () => {
  const ticks: (() => void)[] = [];
  let cancelled = 0;
  const schedule: RemoteBrowserScheduler = callback => {
    ticks.push(callback);
    return () => {
      cancelled += 1;
    };
  };
  return { schedule, tick: () => ticks.at(-1)?.(), armed: () => ticks.length, cancelled: () => cancelled };
};

const sockets = () => {
  const opened: FakeSocket[] = [];
  return {
    opened,
    factory: () => {
      const socket = new FakeSocket();
      opened.push(socket);
      return socket;
    },
  };
};

/** A live remote screen box, so the pane's ref is a real element to observe. */
const screenNode = { nodeName: 'DIV' };
const textFocusRequests: (FocusOptions | undefined)[] = [];
const inputSurfaceNode = {
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }),
};
const nodeMock = {
  createNodeMock: (element: { type: unknown }) =>
    element.type === 'div'
      ? screenNode
      : element.type === 'textarea'
        ? { focus: (options?: FocusOptions) => textFocusRequests.push(options) }
        : element.type === 'canvas'
          ? inputSurfaceNode
          : null,
};

const text = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : text(child))).join('');

const control = (renderer: ReactTestRenderer, label: string): ReactTestInstance => {
  const found = renderer.root
    .findAll(node => node.type === 'button')
    .find(node => node.props['aria-label'] === label || text(node).includes(label));
  if (found === undefined) throw new Error(`no control labelled “${label}” is rendered`);
  return found;
};

const json = (renderer: ReactTestRenderer): string => JSON.stringify(renderer.toJSON());

const frame = (pageId: string): ArrayBuffer => {
  const id = new TextEncoder().encode(pageId);
  const bytes = new Uint8Array(7 + id.length + 2);
  bytes.set([0x46, 0x59, 0x42, 0x46, 1, 0, id.length]);
  bytes.set(id, 7);
  bytes.set([1, 2], 7 + id.length);
  return bytes.buffer;
};

/** Mounts the pane and lets the first status read settle. */
const mountPane = async (
  element: Parameters<typeof render>[0],
  options?: Parameters<typeof render>[1],
): Promise<ReactTestRenderer> => {
  const renderer = render(element, options);
  await runAsync(async () => undefined);
  return renderer;
};

/** The browser finishing loading the frame it was given: only then is that frame on screen, and input is allowed over it. */
const painted = (renderer: ReactTestRenderer, url = 'blob:frame'): void =>
  run(() => renderer.root.findByType('img').props.onLoad({ currentTarget: { getAttribute: () => url } }));

describe('RemoteBrowserPane composition', () => {
  it('renders the daemon chrome, the display and the governor in source order', async () => {
    const transport = new FakeTransport(runningStatus());
    const poll = pollSeam();
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={poll.schedule} />,
    );
    const markup = json(renderer);
    const order = [
      'No input yet', // status bar
      'Chrome pages', // real page tabs
      'Navigate remote browser', // navigation
      'Responsive', // lifecycle/fit/viewport/paste controls
      'Type into remote browser', // mobile text entry
      'Remote browser display', // viewer
      '10m idle stop', // governor
    ].map(marker => markup.indexOf(marker));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    // The pane holds no transport of its own: everything it knows arrived
    // through the hook, for exactly this daemon and session.
    expect(transport.reads).toEqual([scopeA]);
  });

  it('hosted by a workspace tab, drops the standalone chrome and keeps the text field, unseen, out of the bar', async () => {
    const transport = new FakeTransport(runningStatus());
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={pollSeam().schedule} hosted />,
    );
    const markup = json(renderer);

    expect(markup).toContain('data-browser-type-row');
    expect(markup).toContain('Type into remote browser');
    // One bar holds everything: the field takes no row of its own (one pixel, unseen, still focusable).
    expect(renderer.root.findByProps({ 'aria-label': 'Type into remote browser' }).props.className).toContain(
      'opacity-0',
    );
    expect(markup).not.toContain('Chrome pages');
    expect(markup).not.toContain('10m idle stop');
  });

  it('dispatches every chrome action through the scoped hook', async () => {
    const transport = new FakeTransport(runningStatus());
    const poll = pollSeam();
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={poll.schedule} />,
    );
    const tabs = renderer.root.findAll(node => node.props.role === 'tab');
    await runAsync(async () => tabs[1]?.props.onClick());
    await runAsync(async () => control(renderer, 'Close Other').props.onClick());
    await runAsync(async () => control(renderer, 'New Chrome tab').props.onClick());
    await runAsync(async () => control(renderer, 'Back').props.onClick());
    await runAsync(async () => control(renderer, 'Reload').props.onClick());
    await runAsync(async () => control(renderer, 'Stop').props.onClick());
    await runAsync(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }));
    expect(transport.dispatched()).toEqual([
      { action: 'activate-page', pageId: 'page-b' },
      { action: 'close-page', pageId: 'page-b' },
      { action: 'new-page' },
      { action: 'back' },
      { action: 'reload' },
      { action: 'stop' },
      { action: 'navigate', url: 'https://example.test/' },
    ]);
    expect(transport.actions.every(entry => entry.scope === scopeA)).toBe(true);
  });

  it('starts a stopped browser and offers no live-only affordance', async () => {
    const transport = new FakeTransport(stoppedStatus());
    const poll = pollSeam();
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={poll.schedule} />,
    );
    // A stopped daemon reports no pages, so there is no invented client tab.
    expect(renderer.root.findAll(node => node.props.role === 'tab')).toHaveLength(0);
    expect(json(renderer)).toContain('Browser is stopped');
    // The hint names a command the shipped CLI has, for this session: the old tool's name was here.
    const hint = renderer.root.findByType('code').children.join('');
    expect(hint).toBe('fy browser start --session same-session');
    expect(json(renderer)).not.toContain('kteam');
    // The pane already owns the source status chrome; the viewer must not add a
    // second generic header inside the display.
    expect(renderer.root.findAllByType('header')).toHaveLength(0);
    await runAsync(async () => control(renderer, 'Start browser').props.onClick());
    expect(transport.dispatched()).toEqual([{ action: 'start' }]);
  });

  it('a page of a worker computer that has closed is no stopped browser of this one', async () => {
    const there = runningStatus();
    const [first] = there.pages;
    const id = 'on-office-box-ab12cd34-pg-1';
    const transport = new FakeTransport({
      ...there,
      activePageId: id,
      pages: [{ ...first, id, name: 'wiki', identity: 'on-office-box' }],
    } as BrowserStatus);
    const poll = pollSeam();
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={poll.schedule} />,
    );
    transport.status = stoppedStatus();
    await runAsync(async () => poll.tick());
    expect(json(renderer)).toContain('office-box');
    expect(json(renderer)).toContain('and has closed there.');
    expect(json(renderer)).not.toContain('Browser is stopped');
    expect(json(renderer)).not.toContain('the persistent profile');
  });

  it('preserves the source loading and unavailable display treatments', async () => {
    const loading = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={new FakeTransport(loadingStatus())}
        schedule={pollSeam().schedule}
        socketFactory={sockets().factory}
      />,
    );
    const progress = loading.root.find(node => node.props.role === 'status');
    expect(text(progress)).toContain('Loading page…');

    const unavailable = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={new FakeTransport(unavailableStatus())}
        schedule={pollSeam().schedule}
      />,
    );
    expect(json(unavailable)).toContain('Browser unavailable');
    expect(json(unavailable)).toContain('Chromium is unavailable on this daemon.');
  });

  it('refuses a scope that belongs to another daemon', () => {
    const transport = new FakeTransport(runningStatus());
    expect(() => render(<RemoteBrowserPane daemon={daemonA} scope={scopeB} transport={transport} />)).toThrow(
      'remote browser scope must belong to the paired daemon',
    );
  });
});

describe('RemoteBrowserPane scoping', () => {
  it('clears the previous daemon and rejects its late work when the session is re-scoped', async () => {
    const first = runningStatus(640);
    const second = runningStatus(800);
    const late = runningStatus(1024);
    const stream = sockets();
    const poll = pollSeam();
    let releaseLate: ((status: BrowserStatus) => void) | undefined;
    let reads = 0;
    const transport: RemoteBrowserTransport = {
      readStatus: async (daemon: DaemonConnection) => {
        if (daemon.daemonId !== daemonA.daemonId) return second;
        reads += 1;
        if (reads === 1) return first;
        // Daemon A's second poll never answers before the switch.
        return await new Promise<BrowserStatus>(resolve => {
          releaseLate = resolve;
        });
      },
      runAction: async () => ({ status: first }),
    };
    const paneFor = (daemon: DaemonConnection, scope: DaemonSessionScope) => (
      <RemoteBrowserPane
        daemon={daemon}
        scope={scope}
        transport={transport}
        schedule={poll.schedule}
        socketFactory={stream.factory}
        createObjectUrl={() => `blob:${daemon.daemonId}`}
        revokeObjectUrl={() => undefined}
      />
    );
    const renderer = await mountPane(paneFor(daemonA, scopeA));
    run(() => stream.opened[0]?.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(json(renderer)).toContain('blob:daemon-a');
    expect(json(renderer)).toContain('640×480');

    // Daemon A's in-flight poll is still outstanding at the moment of the switch.
    poll.tick();
    await runAsync(async () => renderer.update(paneFor(daemonB, scopeB)));

    expect(stream.opened[0]?.closes).toEqual([{ code: 1000, reason: 'viewer detached' }]);
    expect(json(renderer)).not.toContain('blob:daemon-a');
    expect(json(renderer)).toContain('800×480');

    await runAsync(async () => {
      releaseLate?.(late);
    });
    // The late daemon-A snapshot is dropped rather than painted over daemon B.
    expect(json(renderer)).not.toContain('1024×480');
    expect(json(renderer)).toContain('800×480');
  });

  it('clears the previous grant and rejects its late work when the same id is re-paired', async () => {
    const first = runningStatus(640);
    const second = runningStatus(800);
    const late = runningStatus(1024);
    const stream = sockets();
    const poll = pollSeam();
    let releaseLate: ((status: BrowserStatus) => void) | undefined;
    let reads = 0;
    const transport: RemoteBrowserTransport = {
      // Keyed by the GRANT, not the id: both pairings answer to `daemon-a`, so
      // an id-only test would not be able to tell them apart either.
      readStatus: async (daemon: DaemonConnection) => {
        if (grantOf(daemon) !== grantOf(daemonA)) return second;
        reads += 1;
        if (reads === 1) return first;
        return await new Promise<BrowserStatus>(resolve => {
          releaseLate = resolve;
        });
      },
      runAction: async () => ({ status: first }),
    };
    const paneFor = (daemon: DaemonConnection, scope: DaemonSessionScope) => (
      <RemoteBrowserPane
        daemon={daemon}
        scope={scope}
        transport={transport}
        schedule={poll.schedule}
        socketFactory={stream.factory}
        createObjectUrl={() => `blob:${grantOf(daemon)}`}
        revokeObjectUrl={() => undefined}
      />
    );
    const renderer = await mountPane(paneFor(daemonA, scopeA));
    run(() => stream.opened[0]?.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(json(renderer)).toContain('blob:a');
    expect(json(renderer)).toContain('640×480');

    poll.tick();
    await runAsync(async () => renderer.update(paneFor(daemonARepaired, scopeARepaired)));

    // The old grant's socket is detached and its last frame is gone, even though
    // `(daemonId, sessionId)` never changed.
    expect(stream.opened[0]?.closes).toEqual([{ code: 1000, reason: 'viewer detached' }]);
    expect(json(renderer)).not.toContain('blob:a"');
    expect(json(renderer)).toContain('800×480');

    await runAsync(async () => {
      releaseLate?.(late);
    });
    expect(json(renderer)).not.toContain('1024×480');
    expect(json(renderer)).toContain('800×480');
  });

  it('detaches polling, the stream and the observer while retained but inactive', async () => {
    const transport = new FakeTransport(runningStatus());
    const stream = sockets();
    const poll = pollSeam();
    const observer = sizeObserver();
    const props = {
      daemon: daemonA,
      scope: scopeA,
      transport,
      schedule: poll.schedule,
      observeSize: observer.observeSize,
      socketFactory: stream.factory,
    };
    const renderer = await mountPane(<RemoteBrowserPane {...props} isActive={false} />, nodeMock);
    expect(transport.reads).toEqual([]);
    expect(poll.armed()).toBe(0);
    expect(stream.opened).toHaveLength(0);
    expect(observer.attached()).toBe(0);

    await runAsync(async () => renderer.update(<RemoteBrowserPane {...props} isActive />));
    expect(transport.reads).toHaveLength(1);
    expect(poll.armed()).toBe(1);
    expect(stream.opened).toHaveLength(1);
    expect(observer.attached()).toBe(1);

    await runAsync(async () => renderer.update(<RemoteBrowserPane {...props} isActive={false} />));
    expect(poll.cancelled()).toBe(1);
    expect(observer.stopped()).toBe(1);
    expect(stream.opened[0]?.closes).toHaveLength(1);
  });
});

describe('RemoteBrowserPane stream refusal', () => {
  it('D-87 answers a display refused for want of the passkey with the one press that asks for it, then opens the display again', async () => {
    const transport = new FakeTransport(runningStatus());
    const stream = sockets();
    const poll = pollSeam();
    const renderer = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={transport}
        schedule={poll.schedule}
        observeSize={sizeObserver().observeSize}
        socketFactory={stream.factory}
      />,
      nodeMock,
    );
    expect(stream.opened).toHaveLength(1);

    await runAsync(async () =>
      stream.opened[0]?.emit('close', new CloseEvent('close', { code: 1008, reason: 'grant_step_up_required' })),
    );
    expect(json(renderer)).toContain('Confirm with passkey');
    expect(transport.dispatched()).toEqual([]);

    await runAsync(async () => control(renderer, 'Confirm with passkey').props.onClick());
    // The stream itself asks for the proof: a preceding start must not spend a single-use confirmation.
    expect(transport.dispatched()).toEqual([]);
    expect(stream.opened).toHaveLength(2);
  });
});

describe('RemoteBrowserPane viewport', () => {
  const mountResizable = async (extra: Record<string, unknown> = {}) => {
    const transport = new FakeTransport(runningStatus());
    const poll = pollSeam();
    const observer = sizeObserver();
    const debounce = delaySeam();
    const renderer = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={transport}
        schedule={poll.schedule}
        observeSize={observer.observeSize}
        delay={debounce.delay}
        {...extra}
      />,
      nodeMock,
    );
    return { renderer, transport, observer, debounce };
  };

  it('asks for a stopped picture with the size the page already has, and says so when the ask did not get there', async () => {
    const transport = new FakeTransport(runningStatus());
    const streams = sockets();
    let published: RemoteBrowserPaneState | undefined;
    const renderer = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={transport}
        schedule={pollSeam().schedule}
        socketFactory={streams.factory}
        createObjectUrl={() => 'blob:frame'}
        revokeObjectUrl={() => undefined}
        onStateChange={state => {
          published = state;
        }}
      />,
      nodeMock,
    );
    const socket = streams.opened[0] as FakeSocket;
    run(() => {
      socket.readyState = 1;
      socket.emit('open', new Event('open'));
      socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
    });
    expect(published?.connection).toBe('connected');
    const stops = () =>
      run(() => socket.emit('message', new MessageEvent('message', { data: '{"pictureStopped":"page-a"}' })));

    // Act
    stops();
    expect(published?.connection).toBe('stopped');
    expect(renderer.root.findByProps({ 'aria-label': 'Type into remote browser' }).props.disabled).toBe(true);
    await runAsync(async () => control(renderer, 'Reload it').props.onClick());

    // Assert: the page keeps its size, so asking for it again changes nothing but its picture
    expect(transport.dispatched()).toEqual([{ action: 'resize', width: 640, height: 480 }]);
    expect(control(renderer, 'Reload it').props.disabled).toBe(true);

    // The browser refused at the first try: it goes on asking, so nothing is said until it gives up
    stops();
    // (what the daemon really answers then: tests/unit/pages/worker-failure-routes.test.ts)
    transport.failure = Object.assign(new Error('The browser could not do that.'), {
      status: 502,
      code: 'upstream_failed',
    });
    await runAsync(async () => control(renderer, 'Reload it').props.onClick());
    expect(control(renderer, 'Reload it').props.disabled).toBe(true);
    expect(json(renderer)).not.toContain('The browser could not do that.');

    // The ask never got there: the reason is said, and the button is back
    stops();
    transport.failure = new Error('daemon unreachable');
    await runAsync(async () => control(renderer, 'Reload it').props.onClick());
    expect(control(renderer, 'Reload it').props.disabled).toBe(false);
    expect(json(renderer)).toContain('daemon unreachable');
  });

  it('debounces a stream of container boxes into one validated resize action', async () => {
    const { transport, observer, debounce } = await mountResizable();
    run(() => observer.resize({ width: 400.4, height: 300.6 }));
    run(() => observer.resize({ width: 900, height: 700 }));
    // Only the newest box survives the debounce; the first was cancelled.
    expect(debounce.pending).toHaveLength(2);
    expect(debounce.live()).toHaveLength(1);
    expect(debounce.pending[0]?.delayMs).toBe(250);
    await runAsync(async () => debounce.fire());
    expect(transport.dispatched()).toEqual([{ action: 'resize', width: 900, height: 700 }]);

    // The daemon already holds that viewport, so an identical box is not work.
    run(() => observer.resize({ width: 900, height: 700 }));
    expect(debounce.live()).toHaveLength(0);
    expect(transport.dispatched()).toHaveLength(1);
  });

  describe('how sharp the page is drawn', () => {
    it('sends this screen\u2019s device pixel ratio with its size, in quarters and never above 2', async () => {
      const { transport, observer, debounce } = await mountResizable({ devicePixelRatio: () => 1.6 });
      run(() => observer.resize({ width: 390, height: 700 }));
      await runAsync(async () => debounce.fire());
      expect(transport.dispatched()).toEqual([{ action: 'resize', width: 390, height: 700, scale: 1.5 }]);

      const tall = await mountResizable({ devicePixelRatio: () => 7 });
      run(() => tall.observer.resize({ width: 390, height: 700 }));
      await runAsync(async () => tall.debounce.fire());
      expect(tall.transport.dispatched()).toEqual([{ action: 'resize', width: 390, height: 700, scale: 2 }]);
    });

    it('asks for nothing extra at a ratio of 1, and for nothing it cannot read', async () => {
      for (const ratio of [1, 0.5, Number.NaN]) {
        const { transport, observer, debounce } = await mountResizable({ devicePixelRatio: () => ratio });
        run(() => observer.resize({ width: 390, height: 700 }));
        await runAsync(async () => debounce.fire());
        expect(transport.dispatched()).toEqual([{ action: 'resize', width: 390, height: 700 }]);
      }
    });

    it('sends again only when the size or the ratio changes, never for the same pair twice', async () => {
      let ratio = 1.5;
      const { transport, observer, debounce } = await mountResizable({ devicePixelRatio: () => ratio });
      run(() => observer.resize({ width: 390, height: 700 }));
      await runAsync(async () => debounce.fire());
      run(() => observer.resize({ width: 390, height: 700 }));
      expect(debounce.live()).toHaveLength(0);

      ratio = 3;
      run(() => observer.resize({ width: 390, height: 700 }));
      await runAsync(async () => debounce.fire());
      expect(transport.dispatched()).toEqual([
        { action: 'resize', width: 390, height: 700, scale: 1.5 },
        { action: 'resize', width: 390, height: 700, scale: 2 },
      ]);
    });
  });

  /** The app's one keyboard signal, written the way `useAppViewport` writes it; the hook observes the attribute. */
  const setKeyboard = async (open: boolean): Promise<void> => {
    const root = document.documentElement;
    if (open) root.setAttribute('data-keyboard', 'open');
    else root.removeAttribute('data-keyboard');
    await runAsync(async () => new Promise<void>(resolve => setTimeout(resolve, 0)));
  };
  const sendBox = async (
    { observer, debounce }: Awaited<ReturnType<typeof mountResizable>>,
    size: RemoteContainerSize,
  ): Promise<void> => {
    run(() => observer.resize(size));
    if (debounce.live().length > 0) await runAsync(async () => debounce.fire());
  };

  describe('with the phone keyboard', () => {
    afterEach(async () => {
      await setKeyboard(false);
    });

    it('keeps the page at its size while the keyboard is up, and does not re-lay it out when it goes down', async () => {
      const pane = await mountResizable();
      await sendBox(pane, { width: 390, height: 700 });
      expect(pane.transport.dispatched()).toEqual([{ action: 'resize', width: 390, height: 700 }]);

      await setKeyboard(true);
      await sendBox(pane, { width: 390, height: 300 });
      expect(pane.transport.dispatched()).toHaveLength(1);

      // It goes down: the box is the size the page already has, so nothing is asked of the daemon.
      await setKeyboard(false);
      run(() => pane.observer.resize({ width: 390, height: 700 }));
      expect(pane.debounce.live()).toHaveLength(0);
      expect(pane.transport.dispatched()).toHaveLength(1);
    });

    it('sends the LATEST box when the hold ends, not the one it dropped', async () => {
      const pane = await mountResizable();
      await sendBox(pane, { width: 390, height: 700 });
      await setKeyboard(true);
      await sendBox(pane, { width: 390, height: 300 });
      await sendBox(pane, { width: 390, height: 320 });
      // The box the person is left with is a different one from the page's, and no further box arrives.
      await setKeyboard(false);
      expect(pane.debounce.live()).toHaveLength(1);
      await runAsync(async () => pane.debounce.fire());
      expect(pane.transport.dispatched().at(-1)).toEqual({ action: 'resize', width: 390, height: 320 });
    });

    it('does not send the shrunken box of a pane mounted with the keyboard already open', async () => {
      await setKeyboard(true);
      const pane = await mountResizable();
      await sendBox(pane, { width: 390, height: 300 });
      expect(pane.transport.dispatched()).toEqual([]);
      await setKeyboard(false);
      expect(pane.debounce.live()).toHaveLength(1);
      await runAsync(async () => pane.debounce.fire());
      expect(pane.transport.dispatched()).toEqual([{ action: 'resize', width: 390, height: 300 }]);
    });

    it('holds a rotation that happens while the keyboard stays open', async () => {
      const pane = await mountResizable();
      await sendBox(pane, { width: 390, height: 700 });
      await setKeyboard(true);
      await sendBox(pane, { width: 844, height: 160 });
      expect(pane.transport.dispatched()).toHaveLength(1);
      await setKeyboard(false);
      run(() => pane.observer.resize({ width: 844, height: 360 }));
      await runAsync(async () => pane.debounce.fire());
      expect(pane.transport.dispatched().at(-1)).toEqual({ action: 'resize', width: 844, height: 360 });
    });

    it('holds across a tab switch, and sends the latest box once the hold ended while the pane was away', async () => {
      const transport = new FakeTransport(runningStatus());
      const poll = pollSeam();
      const observer = sizeObserver();
      const debounce = delaySeam();
      const props = {
        daemon: daemonA,
        scope: scopeA,
        transport,
        schedule: poll.schedule,
        observeSize: observer.observeSize,
        delay: debounce.delay,
      };
      const renderer = await mountPane(<RemoteBrowserPane {...props} />, nodeMock);
      await setKeyboard(true);
      run(() => observer.resize({ width: 390, height: 300 }));
      await runAsync(async () => debounce.fire());
      expect(transport.dispatched()).toEqual([]);

      await runAsync(async () => renderer.update(<RemoteBrowserPane {...props} isActive={false} />));
      await runAsync(async () => renderer.update(<RemoteBrowserPane {...props} />));
      // Back on the tab, the keyboard still up: the same box is still held.
      expect(debounce.live().length).toBeGreaterThan(0);
      await runAsync(async () => debounce.fire());
      expect(transport.dispatched()).toEqual([]);

      await runAsync(async () => renderer.update(<RemoteBrowserPane {...props} isActive={false} />));
      await setKeyboard(false);
      await runAsync(async () => renderer.update(<RemoteBrowserPane {...props} />));
      await runAsync(async () => debounce.fire());
      expect(transport.dispatched()).toEqual([{ action: 'resize', width: 390, height: 300 }]);
    });

    /**
     * The app's REAL keyboard producer, fed window metrics through its own port, writes the signal the pane reads:
     * what the pane holds on is what a real window or phone would make it hold on.
     */
    const realProducer = () => {
      let metrics = { width: 390, height: 844, coarse: true };
      let frame: (() => void) | null = null;
      const listeners = new Set<() => void>();
      const env: AppViewportEnvironment = {
        root: document.documentElement,
        document,
        innerWidth: () => metrics.width,
        innerHeight: () => metrics.height,
        scroll: () => ({ x: 0, y: 0 }),
        scrollTo: () => undefined,
        visualViewport: null,
        coarsePointer: () => metrics.coarse,
        requestFrame: callback => {
          frame = callback;
          return 1;
        },
        cancelFrame: () => {
          frame = null;
        },
        addWindowListener: (_type, listener) => void listeners.add(listener),
        removeWindowListener: (_type, listener) => void listeners.delete(listener),
        reveal: () => undefined,
      };
      const stop = installAppViewport(env);
      const input = document.createElement('textarea');
      document.body.appendChild(input);
      return {
        focus: () => input.focus(),
        blur: () => input.blur(),
        /** The window (or the page a resizes-content browser resized) is now this big. */
        resize: async (next: Partial<typeof metrics>): Promise<void> => {
          metrics = { ...metrics, ...next };
          for (const listener of listeners) listener();
          frame?.();
          await runAsync(async () => new Promise<void>(resolve => setTimeout(resolve, 0)));
        },
        close: () => {
          stop();
          input.remove();
          const root = document.documentElement;
          root.removeAttribute('data-keyboard');
          for (const name of ['--app-h', '--app-top', '--kb-h']) root.style.removeProperty(name);
        },
      };
    };

    it('sends the resize of a 720 px desktop window made shorter while a field is focused', async () => {
      const producer = realProducer();
      try {
        await producer.resize({ width: 720, height: 900, coarse: false });
        const pane = await mountResizable();
        await sendBox(pane, { width: 720, height: 700 });
        producer.focus();
        // 150 px shorter, a fine pointer, nothing covered: a resize, not a keyboard.
        await producer.resize({ height: 750 });
        await sendBox(pane, { width: 720, height: 550 });
        expect(pane.transport.dispatched()).toEqual([
          { action: 'resize', width: 720, height: 700 },
          { action: 'resize', width: 720, height: 550 },
        ]);
      } finally {
        producer.close();
      }
    });

    it('ends a rotation made while typing on the full box, whatever the keyboard was read as meanwhile', async () => {
      const producer = realProducer();
      try {
        await producer.resize({ width: 390, height: 844 });
        const pane = await mountResizable();
        await sendBox(pane, { width: 390, height: 700 });
        producer.focus();
        // The keyboard resizes the page itself (resizes-content): the page is shorter, nothing is covered.
        await producer.resize({ height: 500 });
        await sendBox(pane, { width: 390, height: 360 });
        expect(pane.transport.dispatched()).toEqual([{ action: 'resize', width: 390, height: 700 }]);
        // Rotated with the keyboard still up. A new width is a new page layout anyway, and at a width never seen without a
        // keyboard nothing can tell the two apart: the page may be laid out once for the short box. It must not STAY there.
        await producer.resize({ width: 844, height: 200 });
        await sendBox(pane, { width: 844, height: 260 });
        await producer.resize({ height: 390 });
        run(() => pane.observer.resize({ width: 844, height: 360 }));
        await runAsync(async () => pane.debounce.fire());
        expect(pane.transport.dispatched().at(-1)).toEqual({ action: 'resize', width: 844, height: 360 });
        expect(pane.transport.dispatched().length).toBeLessThanOrEqual(3);
      } finally {
        producer.close();
      }
    });

    it('resizes the page for a shorter desktop window, with or without a visual viewport', async () => {
      const host = window as unknown as { visualViewport: unknown };
      const original = host.visualViewport;
      try {
        for (const visual of [undefined, Object.assign(new EventTarget(), { width: 1280, height: 900 })]) {
          host.visualViewport = visual;
          const pane = await mountResizable();
          await sendBox(pane, { width: 1280, height: 700 });
          // The window is 150 px shorter at the same width: no keyboard signal, so it is a resize.
          await sendBox(pane, { width: 1280, height: 550 });
          expect(pane.transport.dispatched()).toEqual([
            { action: 'resize', width: 1280, height: 700 },
            { action: 'resize', width: 1280, height: 550 },
          ]);
        }
      } finally {
        host.visualViewport = original;
      }
    });
  });

  it('never asks the daemon for a viewport it would reject', async () => {
    const { transport, observer, debounce } = await mountResizable();
    run(() => observer.resize({ width: 0, height: 0 }));
    expect(debounce.pending).toHaveLength(0);
    expect(transport.dispatched()).toEqual([]);
  });

  it('cancels a pending resize when the pane is torn down mid-debounce', async () => {
    const { renderer, transport, observer, debounce } = await mountResizable();
    run(() => observer.resize({ width: 900, height: 700 }));
    expect(debounce.live()).toHaveLength(1);
    await runAsync(async () => renderer.unmount());
    expect(debounce.live()).toHaveLength(0);
    expect(observer.stopped()).toBe(1);
    expect(transport.dispatched()).toEqual([]);
  });

  it('switches the frame between fit and true pixels', async () => {
    const stream = sockets();
    const { renderer } = await mountResizable({
      socketFactory: stream.factory,
      createObjectUrl: () => 'blob:frame',
      revokeObjectUrl: () => undefined,
    });
    run(() => stream.opened[0]?.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    const box = () => renderer.root.findByProps({ className: 'fy-remote-browser-canvas' });
    const image = () => renderer.root.findByType('img');
    const hitbox = () => renderer.root.findByProps({ className: 'fy-remote-browser-input' });
    expect(box().props['data-fit']).toBe(true);
    expect(box().props.style).toMatchObject({
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
    });
    // The viewer waits for the image's measured letterbox before exposing a
    // pointer surface; until then, an invisible zero-sized canvas cannot send
    // a click against the surrounding container. Its DOM-level viewer test
    // asserts the measured overlay after image load.
    expect(image().props.style).toMatchObject({ flex: '0 1 auto', minHeight: 0, minWidth: 0 });
    expect(hitbox().props.style).toMatchObject({ height: 0, visibility: 'hidden', width: 0 });

    await runAsync(async () => control(renderer, 'Fit').props.onClick());
    expect(box().props['data-fit']).toBeUndefined();
    expect(box().props.style).toMatchObject({
      alignItems: 'flex-start',
      justifyContent: 'flex-start',
      overflow: 'auto',
    });
    // 1:1 must LIFT that cap, or the toggle would rename itself and change
    // nothing on screen, and the hitbox follows the frame's true pixels so a
    // click past the first screenful is still mapped from the right rectangle.
    expect(image().props.style).toMatchObject({ flex: '0 0 auto', maxWidth: 'none', maxHeight: 'none' });
    expect(hitbox().props.style).toMatchObject({ width: 640, height: 480, maxWidth: 'none', maxHeight: 'none' });
    expect(text(control(renderer, '1:1'))).toContain('1:1');
  });

  it('re-negotiates the viewport when the desktop mode is chosen', async () => {
    const { renderer, transport, observer, debounce } = await mountResizable();
    run(() => observer.resize({ width: 900, height: 700 }));
    await runAsync(async () => debounce.fire());
    await runAsync(async () => control(renderer, 'Responsive').props.onClick());
    expect(text(control(renderer, 'Desktop fit'))).toContain('Desktop fit');
    // The same container box now means a different negotiated viewport, so the
    // suppression key must not swallow it.
    run(() => observer.resize({ width: 900, height: 700 }));
    await runAsync(async () => debounce.fire());
    expect(transport.dispatched()).toEqual([
      { action: 'resize', width: 900, height: 700 },
      { action: 'resize', width: 1280, height: 800 },
    ]);
  });

  /**
   * A daemon that keeps a size PER PAGE, as the real one does, and that anyone can set: this screen, another screen, the ferret.
   * Every read is a fresh object, as a real poll is.
   */
  class SizedDaemon implements RemoteBrowserTransport {
    readonly sizes = new Map<string, { width: number; height: number; scale?: number }>([
      ['page-a', { width: 1280, height: 800 }],
      ['page-b', { width: 1280, height: 800 }],
    ]);
    active = 'page-a';
    startedAt = '2026-12-22T10:00:00.000Z';
    /** Refuse the next resize, as a browser that was busy would. */
    refuseResizes = 0;
    readonly resizes: { page: string; width: number; height: number }[] = [];

    private status(): BrowserStatus {
      return {
        ...runningStatus(),
        activePageId: this.active,
        startedAt: this.startedAt,
        viewport: { ...(this.sizes.get(this.active) as { width: number; height: number }) },
      } as unknown as BrowserStatus; // `startedAt` is a branded instant on the wire
    }
    readStatus = async (): Promise<BrowserStatus> => this.status();
    runAction = async (_daemon: DaemonConnection, _scope: DaemonSessionScope, action: BrowserAction) => {
      if (action.action === 'resize') {
        if (this.refuseResizes > 0) {
          this.refuseResizes -= 1;
          throw new Error('the browser could not do that');
        }
        const { width, height, scale } = action;
        this.sizes.set(this.active, { width, height, ...(scale === undefined ? {} : { scale }) });
        this.resizes.push({ page: this.active, width, height });
      }
      return { status: this.status() };
    };
    /** The browser is stopped and started again: new pages, and the same ids come round again at the default size. */
    restart(): void {
      this.startedAt = '2026-12-22T11:00:00.000Z';
      for (const page of this.sizes.keys()) this.sizes.set(page, { width: 1280, height: 800 });
    }
    /** Someone else (another screen, the ferret) lays the page on screen out at this size. */
    elsewhere(width: number, height: number): void {
      this.sizes.set(this.active, { width, height });
    }
  }

  const mountSized = async (extra: Record<string, unknown> = {}, nodes: typeof nodeMock = nodeMock) => {
    const daemon = new SizedDaemon();
    const poll = pollSeam();
    const observer = sizeObserver();
    const debounce = delaySeam();
    let clock = 1_000;
    const props = {
      daemon: daemonA,
      scope: scopeA,
      transport: daemon,
      schedule: poll.schedule,
      observeSize: observer.observeSize,
      delay: debounce.delay,
      now: () => clock,
      ...extra,
    };
    const renderer = await mountPane(<RemoteBrowserPane {...props} />, nodes);
    /** The box is judged; its ask, if any, runs after the debounce. */
    const settle = async (): Promise<void> => {
      await runAsync(async () => {
        if (debounce.live().length > 0) debounce.fire();
      });
    };
    const pollOnce = async (): Promise<void> => {
      await runAsync(async () => poll.tick());
      await settle();
    };
    return {
      daemon,
      observer,
      debounce,
      renderer,
      props,
      settle,
      pollOnce,
      later: (ms: number) => {
        clock += ms;
      },
    };
  };

  describe('the page always has the size of the screen in use', () => {
    it('sizes a tab opened at another size (a page this screen never sized), not only the page it sized first', async () => {
      const pane = await mountSized();
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      expect(pane.daemon.sizes.get('page-a')).toEqual({ width: 900, height: 700 });

      // The ferret opens a tab; it is laid out at the default and now on screen.
      pane.daemon.active = 'page-b';
      await pane.pollOnce();
      expect(pane.daemon.sizes.get('page-b')).toEqual({ width: 900, height: 700 });
    });

    it('asks again for a size that never took hold, after a wait, and gives up after three tries', async () => {
      const pane = await mountSized();
      pane.daemon.refuseResizes = 10;
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      // Still on its way: nothing more is sent at the next poll.
      await pane.pollOnce();
      expect(pane.daemon.refuseResizes).toBe(9);

      pane.later(5_000);
      await pane.pollOnce();
      pane.later(5_000);
      await pane.pollOnce();
      pane.later(5_000);
      await pane.pollOnce();
      // Three asks in all, never a fourth.
      expect(pane.daemon.refuseResizes).toBe(7);
      pane.daemon.refuseResizes = 0;
      pane.later(5_000);
      await pane.pollOnce();
      expect(pane.daemon.resizes).toEqual([]);
    });

    it('leaves a page another screen sized to the screen being used, and takes it back when this one is used again', async () => {
      const pane = await mountSized();
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      await pane.pollOnce();
      expect(pane.daemon.resizes).toHaveLength(1);

      // A phone makes the page its own size; this screen has not been touched for a minute.
      pane.later(60_000);
      pane.daemon.elsewhere(390, 844);
      await pane.pollOnce();
      expect(pane.daemon.sizes.get('page-a')).toEqual({ width: 390, height: 844 });
      expect(pane.daemon.resizes).toHaveLength(1);

      // The person comes back to this pane: it is theirs again.
      await runAsync(async () => pane.renderer.update(<RemoteBrowserPane {...pane.props} isActive={false} />));
      await runAsync(async () => pane.renderer.update(<RemoteBrowserPane {...pane.props} />));
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      expect(pane.daemon.sizes.get('page-a')).toEqual({ width: 900, height: 700 });
    });

    it('takes a size another screen set back only after an act that comes AFTER the change', async () => {
      const pane = await mountSized();
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      await pane.pollOnce();
      expect(pane.daemon.resizes).toHaveLength(1);

      // Ten seconds on, inside the 20 s since this pane opened, a phone sizes the page; nobody touches this screen after that.
      pane.later(10_000);
      pane.daemon.elsewhere(390, 844);
      await pane.pollOnce();
      pane.later(5_000);
      await pane.pollOnce();
      expect(pane.daemon.sizes.get('page-a')).toEqual({ width: 390, height: 844 });
      expect(pane.daemon.resizes).toHaveLength(1);

      // An act that comes after the change takes it back.
      await runAsync(async () => pane.renderer.update(<RemoteBrowserPane {...pane.props} isActive={false} />));
      await runAsync(async () => pane.renderer.update(<RemoteBrowserPane {...pane.props} />));
      await pane.settle();
      expect(pane.daemon.sizes.get('page-a')).toEqual({ width: 900, height: 700 });
    });

    it('counts a page found at the size it wants as held, so a size the ferret sets later is left alone', async () => {
      const pane = await mountSized();
      pane.daemon.sizes.set('page-a', { width: 900, height: 700 });
      await pane.pollOnce();
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      expect(pane.daemon.resizes).toEqual([]);

      pane.later(10_000);
      pane.daemon.elsewhere(390, 844);
      await pane.pollOnce();
      pane.later(5_000);
      await pane.pollOnce();
      expect(pane.daemon.sizes.get('page-a')).toEqual({ width: 390, height: 844 });
      expect(pane.daemon.resizes).toEqual([]);
    });

    it('forgets what it asked of the pages when the browser is started again, as the page ids come round again', async () => {
      const pane = await mountSized();
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      await pane.pollOnce();
      expect(pane.daemon.resizes).toHaveLength(1);

      pane.later(30_000);
      pane.daemon.restart();
      await pane.pollOnce();
      expect(pane.daemon.resizes).toHaveLength(2);
      expect(pane.daemon.sizes.get('page-a')).toEqual({ width: 900, height: 700 });
    });
  });

  describe('a press and a new layout', () => {
    const pointer = (over: Record<string, unknown> = {}) => ({
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 24,
      clientY: 32,
      button: 0,
      buttons: 1,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: () => undefined,
      currentTarget: {
        setPointerCapture: () => undefined,
        hasPointerCapture: () => false,
        releasePointerCapture: () => undefined,
      },
      ...over,
    });
    const box = { left: 0, top: 0, width: 640, height: 480 };
    /** A picture of 640x480 on screen, so a layout of another shape is a layout whose picture is not here yet. */
    const pictureNodes: typeof nodeMock = {
      createNodeMock: (element: { type: unknown }) =>
        element.type === 'img'
          ? { naturalWidth: 640, naturalHeight: 480, getBoundingClientRect: () => box }
          : element.type === 'div'
            ? {
                nodeName: 'DIV',
                clientLeft: 0,
                clientTop: 0,
                scrollLeft: 0,
                scrollTop: 0,
                getBoundingClientRect: () => box,
              }
            : nodeMock.createNodeMock(element),
    };
    const mountLive = async (nodes: typeof nodeMock = nodeMock) => {
      const stream = sockets();
      const pane = await mountSized(
        { socketFactory: stream.factory, createObjectUrl: () => 'blob:frame', revokeObjectUrl: () => undefined },
        nodes,
      );
      const socket = stream.opened[0] as FakeSocket;
      run(() => {
        socket.readyState = 1;
        socket.emit('open', new Event('open'));
        socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
      });
      painted(pane.renderer);
      const surface = () => pane.renderer.root.findByProps({ className: 'fy-remote-browser-input' });
      const presses = () => socket.inputs().filter(input => input.kind === 'mouse' && input.type === 'mousePressed');
      return { pane, surface, presses };
    };

    it('lays the page out anew only after a held pointer is let go', async () => {
      const { pane, surface } = await mountLive();
      run(() => surface().props.onPointerDown(pointer()));
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      // The drag goes on in the layout it began in; the ask waits.
      expect(pane.daemon.resizes).toEqual([]);
      expect(pane.debounce.live()).toHaveLength(1);

      run(() => surface().props.onPointerUp(pointer({ buttons: 0 })));
      await pane.settle();
      expect(pane.daemon.resizes).toHaveLength(1);
    });

    it('drops a press made over the old picture while the new layout is on its way, and the next one after it is here', async () => {
      const { pane, surface, presses } = await mountLive(pictureNodes);
      run(() => pane.observer.resize({ width: 900, height: 700 }));
      await pane.settle();
      expect(pane.daemon.resizes).toHaveLength(1);

      // Over the 4:3 picture of the old layout, a press would land somewhere else in the 900x700 one.
      run(() => surface().props.onPointerDown(pointer()));
      run(() => surface().props.onPointerUp(pointer({ buttons: 0 })));
      expect(presses()).toHaveLength(0);

      pane.later(2_500);
      run(() => surface().props.onPointerDown(pointer({ pointerId: 2 })));
      expect(presses()).toHaveLength(1);
    });
  });

  it('observes nothing until the pane has a real screen element', async () => {
    const transport = new FakeTransport(runningStatus());
    const observer = sizeObserver();
    await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={transport}
        schedule={pollSeam().schedule}
        observeSize={observer.observeSize}
      />,
    );
    expect(observer.attached()).toBe(0);
  });

  it('drives the real ResizeObserver and timer when no seam is injected', async () => {
    const observers: { entries: (boxes: { contentRect: { width: number; height: number } }[]) => void }[] = [];
    class StubResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {
        observers.push({
          entries: boxes => this.callback(boxes as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver),
        });
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    const globals = globalThis as typeof globalThis & { ResizeObserver?: unknown };
    const previous = globals.ResizeObserver;
    globals.ResizeObserver = StubResizeObserver;
    try {
      const transport = new FakeTransport(runningStatus());
      const renderer = await mountPane(
        <RemoteBrowserPane
          daemon={daemonA}
          scope={scopeA}
          transport={transport}
          schedule={pollSeam().schedule}
          resizeDebounceMs={1}
        />,
        nodeMock,
      );
      expect(observers).toHaveLength(1);
      // An entry-less callback is a box the observer cannot report on.
      run(() => observers[0]?.entries([]));
      run(() => observers[0]?.entries([{ contentRect: { width: 900, height: 700 } }]));
      await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 5)));
      expect(transport.dispatched()).toEqual([{ action: 'resize', width: 900, height: 700 }]);

      // A box observed on the way out leaves a real timer behind; tearing the
      // pane down has to clear it rather than resize a daemon nobody is watching.
      run(() => observers[0]?.entries([{ contentRect: { width: 1000, height: 800 } }]));
      await runAsync(async () => renderer.unmount());
      await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 5)));
      expect(transport.dispatched()).toHaveLength(1);
    } finally {
      globals.ResizeObserver = previous;
    }
  });

  it('simply reports no container changes when the runtime has no ResizeObserver', async () => {
    const globals = globalThis as typeof globalThis & { ResizeObserver?: unknown };
    const previous = globals.ResizeObserver;
    Reflect.deleteProperty(globals, 'ResizeObserver');
    try {
      const transport = new FakeTransport(runningStatus());
      const renderer = await mountPane(
        <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={pollSeam().schedule} />,
        nodeMock,
      );
      // The daemon keeps its last negotiated viewport; the pane still works.
      expect(transport.dispatched()).toEqual([]);
      await runAsync(async () => renderer.unmount());
    } finally {
      if (previous !== undefined) globals.ResizeObserver = previous;
    }
  });
});

describe('RemoteBrowserPane text entry', () => {
  const mountLive = async (extra: Record<string, unknown> = {}) => {
    const transport = new FakeTransport(runningStatus());
    const stream = sockets();
    const renderer = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={transport}
        schedule={pollSeam().schedule}
        socketFactory={stream.factory}
        createObjectUrl={() => 'blob:frame'}
        revokeObjectUrl={() => undefined}
        {...extra}
      />,
      nodeMock,
    );
    const socket = stream.opened[0];
    if (socket === undefined) throw new Error('the viewer opened no stream');
    run(() => {
      socket.readyState = 1;
      socket.emit('open', new Event('open'));
      // Input is sent over a painted frame only, naming its page.
      socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
    });
    painted(renderer);
    // The pane's own text seam, not the viewer's keyboard sink that the painted frame brings with it.
    const field = renderer.root
      .findAllByType('textarea')
      .find(node => node.props.className !== 'fy-remote-browser-sink');
    if (field === undefined) throw new Error('the pane has no text seam');
    return { renderer, transport, socket, field };
  };

  const field = (value: string) => ({ currentTarget: { value } });

  it('commits typed text as insertText without duplicating the printable key', async () => {
    const { socket, field: textarea } = await mountLive();
    run(() =>
      textarea.props.onKeyDown({
        key: 'é',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => undefined,
      }),
    );
    run(() => textarea.props.onInput({ ...field('é'), nativeEvent: { isComposing: false } }));
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'é' }]);
  });

  it('still forwards the editing and navigation keys a text field cannot express', async () => {
    const { socket, field: textarea } = await mountLive();
    let prevented = false;
    run(() =>
      textarea.props.onKeyDown({
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        location: 0,
        repeat: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        getModifierState: () => false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {
          prevented = true;
        },
      }),
    );
    expect(prevented).toBe(true);
    expect(socket.inputs()).toEqual([
      {
        kind: 'key',
        type: 'keyDown',
        text: '\r',
        unmodifiedText: '\r',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        modifiers: 0,
        autoRepeat: false,
        isKeypad: false,
      },
    ]);
    // Blur releases what the field still holds down, so Chrome is never stuck.
    run(() => textarea.props.onBlur());
    expect(socket.inputs()[1]).toMatchObject({ type: 'keyUp', code: 'Enter', modifiers: 0 });
  });

  it('waits for an IME to finish composing before sending anything', async () => {
    const { socket, field: textarea } = await mountLive();
    run(() => textarea.props.onCompositionStart());
    run(() => textarea.props.onInput({ ...field('か'), nativeEvent: { isComposing: false } }));
    run(() => textarea.props.onKeyDown({ key: 'Process', nativeEvent: { isComposing: true } }));
    expect(socket.inputs()).toEqual([]);
    run(() => textarea.props.onCompositionEnd({ ...field('かな'), data: '漢字' }));
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: '漢字' }]);
    // A composition that ends with nothing committed is not an input event.
    run(() => textarea.props.onCompositionEnd({ ...field(''), data: '' }));
    // An `input` event the platform still marks as composing is not one either.
    run(() => textarea.props.onInput({ ...field('x'), nativeEvent: { isComposing: true } }));
    // Neither is an empty field.
    run(() => textarea.props.onInput({ ...field(''), nativeEvent: { isComposing: false } }));
    expect(socket.inputs()).toHaveLength(1);
  });

  it('sends a paste into the field exactly once and lets nothing else see it', async () => {
    const { socket, field: textarea } = await mountLive();
    let prevented = false;
    let stopped = false;
    const pasted = {
      clipboardData: { getData: () => 'pasted text' },
      currentTarget: { value: 'pasted text' },
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    };
    run(() => textarea.props.onPaste(pasted));
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'pasted text' }]);
    // The default action is consumed, so the field never keeps the text and the
    // `input` path cannot commit the same clipboard a second time.
    expect(prevented).toBe(true);
    expect(stopped).toBe(true);
    expect(pasted.currentTarget.value).toBe('');
    run(() => textarea.props.onInput({ ...field(''), nativeEvent: { isComposing: false } }));
    expect(socket.inputs()).toHaveLength(1);
    // An empty clipboard is not an input event at all.
    run(() =>
      textarea.props.onPaste({
        clipboardData: { getData: () => '' },
        currentTarget: { value: '' },
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      }),
    );
    expect(socket.inputs()).toHaveLength(1);
  });

  it('lets the local paste chord reach the native paste handler instead of forwarding it', async () => {
    const { socket, field: textarea } = await mountLive();
    const pressPasteChord = (key: string, ctrlKey: boolean, metaKey: boolean) => {
      let prevented = 0;
      const event = {
        key,
        code: 'KeyV',
        keyCode: 86,
        location: 0,
        repeat: false,
        altKey: false,
        ctrlKey,
        metaKey,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {
          prevented += 1;
        },
      };
      run(() => textarea.props.onKeyDown(event));
      run(() => textarea.props.onKeyUp(event));
      return prevented;
    };
    const paste = (text: string) =>
      run(() =>
        textarea.props.onPaste({
          clipboardData: { getData: () => text },
          currentTarget: { value: text },
          preventDefault: () => undefined,
          stopPropagation: () => undefined,
        }),
      );

    // Neither Ctrl-V nor Meta-V is cancelled or sent to remote Chrome; each
    // reaches the native paste handler and inserts the LOCAL clipboard once.
    expect(pressPasteChord('v', true, false)).toBe(0);
    expect(socket.inputs()).toEqual([]);
    paste('local clipboard');
    expect(pressPasteChord('V', false, true)).toBe(0);
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'local clipboard' }]);
    paste('meta clipboard');
    expect(socket.inputs()).toEqual([
      { kind: 'insertText', text: 'local clipboard' },
      { kind: 'insertText', text: 'meta clipboard' },
    ]);
  });

  it('falls back to the field value when the composition event carries no data', async () => {
    const { socket, field: textarea } = await mountLive();
    run(() => textarea.props.onCompositionEnd({ ...field('かな'), data: '' }));
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'かな' }]);
  });

  it('focuses the mobile text seam without scrolling when a finger taps the frame', async () => {
    textFocusRequests.length = 0;
    const { renderer, socket } = await mountLive();
    run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    const surface = renderer.root.findByProps({ className: 'fy-remote-browser-input' });
    let prevented = false;
    const captured: number[] = [];
    const tap = {
      pointerId: 7,
      pointerType: 'touch',
      clientX: 24,
      clientY: 32,
      button: 0,
      buttons: 1,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: () => {
        prevented = true;
      },
      currentTarget: {
        setPointerCapture: (pointerId: number) => captured.push(pointerId),
        hasPointerCapture: () => false,
      },
    };
    run(() => surface.props.onPointerDown(tap));
    run(() => surface.props.onPointerUp({ ...tap, buttons: 0 }));
    expect(textFocusRequests).toEqual([{ preventScroll: true }]);
    expect(captured).toEqual([7]);
    expect(prevented).toBe(true);
  });
});

describe('RemoteBrowserPane clipboard', () => {
  const mountLive = async (extra: Record<string, unknown> = {}, connect = true) => {
    const transport = new FakeTransport(runningStatus());
    const stream = sockets();
    const renderer = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={transport}
        schedule={pollSeam().schedule}
        socketFactory={stream.factory}
        createObjectUrl={() => 'blob:frame'}
        revokeObjectUrl={() => undefined}
        {...extra}
      />,
      nodeMock,
    );
    const socket = stream.opened[0];
    if (socket === undefined) throw new Error('the viewer opened no stream');
    if (connect)
      run(() => {
        socket.readyState = 1;
        socket.emit('open', new Event('open'));
        // Input is sent over a painted frame only, naming its page.
        socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
      });
    if (connect) painted(renderer);
    return { renderer, socket };
  };

  it('does not deliver a clipboard read that finishes after the pane changes daemon', async () => {
    let resolveClipboard: ((text: string) => void) | undefined;
    const readClipboardText = () =>
      new Promise<string>(resolve => {
        resolveClipboard = resolve;
      });
    const transport = new FakeTransport(runningStatus());
    const stream = sockets();
    const poll = pollSeam();
    const pane = (daemon: typeof daemonA, scope: typeof scopeA) => (
      <RemoteBrowserPane
        daemon={daemon}
        scope={scope}
        transport={transport}
        schedule={poll.schedule}
        socketFactory={stream.factory}
        readClipboardText={readClipboardText}
      />
    );
    const renderer = await mountPane(pane(daemonA, scopeA), nodeMock);
    const first = stream.opened[0];
    if (first === undefined) throw new Error('daemon A opened no display');
    run(() => {
      first.readyState = 1;
      first.emit('open', new Event('open'));
      control(renderer, 'Paste').props.onClick();
    });

    await runAsync(async () => renderer.update(pane(daemonB, scopeB)));
    const second = stream.opened[1];
    if (second === undefined) throw new Error('daemon B opened no display');
    run(() => {
      second.readyState = 1;
      second.emit('open', new Event('open'));
    });
    await runAsync(async () => {
      resolveClipboard?.('daemon-a clipboard');
      await Promise.resolve();
    });

    expect(first.inputs()).toEqual([]);
    expect(second.inputs()).toEqual([]);
    expect(json(renderer)).not.toContain('daemon-a clipboard');
  });

  it('inserts the system clipboard into the live page', async () => {
    const { renderer, socket } = await mountLive({ readClipboardText: async () => 'pasted text' });
    await runAsync(async () => control(renderer, 'Paste').props.onClick());
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'pasted text' }]);
    expect(json(renderer)).not.toContain('Clipboard access was blocked');
  });

  it('says so when the browser withholds the clipboard', async () => {
    const { renderer, socket } = await mountLive({
      readClipboardText: async () => {
        throw new Error('denied');
      },
    });
    await runAsync(async () => control(renderer, 'Paste').props.onClick());
    expect(socket.inputs()).toEqual([]);
    expect(json(renderer)).toContain('Clipboard access was blocked');
  });

  it('says so when the paste could not reach a disconnected page', async () => {
    const { renderer, socket } = await mountLive({ readClipboardText: async () => 'pasted text' }, false);
    await runAsync(async () => control(renderer, 'Paste').props.onClick());
    expect(socket.inputs()).toEqual([]);
    expect(json(renderer)).toContain('nothing was pasted into the page');
  });

  it('treats an empty clipboard as nothing to do', async () => {
    const { renderer, socket } = await mountLive({ readClipboardText: async () => '' });
    await runAsync(async () => control(renderer, 'Paste').props.onClick());
    expect(socket.inputs()).toEqual([]);
    expect(json(renderer)).not.toContain('nothing was pasted');
  });

  it('reads the real clipboard when no seam is injected', async () => {
    const clipboard = { readText: async () => 'from the system' };
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    try {
      const { renderer, socket } = await mountLive();
      await runAsync(async () => control(renderer, 'Paste').props.onClick());
      expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'from the system' }]);
    } finally {
      if (original === undefined) Reflect.deleteProperty(navigator, 'clipboard');
      else Object.defineProperty(navigator, 'clipboard', original);
    }
  });
});

describe('RemoteBrowserPane errors', () => {
  it('says it needs the passkey, never "stopped", when the status read was refused for a step-up, and offers the press that asks (#8)', async () => {
    const transport = new FakeTransport(runningStatus());
    transport.failure = Object.assign(new Error('using the browser needs a passkey confirmation from this device.'), {
      status: 403,
      code: 'grant_step_up_required',
    });
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={pollSeam().schedule} />,
    );

    expect(json(renderer)).not.toContain('Browser is stopped');
    expect(json(renderer)).toContain('Confirm it’s you to use the browser');
    // The press is a POST, which the shell answers with the passkey prompt at once; a quiet read never does.
    transport.failure = null;
    await runAsync(async () => control(renderer, 'Confirm with passkey').props.onClick());
    expect(transport.dispatched()).toEqual([{ action: 'start' }]);
    expect(json(renderer)).not.toContain('Confirm it’s you to use the browser');
  });

  it('shows what a refused read said, not "stopped", for any other failure before the first status', async () => {
    const transport = new FakeTransport(runningStatus());
    transport.failure = new Error('the daemon is unreachable');
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={pollSeam().schedule} />,
    );
    expect(json(renderer)).not.toContain('Browser is stopped');
    expect(json(renderer)).toContain('Browser unavailable');
  });

  describe('a browser that could not start for want of Chrome', () => {
    const SENTENCE = 'Chrome is not installed on this machine: open Settings, Computer tools.';
    /** A computer whose grants say whether this device may change the fleet (what the tools page's install needs). */
    const computer = (id: string, mayConfigure: boolean) =>
      daemonConnection({
        daemonId: id,
        client: recordingClient(route =>
          route === 'GET /v1/grants'
            ? {
                capabilities: [
                  {
                    capability: 'fleet',
                    use: true,
                    useRefusal: 'granted',
                    configure: mayConfigure,
                    configureRefusal: mayConfigure ? 'granted' : 'not-granted',
                  },
                ],
              }
            : undefined,
        ).client,
      });
    const refusedWith = (code: string) => Object.assign(new Error(SENTENCE), { status: 503, code }) as Error;
    const mountOn = async (daemon: DaemonConnection, failure: Error) => {
      const transport = new FakeTransport(runningStatus());
      transport.failure = failure;
      const renderer = await mountPane(
        <RemoteBrowserPane
          daemon={daemon}
          scope={daemonSessionScope(daemon, 'same-session')}
          transport={transport}
          schedule={pollSeam().schedule}
        />,
      );
      await runAsync(async () => undefined);
      return renderer;
    };
    const buttons = (renderer: ReactTestRenderer) =>
      renderer.root.findAll(node => node.props['data-no-chrome-button'] !== undefined);

    it('says so in plain words and offers Computer tools of THIS computer, when the daemon sent no_chrome', async () => {
      const renderer = await mountOn(computer('daemon-chrome', true), refusedWith('no_chrome'));
      expect(json(renderer)).toContain('There is no Chrome on this computer');
      expect(json(renderer)).toContain('It installs Chrome for you, or shows the line to run.');
      expect(json(renderer)).not.toContain('Browser unavailable');
      const button = buttons(renderer).find(node => node.props.href !== undefined);
      expect(button?.props.href).toBe('/d/daemon-chrome/settings/onboarding/tools');
      expect(text(button as ReactTestInstance)).toBe('Open Computer tools');
    });

    it('a device that may not install sees the words and no button', async () => {
      const renderer = await mountOn(computer('daemon-limited', false), refusedWith('no_chrome'));
      expect(json(renderer)).toContain('There is no Chrome on this computer');
      expect(json(renderer)).toContain('This device may not install it.');
      expect(buttons(renderer)).toHaveLength(0);
    });

    it('title and button stand across the next poll (the reads answer stopped); a good Start removes both', async () => {
      const daemon = computer('daemon-poll', true);
      let refusing = true;
      const transport: RemoteBrowserTransport = {
        readStatus: async () => stoppedStatus(),
        runAction: async () => {
          if (refusing) throw refusedWith('no_chrome');
          return { status: runningStatus() };
        },
      };
      const poll = pollSeam();
      const renderer = await mountPane(
        <RemoteBrowserPane
          daemon={daemon}
          scope={daemonSessionScope(daemon, 'same-session')}
          transport={transport}
          schedule={poll.schedule}
        />,
      );
      await runAsync(async () => undefined);
      expect(json(renderer)).toContain('Browser is stopped');
      await runAsync(async () => control(renderer, 'Start browser').props.onClick());
      await runAsync(async () => undefined);
      expect(json(renderer)).toContain('There is no Chrome on this computer');
      expect(buttons(renderer).length).toBeGreaterThan(0);
      // the next poll is a good read of a stopped browser: the words and the button do not turn back into the raw sentence
      await runAsync(async () => poll.tick());
      await runAsync(async () => undefined);
      expect(json(renderer)).toContain('There is no Chrome on this computer');
      expect(json(renderer)).not.toContain('Browser unavailable');
      // the cover says it in plain words: the raw sentence is not drawn a second time in the red banner
      expect(json(renderer)).not.toContain(SENTENCE);
      expect(buttons(renderer).length).toBeGreaterThan(0);
      // a Start that works (Chrome was installed meanwhile) removes both
      refusing = false;
      await runAsync(async () => control(renderer, 'Start browser').props.onClick());
      await runAsync(async () => undefined);
      expect(json(renderer)).not.toContain('There is no Chrome on this computer');
      expect(buttons(renderer)).toHaveLength(0);
    });

    it('a launch_failed (an older daemon, a crash) shows the message as it always did, with no button', async () => {
      const renderer = await mountOn(computer('daemon-old', true), refusedWith('launch_failed'));
      expect(json(renderer)).toContain('Browser unavailable');
      expect(json(renderer)).toContain(SENTENCE);
      expect(json(renderer)).not.toContain('There is no Chrome on this computer');
      expect(buttons(renderer)).toHaveLength(0);
    });
  });

  it('surfaces a failed daemon read and lets the reader dismiss it', async () => {
    const transport = new FakeTransport(runningStatus());
    transport.failure = new Error('the daemon is unreachable');
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={pollSeam().schedule} />,
    );
    expect(json(renderer)).toContain('the daemon is unreachable');
    await runAsync(async () => control(renderer, 'Dismiss').props.onClick());
    expect(json(renderer)).not.toContain('the daemon is unreachable');
  });

  it('rejects an address the daemon would never accept, without dispatching it', async () => {
    const transport = new FakeTransport(runningStatus());
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={pollSeam().schedule} />,
    );
    const address = renderer.root.findByType('input');
    run(() => address.props.onFocus());
    run(() => address.props.onChange({ target: { value: 'file:///etc/passwd' } }));
    await runAsync(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }));
    expect(transport.dispatched()).toEqual([]);
    expect(json(renderer)).toContain('is not an http or https address');
  });

  it('shows the page failure the daemon reports', async () => {
    const transport = new FakeTransport(pageErrorStatus());
    const renderer = await mountPane(
      <RemoteBrowserPane daemon={daemonA} scope={scopeA} transport={transport} schedule={pollSeam().schedule} />,
    );
    expect(json(renderer)).toContain('The page could not be loaded.');
    expect(json(renderer)).toContain('Page failed');
  });

  it('keeps the last frame visible while the stream stalls and reconnects', async () => {
    const transport = new FakeTransport(runningStatus());
    const stream = sockets();
    const renderer = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        transport={transport}
        schedule={pollSeam().schedule}
        socketFactory={stream.factory}
        createObjectUrl={() => 'blob:last-frame'}
        revokeObjectUrl={() => undefined}
      />,
    );
    const socket = stream.opened[0];
    if (socket === undefined) throw new Error('the viewer opened no stream');
    run(() => socket.emit('open', new Event('open')));
    run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(json(renderer)).toContain('Live');
    run(() => socket.emit('close', new CloseEvent('close', { code: 1006 })));
    // The last frame is still on screen; only the chrome admits the loss.
    expect(json(renderer)).toContain('blob:last-frame');
    expect(json(renderer)).toContain('Display disconnected — reconnecting…');
    expect(json(renderer)).toContain('Remote display disconnected');
  });
});

describe('RemoteBrowserPane as a hosted engine', () => {
  it('publishes its own engine and drops its address row for a host that owns one', async () => {
    const transport = new FakeTransport(runningStatus());
    const states: RemoteBrowserPaneState[] = [];
    const renderer = await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        showNavigation={false}
        onStateChange={state => states.push(state)}
        transport={transport}
        schedule={pollSeam().schedule}
      />,
    );
    const markup = json(renderer);

    // The host's toolbar owns the address, so this pane must not draw a second.
    expect(markup).not.toContain('Navigate remote browser');
    // Everything the DAEMON owns stays here: its pages, lifecycle and governor.
    expect(markup).toContain('Chrome pages');
    expect(markup).toContain('Stop');
    expect(markup).toContain('10m idle stop');

    // Published in order: the pre-answer null, then the daemon's own snapshot.
    expect(states[0]?.status).toBeNull();
    expect(states.at(-1)?.status).toEqual(runningStatus());
    expect(states.at(-1)?.error).toBeNull();

    // The host drives THIS engine: one dispatcher, one scope, one Chrome.
    await runAsync(async () => states.at(-1)?.runAction({ action: 'reload' }));
    expect(transport.dispatched()).toEqual([{ action: 'reload' }]);
    expect(transport.actions.every(entry => entry.scope === scopeA)).toBe(true);
    expect(states.some(state => state.busy)).toBe(true);
    expect(states.at(-1)?.busy).toBe(false);
  });

  it('publishes the failure a host has to show instead of a page', async () => {
    const transport = new FakeTransport(runningStatus());
    transport.failure = new Error('the daemon refused the browser request');
    const states: RemoteBrowserPaneState[] = [];
    await mountPane(
      <RemoteBrowserPane
        daemon={daemonA}
        scope={scopeA}
        showNavigation={false}
        onStateChange={state => states.push(state)}
        transport={transport}
        schedule={pollSeam().schedule}
      />,
    );

    expect(states.at(-1)?.error).toBe('the daemon refused the browser request');
    expect(states.at(-1)?.status).toBeNull();
  });
});
