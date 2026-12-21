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
import '../../src/security/zod-jitless.ts';
import type { AppImplementation, Manifest } from '@ferretry/kernel/manifest';
import * as React from 'react';
import { Component, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { admittedFyRenderHtmlTokens } from '../../src/fy-render/html-kit.ts';
import { HookDeclsSchema, parseSpans } from '../../src/hooks/decls.ts';
import type { Described } from '../../src/loading/wall-wire.ts';
import {
  buildClientHalf,
  createPortClient,
  type HalfHooks,
  FrameViewSchema,
  frameViewElement,
  type FrameView,
} from '../../src/plugin-kit/index.ts';

type Paint = { readonly scheme: 'dark' | 'light'; readonly tokens: Readonly<Record<string, string>> };
type Load = {
  readonly kind: 'load';
  readonly pluginId: string;
  readonly source: string;
  readonly paint: Paint;
  readonly mode: 'describe' | 'mount';
  readonly view?: FrameView;
  readonly compiled: boolean;
};
type Incoming =
  | Load
  | { readonly kind: 'paint'; readonly paint: Paint }
  | { readonly kind: 'view'; readonly view: FrameView }
  | { readonly kind: 'response'; readonly id: number; readonly status: number; readonly body: unknown }
  | { readonly kind: 'event'; readonly event: string; readonly payload: unknown }
  | { readonly kind: 'socket' | 'feed' }
  | {
      readonly kind: 'hook';
      readonly id: number;
      readonly hook: 'post-process' | 'menu-select';
      readonly decl: string;
      readonly text?: string;
      readonly subject?: string;
    };

type Half = AppImplementation<Manifest>;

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
  // A URL the page is handed at run time (a blob or a release file), never a workspace file.
  // scope-deps: self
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
  let hooks: HalfHooks = {};
  let viewListener: ((view: FrameView) => void) | undefined;
  let announcer: ReturnType<typeof setInterval> | null = null;

  const send = (message: unknown): void => port?.postMessage(message);

  /** Paint: scheme and design-token values only. A name or value that is not that is dropped, never applied. */
  const apply = (paint: Paint): void => {
    root.style.colorScheme = paint.scheme;
    root.dataset.theme = paint.scheme;
    // The kit's ONE admission rule, the same the interactive fy-render shell applies to every token it is sent.
    for (const [name, value] of admittedFyRenderHtmlTokens(paint.tokens)) setRootProperty(`--${name}`, value);
  };

  let portClient = createPortClient(send);
  listen('pagehide', event => {
    if (!event.persisted) portClient.close();
  });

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
    portClient.close();
    portClient = createPortClient(send, { compiled: load.compiled });
    const client = portClient.client;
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
    const built = buildClientHalf(half, half.manifest, client);
    if (built.kind !== 'built') {
      fail(built.kind === 'failed' ? built.reason : 'The client half did not start.');
      return;
    }
    hooks = built.hooks ?? {};
    if (load.mode === 'describe') {
      // The hooks the manifest declares, checked here so one bad entry turns the hooks off without failing the panels.
      const offered = HookDeclsSchema.safeParse({
        ...(half.manifest.ui?.contextMenus === undefined ? {} : { contextMenus: half.manifest.ui.contextMenus }),
        ...(half.manifest.ui?.postProcessing === undefined ? {} : { postProcessing: half.manifest.ui.postProcessing }),
        ...(half.manifest.ui?.overlays === undefined ? {} : { overlays: half.manifest.ui.overlays }),
        ...(half.manifest.ui?.layout === undefined ? {} : { layout: half.manifest.ui.layout }),
      });
      const described: Described = {
        title: String(half.manifest.title ?? load.pluginId).slice(0, 80),
        panels: (half.manifest.ui?.panels ?? []).map(panel => ({ id: panel.id, slot: panel.slot, order: panel.order })),
        ...(offered.success && Object.keys(offered.data).length > 0 ? { hooks: offered.data } : {}),
      };
      send({ kind: 'described', described });
      return;
    }
    const parsedView = FrameViewSchema.safeParse(load.view);
    if (!parsedView.success || frameViewElement(built, parsedView.data) === undefined) {
      fail('This plugin has no such view.');
      return;
    }
    const mount = document.createElement('div');
    mount.id = 'fy-plugin-root';
    body.append(mount);
    const reactRoot = createRoot(mount);
    let view = parsedView.data;
    const paintView = (): void => reactRoot.render(createElement(Boundary, null, frameViewElement(built, view)));
    viewListener = next => {
      const parsed = FrameViewSchema.safeParse(next);
      if (!parsed.success || parsed.data.section !== view.section || parsed.data.id !== view.id) return;
      view = parsed.data;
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
      case 'view':
        viewListener?.(message.view);
        return;
      case 'response':
        portClient.receive(message);
        return;
      case 'hook':
        void answerHook(message);
        return;
      case 'event':
      case 'socket':
      case 'feed':
        portClient.receive(message);
        return;
    }
  };

  const answerHook = async (message: Extract<Incoming, { readonly kind: 'hook' }>): Promise<void> => {
    if (message.hook === 'menu-select') {
      try {
        await hooks.contextMenus?.[message.decl]?.(message.subject);
      } catch {
        /* A menu entry that throws did nothing; it is not told to anyone. */
      }
      return;
    }
    let result: unknown;
    try {
      const supply = hooks.postProcessing?.[message.decl];
      // Bounded HERE, before anything crosses the port: the same parser the app applies, which refuses a list by its length
      // before it walks it, so an oversized or unsafe answer is never posted at all.
      result = supply === undefined ? undefined : parseSpans(await supply(message.text ?? ''));
    } catch {
      result = undefined;
    }
    send({ kind: 'hook-result', id: message.id, result });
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
