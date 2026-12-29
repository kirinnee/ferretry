import { describe, expect, it, jest } from 'bun:test';
import type { BrowserInputEvent, BrowserStatus } from '../../../../contract/wire/browser.ts';
import { encodeBrowserStreamChunks } from '../../../../contract/wire/stream.ts';
import { withPictureLayout } from '../../../../contract/wire/picture-layout.ts';
import type { ReactNode } from 'react';
import { useLayoutEffect } from 'react';
import type { ReactTestInstance, TestRendererOptions } from 'react-test-renderer';
import {
  type RemoteBrowserSocket,
  RemoteBrowserViewer,
  type RemoteBrowserViewerHandle,
} from '../../../../app/features/browser/remote-browser-viewer.tsx';
import type { BrowserDaemon as DaemonConnection } from '../../../../app/lib/scope.ts';
import { daemonConnection, socketClient } from '../../../support/app/client.ts';
import { daemonSessionScope } from '../../../support/app/scope.ts';
import { interact, mount, must } from '@ferretry/app/testing';
import { render, run, runAsync } from '@ferretry/app/testing';
import { withDocument } from '../../../support/app/dom.ts';

await withDocument();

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

  /** The protocol input events this socket received, in order (without the page each one names: see {@link pages}). */
  inputs(): BrowserInputEvent[] {
    return this.sent.map(entry => {
      const { pageId: _page, ...input } = JSON.parse(entry) as BrowserInputEvent & { pageId?: string };
      return input as BrowserInputEvent;
    });
  }

  /** The page each input said it was meant for, in order. */
  pages(): (string | undefined)[] {
    return this.sent.map(entry => (JSON.parse(entry) as { pageId?: string }).pageId);
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
    this.readyState = 3;
  }

  emit(type: 'open' | 'message' | 'close' | 'error', event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const daemonA = daemonConnection({ daemonId: 'daemon-a', grant: 'a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b', grant: 'b' });
const running = (sessionId: string, pageId = 'page-a') =>
  ({
    sessionId,
    state: 'running',
    pages: [{ id: pageId, url: 'https://example.test', title: 'Example' }],
    activePageId: pageId,
    url: 'https://example.test',
    title: 'Example',
    canGoBack: false,
    canGoForward: false,
    pageState: 'ready',
    viewport: { width: 640, height: 480 },
    viewers: 1,
    persistentProfile: true,
    idleTimeoutSeconds: 60,
    capacity: { running: 1, maximum: 3 },
  }) satisfies BrowserStatus;

const frame = (pageId: string): ArrayBuffer => {
  const id = new TextEncoder().encode(pageId);
  const bytes = new Uint8Array(7 + id.length + 2);
  bytes.set([0x46, 0x59, 0x42, 0x46, 1, 0, id.length]);
  bytes.set(id, 7);
  bytes.set([1, 2], 7 + id.length);
  return bytes.buffer;
};

/** A key pressed with nothing held. */
const plainKey = {
  location: 0,
  repeat: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altGraph: false,
} as const;

const text = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : text(child))).join('');

/** The browser finishing loading the frame it was given: the moment that frame is on screen, which is later than when it arrived. */
const painted = (renderer: ReturnType<typeof render>, url = 'blob:frame'): void =>
  run(() =>
    renderer.root
      .find(node => node.type === 'img' && node.props.alt === 'Live remote browser frame')
      .props.onLoad({ currentTarget: { getAttribute: () => url } }),
  );

describe('RemoteBrowserViewer', () => {
  it('stays idle while its retained surface is inactive', () => {
    const sockets: FakeSocket[] = [];
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        isActive={false}
        socketFactory={() => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        }}
      />,
    );
    expect(sockets).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('Display idle');
  });

  it('can defer its standalone header to an embedding pane', () => {
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={null}
        showHeader={false}
      />,
    );
    expect(renderer.root.findAllByType('header')).toHaveLength(0);
  });

  it('tears down the old daemon stream when an identical session is re-scoped', () => {
    const sockets: FakeSocket[] = [];
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const scopeA = daemonSessionScope(daemonA, 'same-session');
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={scopeA}
        status={running('same-session')}
        socketFactory={socketFactory}
        createObjectUrl={() => 'blob:daemon-a'}
        revokeObjectUrl={() => undefined}
      />,
    );
    run(() => sockets[0]?.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(JSON.stringify(renderer.toJSON())).toContain('blob:daemon-a');
    run(() =>
      renderer.update(
        <RemoteBrowserViewer
          daemon={daemonB}
          scope={daemonSessionScope(daemonB, 'same-session')}
          status={running('same-session')}
          socketFactory={socketFactory}
          createObjectUrl={() => 'blob:daemon-b'}
          revokeObjectUrl={() => undefined}
        />,
      ),
    );
    expect(sockets).toHaveLength(2);
    expect(sockets[0]?.closes).toEqual([{ code: 1000, reason: 'viewer detached' }]);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('blob:daemon-a');
  });

  it('drops the previous grant’s pixels and its socket work when the same id is re-paired', () => {
    const sockets: FakeSocket[] = [];
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    // Same durable id, same session, rotated device grant. `(daemonId,
    // sessionId)` is byte-identical across this render, so only comparing the
    // connection can see it.
    const daemonARepaired = daemonConnection({ daemonId: 'daemon-a', grant: 'a2' });
    const viewerFor = (daemon: DaemonConnection, blob: string) => (
      <RemoteBrowserViewer
        daemon={daemon}
        scope={daemonSessionScope(daemon, 'same-session')}
        status={running('same-session')}
        socketFactory={socketFactory}
        createObjectUrl={() => blob}
        revokeObjectUrl={() => undefined}
      />
    );
    const renderer = render(viewerFor(daemonA, 'blob:old-grant'));
    run(() => sockets[0]?.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(JSON.stringify(renderer.toJSON())).toContain('blob:old-grant');

    run(() => renderer.update(viewerFor(daemonARepaired, 'blob:new-grant')));
    expect(sockets).toHaveLength(2);
    expect(sockets[0]?.closes).toEqual([{ code: 1000, reason: 'viewer detached' }]);
    // Cleared during the rotating render itself, so the old grant's pixels are
    // never painted once under the new grant's identity.
    expect(JSON.stringify(renderer.toJSON())).not.toContain('blob:old-grant');

    // React tears an effect down AFTER the render that superseded it, so the old
    // socket can still deliver here. It must not be able to repaint.
    run(() => sockets[0]?.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(JSON.stringify(renderer.toJSON())).not.toContain('blob:old-grant');
    run(() => sockets[1]?.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(JSON.stringify(renderer.toJSON())).toContain('blob:new-grant');
  });

  it('says nothing about a page that stays quiet: Chrome sends a picture only when the page changes', () => {
    jest.useFakeTimers();
    try {
      const socket = new FakeSocket();
      const states: string[] = [];
      const renderer = render(
        <RemoteBrowserViewer
          daemon={daemonA}
          scope={daemonSessionScope(daemonA, 'session-a')}
          status={running('session-a')}
          socketFactory={() => socket}
          createObjectUrl={() => 'blob:latest-frame'}
          revokeObjectUrl={() => undefined}
          onDisplayStateChange={state => states.push(state)}
        />,
      );
      run(() => socket.emit('open', new Event('open')));
      run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-b') })));
      expect(JSON.stringify(renderer.toJSON())).not.toContain('blob:latest-frame');
      run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-a') })));
      expect(JSON.stringify(renderer.toJSON())).toContain('blob:latest-frame');
      // A minute, then ten: the page sent no second picture because nothing on it changed.
      run(() => jest.advanceTimersByTime(60_000));
      run(() => jest.advanceTimersByTime(600_000));
      const shown = JSON.stringify(renderer.toJSON());
      expect(shown).toContain('Live display');
      expect(shown).not.toContain('stalled');
      expect(shown).not.toContain('recovers');
      expect(states).not.toContain('stalled');
      expect(renderer.root.findAllByType('section')[0]?.props['data-display-state']).toBe('live');
      // The link itself being cut still has its own words.
      run(() => socket.emit('close', new CloseEvent('close', { code: 1006 })));
      expect(JSON.stringify(renderer.toJSON())).toContain('Remote display disconnected; reconnecting');
    } finally {
      jest.useRealTimers();
    }
  });

  it('reconnects after every unexpected close and every manual retry', async () => {
    const sockets: FakeSocket[] = [];
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        reconnectAfterMs={1}
        socketFactory={() => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        }}
      />,
    );
    run(() => sockets[0]?.emit('error', new Event('error')));
    expect(JSON.stringify(renderer.toJSON())).toContain('authenticated remote display connection failed');
    run(() => sockets[0]?.emit('close', new CloseEvent('close', { code: 1006 })));
    expect(JSON.stringify(renderer.toJSON())).toContain('Remote display disconnected; reconnecting');
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 5)));
    expect(sockets).toHaveLength(2);

    run(() => sockets[1]?.emit('close', new CloseEvent('close', { code: 1006 })));
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 5)));
    expect(sockets).toHaveLength(3);

    // The counter is an effect identity, not a one-way boolean: every click,
    // including clicks after earlier automatic reconnects, opens a fresh stream.
    run(() => renderer.root.findByType('button').props.onClick());
    expect(sockets).toHaveLength(4);
    run(() => renderer.root.findByType('button').props.onClick());
    expect(sockets).toHaveLength(5);
  });

  it('asks again when the page closed while it was watched, once per close, and when the browser stopped only while it is said to run', async () => {
    const sockets: FakeSocket[] = [];
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const makeUrl = () => 'blob:left';
    const dropUrl = () => undefined;
    const viewer = (status: BrowserStatus) => (
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={status}
        reconnectAfterMs={1}
        createObjectUrl={makeUrl}
        revokeObjectUrl={dropUrl}
        socketFactory={socketFactory}
      />
    );
    const renderer = render(viewer(running('session-a', 'page-b')));
    const { sessionId, viewport, viewers, persistentProfile, idleTimeoutSeconds, capacity } = running('session-a');
    const statusBase = { sessionId, viewport, viewers, persistentProfile, idleTimeoutSeconds, capacity };
    const end = (reason: string) =>
      run(() => sockets.at(-1)?.emit('close', new CloseEvent('close', { code: 1000, reason })));
    const state = () =>
      renderer.root.findAll(node => node.props['data-display-state'] !== undefined)[0]?.props['data-display-state'];
    const wait = async () => await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 5)));

    // Page B closes, and the page that is left right after it: one new stream for each, never more.
    end('the page closed');
    expect(sockets).toHaveLength(2);
    end('the page closed');
    await wait();
    expect(sockets).toHaveLength(3);
    // The new stream draws the page that is left as soon as the status names it.
    const next = must(sockets.at(-1), 'the new stream');
    run(() => {
      next.readyState = 1;
      next.emit('open', new Event('open'));
      next.emit('message', new MessageEvent('message', { data: frame('page-b') }));
    });
    expect(state()).toBe('live');

    // Stopped and up again before the status was read: it says "running" all along, and the picture comes back all the same.
    end('browser stopped');
    expect(sockets).toHaveLength(3);
    await wait();
    expect(sockets).toHaveLength(4);
    // Stopped, and the status says so before the pause is over: nothing is asked again.
    end('browser stopped');
    run(() => renderer.update(viewer({ ...statusBase, state: 'stopped', pages: [] })));
    await wait();
    expect(sockets).toHaveLength(4);
    expect(state()).toBe('idle');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('reconnecting');
  });

  it('does not ask a refusal that cannot change again, and says why', async () => {
    const sockets: FakeSocket[] = [];
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        reconnectAfterMs={1}
        socketFactory={() => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        }}
      />,
    );
    run(() => sockets[0]?.emit('close', new CloseEvent('close', { code: 1008, reason: 'browser use is not granted' })));
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 5)));
    expect(sockets).toHaveLength(1);
    expect(JSON.stringify(renderer.toJSON())).toContain('browser use is not granted');

    // The person may still ask again; a refusal with no sentence gets the plain one.
    run(() => renderer.root.findByType('button').props.onClick());
    expect(sockets).toHaveLength(2);
    run(() => sockets[1]?.emit('close', new CloseEvent('close', { code: 1008 })));
    expect(JSON.stringify(renderer.toJSON())).toContain('The daemon refused the remote display.');
  });

  it('D-87 offers the passkey, not only Retry, when the daemon refused the display for want of it, and asks again once it went through', async () => {
    const sockets: FakeSocket[] = [];
    const confirmations: (true | undefined)[] = [];
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        reconnectAfterMs={1}
        socketFactory={(_daemon, _scope, options) => {
          confirmations.push(options?.confirm);
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        }}
      />,
    );
    run(() => sockets[0]?.emit('close', new CloseEvent('close', { code: 1008, reason: 'grant_step_up_required' })));
    const confirm = () => renderer.root.findAll(node => node.props['data-remote-browser-confirm'] !== undefined)[0];
    expect(JSON.stringify(renderer.toJSON())).toContain('Confirm with passkey');
    expect(sockets).toHaveLength(1);

    await runAsync(async () => {
      confirm()?.props.onClick();
      confirm()?.props.onClick();
      await Promise.resolve();
    });
    expect(confirmations).toEqual([undefined, true]);
    expect(sockets).toHaveLength(2);
    expect(confirm()?.props.disabled).toBe(true);
    run(() => sockets[1]?.emit('open', new Event('open')));
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Confirm with passkey');
  });

  it('D-87 offers confirmation for sealed loss of an open stream, but no generic 401/403 hard denial', async () => {
    const sockets: FakeSocket[] = [];
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        reconnectAfterMs={1}
        socketFactory={() => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        }}
      />,
    );
    // A refusal that is not about the passkey (the daemon's own sentence) offers Retry alone.
    run(() => sockets[0]?.emit('close', new CloseEvent('close', { code: 1008, reason: 'browser use is not granted' })));
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Confirm with passkey');

    run(() => renderer.root.findAllByType('button')[0]?.props.onClick());
    for (const status of [401, 403]) {
      run(() =>
        sockets[1]?.emit(
          'close',
          new CloseEvent('close', { code: 1008, reason: `the daemon refused this stream: ${status}` }),
        ),
      );
      expect(JSON.stringify(renderer.toJSON())).not.toContain('Confirm with passkey');
    }
    run(() => sockets[1]?.emit('open', new Event('open')));
    run(() =>
      sockets[1]?.emit('close', new CloseEvent('close', { code: 1008, reason: 'this stream is no longer allowed' })),
    );
    expect(JSON.stringify(renderer.toJSON())).toContain('Confirm with passkey');
    await runAsync(async () => {
      renderer.root.findAll(node => node.props['data-remote-browser-confirm'] !== undefined)[0]?.props.onClick();
      await Promise.resolve();
    });
    expect(sockets).toHaveLength(3);
    run(() => sockets[2]?.emit('close', new CloseEvent('close', { code: 1008, reason: 'grant_step_up_required' })));
    expect(JSON.stringify(renderer.toJSON())).toContain('Confirm with passkey');
  });

  it('opens the display on the daemon’s guarded socket when no transport is injected', async () => {
    const sockets = socketClient();
    const paired = daemonConnection({ daemonId: 'daemon-a', client: sockets.client });
    const mounted = await mount(
      <RemoteBrowserViewer
        daemon={paired}
        scope={daemonSessionScope(paired, 'session-a')}
        status={running('session-a')}
        createObjectUrl={() => 'blob:carried'}
        revokeObjectUrl={() => undefined}
      />,
    );
    await interact(async () => await Promise.resolve());
    expect(sockets.opened).toEqual([
      { key: 'GET /v1/ferrets/:ferretId/browser/stream', params: { ferretId: 'session-a' } },
    ]);
    await interact(() => {
      for (const chunk of encodeBrowserStreamChunks(0, new Uint8Array(frame('page-a')), 64))
        sockets.daemon.frame(chunk);
    });
    expect(mounted.container.innerHTML).toContain('blob:carried');
    await mounted.unmount();
  });

  it('cannot open a display on a client with no socket, and says so instead of reaching the network', async () => {
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        reconnectAfterMs={60_000}
      />,
    );
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 0)));
    expect(JSON.stringify(renderer.toJSON())).toContain('Remote display disconnected; reconnecting');
    run(() => renderer.unmount());
  });
});

/**
 * A layout effect runs once its own commit is in the DOM and before any passive
 * effect, so it sees exactly what a reader could have seen on screen — and it is
 * the only place a test can act while a superseded socket is still attached.
 */
function CommitProbe({ children, onCommit }: { readonly children: ReactNode; readonly onCommit: () => void }) {
  useLayoutEffect(onCommit);
  return <>{children}</>;
}

describe('RemoteBrowserViewer re-scoping', () => {
  it('never commits the previous daemon frame, and rejects its socket in the effect window', async () => {
    const sockets: FakeSocket[] = [];
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const painted: string[] = [];
    const box: { container?: HTMLElement } = {};
    let duringCommit: (() => void) | null = null;
    const onCommit = () => {
      duringCommit?.();
      painted.push(box.container?.innerHTML ?? '');
    };
    const tree = (daemon: typeof daemonA, blob: string) => (
      <CommitProbe onCommit={onCommit}>
        <RemoteBrowserViewer
          daemon={daemon}
          scope={daemonSessionScope(daemon, 'same-session')}
          status={running('same-session')}
          socketFactory={socketFactory}
          createObjectUrl={() => blob}
          revokeObjectUrl={() => undefined}
        />
      </CommitProbe>
    );

    const mounted = await mount(tree(daemonA, 'blob:daemon-a'));
    box.container = mounted.container;
    const first = sockets[0];
    if (first === undefined) throw new Error('the viewer opened no stream');
    await interact(() => first.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(mounted.container.innerHTML).toContain('blob:daemon-a');

    painted.length = 0;
    // Daemon A's socket is not torn down until the passive effects of this same
    // commit run, so this is a late frame from a transport that no longer speaks
    // for the viewer — exactly the delivery that must not repopulate it.
    duringCommit = () => first.emit('message', new MessageEvent('message', { data: frame('page-a') }));
    await mounted.render(tree(daemonB, 'blob:daemon-b'));
    duringCommit = null;

    // Not one committed frame — not merely the settled tree — showed daemon A's
    // pixels once the viewer belonged to daemon B.
    expect(painted.length).toBeGreaterThan(0);
    expect(painted.some(html => html.includes('blob:daemon-a'))).toBe(false);
    expect(mounted.container.innerHTML).not.toContain('blob:daemon-a');
    expect(first.closes).toEqual([{ code: 1000, reason: 'viewer detached' }]);
    expect(sockets).toHaveLength(2);
    await mounted.unmount();
  });

  it('hands out the picture on screen for its own page only, and none while a page waits for its first', async () => {
    const socket = new FakeSocket();
    const handle: { current: RemoteBrowserViewerHandle | null } = { current: null };
    let made = 0;
    const socketFactory = () => socket;
    const createObjectUrl = () => {
      made += 1;
      return `blob:${String(made)}`;
    };
    const tree = (pageId: string) => (
      <RemoteBrowserViewer
        ref={handle}
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a', pageId)}
        socketFactory={socketFactory}
        createObjectUrl={createObjectUrl}
        revokeObjectUrl={() => undefined}
      />
    );
    const mounted = await mount(tree('page-a'));
    expect(handle.current?.picture('page-a')).toBeUndefined();
    await interact(() => socket.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    const picture = must(handle.current?.picture('page-a'), 'the picture on screen');
    expect(picture.type).toBe('image/jpeg');
    expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([1, 2]);
    expect(handle.current?.picture('page-b')).toBeUndefined();
    await mounted.render(tree('page-b'));
    expect(handle.current?.picture('page-a')).toBeUndefined();
    expect(handle.current?.picture('page-b')).toBeUndefined();
    await mounted.unmount();
  });

  it('commits no page A frame after page B becomes active without reconnecting', async () => {
    const sockets: FakeSocket[] = [];
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const objectUrls = ['blob:page-a', 'blob:page-b'];
    const createObjectUrl = () => objectUrls.shift() ?? 'blob:unexpected';
    const revoked: string[] = [];
    const revokeObjectUrl = (url: string) => revoked.push(url);
    const painted: string[] = [];
    const box: { container?: HTMLElement } = {};
    let duringCommit: (() => void) | null = null;
    const onCommit = () => {
      duringCommit?.();
      painted.push(box.container?.innerHTML ?? '');
    };
    const tree = (pageId: string) => (
      <CommitProbe onCommit={onCommit}>
        <RemoteBrowserViewer
          daemon={daemonA}
          scope={daemonSessionScope(daemonA, 'session-a')}
          status={running('session-a', pageId)}
          socketFactory={socketFactory}
          createObjectUrl={createObjectUrl}
          revokeObjectUrl={revokeObjectUrl}
        />
      </CommitProbe>
    );

    const mounted = await mount(tree('page-a'));
    box.container = mounted.container;
    const socket = sockets[0];
    if (socket === undefined) throw new Error('the viewer opened no stream');
    await interact(() => socket.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(mounted.container.innerHTML).toContain('blob:page-a');

    painted.length = 0;
    // Deliver another A frame during B's commit, before passive effects could
    // possibly clean anything up. Render-current filtering must reject it.
    duringCommit = () => socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
    await mounted.render(tree('page-b'));
    duringCommit = null;

    expect(painted.length).toBeGreaterThan(0);
    expect(painted.every(html => !html.includes('blob:page-a'))).toBe(true);
    expect(mounted.container.innerHTML).not.toContain('blob:page-a');
    expect(mounted.container.textContent).toContain('Waiting for the first frame');
    expect(sockets).toHaveLength(1);
    expect(socket.closes).toEqual([]);
    expect(revoked).toContain('blob:page-a');

    await interact(() => socket.emit('message', new MessageEvent('message', { data: frame('page-b') })));
    expect(mounted.container.innerHTML).toContain('blob:page-b');
    expect(sockets).toHaveLength(1);
    await mounted.unmount();
  });
});

/** The frame's on-screen box, fixed so pointer maths is arithmetic, not layout. */
const frameRect = { left: 100, top: 50, width: 320, height: 240 };

const interactive = (overrides: Record<string, unknown> = {}, options?: TestRendererOptions) => {
  const sockets: FakeSocket[] = [];
  const activity: string[] = [];
  const renderer = render(
    <RemoteBrowserViewer
      daemon={daemonA}
      scope={daemonSessionScope(daemonA, 'session-a')}
      status={running('session-a')}
      interactive
      measureFrame={() => frameRect}
      onHumanActivity={kind => activity.push(kind)}
      now={() => 1_000}
      socketFactory={() => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      }}
      createObjectUrl={() => 'blob:frame'}
      revokeObjectUrl={() => undefined}
      {...overrides}
    />,
    options,
  );
  const socket = sockets[0];
  if (socket === undefined) throw new Error('no socket was opened');
  run(() => {
    socket.readyState = 1;
    socket.emit('open', new Event('open'));
    socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
  });
  painted(renderer);
  const canvas = renderer.root.find(node => node.props.className === 'fy-remote-browser-input');
  return { renderer, socket, canvas, activity };
};

const pointerEvent = (overrides: Record<string, unknown> = {}) => ({
  clientX: 260,
  clientY: 170,
  button: 0,
  buttons: 1,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  pointerId: 1,
  pointerType: 'mouse',
  currentTarget: {
    setPointerCapture: () => undefined,
    hasPointerCapture: () => false,
    releasePointerCapture: () => undefined,
  },
  preventDefault: () => {},
  ...overrides,
});

const keyEvent = (overrides: Record<string, unknown> = {}) => ({
  key: 'a',
  code: 'KeyA',
  keyCode: 65,
  location: 0,
  repeat: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  nativeEvent: { isComposing: false },
  getModifierState: () => false,
  preventDefault: () => {},
  ...overrides,
});

/** A frame whose picture says the layout size the page had when it was taken. */
const framedAt = (pageId: string, width: number, height: number): ArrayBuffer => {
  const id = new TextEncoder().encode(pageId);
  const picture = withPictureLayout(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), { width, height });
  const bytes = new Uint8Array(7 + id.length + picture.byteLength);
  bytes.set([0x46, 0x59, 0x42, 0x46, 1, 0, id.length]);
  bytes.set(id, 7);
  bytes.set(picture, 7 + id.length);
  return bytes.buffer;
};

describe('RemoteBrowserViewer input', () => {
  /** A viewer whose pictures get numbered urls, so each one can be painted on its own; the status always says 640x480. */
  const layoutRig = () => {
    const sockets: FakeSocket[] = [];
    let made = 0;
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const createObjectUrl = () => {
      made += 1;
      return `blob:layout-${String(made)}`;
    };
    const measureFrame = () => frameRect;
    const now = () => 1_000;
    const revokeObjectUrl = () => undefined;
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        interactive
        measureFrame={measureFrame}
        now={now}
        socketFactory={socketFactory}
        createObjectUrl={createObjectUrl}
        revokeObjectUrl={revokeObjectUrl}
      />,
    );
    const socket = sockets[0];
    if (socket === undefined) throw new Error('no socket was opened');
    run(() => {
      socket.readyState = 1;
      socket.emit('open', new Event('open'));
    });
    let shown = 0;
    /** One picture arrives and is painted. */
    const paint = (data: ArrayBuffer) => {
      run(() => socket.emit('message', new MessageEvent('message', { data })));
      shown += 1;
      painted(renderer, `blob:layout-${String(shown)}`);
    };
    const canvas = () => renderer.root.find(node => node.props.className === 'fy-remote-browser-input');
    const lastInput = () =>
      JSON.parse(socket.sent.at(-1) ?? '{}') as {
        x: number;
        y: number;
        layout?: unknown;
        pageId?: string;
        kind: string;
      };
    return { renderer, socket, paint, canvas, lastInput };
  };

  it('counts a press with the layout of the picture that is painted, not the page size of the last status, and says that size', () => {
    // Arrange — the status says 640x480 (it is old); the picture on screen was taken at 320x240
    const { paint, canvas, lastInput } = layoutRig();
    paint(framedAt('page-a', 320, 240));

    // Act — a press in the middle of the 320x240 box
    run(() => canvas().props.onPointerDown(pointerEvent({ clientX: 260, clientY: 170 })));

    // Assert — counted in the picture's own 320x240, not stretched to the status's 640x480; its size goes with the input
    expect([lastInput().x, lastInput().y]).toEqual([160, 120]);
    expect(lastInput().layout).toEqual({ width: 320, height: 240 });
    expect(lastInput().pageId).toBe('page-a');
  });

  it('counts with the size of the NEWER picture as soon as it is painted, and with the old one until then', () => {
    // Arrange — a picture at 320x240 is painted
    const { renderer, socket, paint, canvas, lastInput } = layoutRig();
    paint(framedAt('page-a', 320, 240));

    // Act — a newer picture (the page was resized to 160x120) has arrived but is not painted yet; then it is
    run(() => socket.emit('message', new MessageEvent('message', { data: framedAt('page-a', 160, 120) })));
    run(() => canvas().props.onPointerDown(pointerEvent({ clientX: 260, clientY: 170, buttons: 0 })));
    const beforePaint = lastInput();
    painted(renderer, 'blob:layout-2');
    run(() => canvas().props.onPointerDown(pointerEvent({ clientX: 260, clientY: 170, buttons: 0 })));

    // Assert
    expect(beforePaint.layout).toEqual({ width: 320, height: 240 });
    expect([beforePaint.x, beforePaint.y]).toEqual([160, 120]);
    expect(lastInput().layout).toEqual({ width: 160, height: 120 });
    expect([lastInput().x, lastInput().y]).toEqual([80, 60]);
  });

  it('counts with the status size and says no layout while the picture on screen names none (an older daemon)', () => {
    // Arrange
    const { paint, canvas, lastInput } = layoutRig();
    paint(frame('page-a'));

    // Act
    run(() => canvas().props.onPointerDown(pointerEvent({ clientX: 260, clientY: 170 })));

    // Assert
    expect([lastInput().x, lastInput().y]).toEqual([320, 240]);
    expect('layout' in lastInput()).toBe(false);
  });

  it('says which page the person was looking at with every input, so the daemon can drop what is for another page', () => {
    const { socket, canvas } = interactive();
    run(() => canvas.props.onPointerDown(pointerEvent()));
    run(() => canvas.props.onPointerUp(pointerEvent({ buttons: 0 })));
    run(() => canvas.props.onPointerMove(pointerEvent({ buttons: 0 })));
    expect(socket.pages()).toEqual(['page-a', 'page-a', 'page-a']);
  });

  it('sends nothing over page A once the session moved to page B, until page B has painted, and then names page B', () => {
    // Arrange — a screen painting page A, with a handler the person is already holding
    const sockets: FakeSocket[] = [];
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const measureFrame = () => frameRect;
    const now = () => 1_000;
    const createObjectUrl = () => 'blob:frame';
    const revokeObjectUrl = () => undefined;
    const scope = daemonSessionScope(daemonA, 'session-a');
    const tree = (pageId: string) => (
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={scope}
        status={running('session-a', pageId)}
        interactive
        measureFrame={measureFrame}
        now={now}
        socketFactory={socketFactory}
        createObjectUrl={createObjectUrl}
        revokeObjectUrl={revokeObjectUrl}
      />
    );
    const renderer = render(tree('page-a'));
    const socket = sockets[0];
    if (socket === undefined) throw new Error('no socket was opened');
    run(() => {
      socket.readyState = 1;
      socket.emit('open', new Event('open'));
      socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
    });
    painted(renderer);
    const held = renderer.root.find(node => node.props.className === 'fy-remote-browser-input').props;
    run(() => held.onPointerMove(pointerEvent({ buttons: 0 })));

    // Act — the status moves to page B; a late handler fires over the cleared frame; then B's first frame arrives
    run(() => renderer.update(tree('page-b')));
    run(() => held.onPointerMove(pointerEvent({ buttons: 0 })));
    const between = socket.pages();
    run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-b') })));
    painted(renderer);
    const fresh = renderer.root.find(node => node.props.className === 'fy-remote-browser-input').props;
    run(() => fresh.onPointerMove(pointerEvent({ buttons: 0 })));

    // Assert — nothing was sent in the gap, one stream the whole time, and the first input after B painted names B
    expect(between).toEqual(['page-a']);
    expect(socket.pages()).toEqual(['page-a', 'page-b']);
    expect(sockets).toHaveLength(1);
  });

  it('sends nothing to page B while B’s first image is still loading and A is still on screen, then names B once it has painted', () => {
    // Arrange — page A painted; B's frame arrives on the same stream but the browser has not finished loading it
    const sockets: FakeSocket[] = [];
    let made = 0;
    const scope = daemonSessionScope(daemonA, 'session-a');
    // One factory and one measure for the whole test: a new function each render would re-open the stream.
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const createObjectUrl = () => {
      made += 1;
      return `blob:frame-${made}`;
    };
    const measureFrame = () => frameRect;
    const now = () => 1_000;
    const revokeObjectUrl = () => undefined;
    const tree = (pageId: string) => (
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={scope}
        status={running('session-a', pageId)}
        interactive
        measureFrame={measureFrame}
        now={now}
        socketFactory={socketFactory}
        createObjectUrl={createObjectUrl}
        revokeObjectUrl={revokeObjectUrl}
      />
    );
    const renderer = render(tree('page-a'));
    const socket = sockets[0];
    if (socket === undefined) throw new Error('no socket was opened');
    run(() => {
      socket.readyState = 1;
      socket.emit('open', new Event('open'));
      socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
    });
    painted(renderer, 'blob:frame-1');
    const surface = () => renderer.root.find(node => node.props.className === 'fy-remote-browser-input').props;
    run(() => surface().onPointerMove(pointerEvent({ buttons: 0 })));

    // Act — the status moves to B and its first frame ARRIVES; typing happens before the image has loaded
    run(() => renderer.update(tree('page-b')));
    run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-b') })));
    const before = [...socket.pages()];
    run(() => surface().onPointerMove(pointerEvent({ buttons: 0 })));
    const during = [...socket.pages()];
    painted(renderer, 'blob:frame-2');
    run(() => surface().onPointerMove(pointerEvent({ buttons: 0 })));

    // Assert — no input went out between B arriving and B painting; after it, input names B
    expect(before).toEqual(['page-a']);
    expect(during).toEqual(['page-a']);
    expect(socket.pages()).toEqual(['page-a', 'page-b']);
  });

  it('maps a click into the daemon-negotiated viewport, not the on-screen box', () => {
    const { socket, canvas, activity } = interactive();
    run(() => canvas.props.onPointerDown(pointerEvent()));
    run(() => canvas.props.onPointerUp(pointerEvent({ buttons: 0 })));
    // The frame is 320×240 on screen but the remote viewport is 640×480, so the
    // point is scaled: (260-100)/320 * 640 = 320, (170-50)/240 * 480 = 240.
    expect(socket.inputs()).toEqual([
      { kind: 'mouse', type: 'mousePressed', x: 320, y: 240, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 },
      { kind: 'mouse', type: 'mouseReleased', x: 320, y: 240, button: 'left', buttons: 0, clickCount: 1, modifiers: 0 },
    ]);
    expect(activity).toEqual(['pointer']);
  });

  it('sends the same click count on press and release for a double-click', () => {
    const { socket, canvas } = interactive();
    run(() => canvas.props.onPointerDown(pointerEvent()));
    run(() => canvas.props.onPointerUp(pointerEvent()));
    run(() => canvas.props.onPointerDown(pointerEvent()));
    run(() => canvas.props.onPointerUp(pointerEvent()));
    expect(socket.inputs().map(input => (input.kind === 'mouse' ? input.clickCount : null))).toEqual([1, 1, 2, 2]);
  });

  it('forwards moves, wheels and a cancelled pointer', () => {
    const { socket, canvas } = interactive();
    run(() => canvas.props.onPointerMove(pointerEvent({ buttons: 0 })));
    run(() => canvas.props.onWheel(pointerEvent({ deltaX: 0, deltaY: 120, buttons: 0 })));
    run(() => canvas.props.onPointerCancel(pointerEvent({ buttons: 0 })));
    const inputs = socket.inputs();
    expect(inputs[0]).toMatchObject({ type: 'mouseMoved', button: 'none', clickCount: 0 });
    expect(inputs[1]).toMatchObject({ type: 'mouseWheel', deltaY: 120, button: 'none' });
    expect(inputs[2]).toMatchObject({ type: 'mouseReleased' });
  });

  it('captures each pointer through release/cancel and requests mobile text focus on touch', () => {
    const focusRequests: string[] = [];
    const { canvas, socket } = interactive({ onTouchInputFocus: () => focusRequests.push('focus') });
    const captured = new Set<number>();
    const released: number[] = [];
    const target = {
      setPointerCapture: (pointerId: number) => captured.add(pointerId),
      hasPointerCapture: (pointerId: number) => captured.has(pointerId),
      releasePointerCapture: (pointerId: number) => {
        captured.delete(pointerId);
        released.push(pointerId);
      },
    };
    let touchPrevented = false;

    run(() =>
      canvas.props.onPointerDown(
        pointerEvent({
          currentTarget: target,
          pointerId: 7,
          pointerType: 'touch',
          preventDefault: () => {
            touchPrevented = true;
          },
        }),
      ),
    );
    expect(captured.has(7)).toBe(true);
    expect(touchPrevented).toBe(true);
    // The keyboard opens when the finger was a tap, which is known when it is lifted.
    expect(focusRequests).toEqual([]);
    run(() => canvas.props.onPointerUp(pointerEvent({ currentTarget: target, pointerId: 7, buttons: 0 })));
    expect(focusRequests).toEqual(['focus']);
    expect(captured.has(7)).toBe(false);

    run(() => canvas.props.onPointerDown(pointerEvent({ button: 2, buttons: 2, currentTarget: target, pointerId: 8 })));
    run(() =>
      canvas.props.onPointerCancel(pointerEvent({ button: -1, buttons: 0, currentTarget: target, pointerId: 8 })),
    );
    expect(released).toEqual([7, 8]);
    expect(focusRequests).toEqual(['focus']);
    expect(socket.inputs().at(-1)).toMatchObject({ type: 'mouseReleased', button: 'right' });
  });

  describe('one finger', () => {
    /** Each step is one finger event: what happened, where, and with which finger. */
    const play = (props: Record<string, unknown>, steps: [on: string, x: number, y: number, id?: number][]) => {
      const focused: string[] = [];
      const { canvas, socket } = interactive({ onTouchInputFocus: () => focused.push('focus'), ...props });
      const step = ([on, clientX, clientY, pointerId = 1]: (typeof steps)[number]) =>
        run(() =>
          canvas.props[`onPointer${on}`](
            pointerEvent({ clientX, clientY, pointerId, pointerType: 'touch', type: `pointer${on.toLowerCase()}` }),
          ),
        );
      for (const each of steps) step(each);
      const said = () =>
        socket.inputs().map(input => {
          if (input.kind !== 'mouse') return input.kind;
          const at = `${String(input.x)},${String(input.y)}`;
          return input.type === 'mouseWheel'
            ? `wheel ${String(input.deltaY)} at ${at}`
            : `${input.type.slice(5)} ${at}`;
        });
      return { said, step, focused };
    };
    // The box is 320 x 240 for a page of 640 x 480, at (100, 50): one pixel on this screen is two on the page.

    it('drawn up or down scrolls the page where it came down, and presses nothing', () => {
      const { said, focused } = play({}, [
        ['Down', 200, 200],
        ['Move', 200, 195],
        ['Move', 201, 180],
        ['Move', 230, 170],
        ['Move', 230, 190],
        ['Up', 230, 190],
      ]);
      expect(said()).toEqual(['wheel 40 at 200,300', 'wheel 20 at 200,300', 'wheel -40 at 200,300']);
      expect(focused).toEqual([]);
    });

    it('that only taps is a click, and opens the keyboard', () => {
      const { said, focused } = play({}, [
        ['Down', 200, 200],
        ['Move', 203, 204],
        ['Up', 200, 200],
      ]);
      expect(said()).toEqual(['Pressed 200,300', 'Released 200,300']);
      expect(focused).toEqual(['focus']);
    });

    it('that begins sideways is a held mouse button from where it came down, also when it turns down later', () => {
      const { said } = play({}, [
        ['Down', 200, 200],
        ['Move', 210, 202],
        ['Move', 210, 240],
        ['Up', 210, 240],
      ]);
      expect(said()).toEqual(['Pressed 200,300', 'Moved 220,304', 'Moved 220,380', 'Released 220,380']);
    });

    it('that rests is pressed and held, and is a mouse drag from then on', () => {
      jest.useFakeTimers();
      try {
        const { said, step } = play({}, [['Down', 200, 200]]);
        expect(said()).toEqual([]);
        run(() => jest.advanceTimersByTime(400));
        expect(said()).toEqual(['Pressed 200,300']);
        step(['Move', 200, 230]);
        step(['Up', 200, 230]);
        expect(said().slice(1)).toEqual(['Moved 200,360', 'Released 200,360']);
      } finally {
        jest.useRealTimers();
      }
    });

    it('joined by a second one is the mouse, and so is the second; a scroll ends there', () => {
      const both = play({}, [
        ['Down', 200, 200],
        ['Down', 300, 200, 2],
        ['Move', 200, 230],
        ['Up', 200, 230],
        ['Up', 300, 200, 2],
      ]);
      expect(both.said()).toEqual([
        'Pressed 200,300',
        'Pressed 400,300',
        'Moved 200,360',
        'Released 200,360',
        'Released 400,300',
      ]);
      const late = play({}, [
        ['Down', 200, 200],
        ['Move', 200, 180],
        ['Down', 300, 200, 2],
        ['Move', 200, 100],
        ['Up', 200, 100],
        ['Up', 300, 200, 2],
      ]);
      expect(late.said()).toEqual(['wheel 40 at 200,300', 'Pressed 400,300', 'Released 400,300']);
    });

    it('taken away by the phone presses nothing, and the next finger scrolls again', () => {
      const { said } = play({}, [
        ['Down', 200, 200],
        ['Cancel', 200, 200],
        ['Down', 200, 200],
        ['Move', 200, 180],
        ['Cancel', 200, 180],
      ]);
      expect(said()).toEqual(['wheel 40 at 200,300']);
    });

    it('is the mouse at once at 1:1, as a real mouse is everywhere', () => {
      const drag: [string, number, number][] = [
        ['Down', 200, 200],
        ['Move', 200, 230],
        ['Up', 200, 230],
      ];
      expect(play({ fit: false }, drag).said()).toEqual(['Pressed 200,300', 'Moved 200,360', 'Released 200,360']);
      const { canvas, socket } = interactive();
      for (const [on, clientX, clientY] of drag)
        run(() => canvas.props[`onPointer${on}`](pointerEvent({ clientX, clientY })));
      expect(socket.inputs()).toMatchObject([
        { type: 'mousePressed', y: 300 },
        { type: 'mouseMoved', y: 360 },
        { type: 'mouseReleased', y: 360 },
      ]);
    });
  });

  it('releases every held key when the frame loses focus', () => {
    const { socket, canvas } = interactive();
    run(() => canvas.props.onKeyDown(keyEvent({ shiftKey: true })));
    run(() => canvas.props.onKeyDown(keyEvent({ key: 'b', code: 'KeyB', keyCode: 66 })));
    run(() => canvas.props.onBlur());
    const inputs = socket.inputs();
    expect(inputs).toHaveLength(4);
    // Released newest-first, with no text and no stale modifier state.
    expect(inputs[2]).toMatchObject({ type: 'keyUp', code: 'KeyB', modifiers: 0 });
    expect(inputs[3]).toMatchObject({ type: 'keyUp', code: 'KeyA', modifiers: 0 });
    // A second blur has nothing left to release.
    run(() => canvas.props.onBlur());
    expect(socket.inputs()).toHaveLength(4);
  });

  it('releases held keys on window blur and document visibility loss', () => {
    const { socket, canvas } = interactive();
    run(() => canvas.props.onKeyDown(keyEvent()));
    run(() => window.dispatchEvent(new Event('blur')));
    expect(socket.inputs().at(-1)).toMatchObject({ type: 'keyUp', code: 'KeyA' });

    run(() => canvas.props.onKeyDown(keyEvent({ key: 'b', code: 'KeyB', keyCode: 66 })));
    const ownVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      run(() => document.dispatchEvent(new Event('visibilitychange')));
    } finally {
      if (ownVisibility === undefined) Reflect.deleteProperty(document, 'visibilityState');
      else Object.defineProperty(document, 'visibilityState', ownVisibility);
    }
    expect(socket.inputs().at(-1)).toMatchObject({ type: 'keyUp', code: 'KeyB' });
  });

  it('stops tracking a key once its own key-up has been sent', () => {
    const { socket, canvas } = interactive();
    run(() => canvas.props.onKeyDown(keyEvent()));
    run(() => canvas.props.onKeyUp(keyEvent()));
    run(() => canvas.props.onBlur());
    expect(socket.inputs()).toHaveLength(2);
  });

  it('is a keyboard-owning surface whose real focus stop is the text sink', () => {
    const { canvas, renderer } = interactive();
    const sink = renderer.root.find(node => node.props.className === 'fy-remote-browser-sink');
    expect(canvas.props['data-keyboard-capture']).toBe('');
    expect(sink.props['data-keyboard-capture']).toBe('');
    expect(sink.props.inputMode).toBe('none');
    expect(sink.props['aria-label']).toContain('Shift+Escape');
    expect(canvas.props.tabIndex).toBe(-1);
    // Focus that lands on the canvas (a click) moves to the sink so IME can run.
    run(() => canvas.props.onFocus());
    expect(sink.props.rows).toBe(1);
  });

  it('moves focus from the canvas to the sink', () => {
    let focused = 0;
    const { canvas } = interactive(
      {},
      { createNodeMock: element => (element.type === 'textarea' ? { focus: () => (focused += 1) } : null) },
    );
    run(() => canvas.props.onFocus());
    expect(focused).toBe(1);
  });

  it('sends every key the sink receives and releases them on blur', () => {
    const { socket, renderer } = interactive();
    const sink = renderer.root.find(node => node.props.className === 'fy-remote-browser-sink');
    run(() => sink.props.onKeyDown(keyEvent({ key: 'R', code: 'KeyR', keyCode: 82, shiftKey: true })));
    expect(socket.inputs()).toEqual([
      expect.objectContaining({ kind: 'key', type: 'keyDown', key: 'R', text: 'R', modifiers: 8 }),
    ]);
    run(() => sink.props.onKeyUp(keyEvent({ key: 'R', code: 'KeyR', keyCode: 82, shiftKey: true })));
    run(() => sink.props.onBlur());
    expect(socket.inputs()).toHaveLength(2);
  });

  it('reports AltGr so a layout character is typed, not run as Ctrl+Alt', () => {
    const { socket, canvas } = interactive();
    run(() =>
      canvas.props.onKeyDown(
        keyEvent({
          key: '@',
          code: 'KeyQ',
          altKey: true,
          ctrlKey: true,
          getModifierState: (name: string) => name === 'AltGraph',
        }),
      ),
    );
    expect(socket.inputs()[0]).toMatchObject({ text: '@', modifiers: 0 });
  });

  it('leaves composition and dead keys to the sink and commits the composed text as insertText', () => {
    const { socket, activity, renderer } = interactive();
    const sink = renderer.root.find(node => node.props.className === 'fy-remote-browser-sink');
    let prevented = 0;
    const keys = [
      keyEvent({ key: 'Dead', keyCode: 192 }),
      keyEvent({ key: 'a', keyCode: 229 }),
      keyEvent({ key: 'Process', keyCode: 229 }),
      keyEvent({ key: 'n', nativeEvent: { isComposing: true } }),
    ];
    for (const key of keys) run(() => sink.props.onKeyDown({ ...key, preventDefault: () => (prevented += 1) }));
    expect(prevented).toBe(0);
    expect(socket.inputs()).toEqual([]);

    const field = { value: 'é' };
    run(() => sink.props.onInput({ currentTarget: field, nativeEvent: { isComposing: true } }));
    expect(socket.inputs()).toEqual([]);
    run(() => sink.props.onCompositionEnd({ currentTarget: field, data: 'é' }));
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'é' }]);
    expect(field.value).toBe('');
    expect(activity).toEqual(['keyboard']);
  });

  it('commits text a soft keyboard typed into the sink without a usable key press', () => {
    const { socket, renderer } = interactive();
    const sink = renderer.root.find(node => node.props.className === 'fy-remote-browser-sink');
    const field = { value: '你好' };
    run(() => sink.props.onInput({ currentTarget: field, nativeEvent: { isComposing: false } }));
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: '你好' }]);
    expect(field.value).toBe('');
    // An empty value (the echo after the commit) sends nothing.
    run(() => sink.props.onInput({ currentTarget: field, nativeEvent: { isComposing: false } }));
    expect(socket.inputs()).toHaveLength(1);
  });

  it('sends a long paste as several whole text events, never splitting a character', () => {
    const { socket, canvas } = interactive();
    const text = `${'a'.repeat(7_999)}😀${'b'.repeat(10)}`;
    run(() => canvas.props.onPaste({ clipboardData: { getData: () => text }, preventDefault: () => {} }));
    const pieces = socket.inputs().map(input => (input.kind === 'insertText' ? input.text : ''));
    expect(pieces).toEqual(['a'.repeat(7_999), `😀${'b'.repeat(10)}`]);
    expect(pieces.join('')).toBe(text);
  });

  it('lets the local paste chord through so the page paste handler can run', () => {
    const { socket, canvas, activity } = interactive();
    run(() => canvas.props.onKeyDown(keyEvent({ key: 'v', code: 'KeyV', ctrlKey: true })));
    expect(socket.inputs()).toEqual([]);
    run(() => canvas.props.onPaste({ clipboardData: { getData: () => 'pasted' }, preventDefault: () => {} }));
    expect(socket.inputs()).toEqual([{ kind: 'insertText', text: 'pasted' }]);
    expect(activity).toEqual(['paste']);
    // An empty clipboard is not an input event.
    run(() => canvas.props.onPaste({ clipboardData: { getData: () => '' }, preventDefault: () => {} }));
    expect(socket.inputs()).toHaveLength(1);
  });

  it('ignores keystrokes that are still being composed by an IME', () => {
    const { socket, canvas } = interactive();
    run(() => canvas.props.onKeyDown(keyEvent({ nativeEvent: { isComposing: true } })));
    expect(socket.inputs()).toEqual([]);
  });

  it('suppresses the local context menu over the live page', () => {
    const { canvas } = interactive();
    let prevented = false;
    run(() => canvas.props.onContextMenu({ preventDefault: () => (prevented = true) }));
    expect(prevented).toBe(true);
  });

  it('drops input while the socket is not open', () => {
    const { socket, canvas } = interactive();
    run(() => {
      socket.readyState = 3;
    });
    run(() => canvas.props.onPointerDown(pointerEvent()));
    expect(socket.inputs()).toEqual([]);
  });

  it('attaches no input handlers at all when the viewer is read-only', () => {
    const sockets: FakeSocket[] = [];
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        socketFactory={() => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        }}
      />,
    );
    // No input layer is rendered at all, so there is no focus stop to reach
    // and no handler to fire on a viewer that must stay read-only.
    expect(renderer.root.findAll(node => node.props.className === 'fy-remote-browser-input')).toHaveLength(0);
    expect(sockets).toHaveLength(1);
  });

  it('falls back to the frame element when no measurement is injected', () => {
    const { socket, canvas } = interactive({ measureFrame: undefined });
    run(() => canvas.props.onPointerDown(pointerEvent()));
    // No DOM node is mounted here, so neither the image nor surface can report a
    // box; the point degrades to the origin rather than inventing a stale rect.
    expect(socket.inputs()[0]).toMatchObject({ x: 0, y: 0 });
  });

  it('keeps 1:1 image and input pixels at the scroll box top-left', () => {
    const { renderer, canvas } = interactive({ fit: false });
    const container = renderer.root.find(node => node.props.className === 'fy-remote-browser-canvas');
    const image = renderer.root.findByType('img');

    expect(container.props.style).toMatchObject({
      alignItems: 'flex-start',
      justifyContent: 'flex-start',
      overflow: 'auto',
    });
    expect(image.props.style).toMatchObject({ flex: '0 0 auto', maxHeight: 'none', maxWidth: 'none' });
    expect(canvas.props).toMatchObject({ width: 640, height: 480 });
    expect(canvas.props.style).toMatchObject({ height: 480, maxHeight: 'none', maxWidth: 'none', width: 640 });
  });

  /** A version-2 frame: how sharp it is, in quarters, in the byte after the page id's length. */
  const sharpFrame = (scale: number): ArrayBuffer => {
    const sharp = new Uint8Array(8 + 6 + 2);
    sharp.set([0x46, 0x59, 0x42, 0x46, 2, 0, 6, scale * 4]);
    sharp.set(new TextEncoder().encode('page-a'), 8);
    sharp.set([1, 2], 14);
    return sharp.buffer;
  };

  /** Pictures numbered in the order they arrive, a preload the test settles when it likes, and every URL given up. */
  const decoding = () => {
    let made = 0;
    const revoked: string[] = [];
    const preloads: { url: string; scale: number; settle: (ok: boolean) => void }[] = [];
    return {
      revoked,
      preloads,
      props: {
        createObjectUrl: () => {
          made += 1;
          return `blob:frame-${String(made)}`;
        },
        revokeObjectUrl: (url: string) => revoked.push(url),
        preloadFrame: (url: string, scale: number) =>
          new Promise<void>((resolve, reject) => {
            preloads.push({ url, scale, settle: ok => (ok ? resolve() : reject(new Error('could not decode'))) });
          }),
      },
    };
  };
  const settled = async () => await Promise.resolve().then(() => Promise.resolve());

  it('describes a picture drawn sharper than 1 by its scale, and shows it only once it is decoded, so the box never takes another size', async () => {
    const pictures = decoding();
    const { renderer, socket } = interactive({ fit: false, ...pictures.props });
    const image = () => renderer.root.findByType('img');
    // A frame at the ordinary scale needs no description and no wait: the picture is shown at its own size, as it always was.
    expect(image().props.srcSet).toBeUndefined();
    expect(pictures.preloads).toHaveLength(0);

    // A version-2 frame says how sharp it is. Until it is decoded the picture on screen is left exactly as it is.
    run(() => socket.emit('message', new MessageEvent('message', { data: sharpFrame(2) })));
    expect(pictures.preloads.map(each => [each.url, each.scale])).toEqual([['blob:frame-2', 2]]);
    expect(image().props.src).toBe('blob:frame-1');
    expect(image().props.srcSet).toBeUndefined();

    // Decoded: the image and its description change in the same render, never apart.
    await runAsync(async () => {
      pictures.preloads[0]?.settle(true);
      await settled();
    });
    expect(image().props.src).toBe('blob:frame-2');
    expect(image().props.srcSet).toBe('blob:frame-2 2x');

    // The next ordinary frame takes it back, decoded first like any change of scale.
    run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(pictures.preloads).toHaveLength(2);
    await runAsync(async () => {
      pictures.preloads[1]?.settle(true);
      await settled();
    });
    expect(image().props.src).toBe('blob:frame-3');
    expect(image().props.srcSet).toBeUndefined();
  });

  it('never shows a sharp picture after a newer frame, and gives its URL up', async () => {
    const pictures = decoding();
    const { renderer, socket } = interactive({ fit: false, ...pictures.props });
    const image = () => renderer.root.findByType('img');

    // The sharp picture is still being decoded when the next ordinary frame arrives and is shown at once
    run(() => socket.emit('message', new MessageEvent('message', { data: sharpFrame(2) })));
    run(() => socket.emit('message', new MessageEvent('message', { data: frame('page-a') })));
    expect(image().props.src).toBe('blob:frame-3');
    await runAsync(async () => {
      pictures.preloads[0]?.settle(true);
      await settled();
    });

    // Assert: still the newer one, and the old sharp one's URL is released
    expect(image().props.src).toBe('blob:frame-3');
    expect(image().props.srcSet).toBeUndefined();
    expect(pictures.revoked).toContain('blob:frame-2');
  });

  it('shows a picture whose decoding failed rather than hold the screen back', async () => {
    const pictures = decoding();
    const { renderer, socket } = interactive({ fit: false, ...pictures.props });
    run(() => socket.emit('message', new MessageEvent('message', { data: sharpFrame(2) })));
    await runAsync(async () => {
      pictures.preloads[0]?.settle(false);
      await settled();
    });
    expect(renderer.root.findByType('img').props.srcSet).toBe('blob:frame-2 2x');
  });

  it('maps Fit clicks from the displayed image rectangle, never the letterboxed container', async () => {
    const globals = globalThis as typeof globalThis & { ResizeObserver?: unknown };
    const previousResizeObserver = globals.ResizeObserver;
    let observeResize: ResizeObserverCallback | undefined;
    class StubResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observeResize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globals.ResizeObserver = StubResizeObserver;
    const socket = new FakeSocket();
    const mounted = await mount(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        interactive
        fit
        socketFactory={() => socket}
        createObjectUrl={() => 'blob:fit-frame'}
        revokeObjectUrl={() => undefined}
      />,
    );
    await interact(() => {
      socket.readyState = 1;
      socket.emit('open', new Event('open'));
      socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
    });

    const container = mounted.container.querySelector<HTMLElement>('.fy-remote-browser-canvas');
    const image = mounted.container.querySelector<HTMLImageElement>('img[alt="Live remote browser frame"]');
    const surface = mounted.container.querySelector<HTMLCanvasElement>('.fy-remote-browser-input');
    if (container === null || image === null || surface === null) throw new Error('the fitted frame was not mounted');

    // A real layout reports a 320x240 image centered inside an 800x400 box.
    // Drive the image's load seam after installing those DOM facts so the
    // transparent surface is positioned from the actual letterboxed rectangle.
    expect(container.style.display).toBe('flex');
    expect(surface.width).toBe(640);
    expect(surface.height).toBe(480);

    const rect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({
        bottom: top + height,
        height,
        left,
        right: left + width,
        top,
        width,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    container.getBoundingClientRect = () => rect(0, 0, 800, 400);
    image.getBoundingClientRect = () => rect(240, 80, 320, 240);
    await interact(() => image.dispatchEvent(new Event('load')));
    expect(surface.style.inset).toBe('auto');
    expect(surface.style.left).toBe('240px');
    expect(surface.style.top).toBe('80px');
    expect(surface.style.width).toBe('320px');
    expect(surface.style.height).toBe('240px');
    // Container/image resizes use the same measured rectangle seam; exercise
    // the observer callback rather than trusting the one-time image load.
    await interact(() => observeResize?.([], {} as ResizeObserver));

    // Keep coordinate conversion independently defensive: if a host stylesheet
    // regressed the canvas to the container, this off-centre point would map to
    // (256, 168), not the image-relative (160, 120).
    surface.getBoundingClientRect = () => rect(0, 0, 800, 400);
    surface.setPointerCapture = () => undefined;
    surface.hasPointerCapture = () => false;
    surface.releasePointerCapture = () => undefined;

    await interact(() =>
      surface.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
          buttons: 1,
          clientX: 320,
          clientY: 140,
          pointerId: 9,
          pointerType: 'mouse',
        }),
      ),
    );
    expect(socket.inputs().at(-1)).toMatchObject({ type: 'mousePressed', x: 160, y: 120 });
    await mounted.unmount();
    if (previousResizeObserver === undefined) Reflect.deleteProperty(globals, 'ResizeObserver');
    else globals.ResizeObserver = previousResizeObserver;
  });

  it('places the pointer from where the picture really is when it is drawn larger than its size to fill the panel', async () => {
    const globals = globalThis as typeof globalThis & { ResizeObserver?: unknown };
    const previousResizeObserver = globals.ResizeObserver;
    Reflect.deleteProperty(globals, 'ResizeObserver');
    const socket = new FakeSocket();
    const mounted = await mount(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        interactive
        fit
        socketFactory={() => socket}
        createObjectUrl={() => 'blob:fit-frame'}
        revokeObjectUrl={() => undefined}
      />,
    );
    try {
      await interact(() => {
        socket.readyState = 1;
        socket.emit('open', new Event('open'));
        socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
      });
      const container = must(
        mounted.container.querySelector<HTMLElement>('.fy-remote-browser-canvas'),
        'the container',
      );
      const image = must(
        mounted.container.querySelector<HTMLImageElement>('img[alt="Live remote browser frame"]'),
        'the image',
      );
      const surface = must(
        mounted.container.querySelector<HTMLCanvasElement>('.fy-remote-browser-input'),
        'the surface',
      );
      const rect = (left: number, top: number, width: number, height: number): DOMRect =>
        ({
          bottom: top + height,
          height,
          left,
          right: left + width,
          top,
          width,
          x: left,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;
      // The image element fills its 800x400 panel; the picture is 320x240 (4:3), so it covers 533.3x400 in the middle, scaled up from 320x240.
      container.getBoundingClientRect = () => rect(0, 0, 800, 400);
      image.getBoundingClientRect = () => rect(0, 0, 800, 400);
      Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 320 });
      Object.defineProperty(image, 'naturalHeight', { configurable: true, value: 240 });
      await interact(() => image.dispatchEvent(new Event('load')));
      expect(Number.parseFloat(surface.style.left)).toBeCloseTo(133.33, 1);
      expect(Number.parseFloat(surface.style.width)).toBeCloseTo(533.33, 1);
      expect(surface.style.top).toBe('0px');
      expect(surface.style.height).toBe('400px');

      surface.setPointerCapture = () => undefined;
      surface.hasPointerCapture = () => false;
      surface.releasePointerCapture = () => undefined;
      // The middle of the picture is the middle of the page (640x480), and its top-left corner is the page's.
      for (const [clientX, clientY, x, y] of [
        [400, 200, 320, 240],
        [133.34, 0, 0, 0],
      ] as const) {
        await interact(() =>
          surface.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              button: 0,
              buttons: 1,
              clientX,
              clientY,
              pointerId: 3,
              pointerType: 'mouse',
            }),
          ),
        );
        const sent = socket.inputs().at(-1);
        expect(sent).toMatchObject({ type: 'mousePressed' });
        expect((sent as { x: number }).x).toBeCloseTo(x, 0);
        expect((sent as { y: number }).y).toBeCloseTo(y, 0);
      }
    } finally {
      await mounted.unmount();
      if (previousResizeObserver !== undefined) globals.ResizeObserver = previousResizeObserver;
    }
  });
});

describe('RemoteBrowserViewer fit without a ResizeObserver', () => {
  it('re-pins the input surface to the displayed image on a window resize', async () => {
    const globals = globalThis as typeof globalThis & { ResizeObserver?: unknown };
    const previousResizeObserver = globals.ResizeObserver;
    Reflect.deleteProperty(globals, 'ResizeObserver');
    const socket = new FakeSocket();
    const mounted = await mount(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        interactive
        fit
        socketFactory={() => socket}
        createObjectUrl={() => 'blob:fit-frame'}
        revokeObjectUrl={() => undefined}
      />,
    );
    try {
      await interact(() => {
        socket.readyState = 1;
        socket.emit('open', new Event('open'));
        socket.emit('message', new MessageEvent('message', { data: frame('page-a') }));
      });
      const container = must(
        mounted.container.querySelector<HTMLElement>('.fy-remote-browser-canvas'),
        'the frame container',
      );
      const image = must(
        mounted.container.querySelector<HTMLImageElement>('img[alt="Live remote browser frame"]'),
        'the frame image',
      );
      const surface = must(
        mounted.container.querySelector<HTMLCanvasElement>('.fy-remote-browser-input'),
        'the input surface',
      );
      const rect = (left: number, top: number, width: number, height: number): DOMRect =>
        ({
          bottom: top + height,
          height,
          left,
          right: left + width,
          top,
          width,
          x: left,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;
      container.getBoundingClientRect = () => rect(0, 0, 800, 400);
      image.getBoundingClientRect = () => rect(240, 80, 320, 240);
      await interact(() => window.dispatchEvent(new Event('resize')));
      expect(surface.style.left).toBe('240px');
      expect(surface.style.top).toBe('80px');
      expect(surface.style.width).toBe('320px');
      expect(surface.style.height).toBe('240px');

      image.getBoundingClientRect = () => rect(120, 40, 560, 320);
      await interact(() => window.dispatchEvent(new Event('resize')));
      expect(surface.style.left).toBe('120px');
      expect(surface.style.width).toBe('560px');
    } finally {
      await mounted.unmount();
      if (previousResizeObserver !== undefined) globals.ResizeObserver = previousResizeObserver;
    }
  });
});

describe('RemoteBrowserViewer while the page is hidden', () => {
  const setPageVisibility = (state: 'hidden' | 'visible'): void => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    run(() => document.dispatchEvent(new Event('visibilitychange')));
  };

  it('closes its stream when the document is hidden and opens a fresh one when it is shown', () => {
    const sockets: FakeSocket[] = [];
    const renderer = render(
      <RemoteBrowserViewer
        daemon={daemonA}
        scope={daemonSessionScope(daemonA, 'session-a')}
        status={running('session-a')}
        socketFactory={() => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        }}
      />,
    );
    expect(sockets).toHaveLength(1);

    try {
      // Frames for a page nobody can see are still metered on a relay, so none are asked for.
      setPageVisibility('hidden');
      expect(sockets[0]?.closes).toEqual([{ code: 1000, reason: 'viewer detached' }]);
      expect(sockets).toHaveLength(1);
      expect(JSON.stringify(renderer.toJSON())).toContain('Display idle');

      setPageVisibility('visible');
      expect(sockets).toHaveLength(2);
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
    run(() => renderer.unmount());
  });
});

/**
 * A picture that is still being decoded when the page, the socket or the viewer it belongs to ends can no longer draw, bind input, set
 * "live" or clear an error; and pictures that arrive faster than they decode keep advancing the screen. Every case holds a decode open
 * across the change and goes through the viewer's own message path.
 */
describe('RemoteBrowserViewer pictures that wait to be decoded', () => {
  /** A version-2 frame of `pageId` at `scale` (in quarters, after the page id's length byte). */
  const pictureOf = (pageId: string, scale: number): ArrayBuffer => {
    const id = new TextEncoder().encode(pageId);
    const bytes = new Uint8Array(8 + id.length + 2);
    bytes.set([0x46, 0x59, 0x42, 0x46, 2, 0, id.length, scale * 4]);
    bytes.set(id, 8);
    bytes.set([1, 2], 8 + id.length);
    return bytes.buffer;
  };
  const arrive = (socket: FakeSocket, data: ArrayBuffer) =>
    run(() => socket.emit('message', new MessageEvent('message', { data })));
  const settled = async () => await Promise.resolve().then(() => Promise.resolve());

  /** Pictures numbered in arrival order, a preload each test settles when it likes, every URL created and every URL given up. */
  function rig(overrides: Record<string, unknown> = {}) {
    const sockets: FakeSocket[] = [];
    const created: string[] = [];
    const revoked: string[] = [];
    const preloads: { url: string; settle: (ok: boolean) => void }[] = [];
    const states: string[] = [];
    // Stable across renders: a new function each time would be a new transport and reconnect the display
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const createObjectUrl = () => {
      created.push(`blob:p${String(created.length + 1)}`);
      return created.at(-1) ?? '';
    };
    const revokeObjectUrl = (url: string) => revoked.push(url);
    const preloadFrame = async (url: string) =>
      await new Promise<void>(resolve => {
        preloads.push({ url, settle: () => resolve() });
      });
    const onDisplayStateChange = (state: string) => states.push(state);
    const element = (pageId: string, daemon: DaemonConnection = daemonA) => (
      <RemoteBrowserViewer
        daemon={daemon}
        scope={daemonSessionScope(daemon, 'session-a')}
        status={running('session-a', pageId)}
        interactive
        measureFrame={() => frameRect}
        reconnectAfterMs={60_000}
        socketFactory={socketFactory}
        createObjectUrl={createObjectUrl}
        revokeObjectUrl={revokeObjectUrl}
        preloadFrame={preloadFrame}
        onDisplayStateChange={onDisplayStateChange}
        {...overrides}
      />
    );
    const renderer = render(element('page-a'));
    const socket = sockets[0];
    if (socket === undefined) throw new Error('no socket was opened');
    run(() => {
      socket.readyState = 1;
      socket.emit('open', new Event('open'));
    });
    arrive(socket, frame('page-a'));
    const image = () => renderer.root.findAllByType('img')[0];
    const settle = async (index: number) =>
      await runAsync(async () => {
        preloads[index]?.settle(true);
        await settled();
      });
    return { renderer, socket, sockets, created, revoked, preloads, states, element, image, settle };
  }

  it('draws nothing of the old page, binds no input to it and gives its URL up at once when the page switches under a decode', async () => {
    const { renderer, socket, element, image, preloads, revoked, settle } = rig();
    arrive(socket, pictureOf('page-a', 2));
    expect(preloads.map(each => each.url)).toEqual(['blob:p2']);

    // The page switches on the same socket while page A's sharp picture is still decoding
    run(() => renderer.update(element('page-b')));
    expect(revoked).toContain('blob:p2');
    await settle(0);

    // It neither draws under B nor binds input to A: nothing is painted until B's own first frame
    expect(JSON.stringify(renderer.toJSON())).not.toContain('blob:p2');
    expect(image()).toBeUndefined();
    arrive(socket, frame('page-b'));
    expect(image()?.props.src).toBe('blob:p3');
    expect(revoked.filter(url => url === 'blob:p2')).toHaveLength(1);
  });

  it('cannot set "live" or clear the reason after the socket closed under a decode', async () => {
    const { renderer, socket, states, preloads, revoked, settle } = rig();
    arrive(socket, pictureOf('page-a', 2));
    run(() => socket.emit('close', new CloseEvent('close', { code: 1006 })));
    expect(states.at(-1)).toBe('disconnected');
    expect(revoked).toContain('blob:p2');

    await settle(0);

    expect(preloads).toHaveLength(1);
    expect(states.at(-1)).toBe('disconnected');
    expect(JSON.stringify(renderer.toJSON())).toContain('Remote display disconnected; reconnecting…');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('blob:p2');
  });

  it('gives a decode up when the viewer is re-scoped to another connection, and when it unmounts', async () => {
    const { renderer, socket, sockets, element, revoked, settle } = rig();
    arrive(socket, pictureOf('page-a', 2));

    // Re-scoped: the old socket's picture is released at once and a late finish draws nothing under the new connection
    run(() => renderer.update(element('page-a', daemonB)));
    expect(revoked).toContain('blob:p2');
    await settle(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('blob:p2');

    // Unmounted with a decode held open: its URL is given up then, and exactly once
    const next = sockets[1];
    if (next === undefined) throw new Error('no second socket');
    run(() => {
      next.readyState = 1;
      next.emit('open', new Event('open'));
    });
    arrive(next, pictureOf('page-a', 2));
    const before = revoked.filter(url => url === 'blob:p3').length;
    run(() => renderer.unmount());
    expect(before).toBe(0);
    expect(revoked.filter(url => url === 'blob:p3')).toHaveLength(1);
    await settle(1);
    expect(revoked.filter(url => url === 'blob:p3')).toHaveLength(1);
  });

  it('keeps advancing the picture when frames arrive faster than they decode, with one decode running and nothing leaked', async () => {
    const { socket, created, revoked, preloads, image, settle } = rig();
    // The page is sharp (2x) on screen
    arrive(socket, pictureOf('page-a', 2));
    await settle(0);
    expect(image()?.props.src).toBe('blob:p2');

    // The page moves: a 1x frame every "tick", each decode takes three ticks
    let done = 1;
    const shown: string[] = [];
    for (let tick = 0; tick < 30; tick += 1) {
      arrive(socket, frame('page-a'));
      // At most one decode is ever running; the others wait as ONE picture
      expect(preloads.length - done).toBeLessThanOrEqual(1);
      if (tick % 3 === 2 && preloads.length > done) {
        await settle(done);
        done += 1;
      }
      shown.push(String(image()?.props.src));
      // Nothing leaks: the picture on screen, the one decoding and the one waiting are the only live URLs
      expect(created.length - revoked.length).toBeLessThanOrEqual(3);
    }

    // The screen moved on from the sharp picture (it did not freeze on it) and kept changing
    expect(shown.at(-1)).not.toBe('blob:p2');
    expect(new Set(shown).size).toBeGreaterThan(5);
  });

  /** The daemon says that a page's live picture stopped. */
  const stops = (socket: FakeSocket, pageId = 'page-a') =>
    run(() =>
      socket.emit('message', new MessageEvent('message', { data: JSON.stringify({ pictureStopped: pageId }) })),
    );
  const cover = (renderer: ReturnType<typeof render>) =>
    renderer.root.findAll(node => node.type === 'div' && node.props['data-remote-browser-stopped'] !== undefined)[0];
  const surface = (renderer: ReturnType<typeof render>) =>
    renderer.root.findAll(node => node.props.className === 'fy-remote-browser-input');

  it('covers the picture and says that it stopped, lets no input through, and takes it back when a picture comes', async () => {
    const handle: { current: RemoteBrowserViewerHandle | null } = { current: null };
    const { renderer, socket, states, image, settle } = rig({ ref: handle, onReloadPicture: async () => true });
    painted(renderer, 'blob:p1');
    run(() => handle.current?.sendKey({ ...plainKey, key: 'Shift', code: 'ShiftLeft', keyCode: 16 }, 'keyDown'));
    arrive(socket, pictureOf('page-a', 2));
    expect(cover(renderer)).toBeUndefined();
    expect(surface(renderer)).toHaveLength(1);

    stops(socket);

    // What was held is let go of; after that nothing is typed into or clicked on a page nobody can see
    expect(socket.inputs().map(input => ('type' in input ? input.type : input.kind))).toEqual(['keyDown', 'keyUp']);
    expect(text(must(cover(renderer), 'the cover'))).toBe(
      'The live picture stopped.The page keeps changing or does not answer, so it could not be checked for passwords.Reload it',
    );
    expect(states.at(-1)).toBe('stopped');
    expect(surface(renderer)).toHaveLength(0);
    // The picture that was still being decoded is older than the word, and an old image loading late paints nothing
    await settle(0);
    painted(renderer, 'blob:p1');
    expect(cover(renderer)).toBeDefined();
    run(() => expect(handle.current?.insertText('secret')).toBe(false));
    expect(socket.sent).toHaveLength(2);

    arrive(socket, frame('page-a'));
    expect(cover(renderer)).toBeUndefined();
    expect(states.at(-1)).toBe('live');
    painted(renderer, String(image()?.props.src));
    run(() => expect(handle.current?.insertText('again')).toBe(true));
  });

  it('forgets a finger that was down when the picture stopped, so the next one scrolls', () => {
    const handle: { current: RemoteBrowserViewerHandle | null } = { current: null };
    const { renderer, socket, image } = rig({ ref: handle, measureFrame: () => frameRect });
    painted(renderer, 'blob:p1');
    const finger = (on: 'Down' | 'Move', clientY: number, pointerId: number) =>
      run(() =>
        surface(renderer)[0]?.props[`onPointer${on}`](pointerEvent({ clientY, pointerId, pointerType: 'touch' })),
      );
    finger('Down', 200, 1);
    expect(handle.current?.pointerHeld()).toBe(true);
    stops(socket);
    expect(handle.current?.pointerHeld()).toBe(false);

    arrive(socket, frame('page-a'));
    painted(renderer, String(image()?.props.src));
    finger('Down', 200, 2);
    finger('Move', 180, 2);
    expect(socket.inputs().at(-1)).toMatchObject({ type: 'mouseWheel', deltaY: 40 });
  });

  it('never presses for a resting finger whose surface went away: nobody would hear it lifted', () => {
    jest.useFakeTimers();
    try {
      for (const gone of ['the picture stopped', 'read only'] as const) {
        const props = { interactive: true };
        const { renderer, socket, element } = rig(props);
        painted(renderer, 'blob:p1');
        run(() =>
          surface(renderer)[0]?.props.onPointerDown(pointerEvent({ clientY: 200, pointerId: 1, pointerType: 'touch' })),
        );
        if (gone === 'the picture stopped') stops(socket);
        else {
          props.interactive = false;
          run(() => renderer.update(element('page-a')));
        }
        expect(surface(renderer), gone).toHaveLength(0);
        run(() => jest.advanceTimersByTime(500));
        expect(socket.inputs(), gone).toEqual([]);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('asks once for a press, and offers the button again when it stopped again or the ask did not get there', async () => {
    const asked: ((there: boolean) => void)[] = [];
    const { renderer, socket } = rig({
      onReloadPicture: async () => await new Promise<boolean>(resolve => asked.push(resolve)),
    });
    stops(socket);
    const button = () => must(cover(renderer), 'the cover').findByType('button');
    const press = () => run(() => button().props.onClick());

    // It is being asked for: a second press asks nothing, and the answer alone does not bring the button back
    press();
    press();
    expect(asked).toHaveLength(1);
    expect(button().props.disabled).toBe(true);
    await runAsync(async () => asked[0]?.(true));
    expect(button().props.disabled).toBe(true);

    // The word that it stopped again does
    stops(socket);
    expect(button().props.disabled).toBe(false);

    // And so does an ask that did not get there
    press();
    await runAsync(async () => asked[1]?.(false));
    expect(button().props.disabled).toBe(false);
    expect(asked).toHaveLength(2);
  });

  it('says it to a viewer who has no picture yet, only for the page on screen, and never over a lost stream', async () => {
    const { renderer, socket, sockets, element } = rig({ reconnectAfterMs: 1 });
    // Another page's picture stopped: this one goes on, input too
    painted(renderer, 'blob:p1');
    stops(socket, 'page-b');
    expect(cover(renderer)).toBeUndefined();
    expect(surface(renderer)).toHaveLength(1);
    // A picture of the page on screen does not take the other page's word back
    arrive(socket, frame('page-a'));
    run(() => renderer.update(element('page-b')));
    expect(cover(renderer)).toBeDefined();
    run(() => renderer.update(element('page-a')));
    arrive(socket, frame('page-b'));
    run(() => renderer.update(element('page-b')));
    expect(cover(renderer)).toBeUndefined();

    // The stream is lost: that is what is said, and the next stream starts with a clean slate
    stops(socket, 'page-b');
    expect(cover(renderer)).toBeDefined();
    run(() => socket.emit('close', new CloseEvent('close', { code: 1006 })));
    expect(cover(renderer)).toBeUndefined();
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 5)));
    const next = must(sockets[1], 'the next stream');
    run(() => {
      next.readyState = 1;
      next.emit('open', new Event('open'));
    });
    expect(cover(renderer)).toBeUndefined();
    stops(next, 'page-b');
    expect(cover(renderer)).toBeDefined();
    // Without a way to ask there is no button to press
    expect(must(cover(renderer), 'the cover').findAllByType('button')).toHaveLength(0);
  });
});

describe('RemoteBrowserViewer a picture that arrives before the status names its page', () => {
  /** A viewer on page A with no picture yet; every picture's URL is numbered in the order one is made for the screen. */
  function early() {
    const sockets: FakeSocket[] = [];
    const created: string[] = [];
    const socketFactory = () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    };
    const createObjectUrl = () => {
      created.push(`blob:early-${String(created.length + 1)}`);
      return created.at(-1) ?? '';
    };
    const revokeObjectUrl = () => undefined;
    const measureFrame = () => frameRect;
    const tree = (pageId: string, daemon: DaemonConnection = daemonA) => (
      <RemoteBrowserViewer
        daemon={daemon}
        scope={daemonSessionScope(daemon, 'session-a')}
        status={running('session-a', pageId)}
        interactive
        measureFrame={measureFrame}
        now={() => 1_000}
        socketFactory={socketFactory}
        createObjectUrl={createObjectUrl}
        revokeObjectUrl={revokeObjectUrl}
      />
    );
    const renderer = render(tree('page-a'));
    const open = (index: number): FakeSocket => {
      const socket = sockets[index];
      if (socket === undefined) throw new Error('no socket was opened');
      run(() => {
        socket.readyState = 1;
        socket.emit('open', new Event('open'));
      });
      return socket;
    };
    const arrive = (socket: FakeSocket, pageId: string) =>
      run(() => socket.emit('message', new MessageEvent('message', { data: frame(pageId) })));
    const waiting = () => text(renderer.root).includes('Waiting for the first frame');
    return { renderer, sockets, created, tree, open, arrive, waiting };
  }

  it('shows the picture once the status names its page, and input still waits for it to be painted', () => {
    const { renderer, created, tree, open, arrive, waiting } = early();
    const socket = open(0);

    // Act — page B's picture arrives while the status still names A: nothing is shown, then the status names B
    arrive(socket, 'page-b');
    expect(waiting()).toBe(true);
    expect(created).toEqual([]);
    run(() => renderer.update(tree('page-b')));

    // Assert — it is on screen with no second picture from the daemon, and a person's input names no page until it has painted
    expect(created).toEqual(['blob:early-1']);
    expect(waiting()).toBe(false);
    for (const surface of renderer.root.findAll(node => node.props.className === 'fy-remote-browser-input'))
      run(() => surface.props.onPointerMove(pointerEvent({ buttons: 0 })));
    expect(socket.pages()).toEqual([]);
    painted(renderer, 'blob:early-1');
    const surface = renderer.root.find(node => node.props.className === 'fy-remote-browser-input').props;
    run(() => surface.onPointerMove(pointerEvent({ buttons: 0 })));
    expect(socket.pages()).toEqual(['page-b']);
  });

  it('keeps only the newest early picture', () => {
    const { renderer, created, tree, open, arrive, waiting } = early();
    const socket = open(0);
    arrive(socket, 'page-b');
    arrive(socket, 'page-c');
    run(() => renderer.update(tree('page-c')));
    expect(created).toEqual(['blob:early-1']);
    expect(waiting()).toBe(false);
  });

  it('gives an early picture up when the status names another page, and never shows it for that one', () => {
    const { renderer, created, tree, open, arrive, waiting } = early();
    const socket = open(0);
    arrive(socket, 'page-b');
    run(() => renderer.update(tree('page-c')));
    expect(waiting()).toBe(true);
    run(() => renderer.update(tree('page-b')));
    // B is named after C was: the early picture of B is gone, so B waits for a picture of its own.
    expect(waiting()).toBe(true);
    expect(created).toEqual([]);
    arrive(socket, 'page-b');
    expect(waiting()).toBe(false);
    expect(created).toEqual(['blob:early-1']);
  });

  it('gives an early picture up on a new connection', () => {
    const { renderer, sockets, created, tree, open, arrive, waiting } = early();
    arrive(open(0), 'page-b');
    run(() => renderer.update(tree('page-a', daemonB)));
    expect(sockets).toHaveLength(2);
    open(1);
    run(() => renderer.update(tree('page-b', daemonB)));
    expect(waiting()).toBe(true);
    expect(created).toEqual([]);
  });
  it('a held picture does not take back “the picture stopped” for its page', () => {
    const { renderer, tree, open, arrive } = early();
    const socket = open(0);
    arrive(socket, 'page-b');
    run(() =>
      socket.emit('message', new MessageEvent('message', { data: JSON.stringify({ pictureStopped: 'page-b' }) })),
    );
    run(() => renderer.update(tree('page-b')));
    expect(text(renderer.root)).toContain('The live picture stopped.');
  });

  it('a held picture does not mark a stream the daemon refused (1008) live, nor take its reason and passkey button away', () => {
    const { renderer, tree, open, arrive } = early();
    const socket = open(0);
    arrive(socket, 'page-b');
    run(() => socket.emit('close', new CloseEvent('close', { code: 1008, reason: 'grant_step_up_required' })));
    expect(renderer.root.findAll(node => node.props['data-remote-browser-confirm'] === '').length).toBeGreaterThan(0);
    run(() => renderer.update(tree('page-b')));
    expect(renderer.root.findAll(node => node.props['data-remote-browser-confirm'] === '').length).toBeGreaterThan(0);
    expect(renderer.root.findAll(node => node.props['data-display-state'] === 'disconnected').length).toBeGreaterThan(
      0,
    );
  });

  it('a held picture is not drawn as live after the page closed (1000)', () => {
    const { renderer, created, tree, open, arrive } = early();
    const socket = open(0);
    arrive(socket, 'page-b');
    run(() => socket.emit('close', new CloseEvent('close', { code: 1000, reason: 'the page closed' })));
    run(() => renderer.update(tree('page-b')));
    expect(created).toEqual([]);
    expect(renderer.root.findAll(node => node.props['data-display-state'] === 'connecting').length).toBeGreaterThan(0);
  });

  it('a held picture is not shown on a dropped stream (1006), nor after the reconnect', () => {
    const { renderer, created, tree, open, arrive } = early();
    const socket = open(0);
    arrive(socket, 'page-b');
    run(() => socket.emit('close', new CloseEvent('close', { code: 1006 })));
    run(() => renderer.update(tree('page-b')));
    expect(created).toEqual([]);
  });
});
