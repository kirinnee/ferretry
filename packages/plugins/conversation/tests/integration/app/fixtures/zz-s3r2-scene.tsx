/** THROWAWAY (website pictures, ROUND 2): segment 3 "remote-first". REAL components with their REAL styles, fed made-up data only. */
import { swatchAttributes } from '@ferretry/app';
import { WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing/shell';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { TerminalsPanel } from '../../../../../terminals/app/features/workspace/terminal-panels.tsx';
import { browserTerminalDeckHost } from '../../../../../terminals/app/components/session-terminal-deck.tsx';
import { daemonConnection } from '../../../../../terminals/app/shell.ts';
import { fakeDeck, terminalListing, terminalView } from '../../../../../terminals/tests/support/app/terminal-deck.ts';
import { BrowserPanel } from '../../../../../browsers/app/features/browser/browser-panel.tsx';
import { RemoteBrowserPane, type RemoteBrowserPaneProps } from '../../../../../browsers/app/features/browser/remote-browser-pane.tsx';
import type { RemoteBrowserSocket, RemoteBrowserSocketFactory } from '../../../../../browsers/app/lib/remote-browser.ts';
import type { BrowserDaemon } from '../../../../../browsers/app/lib/scope.ts';
import type { BrowserAction, BrowserStatus } from '../../../../../browsers/contract/wire/browser.ts';
import { ActiveCarrierCard } from '../../../../../connections/app/features/carrier/active-carrier-card.tsx';
import { chooseConnection } from '../../../../../connections/app/lib/connection.ts';
import { PairedDaemonRow } from '../../../../../access/app/features/pairing/paired-daemon-row.tsx';
import type { DaemonConnectionRecord } from '../../../../../access/app/shell-pairing.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { withPictureLayout } from '../../../../../browsers/contract/wire/picture-layout.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
const setLook = (name: string): void => {
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
};
setLook(theme);
const piece = params.get('piece') ?? 'terminal';
const W = 390;

/* ------------------------------------------------------------------ terminal (real deck + real phone key bar) */
const E = '\x1b';
const bold = (s: string) => `${E}[1m${s}${E}[22m`;
const green = (s: string) => `${E}[32m${s}${E}[39m`;
const CYAN = (s: string) => `${E}[36m${s}${E}[39m`;
// Few lines, none of them dimmed: the files and the times read in the terminal's own full colour.
const RUN = [
  `${green('●')} ${bold('bun test')}`,
  `  ${green('✓')} src/cart/total.test.ts`,
  `  ${green('✓')} src/cart/coupon.test.ts`,
  `  ${green('✓')} src/checkout/form.test.ts`,
  `  ${green('42 pass')}   0 fail   3 files`,
  `  Ran 42 tests in 812 ms`,
  ``,
  `${green('●')} ${bold('git log --oneline -2')}`,
  `  ${CYAN('a1f2e3d')} fix: stop an empty email from sending`,
  `  ${CYAN('9c8b7a2')} test: cover the login form`,
  ``,
  `kai@home-desktop:~/shop $ `,
].join('\r\n');

function TerminalBody({ height }: { readonly height: number | string }) {
  const daemon = daemonConnection('s3-daemon');
  const deck = fakeDeck(
    async () =>
      terminalListing(
        [
          terminalView('aaaa1111', {
            title: 'kai · tests',
            openedBy: { by: 'agent', sessionId: 's3-session' },
            inUse: { by: 'ferret', name: 'Kai' },
          }),
          terminalView('bbbb2222', { title: 'shell', openedBy: { by: 'human', deviceId: 'phone' } }, 's3-session'),
        ],
        's3-session',
      ),
    { loadXterm: browserTerminalDeckHost().loadXterm },
  );
  useEffect(() => {
    const timer = setInterval(() => {
      const [stream] = deck.sockets;
      if (stream === undefined) return;
      clearInterval(timer);
      stream.emit('open');
      stream.emit('message', { data: new TextEncoder().encode(RUN).buffer });
    }, 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <div style={{ width: W, height, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <WorkspaceInstancesProvider store={new WorkspaceInstances()}>
        <TerminalsPanel connection={daemon} subject="s3-session" dependencies={deck.dependencies} />
      </WorkspaceInstancesProvider>
    </div>
  );
}

/* ------------------------------------------------------------------ paired computers (the list rows of the machine switcher) */
const record = (daemonId: string, daemonName: string, baseUrl: string): DaemonConnectionRecord =>
  ({ daemonId, daemonName, baseUrl, pairedAt: 1, lastSelectedAt: 1 }) as DaemonConnectionRecord;
const PAIRED = [
  record('d-home', 'Home-desktop', 'https://home-desktop.example'),
  record('d-office', 'Office-laptop', 'https://office-laptop.example'),
  record('d-build', 'Build-box', 'https://build-box.example'),
];
function PairedList() {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {PAIRED.map((connection, index) => (
        <PairedDaemonRow key={connection.daemonId} connection={connection} selected={index === 0} onSelect={() => undefined} onRemove={() => undefined} />
      ))}
    </ul>
  );
}

/** MAIN, left: the three computers, one chosen, and that computer's terminal with the phone keys (702 tall, like the take-over picture). */
function Main() {
  return (
    <div data-piece style={{ width: W, height: 702, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 12 }}>
      <div style={{ padding: '2px 0 14px' }}>
        <PairedList />
      </div>
      <TerminalBody height={702 - 218} />
    </div>
  );
}

/* ------------------------------------------------------------------ the browser the agent opened (the REAL pane over a fake stream) */
const SIGN_IN = piece === 'takeover';
const PAGES = [
  { id: 'p1', url: SIGN_IN ? 'https://account.example' : 'https://shop.example/orders', title: SIGN_IN ? 'Sign in · Kite Supplies' : 'Orders · Kite Supplies' },
];
let viewport = { width: 390, height: 662 };
let scale = 2;
/** Where the sign-in card starts in the page (css px from the page's top); the test moves it under what the app draws over the page. */
let pageTop: number | undefined;
const pageHook = (top: number): void => {
  pageTop = top;
};
(window as unknown as { __s3page: (top: number) => void }).__s3page = pageHook;

const snapshotFor = () => ({
  url: PAGES[0].url,
  title: PAGES[0].title,
  pages: PAGES.map(each => ({ ...each })),
  activePageId: 'p1',
  canGoBack: false,
  canGoForward: false,
  pageState: 'ready',
});
const statusFor = (): BrowserStatus =>
  ({
    ...snapshotFor(),
    sessionId: 's3-ferret',
    state: 'running',
    viewport,
    viewers: 2,
    persistentProfile: true,
    idleTimeoutSeconds: 900,
    capacity: { running: 1, maximum: 3 },
  }) as BrowserStatus;

/* Who drives the page, as the daemon reports it (`GET …/surfaces/browser/control`). `ask`: Kai handed the page to you. `owner`: you took it over. */
const ctl = params.get('ctl') ?? 'none';
const at = new Date(Date.now() - 90_000).toISOString();
const opened = [{ surface: 'browser', id: 'p1', agentSessionId: 'kai4x9', agentName: 'Kai', at }];
const CONTROL: Record<string, object> = {
  none: { sessionId: 's3-ferret', driving: [], takeovers: [], handed: [], opened, asked: [] },
  ask: {
    sessionId: 's3-ferret',
    driving: [],
    takeovers: [],
    handed: [],
    opened,
    asked: [{ surface: 'browser', id: 'p1', agentSessionId: 'kai4x9', agentName: 'Kai', message: 'Please sign in here, then hand the page back.', at }],
  },
  owner: {
    sessionId: 's3-ferret',
    driving: [],
    takeovers: [{ surface: 'browser', id: 'p1', by: { by: 'human', deviceId: 'fy_device_id_r2k7m3p9w2x5' }, since: at }],
    handed: [],
    opened,
    asked: [],
  },
};
const client = {
  call: async (route: string, init?: { body?: unknown }) => {
    if (route === 'GET /v1/ferrets/:ferretId/browser') return statusFor();
    if (route === 'GET /v1/ferrets/:ferretId/surfaces/browser/control' || route === 'POST /v1/ferrets/:ferretId/surfaces/browser/control')
      return CONTROL[ctl] ?? CONTROL.none;
    if (route === 'POST /v1/ferrets/:ferretId/browser') {
      const action = init?.body as BrowserAction;
      if (action.action === 'resize') {
        viewport = { width: action.width, height: action.height };
        if (action.scale !== undefined) scale = action.scale;
      }
      return { status: statusFor(), result: snapshotFor() };
    }
    throw new Error(`nothing here: ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as PluginClient;
const daemon: BrowserDaemon = { daemonId: 's3-daemon', client };

/** The made-up shop's own colors: the page follows the picture's scheme, as a site with a dark mode does. */
const DARK = theme.includes('dark');
const PAL = DARK
  ? { bg: '#14161b', band: '#1b1e25', fg: '#f1f3f6', muted: '#a7aebb', border: '#363b47', field: '#1d2028', accent: '#7b9bff', onAccent: '#0b0d12', card: '#191c23' }
  : { bg: '#ffffff', band: '#f5f6f8', fg: '#16181d', muted: '#5f6673', border: '#cfd4dc', field: '#ffffff', accent: '#2b62d9', onAccent: '#ffffff', card: '#ffffff' };
type Pal = typeof PAL;
const FONT = 'Inter, sans-serif';

const shopBar = (g: CanvasRenderingContext2D, w: number, p: Pal): void => {
  g.fillStyle = p.band;
  g.fillRect(0, 0, w, 52);
  g.fillStyle = p.accent;
  g.beginPath();
  g.arc(22, 26, 9, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = p.fg;
  g.font = `600 16px ${FONT}`;
  g.fillText('Kite Supplies', 40, 31);
};
const centered = (g: CanvasRenderingContext2D, text: string, x: number, y: number, width: number): void => {
  g.fillText(text, x + (width - g.measureText(text).width) / 2, y);
};
const CARD = 300;
/** A sign-in page that waits for a person: username, password, one button. The page PIXELS are a stand-in; the bar and controls are the real ones. */
const drawSignIn = (g: CanvasRenderingContext2D, w: number, h: number): void => {
  const p = PAL;
  g.fillStyle = p.bg;
  g.fillRect(0, 0, w, h);
  shopBar(g, w, p);
  const cw = Math.min(w - 32, 336);
  const x = Math.round((w - cw) / 2);
  const top = pageTop ?? 150;
  const pad = 22;
  const iw = cw - pad * 2;
  g.fillStyle = p.card;
  g.strokeStyle = p.border;
  g.lineWidth = 1;
  g.beginPath();
  g.roundRect(x + 0.5, top + 0.5, cw, CARD, 12);
  g.fill();
  g.stroke();
  let y = top + pad + 18;
  g.fillStyle = p.fg;
  g.font = `700 20px ${FONT}`;
  g.fillText('Sign in to Kite Supplies', x + pad, y);
  y += 26;
  g.fillStyle = p.muted;
  g.font = `13px ${FONT}`;
  g.fillText('Your orders are waiting.', x + pad, y);
  y += 30;
  g.fillStyle = p.fg;
  g.font = `600 13px ${FONT}`;
  g.fillText('Email or username', x + pad, y);
  y += 8;
  g.fillStyle = p.field;
  g.beginPath();
  g.roundRect(x + pad + 0.5, y + 0.5, iw, 44, 8);
  g.fill();
  g.stroke();
  g.fillStyle = p.muted;
  g.font = `14px ${FONT}`;
  g.fillText('you@example.com', x + pad + 12, y + 27);
  y += 44 + 20;
  g.fillStyle = p.fg;
  g.font = `600 13px ${FONT}`;
  g.fillText('Password', x + pad, y);
  g.fillStyle = p.accent;
  g.font = `13px ${FONT}`;
  g.fillText('Forgot password?', x + pad + iw - g.measureText('Forgot password?').width, y);
  y += 8;
  g.fillStyle = p.field;
  g.beginPath();
  g.roundRect(x + pad + 0.5, y + 0.5, iw, 44, 8);
  g.fill();
  g.stroke();
  y += 44 + 20;
  g.fillStyle = p.accent;
  g.beginPath();
  g.roundRect(x + pad, y, iw, 46, 8);
  g.fill();
  g.fillStyle = p.onAccent;
  g.font = `600 15px ${FONT}`;
  centered(g, 'Sign in', x + pad, y + 29, iw);
  g.fillStyle = p.muted;
  g.font = `13px ${FONT}`;
  centered(g, 'New here? Create an account', x, top + CARD + 30, cw);
  // the page's own last line, so the page reads whole down to the pane's edge
  centered(g, 'Kite Supplies · Terms · Privacy', 0, h - 22, w);
};
const ORDERS: readonly (readonly [string, string, string])[] = [
  ['1042', 'Rex O.', 'Paid'],
  ['1041', 'Mika L.', 'Packing'],
  ['1040', 'Kai T.', 'Paid'],
  ['1039', 'Nova P.', 'Sent'],
  ['1038', 'Rex D.', 'Paid'],
  ['1037', 'Mika K.', 'Sent'],
  ['1036', 'Nova R.', 'Packing'],
  ['1035', 'Kai T.', 'Sent'],
];
/** The orders page of the same shop (as many whole rows as the visible page has room for; the rest is below the fold). */
const drawOrders = (g: CanvasRenderingContext2D, w: number, h: number): void => {
  const p = PAL;
  g.fillStyle = p.bg;
  g.fillRect(0, 0, w, h);
  shopBar(g, w, p);
  g.fillStyle = p.muted;
  g.font = `13px ${FONT}`;
  g.fillText('Orders · today', w - 16 - g.measureText('Orders · today').width, 31);
  g.fillStyle = p.fg;
  g.font = `700 20px ${FONT}`;
  g.fillText('New orders', 16, 86);
  g.fillStyle = p.muted;
  g.font = `13px ${FONT}`;
  g.fillText('4 to pack', 16, 106);
  const rows = ORDERS.slice(0, Math.max(1, Math.min(ORDERS.length, Math.floor((h - 114) / 62))));
  rows.forEach(([id, who, state], index) => {
    const y = 124 + index * 62;
    g.fillStyle = p.card;
    g.strokeStyle = DARK ? '#2a2f39' : '#e3e6eb';
    g.beginPath();
    g.roundRect(12.5, y + 0.5, w - 25, 52, 8);
    g.fill();
    g.stroke();
    g.fillStyle = p.fg;
    g.font = `600 14px ${FONT}`;
    g.fillText(`#${id}`, 26, y + 22);
    g.fillStyle = p.muted;
    g.font = `13px ${FONT}`;
    g.fillText(who, 26, y + 41);
    const tone =
      state === 'Paid' ? (DARK ? ['#153224', '#7fd6a0'] : ['#e2f4e7', '#1d7a3f']) : state === 'Packing' ? (DARK ? ['#3a2c12', '#f0c070'] : ['#fff1d6', '#9a5b00']) : (DARK ? ['#1d2942', '#9db8ff'] : ['#e7edfb', '#2b62d9']);
    g.fillStyle = tone[0];
    g.beginPath();
    g.roundRect(w - 88, y + 15, 68, 24, 12);
    g.fill();
    g.fillStyle = tone[1];
    g.font = `600 12px ${FONT}`;
    centered(g, state, w - 88, y + 31, 68);
  });
};
const drawPage = (w: number, h: number, s: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  const g = c.getContext('2d');
  if (g === null) throw new Error('no 2d context');
  g.scale(s, s);
  g.textBaseline = 'alphabetic';
  if (SIGN_IN) drawSignIn(g, w, h);
  else drawOrders(g, w, h);
  return c;
};
const jpegOf = async (w: number, h: number, s: number): Promise<ArrayBuffer> => {
  const blob = await new Promise<Blob>((resolve, reject) =>
    drawPage(w, h, s).toBlob(found => (found === null ? reject(new Error('no jpeg')) : resolve(found)), 'image/jpeg', 0.92),
  );
  return blob.arrayBuffer();
};
/** The daemon's frame envelope: `FYBF`, version 2, the page id's length, the page id, the scale in quarters, the JPEG (with its layout size written in). */
const envelope = (pageId: string, jpeg: ArrayBuffer, quarters: number, w: number, h: number): ArrayBuffer => {
  const id = new TextEncoder().encode(pageId);
  const picture = withPictureLayout(new Uint8Array(jpeg), { width: Math.round(w), height: Math.round(h) });
  const out = new Uint8Array(8 + id.byteLength + picture.byteLength);
  out.set([0x46, 0x59, 0x42, 0x46, 2]);
  new DataView(out.buffer).setUint16(5, id.byteLength, false);
  out[7] = quarters;
  out.set(id, 8);
  out.set(picture, 8 + id.byteLength);
  return out.buffer;
};
class FakeSocket implements RemoteBrowserSocket {
  readyState = 0;
  binaryType: BinaryType = 'blob';
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set<(event: Event) => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }
  emit(type: 'open' | 'message', event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  send(): void {}
  close(): void {
    this.readyState = 3;
  }
}
const socketFactory: RemoteBrowserSocketFactory = (_given, scope) => {
  const socket = new FakeSocket();
  // Opens at once, as a socket that is already up does (the viewer listens from the moment the factory returns), then the page's picture follows, again and again.
  queueMicrotask(() => {
    scope.viewer?.set('v1');
    socket.readyState = 1;
    socket.emit('open', new Event('open'));
  });
  let count = 0;
  const timer = setInterval(() => {
    const size = viewport;
    const sharp = scale;
    void jpegOf(size.width, size.height, sharp).then(jpeg => {
      if (socket.readyState !== 1) return;
      socket.emit('message', new MessageEvent('message', { data: envelope('p1', jpeg, Math.round(sharp * 4), size.width, size.height) }));
    });
    count += 1;
    if (count >= 600) clearInterval(timer);
  }, 200);
  return socket;
};
function RealPane(props: RemoteBrowserPaneProps) {
  return <RemoteBrowserPane {...props} socketFactory={socketFactory} />;
}
function Browser({ height }: { readonly height: number }) {
  return (
    <div data-piece style={{ width: W, height, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <BrowserPanel daemon={daemon} sessionId="s3-ferret" dependencies={{ PreviewFrame: () => null, RemotePane: RealPane }} intent={{ id: 1, action: 'show-page', target: 'p1' }} />
    </div>
  );
}

/* ------------------------------------------------------------------ the Connection card of one machine */
const DIRECT = { kind: 'direct', daemonUrl: 'https://home-desktop.example' } as const;
const RELAY = { kind: 'relay', relayUrl: 'wss://relay.example', operator: 'hosted' } as const;
const statsOf = (carrier: 'direct' | 'relay') => () =>
  ({
    carrier,
    pingMs: carrier === 'direct' ? 12 : 64,
    medianMs: carrier === 'direct' ? 14 : 71,
    relayLegIncluded: true,
    missedPercent: 0,
    drops: 0,
    inBytesPerSecond: 14_200,
    outBytesPerSecond: 900,
  }) as never;
/** A connection that simply works: the first carrier tried carried it, so the card has nothing to say about any other. */
function Connection({ relay }: { readonly relay: boolean }) {
  const choice = chooseConnection([relay ? { method: RELAY, reachable: true } : { method: DIRECT, reachable: true }]);
  return (
    <div data-piece style={{ width: W, overflow: 'hidden' }}>
      <ActiveCarrierCard
        choice={choice}
        relayAdvertised
        health={{ kind: 'connected' }}
        machine="Home-desktop"
        daemon="d-home"
        preference={{ value: relay ? 'relay' : 'auto', onChange: () => undefined, availability: { webrtc: true, tunnelPublished: false } }}
        stats={{ source: { read: statsOf(relay ? 'relay' : 'direct') } }}
      />
    </div>
  );
}

const view =
  piece === 'main' ? <Main />
  : piece === 'takeover' || piece === 'browser' ? <Browser height={Number(params.get('h') ?? '702')} />
  : piece === 'connection-relay' ? <Connection relay />
  : <Connection relay={false} />;
createRoot(document.getElementById('root') as HTMLElement).render(view);
