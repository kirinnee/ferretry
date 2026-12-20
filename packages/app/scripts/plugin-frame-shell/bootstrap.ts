/**
 * THE PLUGIN FRAME'S BOOTSTRAP — the only script `plugin-frame.html` runs (docs/code-plugins.md, docs/security.md §
 * Plugins from a daemon).
 *
 * THIS SHELL RUNS CODE A DAEMON SERVED: the client half of a plugin that is not part of the signed app. It is the same
 * frame kind as the MCP Apps shell (`mcp-app-shell/bootstrap.ts`) and copies its boundary: an opaque origin
 * (`sandbox="allow-scripts"` in the parent and `sandbox allow-scripts` in the response header, no `allow-same-origin`),
 * `default-src 'none'`, `connect-src 'none'`, no forms, popups, modals, downloads or top navigation. It holds NO device
 * key, session, token or daemon address: the parent sends the half's code as DATA over a `MessagePort` after proving this
 * document by `event.source`, and every request the half makes leaves as a message the PARENT's gate allow-lists.
 *
 * WHAT IT ADDS to that kind is a host: it imports the half (one built file) from a `blob:` URL the policy admits, calls
 * the half's own `build({ manifest, client })` with a client backed by the port, and mounts one panel with the shell's own
 * copy of React (`globalThis.fyFrame.react`: a half that bundled React of its own may draw only components without hooks).
 *
 * WHAT IT DOES NOT CLOSE, stated rather than implied (docs/fy-render.md gap 1): script in an opaque frame can still
 * navigate the frame, prerender and open WebRTC. The parent tears the frame down on a second `load`; deleting the RTC
 * constructors below removes the easy spelling and is a speed bump, no more. Half code shares this realm, so nothing in
 * this file is a gate: the parent is.
 *
 * INTRINSICS ARE CAPTURED FIRST, while they are still the platform's.
 */
import * as React from 'react';
import { type ComponentType, Component, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { admittedFyRenderHtmlTokens } from '../../src/fy-render/html-kit.ts';
import type { Described } from '../../src/loading/wall-wire.ts';

type Paint = { readonly scheme: 'dark' | 'light'; readonly tokens: Readonly<Record<string, string>> };
type Load = {
  readonly kind: 'load';
  readonly pluginId: string;
  readonly source: string;
  readonly paint: Paint;
  readonly mode: 'describe' | 'mount';
  readonly panel?: string;
  readonly subject?: string;
};
type Incoming =
  | Load
  | { readonly kind: 'paint'; readonly paint: Paint }
  | { readonly kind: 'subject'; readonly subject: string | undefined }
  | { readonly kind: 'response'; readonly id: number; readonly status: number; readonly body: unknown }
  | { readonly kind: 'event'; readonly event: string; readonly payload: unknown };

interface Half {
  readonly manifest: {
    readonly title?: string;
    readonly ui?: { readonly panels?: readonly { id: string; slot: string; order: number }[] };
  };
  readonly build?: (context: { manifest: unknown; client: unknown }) => {
    readonly panels?: Readonly<Record<string, ComponentType<{ subject?: string }>>>;
  };
  readonly skeleton?: boolean;
}

(() => {
  const parentWindow: Window = window.parent;
  const postToParent = window.parent.postMessage.bind(window.parent);
  const listen = window.addEventListener.bind(window);
  const unlisten = window.removeEventListener.bind(window);
  const Channel = MessageChannel;
  const root = document.documentElement;
  const setRootProperty = root.style.setProperty.bind(root.style);
  const body = document.body;
  const every = setInterval.bind(window);
  const importModule = (url: string): Promise<{ default?: unknown }> => import(/* @vite-ignore */ url);
  const makeBlob = (text: string): string => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  const revoke = URL.revokeObjectURL.bind(URL);

  // The easy spellings of an egress the policy does not close (a speed bump, not a boundary).
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription'])
    try {
      Reflect.deleteProperty(window, name);
    } catch {
      // not deletable here
    }

  let port: MessagePort | null = null;
  let consumed = false;
  let nextRequest = 0;
  const pending = new Map<number, (answer: { status: number; body: unknown }) => void>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let subjectListener: ((subject: string | undefined) => void) | undefined;
  let announcer: ReturnType<typeof setInterval> | null = null;

  const send = (message: unknown): void => port?.postMessage(message);

  /** Paint: scheme and design-token values only. A name or value that is not that is dropped, never applied. */
  const apply = (paint: Paint): void => {
    root.style.colorScheme = paint.scheme;
    root.dataset.theme = paint.scheme;
    // The kit's ONE admission rule, the same the interactive fy-render shell applies to every token it is sent.
    for (const [name, value] of admittedFyRenderHtmlTokens(paint.tokens)) setRootProperty(`--${name}`, value);
  };

  const fillPath = (template: string, params: Readonly<Record<string, string>> = {}): string =>
    template.replace(/:([A-Za-z][A-Za-z0-9_]*)/gu, (_, name: string) => {
      const value = params[name];
      if (value === undefined) throw new TypeError(`route ${template} needs the parameter "${name}"`);
      if (value === '.' || value === '..' || value.includes('/'))
        throw new TypeError(`route ${template}: bad parameter "${name}"`);
      return encodeURIComponent(value);
    });

  /** One request over the port; the PARENT decides whether it goes. */
  const request = (
    method: string,
    path: string,
    init: { query?: unknown; body?: unknown },
  ): Promise<{ status: number; body: unknown }> =>
    new Promise(resolve => {
      const id = nextRequest++;
      pending.set(id, resolve);
      send({
        kind: 'request',
        id,
        method,
        path,
        ...(init.query === undefined ? {} : { query: init.query }),
        ...(init.body === undefined ? {} : { body: init.body }),
      });
    });

  class CallError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = 'DaemonCallError';
    }
  }

  /** The `PluginClient` the half is built with: the port is the whole of what it can reach. */
  const client = {
    call: async (route: string, init: { params?: Record<string, string>; query?: unknown; body?: unknown } = {}) => {
      const space = route.indexOf(' ');
      const answer = await request(route.slice(0, space), fillPath(route.slice(space + 1), init.params), init);
      if (answer.status >= 400 || answer.status === 0) {
        const detail = (answer.body ?? {}) as { code?: unknown; error?: unknown };
        throw new CallError(
          answer.status,
          typeof detail.code === 'string' ? detail.code : `http_${answer.status}`,
          typeof detail.error === 'string' ? detail.error : 'The request did not complete.',
        );
      }
      return answer.body;
    },
    callWithStatus: async (
      route: string,
      init: { params?: Record<string, string>; query?: unknown; body?: unknown } = {},
    ) => {
      const space = route.indexOf(' ');
      const answer = await request(route.slice(0, space), fillPath(route.slice(space + 1), init.params), init);
      if (answer.status >= 400 || answer.status === 0)
        throw new CallError(answer.status, `http_${answer.status}`, 'The request did not complete.');
      return answer;
    },
    subscribe: (
      event: { name: string; schema?: { safeParse?: (value: unknown) => { success: boolean; data?: unknown } } },
      listener: (payload: unknown) => void,
    ) => {
      const heard = (payload: unknown): void => {
        const parsed = event.schema?.safeParse?.(payload);
        if (parsed === undefined) listener(payload);
        else if (parsed.success) listener(parsed.data);
      };
      let set = listeners.get(event.name);
      if (set === undefined) {
        set = new Set();
        listeners.set(event.name, set);
        send({ kind: 'listen', event: event.name });
      }
      set.add(heard);
      return () => {
        set.delete(heard);
        if (set.size === 0) {
          listeners.delete(event.name);
          send({ kind: 'unlisten', event: event.name });
        }
      };
    },
  };

  class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };
    static getDerivedStateFromError(): { failed: boolean } {
      return { failed: true };
    }
    override componentDidCatch(error: unknown): void {
      send({ kind: 'error', message: String(error instanceof Error ? error.message : error).slice(0, 300) });
    }
    override render(): ReactNode {
      return this.state.failed
        ? createElement('p', { role: 'status' }, 'This panel stopped working.')
        : this.props.children;
    }
  }

  const fail = (reason: string): void => send({ kind: 'failed', reason: reason.slice(0, 300) });

  const run = async (load: Load): Promise<void> => {
    apply(load.paint);
    // The host's own React, for halves that draw with hooks. Set BEFORE the half is imported.
    Reflect.set(globalThis, 'fyFrame', Object.freeze({ react: Object.freeze({ ...React }) }));
    let half: Half;
    const url = makeBlob(load.source);
    try {
      const loaded = (await importModule(url)).default as Half | undefined;
      if (
        loaded === undefined ||
        typeof loaded !== 'object' ||
        loaded.skeleton === true ||
        typeof loaded.build !== 'function'
      ) {
        fail('This plugin has no client half to run.');
        return;
      }
      half = loaded;
    } catch (error) {
      fail(error instanceof Error ? error.message : 'The client half did not load.');
      return;
    } finally {
      revoke(url);
    }
    let built: ReturnType<NonNullable<Half['build']>>;
    try {
      built = half.build?.({ manifest: half.manifest, client }) ?? {};
    } catch (error) {
      fail(error instanceof Error ? error.message : 'The client half did not start.');
      return;
    }
    if (load.mode === 'describe') {
      const described: Described = {
        title: String(half.manifest.title ?? load.pluginId).slice(0, 80),
        panels: (half.manifest.ui?.panels ?? []).map(panel => ({ id: panel.id, slot: panel.slot, order: panel.order })),
      };
      send({ kind: 'described', described });
      return;
    }
    const View = built.panels?.[load.panel ?? ''];
    if (View === undefined) {
      fail('This plugin has no such panel.');
      return;
    }
    const mount = document.createElement('div');
    mount.id = 'fy-plugin-root';
    body.append(mount);
    const reactRoot = createRoot(mount);
    let subject = load.subject;
    const paintView = (): void =>
      reactRoot.render(createElement(Boundary, null, createElement(View, subject === undefined ? {} : { subject })));
    subjectListener = next => {
      subject = next;
      paintView();
    };
    paintView();
    // The parent keeps the frame's height to its content: report it as it changes.
    let last = 0;
    const report = (): void => {
      const height = Math.ceil(mount.getBoundingClientRect().height);
      if (height !== last) {
        last = height;
        send({ kind: 'resize', height });
      }
    };
    new ResizeObserver(report).observe(mount);
    requestAnimationFrame(() => {
      report();
      send({ kind: 'rendered' });
    });
    every(() => send({ kind: 'beat' }), 5_000);
  };

  const onPort = (event: MessageEvent): void => {
    const message = event.data as Incoming;
    switch (message.kind) {
      case 'load':
        if (consumed) return;
        consumed = true;
        void run(message).catch(error => fail(error instanceof Error ? error.message : 'The client half did not run.'));
        return;
      case 'paint':
        apply(message.paint);
        return;
      case 'subject':
        subjectListener?.(message.subject);
        return;
      case 'response':
        pending.get(message.id)?.({ status: message.status, body: message.body });
        pending.delete(message.id);
        return;
      case 'event':
        for (const heard of listeners.get(message.event) ?? []) heard(message.payload);
        return;
    }
  };

  const onInit = (event: MessageEvent): void => {
    if (port !== null || event.source !== parentWindow || (event.data as { kind?: unknown } | null)?.kind !== 'init')
      return;
    const [given] = event.ports;
    if (given === undefined) return;
    unlisten('message', onInit);
    if (announcer !== null) clearInterval(announcer);
    port = given;
    port.onmessage = onPort;
  };
  listen('message', onInit);
  void Channel;

  // Announce until the parent answers: the parent's listener may not exist yet when the document first runs.
  postToParent({ kind: 'shell-ready' }, '*');
  announcer = every(() => postToParent({ kind: 'shell-ready' }, '*'), 250);
})();
