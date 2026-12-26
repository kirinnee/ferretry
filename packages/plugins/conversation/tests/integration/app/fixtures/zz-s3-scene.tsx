/** THROWAWAY (website pictures): segment 3 "remote-first". REAL components with their REAL styles, fed made-up data only. */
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
import { fetchRemoteBrowserStatus, runRemoteBrowserAction } from '../../../../../browsers/app/lib/remote-browser.ts';
import { paneState } from '../../../../../browsers/tests/support/app/browser-pane-state.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { MachinesCard } from '../../../../../remotes/app/machines-card.tsx';
import type { Machine } from '../../../../../remotes/contract/index.ts';
import { PairedDaemonRow } from '../../../../../access/app/features/pairing/paired-daemon-row.tsx';
import type { DaemonConnectionRecord } from '../../../../../access/app/shell-pairing.ts';
import { ActiveCarrierCard } from '../../../../../connections/app/features/carrier/active-carrier-card.tsx';
import { CarrierPreferenceSelector } from '../../../../../connections/app/features/carrier/carrier-preference-selector.tsx';
import { chooseConnection } from '../../../../../connections/app/lib/connection.ts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { withPictureLayout } from '../../../../../browsers/contract/wire/picture-layout.ts';

const params = new URLSearchParams(window.location.search);
const setLook = (name: string): void => {
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
};
setLook(params.get('theme') ?? 'studio-light');
const piece = params.get('piece') ?? 'terminal';
const W = 390;

/* ------------------------------------------------------------------ terminal (real deck + real phone key bar) */
const E = '\x1b';
const dim = (s: string) => `${E}[2m${s}${E}[22m`;
const bold = (s: string) => `${E}[1m${s}${E}[22m`;
const green = (s: string) => `${E}[32m${s}${E}[39m`;
const CYAN = (s: string) => `${E}[36m${s}${E}[39m`;
const RUN = [
  `${green('●')} ${bold('bun test')}`,
  `${dim('✓ src/cart/total.test.ts')}`,
  `${dim('✓ src/cart/coupon.test.ts')}`,
  `${dim('✓ src/checkout/form.test.ts')}`,
  `  ${green('42 pass')}   0 fail   3 files`,
  `${dim('Ran 42 tests in 812 ms')}`,
  ``,
  `${green('●')} ${bold('git log --oneline -3')}`,
  `  ${CYAN('a1f2e3d')} fix: an empty email is caught before it is sent`,
  `  ${CYAN('9c8b7a2')} test: cover the login form`,
  `  ${CYAN('5d4e6f7')} chore: update the shop tests`,
  ``,
  `${green('●')} ${bold('bun build')}`,
  `${dim('  built in 1.4 s')}`,
  ``,
  `${dim('kai@nova-desktop')}:~/shop $ `,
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
        <TerminalsPanel
          connection={daemon}
          subject="s3-session"
          dependencies={deck.dependencies}
        />
      </WorkspaceInstancesProvider>
    </div>
  );
}

/* ------------------------------------------------------------------ paired computers (the list rows of the machine switcher) */
const record = (daemonId: string, daemonName: string, baseUrl: string): DaemonConnectionRecord =>
  ({ daemonId, daemonName, baseUrl, pairedAt: 1, lastSelectedAt: 1 }) as DaemonConnectionRecord;
const PAIRED = [
  record('d-nova', 'Nova-desktop', 'https://nova-desktop.example'),
  record('d-kai', 'Kai-laptop', 'https://kai-laptop.example'),
  record('d-mika', 'Mika-cloud-box', 'https://mika-cloud-box.example'),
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
const Paired = () => (
  <div data-piece style={{ width: W }}>
    <PairedList />
  </div>
);

/** MAIN: the three computers, one chosen, and that computer's terminal with the phone keys. */
function Main() {
  return (
    <div data-piece style={{ width: W, height: 780, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div style={{ padding: '4px 0 14px' }}>
        <PairedList />
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <TerminalBody height="100%" />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ remote machines card */
const machine = (id: string, name: string, capabilities: readonly string[]): Machine =>
  ({
    id,
    name,
    online: true,
    lastSeenAt: new Date().toISOString(),
    capabilities,
  }) as unknown as Machine;
function Machines() {
  return (
    <div data-piece style={{ width: W }}>
      <MachinesCard
        machines={[
          machine('m-kai', 'Kai-mac-worker', ['browser']),
          machine('m-nova', 'Nova-browser-box', ['browser']),
          machine('m-mika', 'Mika-phone-lab', ['android', 'browser']),
        ]}
        nowMs={Date.now()}
        busy={false}
        failure={null}
        asking={null}
        invite={null}
        onAdd={() => undefined}
        onAskRevoke={() => undefined}
        onCancelRevoke={() => undefined}
        onRevoke={() => undefined}
        onDoneInvite={() => undefined}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ the browser the agent opened (the REAL pane over a fake stream) */
const PAGES = [{ id: 'p1', url: 'https://shop.example/orders', title: 'Orders · Kite Supplies' }] as const;
let viewport = { width: 390, height: 500 };
let scale = 2;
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
const client = {
  call: async (route: string, init?: { body?: unknown }) => {
    if (route === 'GET /v1/ferrets/:ferretId/browser') return statusFor();
    if (route === 'POST /v1/ferrets/:ferretId/browser') {
      const action = init?.body as BrowserAction;
      if (action.action === 'resize') {
        viewport = { width: action.width, height: action.height };
        if (action.scale !== undefined) scale = action.scale;
      }
      return { status: statusFor(), result: snapshotFor() };
    }
    throw new Error('nothing here');
  },
  subscribe: () => () => undefined,
} as unknown as PluginClient;
const daemon: BrowserDaemon = { daemonId: 's3-daemon', client };

/** A made-up page, drawn in-page: the page PIXELS are a stand-in; the pane, its bar and controls are the real ones. */
const drawPage = (w: number, h: number, s: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  const g = c.getContext('2d');
  if (g === null) throw new Error('no 2d context');
  g.scale(s, s);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#f5f6f8';
  g.fillRect(0, 0, w, 52);
  g.fillStyle = '#2b62d9';
  g.beginPath();
  g.arc(22, 26, 9, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#16181d';
  g.font = '600 16px system-ui, sans-serif';
  g.fillText('Kite Supplies', 40, 31);
  g.fillStyle = '#5b6270';
  g.font = '13px system-ui, sans-serif';
  g.fillText('Orders · today', w - 16 - g.measureText('Orders · today').width, 31);
  g.fillStyle = '#16181d';
  g.font = '700 20px system-ui, sans-serif';
  g.fillText('New orders', 16, 86);
  g.fillStyle = '#5b6270';
  g.font = '13px system-ui, sans-serif';
  g.fillText('4 to pack', 16, 106);
  const rows: readonly (readonly [string, string, string])[] = [
    ['1042', 'Rex O.', 'Paid'],
    ['1041', 'Mika L.', 'Packing'],
    ['1040', 'Kai T.', 'Paid'],
    ['1039', 'Nova P.', 'Sent'],
  ];
  rows.forEach(([id, who, state], index) => {
    const y = 124 + index * 62;
    g.fillStyle = '#ffffff';
    g.strokeStyle = '#e3e6eb';
    g.beginPath();
    g.roundRect(12.5, y + 0.5, w - 25, 52, 8);
    g.fill();
    g.stroke();
    g.fillStyle = '#16181d';
    g.font = '600 14px system-ui, sans-serif';
    g.fillText(`#${id}`, 26, y + 22);
    g.fillStyle = '#5b6270';
    g.font = '13px system-ui, sans-serif';
    g.fillText(who, 26, y + 41);
    const paid = state === 'Paid';
    g.fillStyle = paid ? '#e2f4e7' : state === 'Packing' ? '#fff1d6' : '#e7edfb';
    g.beginPath();
    g.roundRect(w - 88, y + 15, 68, 24, 12);
    g.fill();
    g.fillStyle = paid ? '#1d7a3f' : state === 'Packing' ? '#9a5b00' : '#2b62d9';
    g.font = '600 12px system-ui, sans-serif';
    g.fillText(state, w - 88 + 34 - g.measureText(state).width / 2, y + 31);
  });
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
    const set = this.listeners.get(type) ?? new Set();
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
    if (count >= 400) clearInterval(timer);
  }, 250);
  return socket;
};
function RealPane(props: RemoteBrowserPaneProps) {
  return <RemoteBrowserPane {...props} socketFactory={socketFactory} />;
}
function StillPane({ daemon: given, scope, onStateChange }: RemoteBrowserPaneProps) {
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const read = useCallback(async () => setStatus(await fetchRemoteBrowserStatus(given, scope)), [given, scope]);
  const runAction = useCallback(
    (action: BrowserAction) => void runRemoteBrowserAction(given, scope, action).then(read),
    [given, scope, read],
  );
  useEffect(() => {
    const stream = window.setTimeout(() => {
      scope.viewer?.set('v1');
      void read();
    }, 300);
    return () => {
      window.clearTimeout(stream);
      scope.viewer?.set(undefined);
    };
  }, [scope, read]);
  useEffect(() => {
    onStateChange?.(paneState({ status, busy: false, error: null, runAction }));
  }, [status, onStateChange, runAction]);
  const picture = useMemo(() => drawPage(W, 470, 2).toDataURL('image/jpeg', 0.92), []);
  return (
    <section aria-label="Shared remote browser" className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
      <img src={picture} alt="" style={{ display: 'block', width: '100%', height: 'auto' }} />
    </section>
  );
}
function Browser({ height, still = false }: { readonly height: number; readonly still?: boolean }) {
  return (
    <div data-piece style={{ width: W, height, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <BrowserPanel daemon={daemon} sessionId="s3-ferret" dependencies={{ PreviewFrame: () => null, RemotePane: still ? StillPane : RealPane }} intent={{ id: 1, action: 'show-page', target: 'p1' }} />
    </div>
  );
}

/* ------------------------------------------------------------------ the Connection card of one machine */
const DIRECT = { kind: 'direct', daemonUrl: 'https://nova-desktop.example' } as const;
const RELAY = { kind: 'relay', relayUrl: 'wss://rendezvous.example', operator: 'hosted' } as const;
const TUNNEL = { kind: 'tunnel', tunnelUrl: 'https://nova-desktop.example' } as const;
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
function Connection({ relay }: { readonly relay: boolean }) {
  const choice = relay
    ? chooseConnection([
        { method: DIRECT, reachable: false, detail: 'connection timed out (1006)' },
        { method: TUNNEL, reachable: false, detail: 'connection timed out (1006)' },
        { method: RELAY, reachable: true },
      ])
    : chooseConnection([{ method: DIRECT, reachable: true }]);
  return (
    <div data-piece style={{ width: W, overflow: 'hidden' }}>
      <ActiveCarrierCard
        choice={choice}
        relayAdvertised
        health={{ kind: 'connected' }}
        machine="Nova-desktop"
        daemon="d-nova"
        preference={{ value: 'default', onChange: () => undefined, availability: { webrtc: true, tunnelPublished: true } }}
        stats={{ source: { read: statsOf(relay ? 'relay' : 'direct') } }}
      />
    </div>
  );
}

/** The choice on its own: which carriers this device walks to reach the machine. */
const Choice = () => (
  <div data-piece style={{ width: W }}>
    <CarrierPreferenceSelector legend="How this device connects" value="default" onChange={() => undefined} availability={{ webrtc: true, tunnelPublished: true }} />
  </div>
);

const view =
  piece === 'main' ? <Main />
  : piece === 'terminal' ? (
      <div data-piece style={{ width: W }}>
        <TerminalBody height={Number(params.get('h') ?? '470')} />
      </div>
    )
  : piece === 'connection-choice' ? <Choice />
  : piece === 'browser' ? <Browser height={Number(params.get('h') ?? '540')} />
  : piece === 'browser-still' ? <Browser still height={Number(params.get('h') ?? '560')} />
  : piece === 'machines' ? <Machines />
  : piece === 'paired' ? <Paired />
  : piece === 'connection-relay' ? <Connection relay />
  : <Connection relay={false} />;
createRoot(document.getElementById('root') as HTMLElement).render(view);
