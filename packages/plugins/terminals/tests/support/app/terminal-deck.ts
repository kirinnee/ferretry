/**
 * A terminal deck with no daemon, no socket and no emulator behind it.
 *
 * Every dependency the deck takes is replaced by something a test can drive and
 * inspect, so a render test can prove the tabs, the ownership badges, the
 * co-control line and the link lamp without opening a WebSocket — and, just as
 * importantly, so a test can never reach the network or the live daemon on this
 * box. The xterm loader is deliberately included: the deck's canvas effect runs
 * in these tests, and a real emulator in happy-dom is both slow and unreliable.
 */

import type { Instant } from '@ferretry/std';
import type { TerminalListView, TerminalView } from '../../../contract/index.ts';
import type { TerminalDeckDependencies } from '../../../app/components/session-terminal-deck.tsx';
import type {
  LinkableBuffer,
  TerminalHyperlinkHandler,
  TerminalLinkProvider,
} from '../../../app/lib/terminal-links.ts';
import type { TerminalStream, TerminalStreamHandlers } from '../../../app/lib/web-terminals.ts';

export const terminalView = (id: string, patch: Partial<TerminalView> = {}, sessionId = 'shared'): TerminalView => ({
  id,
  sessionId,
  title: `Terminal ${id.slice(0, 1)}`,
  state: 'running',
  cols: 80,
  rows: 24,
  viewers: 0,
  createdAt: '2026-08-01T10:00:00.000Z' as Instant,
  lastActivityAt: '2026-08-01T10:05:00.000Z' as Instant,
  idleDeadline: '2026-08-01T11:05:00.000Z' as Instant,
  ...patch,
});

export const terminalListing = (terminals: readonly TerminalView[], sessionId = 'shared'): TerminalListView => ({
  sessionId,
  terminals: [...terminals],
  limits: {
    perSession: 6,
    global: 24,
    runningGlobal: terminals.length,
    idleTimeoutSeconds: 900,
    scrollbackLines: 5_000,
  },
});

export interface FakeDeck {
  dependencies: TerminalDeckDependencies;
  /** Every socket the deck asked for, newest last. */
  readonly sockets: FakeSocket[];
  readonly renamed: { id: string; title: string }[];
  readonly closed: string[];
  readonly copied: string[];
  /** Stream URLs the deck resolved, so a test can prove daemon binding. */
  readonly urls: string[];
  /** Every hyperlink the deck asked about, and the answer it is given. */
  readonly linkQuestions: { visible: string; href: string }[];
  confirmLinks: boolean;
}

/**
 * One attached stream, on whichever carrier — a `TerminalStream` plus a way to drive its handlers.
 *
 * IT IS NOT A `WebSocket` ANY MORE, and keeping the `emit(type, event)` shape is deliberate: the
 * deck's behaviour under open, output, close and refusal is the same question it always was, and
 * only the transport underneath it changed. So the cases keep reading the way they did while the
 * thing being driven is the carrier-neutral port both a socket and a §14 stream session satisfy.
 */
class FakeSocket {
  readyState = 0;
  readonly sent: unknown[] = [];
  readonly closes: { code: number; reason: string }[] = [];

  constructor(
    readonly url: string,
    private readonly handlers: TerminalStreamHandlers,
  ) {}

  send(payload: unknown): void {
    this.sent.push(payload);
  }

  close(code: number, reason: string): void {
    this.readyState = 3;
    this.closes.push({ code, reason });
  }

  /** The port the deck holds. */
  stream(): TerminalStream {
    return {
      write: bytes => this.send(bytes),
      control: text => this.send(text),
      close: (code, reason) => this.close(code, reason),
    };
  }

  /** Drives the stream as the daemon would. */
  emit(type: string, event: unknown = {}): void {
    if (type === 'open') {
      this.readyState = 1;
      this.handlers.onOpen();
      return;
    }
    if (type === 'message') {
      const data = (event as { readonly data?: unknown }).data;
      if (data instanceof ArrayBuffer) this.handlers.onBytes(new Uint8Array(data));
      return;
    }
    if (type === 'close') {
      const closed = event as { readonly code?: number; readonly reason?: string };
      this.handlers.onClosed(closed.code ?? 1000, closed.reason ?? '');
      return;
    }
    if (type === 'refused') {
      const refused = event as { readonly status?: number; readonly body?: string };
      this.handlers.onRefused(refused.status ?? 403, refused.body ?? '');
    }
    // `error` has no port equivalent on purpose: a socket's error is always followed by its close,
    // and the close is what carries the taxonomy and owns the retry decision.
  }
}

export const fakeDeck = (
  listing: () => Promise<TerminalListView>,
  patch: Partial<TerminalDeckDependencies> = {},
): FakeDeck => {
  let minted = 0;
  const deck: FakeDeck = {
    sockets: [],
    renamed: [],
    closed: [],
    copied: [],
    urls: [],
    linkQuestions: [],
    confirmLinks: true,
    dependencies: undefined as unknown as TerminalDeckDependencies,
  };
  deck.dependencies = {
    list: listing,
    create: async () => {
      minted += 1;
      return terminalView(`${minted}${'0'.repeat(11)}`, { title: `Terminal ${minted}` });
    },
    rename: async (_daemon, _scope, id, title) => {
      deck.renamed.push({ id, title });
      return terminalView(id, { title });
    },
    close: async (_daemon, _scope, id) => {
      deck.closed.push(id);
      return { closed: true, id };
    },
    attach: async (daemon, scope, id, handlers) => {
      const url = `wss://${daemon.daemonId}/v1/ferrets/${scope.sessionId}/terminals/${id}/stream?ticket=t`;
      deck.urls.push(url);
      const socket = new FakeSocket(url, handlers);
      deck.sockets.push(socket);
      return socket.stream();
    },
    // A real emulator in happy-dom is slow and unreliable, and none of these
    // tests are about xterm's rendering — they are about what the deck does
    // around it. A test that wants the load to FAIL patches this.
    loadXterm: async () => fakeXterm(),
    watchTheme: () => () => {},
    confirmLink: (visible, href) => {
      deck.linkQuestions.push({ visible, href });
      return deck.confirmLinks;
    },
    writeClipboard: async text => {
      deck.copied.push(text);
    },
    ...patch,
  };
  return deck;
};

/**
 * The smallest emulator the canvas effect can attach to.
 *
 * It answers every call the deck makes and records nothing: the deck's own
 * behaviour — sockets, resize frames, link states — is what the tests assert,
 * and a real xterm would only add a canvas happy-dom cannot paint.
 */
function fakeXterm() {
  return xtermSpy().modules;
}

/** One emulator instance, with the handlers the deck registered on it. */
export interface XtermInstance {
  /** Everything the deck wrote INTO the pane — the daemon's output. */
  readonly written: Uint8Array[];
  /** Simulates the reader typing. */
  type(value: string): void;
  /** Simulates a paste or another binary-mode input. */
  binary(value: string): void;
  /** Simulates the reader selecting pane text. */
  select(value: string): void;
  /** Simulates the emulator drawing its screen again (new output, a scroll). */
  rendered(): void;
  /** Asks the deck's own key handler whether it keeps a shortcut. */
  key(event: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; code: string }): boolean;
  /** How many times something focused the pane — the phone key bar's ⌨. */
  focused(): number;
  /** The font the emulator was constructed with, and the one it holds now. */
  font(): { readonly initial: string | undefined; readonly current: string | undefined };
  /** The OSC 8 handler the deck constructed the emulator with, and the link providers it registered. */
  readonly links: {
    readonly handler: TerminalHyperlinkHandler | undefined;
    readonly providers: TerminalLinkProvider[];
  };
}

/**
 * The emulator, plus a handle on the instances the deck created.
 *
 * `type` is what makes the co-control property testable at all: it is the
 * reader's keystroke, and what a test asserts is that it reached the socket
 * whoever else owns the shell.
 */
export function xtermSpy(
  options: {
    readonly fitThrows?: boolean;
    readonly selection?: string;
    readonly onOpen?: () => void;
    /** The screen buffer the link paths read. */
    readonly buffer?: LinkableBuffer;
    /** Where the selection is, for a quote of it; absent: the emulator cannot say. */
    readonly selectedAt?: { readonly start: { x: number; y: number }; readonly end: { x: number; y: number } };
    /** Told what the deck did to the selection. */
    readonly onMarks?: (act: string) => void;
  } = {},
): {
  readonly modules: {
    Terminal: typeof import('@xterm/xterm').Terminal;
    FitAddon: typeof import('@xterm/addon-fit').FitAddon;
  };
  readonly instances: XtermInstance[];
  /** Every theme the deck pushed after the first, i.e. every repaint. */
  readonly themes: unknown[];
} {
  const instances: XtermInstance[] = [];
  const themes: unknown[] = [];
  class Terminal {
    cols = 80;
    rows = 24;
    /** `theme` is an accessor so a repaint is observable: the deck assigns
     *  `xterm.options.theme`, which is a write THROUGH this object. */
    readonly options: { theme?: unknown; fontFamily?: string } = {
      get theme(): unknown {
        return themes.at(-1);
      },
      set theme(value: unknown) {
        themes.push(value);
      },
    };
    readonly written: Uint8Array[] = [];
    #data: (value: string) => void = () => {};
    #binary: (value: string) => void = () => {};
    #selection: () => void = () => {};
    #render: () => void = () => {};
    #key: (event: never) => boolean = () => true;
    #focused = 0;

    readonly buffer = { active: options.buffer };
    readonly providers: TerminalLinkProvider[] = [];

    constructor(init?: { readonly fontFamily?: string; readonly linkHandler?: TerminalHyperlinkHandler }) {
      instances.push({
        font: () => ({ initial: init?.fontFamily, current: this.options.fontFamily }),
        links: { handler: init?.linkHandler, providers: this.providers },
        focused: () => this.#focused,
        written: this.written,
        type: value => this.#data(value),
        binary: value => this.#binary(value),
        select: () => this.#selection(),
        rendered: () => this.#render(),
        key: event => this.#key(event as never),
      });
    }

    loadAddon(): void {}
    registerLinkProvider(provider: TerminalLinkProvider): { dispose(): void } {
      this.providers.push(provider);
      return { dispose: () => {} };
    }
    focus(): void {
      this.#focused += 1;
    }
    open(): void {
      options.onOpen?.();
    }
    write(bytes: Uint8Array): void {
      this.written.push(bytes);
    }
    dispose(): void {}
    hasSelection(): boolean {
      return (options.selection ?? '') !== '';
    }
    getSelectionPosition() {
      return options.selectedAt;
    }
    clearSelection(): void {
      options.onMarks?.('clear');
    }
    selectLines(from: number, to: number): void {
      options.onMarks?.(`lines ${from}-${to}`);
    }
    onRender(listener: () => void): { dispose(): void } {
      this.#render = listener;
      return { dispose: () => {} };
    }
    getSelection(): string {
      return options.selection ?? '';
    }
    attachCustomKeyEventHandler(handler: (event: never) => boolean): void {
      this.#key = handler;
    }
    onData(listener: (value: string) => void): { dispose(): void } {
      this.#data = listener;
      return { dispose: () => {} };
    }
    onBinary(listener: (value: string) => void): { dispose(): void } {
      this.#binary = listener;
      return { dispose: () => {} };
    }
    onSelectionChange(listener: () => void): { dispose(): void } {
      this.#selection = listener;
      return { dispose: () => {} };
    }
  }
  class FitAddon {
    fit(): void {
      // A pane with no measurable box throws in the real addon; the deck has to
      // survive it, because a retained tab is exactly that until it is shown.
      if (options.fitThrows === true) throw new Error('cannot fit an unmeasured pane');
    }
  }
  return {
    modules: {
      Terminal: Terminal as unknown as typeof import('@xterm/xterm').Terminal,
      FitAddon: FitAddon as unknown as typeof import('@xterm/addon-fit').FitAddon,
    },
    instances,
    themes,
  };
}
