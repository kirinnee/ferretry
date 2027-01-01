/**
 * The MCP Apps shell's bootstrap — the first script `mcp-app.html` runs, and the only one that talks to the parent.
 *
 * THIS SHELL RUNS THIRD-PARTY CODE: the HTML of an MCP App, written by an MCP server's author, not by the person's
 * agent. It is therefore the SAME frame kind as `fy-render-html` and copies its boundary exactly: an opaque origin
 * (`sandbox="allow-scripts"` in the parent and `sandbox allow-scripts` in the response header, no
 * `allow-same-origin`), `default-src 'none'`, `connect-src 'none'`, `script-src 'unsafe-inline'`, no forms, popups,
 * modals, downloads or top navigation. The frame holds NO daemon credential, session id or URL: the parent sends the
 * app's HTML as DATA over a `MessagePort` after proving this document by `event.source`.
 *
 * WHAT THIS SHELL ADDS TO `fy-render-html` is one thing, the bridge. An MCP App speaks JSON-RPC to `window.parent`
 * (the official `PostMessageTransport` posts there and accepts only messages whose `event.source` IS it). The shell
 * replaces `window.parent` with a `MessagePort` whose `postMessage` forwards over the capability port, and delivers
 * the host's replies as `message` events whose `source` is that same port. The app's own code is unchanged and never
 * learns it is not talking to a window.
 *
 * THE SHELL BELIEVES NOTHING AND FILTERS NOTHING. App code shares this realm, so anything the shell "validated" the
 * app could skip by posting on the port's raw object — it cannot (the port is held in a closure), but it can forge
 * whatever this file could say. So the shell is a dumb relay and the PARENT is the gate: every message from the app
 * is parsed, allow-listed and, for a tool call, put to the person before anything leaves.
 *
 * WHAT IT DOES NOT CLOSE, stated rather than implied: an opaque frame that runs script can still navigate ITSELF,
 * prerender and open WebRTC — all measured egressing under a policy like this one (`docs/hypermedia.md`, "What the frame does not close"). The
 * parent tears the frame down on a second `load`. The steps below that strip `meta`/`link`/`base`, drop speculation
 * rules and delete the RTC constructors remove the EASY spellings and are a speed bump, no more.
 *
 * INTRINSICS ARE CAPTURED FIRST, while they are still the platform's.
 */
type Reply =
  | { kind: 'shell-ready' }
  | { kind: 'rendered' }
  | { kind: 'beat' }
  | { kind: 'rpc'; message: unknown }
  | { kind: 'error'; message: string };

(() => {
  const parentWindow: Window = window.parent;
  const postToParent = window.parent.postMessage.bind(window.parent);
  const listen = window.addEventListener.bind(window);
  const unlisten = window.removeEventListener.bind(window);
  const Parser = DOMParser;
  const Channel = MessageChannel;
  const MessageEventCtor = MessageEvent;
  const createElement = document.createElement.bind(document);
  const importNode = document.importNode.bind(document);
  const dispatchOnDocument = document.dispatchEvent.bind(document);
  const dispatchOnWindow = window.dispatchEvent.bind(window);
  const defineProperty = Object.defineProperty;
  const root = document.documentElement;
  const rootStyle = root.style;
  const setRootProperty = rootStyle.setProperty.bind(rootStyle);
  const head = document.head;
  const body = document.body;
  const every = setInterval.bind(window);

  let sendOverPort: ((reply: Reply) => void) | null = null;
  let port: MessagePort | null = null;
  let readyAnnouncement: ReturnType<typeof setInterval> | null = null;
  let readyAnnouncements = 0;
  /** One app per frame. A reload is a fresh frame, never a second command. */
  let consumed = false;
  /** What the app believes is its parent window. Set when the app is mounted. */
  let appParent: MessagePort | null = null;
  /** The ready deadline in parent terms; the parent's own timer is what counts. */
  const READY_ANNOUNCE_MS = 10_000;

  const send = (reply: Reply): void => {
    if (sendOverPort !== null) sendOverPort(reply);
  };

  const stopReadyAnnouncements = (): void => {
    if (readyAnnouncement === null) return;
    clearInterval(readyAnnouncement);
    readyAnnouncement = null;
  };

  /** Elements whose MARKUP form is an egress or a navigation, exactly as the html shell strips them. */
  const STRIPPED = 'meta, base, link, iframe, frame, frameset, object, embed, portal';

  /** Only classic and module scripts are re-created; speculation rules and every other `type` are dropped. */
  const runnable = (type: string | null): boolean => {
    const value = (type ?? '').trim().toLowerCase();
    return value === '' || value === 'module' || value === 'text/javascript' || value === 'application/javascript';
  };

  /** `DOMParser` marks scripts as already started; a fresh element with the same attributes and text runs. */
  const revive = (container: ParentNode): void => {
    for (const old of Array.from(container.querySelectorAll('script'))) {
      if (!runnable(old.getAttribute('type'))) {
        old.remove();
        continue;
      }
      const fresh = createElement('script');
      for (const attribute of Array.from(old.attributes)) fresh.setAttribute(attribute.name, attribute.value);
      fresh.textContent = old.textContent;
      old.replaceWith(fresh);
    }
  };

  const applyScheme = (scheme: unknown): void => {
    if (scheme === 'dark' || scheme === 'light') setRootProperty('color-scheme', scheme);
  };

  /**
   * THE APP'S "PARENT". A real `MessagePort` rather than a plain object, because the only things a `MessageEvent`'s
   * `source` may be are a window, a port or a service worker — and the official transport compares `event.source`
   * with `window.parent` by identity. Its `postMessage` is shadowed by an own property that takes the JSON-RPC
   * message and the (ignored) target origin the way `Window.postMessage` does, and forwards it over the capability
   * port. The channel's other end is never used.
   */
  const installParentShim = (): void => {
    const channel = new Channel();
    const shim = channel.port1;
    shim.postMessage = ((message: unknown): void => {
      try {
        send({ kind: 'rpc', message });
      } catch {
        // A message that cannot be cloned is the app's own bug; it is not delivered and nothing else happens.
      }
    }) as MessagePort['postMessage'];
    appParent = shim;
    // `parent` is a replaceable attribute in Chromium and WebKit; where it is not, the app keeps the real window,
    // posts to it, and the parent (which only believes the port) never hears it — the app is inert, not escaped.
    try {
      defineProperty(window, 'parent', { configurable: false, value: shim });
    } catch {
      // Left as is; see above.
    }
  };

  const deliverToApp = (message: unknown): void => {
    if (appParent === null) return;
    dispatchOnWindow(new MessageEventCtor('message', { data: message, source: appParent }));
  };

  const mountApp = (source: unknown, scheme: unknown): void => {
    if (typeof source !== 'string') {
      send({ kind: 'error', message: 'The app was not text.' });
      return;
    }
    applyScheme(scheme);
    installParentShim();

    const parsed = new Parser().parseFromString(source, 'text/html');
    for (const element of Array.from(parsed.querySelectorAll(STRIPPED))) element.remove();

    for (const attribute of Array.from(parsed.body.attributes)) body.setAttribute(attribute.name, attribute.value);
    for (const node of Array.from(parsed.head.childNodes)) head.appendChild(importNode(node, true));
    const content = document.createDocumentFragment();
    for (const node of Array.from(parsed.body.childNodes)) content.appendChild(importNode(node, true));
    body.replaceChildren(content);

    revive(head);
    revive(body);

    // The page was written expecting a load; give it the two events it would have seen. They are synthetic, and the
    // parent's iframe `load` — the thing that detects a real navigation — is not one of them.
    dispatchOnDocument(new Event('DOMContentLoaded', { bubbles: true }));
    dispatchOnWindow(new Event('load'));

    send({ kind: 'rendered' });
    // The heartbeat the parent's stall guard listens for: an app that holds the thread stops it.
    every(() => send({ kind: 'beat' }), 1_000);
  };

  const onCommand = (event: MessageEvent): void => {
    const data: unknown = event.data;
    if (data === null || typeof data !== 'object') return;
    const command = data as { kind?: unknown; source?: unknown; scheme?: unknown; message?: unknown };
    if (command.kind === 'scheme') {
      applyScheme(command.scheme);
      return;
    }
    if (command.kind === 'rpc') {
      deliverToApp(command.message);
      return;
    }
    if (command.kind !== 'render-app' || consumed) return;
    consumed = true;
    mountApp(command.source, command.scheme);
  };

  const onGlobalMessage = (event: MessageEvent): void => {
    if (port !== null) return;
    if (event.source !== parentWindow) return;
    const offered = event.ports.length > 0 ? event.ports[0] : undefined;
    if (offered === undefined) return;
    port = offered;
    stopReadyAnnouncements();
    sendOverPort = offered.postMessage.bind(offered) as (reply: Reply) => void;
    const startPort = offered.start.bind(offered);
    unlisten('message', onGlobalMessage);
    offered.onmessage = onCommand;
    startPort();
  };

  // A speed bump, not a boundary: the constructors that open WebRTC are removed before app code runs.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceCandidate']) {
    try {
      Reflect.deleteProperty(window, name);
    } catch {
      // A non-configurable global stays; the policy and the gap say what that means.
    }
  }

  listen('message', onGlobalMessage);
  listen('pagehide', stopReadyAnnouncements);
  postToParent({ kind: 'shell-ready' } satisfies Reply, '*');
  readyAnnouncement = setInterval(() => {
    readyAnnouncements += 1;
    if (readyAnnouncements * 100 >= READY_ANNOUNCE_MS) {
      stopReadyAnnouncements();
      return;
    }
    postToParent({ kind: 'shell-ready' } satisfies Reply, '*');
  }, 100);
})();
