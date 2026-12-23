/**
 * SCRATCH (not for commit): the real App over the repo's own fake machine (`mobile-fake-daemon.ts`), with a richer set of
 * made-up ferrets, chats, asks, panes and a drive hook (`window.__fy`) for the landing-page pictures. All content is invented.
 */
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { type DaemonlessPorts, registeredDaemonless, registeredPasskey } from '../../../src/connect/provides.ts';
import { WebCryptoRelayCrypto } from '../../../src/session/webcrypto.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { Dialog } from '../../../src/ui/dialog.tsx';
import { Button } from '../../../src/ui/primitives.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { THEME_PREFERENCES_KEY, ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { answerFor } from './mobile-fake-daemon.ts';
import { voiceSocket, VOICE_ENGINE } from './zz-paint-voice.ts';
import { encodeBrowserStreamChunks } from '../../../../plugins/browsers/contract/wire/stream.ts';
import { frameEnvelope, paneRoute } from './zz-paint-panes.ts';
import { landingConversationSync } from './zz-paint-sync.ts';
import {
  FIND_ITEMS,
  ASKS,
  FERRETS,
  PERMISSION,
  ROWS_BY_FERRET,
  SENDS_BY_FERRET,
  QUEUE_BY_FERRET,
  summaryOf,
} from './zz-paint-data.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const surfaces = generated.surfaces;
const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;
const AT = new Date().toISOString();

/** The page's own scenario knobs: which ferret waits on a permission, which sends are held, whether the link is down. */
/** SPEED SCRATCH: ?rows=N clones the six invented ferrets up to N distinct invented rows. */
const WANT_ROWS = Number(params.get('rows') ?? '0');
const manyFerrets = (): typeof FERRETS =>
  WANT_ROWS <= FERRETS.length
    ? FERRETS
    : [
        ...FERRETS,
        ...Array.from({ length: WANT_ROWS - FERRETS.length }, (_, i) => {
          const base = (i < 60 ? FERRETS[i % FERRETS.length] : FERRETS[i % 2]) as (typeof FERRETS)[number];
          const n = i + FERRETS.length + 1;
          return { ...base, id: `${base.id}-${n}`, name: `${base.id}-${n}`, title: `${base.title} (${n})` };
        }),
      ];
const scene = {
  permissionFor: params.get('permission') ?? '',
  idle: new Set((params.get('idle') ?? '').split(',').filter(Boolean)),
  working: new Set((params.get('working') ?? '').split(',').filter(Boolean)),
};

const transport: FakeTransport = new FakeTransport(
  (request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
    const path = request.path.split('?')[0] ?? request.path;
    if (path === '/v1/plugins') return json(inventoryOf(surfaces));
    if (params.get('unlock') === '1' && path !== '/v1/health' && !path.startsWith('/v1/access'))
      return json({ code: 'unlock_required', error: 'this machine asks for a passkey' }, 401);
    const ferretId = /^\/v1\/ferrets\/([^/]+)\//u.exec(path)?.[1];
    const pane = paneRoute(ferretId ?? 'mika', request, params);
    if (pane !== undefined) return pane;
    const live = manyFerrets().map(f =>
      f.id === scene.permissionFor || scene.idle.has(f.id) ? { ...f, state: 'idle' } : f,
    );
    if (path === '/v1/ferrets' && request.method === 'GET') return json(live);
    if (path === '/v1/registry-find' && request.method === 'GET') {
      const q = (request.query?.q ?? '').toLowerCase();
      const kind = request.query?.kind;
      const listId = request.query?.list;
      const items = FIND_ITEMS.filter(
        i =>
          (listId === undefined || i.list.id === listId) &&
          (kind === undefined || i.kind === kind) &&
          (q === '' || i.name.includes(q)),
      );
      return json({
        items,
        lists: [
          { id: 'mine', name: 'Harbor team', type: 'yours', state: 'ready' },
          { id: 'mcp', name: 'MCP Registry', type: 'public', state: 'ready' },
        ],
        indexing: false,
      });
    }
    if (path === '/v1/voice/engine' && request.method === 'GET') return json(VOICE_ENGINE);
    if (path === '/v1/agenda/asks')
      return json({
        v: 1,
        entity: 'ask',
        rows: [
          ...ASKS,
          ...manyFerrets()
            .filter(x => x.id.startsWith('theo-'))
            .slice(0, 9)
            .map((x, k) => ({
              ...ASKS[0],
              id: `A${100 + k}`,
              ref: `^A${100 + k}`,
              about: { kind: 'ferret', ref: x.id },
              from: x.id,
            })),
        ],
        next: null,
        version: 1,
        indexedAt: AT,
      });
    const ferretMatch = /^\/v1\/ferrets\/([^/]+)(\/.*)?$/u.exec(path);
    if (ferretMatch !== null && request.method === 'GET') {
      const [, id = '', rest = ''] = ferretMatch;
      if (rest === '')
        return json(
          id === scene.permissionFor || scene.idle.has(id) ? { ...summaryOf(id), state: 'idle' } : summaryOf(id),
        );
      if (rest === '/prompt') {
        if (scene.permissionFor === id)
          return json({ turnState: 'needs-input', turnStateAt: AT, permissionRequest: PERMISSION });
        const f = FERRETS.find(entry => entry.id === id);
        return json({
          turnState: f?.state === 'working' && !scene.idle.has(id) ? 'working' : 'your-turn',
          turnStateAt: AT,
        });
      }
      if (rest === '/sends') return json({ sends: SENDS_BY_FERRET[id] ?? [] });
      if (rest === '/queue') return json({ messages: QUEUE_BY_FERRET[id] ?? [], nextCursor: null });
    }
    const answer = answerFor(request);
    if (answer !== undefined) return answer;
    unanswered.push(`${request.method} ${request.path}`);
    return json({ code: 'not_found', error: 'the fake machine has no answer' }, 404);
  },
);
transport.autoOpenFeed = true;
const baseSocket = transport.socket.bind(transport);
transport.socket = (path, listeners) => {
  if (path.startsWith('/v1/voice/stream')) return voiceSocket(listeners);
  const made = baseSocket(path, listeners);
  // A stream the daemon accepted: tell the pane it is open, shortly after it asked.
  if (path.includes('/browser/stream') || path.includes('/terminals/')) setTimeout(() => listeners.onOpen?.(), 120);
  return made;
};
let serial = 0;
(window as unknown as { __fy: unknown }).__fy = {
  transport,
  /** Push one `draft` frame onto the open chat stream of `ferret` (the reply being written right now). */
  draft: (ferret: string, text: string, end = false) => {
    const sock = transport.sockets.find(s => s.path.includes('/v1/events') && s.path.includes(ferret) && !s.closed);
    if (sock === undefined) return 'no socket';
    const body = end
      ? { sessionId: ferret, id: 'reply-1', at: new Date().toISOString(), end: true }
      : { sessionId: ferret, id: 'reply-1', at: new Date().toISOString(), from: 0, text };
    sock.listeners.onOpen?.();
    sock.listeners.onFrame(JSON.stringify({ kind: 'draft', draft: body }));
    return 'ok';
  },
  live: (ferret: string, live: Record<string, unknown>) => {
    const sock = transport.sockets.find(s => s.path.includes('/v1/events') && s.path.includes(ferret) && !s.closed);
    if (sock === undefined) return 'no socket';
    sock.listeners.onFrame(
      JSON.stringify({ kind: 'live', live: { sessionId: ferret, at: new Date().toISOString(), ...live } }),
    );
    return 'ok';
  },
  browserFrame: (pageId: string, b64: string) => {
    const sock = transport.sockets.find(s => s.path.includes('/browser/stream') && !s.closed);
    if (sock === undefined) return 'no socket';
    serial += 1;
    for (const chunk of encodeBrowserStreamChunks(
      serial,
      frameEnvelope(
        pageId,
        Uint8Array.from(atob(b64), c => c.charCodeAt(0)),
      ),
      48_000,
    ))
      sock.listeners.onFrame(chunk);
    return 'ok';
  },
  terminalWrite: (id: string, text: string) => {
    const sock = transport.sockets.find(s => s.path.includes('/terminals/' + id) && !s.closed);
    if (sock === undefined) return 'no socket';
    sock.listeners.onOpen?.();
    sock.listeners.onFrame(new TextEncoder().encode(text));
    return 'ok';
  },
  sockets: () => transport.sockets.map(s => `${s.closed ? 'x' : 'o'} ${s.path}`),
};

const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
list.add({ daemon: 'ws', machine: 'harbor-laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
const crypto = new WebCryptoRelayCrypto();
const unreachable = async (): Promise<never> => {
  throw new Error('this scene pairs with nothing');
};
const daemonlessPorts: DaemonlessPorts = {
  crypto,
  subtle: window.crypto.subtle,
  indexedDB: window.indexedDB,
  now: () => Date.now(),
  after: (delayMs, run) => void window.setTimeout(run, delayMs),
  daemons: list,
  pairDirect: unreachable,
  pair: unreachable,
  hostedRelay: async () => ({ kind: 'undetermined', reason: 'this scene reads no relay directory' }),
};
const passkey = registeredPasskey(surfaces, {
  clientOf: (daemon, plugin) => runtime.client(daemon, plugin),
  daemons: list,
  origin: window.location.origin,
  credentials: {
    create: async () => Promise.reject(new DOMException('no passkey here', 'NotAllowedError')),
    get: async () => Promise.reject(new DOMException('no passkey here', 'NotAllowedError')),
  },
});
const runtime: ShellRuntime = new ShellRuntime({
  appVersion: generated.appVersion,
  surfaces,
  daemons: list,
  connect: async () => transport,
  passkey: () => passkey.passkey,
  daemonless: { views: registeredDaemonless(surfaces, daemonlessPorts).views, location: () => window.location.href },
  address: window,
});
/** SPEED SCRATCH: ?chat=long repeats mika's invented conversation 14 times (ids renamed) so the chat has something to scroll. */
const LONG_CHAT = params.get('chat') === 'long';
const rowsFor: Record<string, readonly object[]> = LONG_CHAT
  ? {
      ...ROWS_BY_FERRET,
      mika: Array.from({ length: 14 }, (_, k) =>
        (ROWS_BY_FERRET.mika ?? []).map((r, i) => {
          const row = r as { id: string; tool?: { id: string } };
          return {
            ...row,
            id: `${row.id}-${k}`,
            version: { epoch: 1, seq: k * 100 + i + 1 },
            ...(row.tool === undefined ? {} : { tool: { ...row.tool, id: `${row.tool.id}-${k}` } }),
          };
        }),
      ).flat(),
    }
  : ROWS_BY_FERRET;
landingConversationSync(runtime, rowsFor);

const storage = memoryStore();
if (params.get('style') !== null)
  writeRecord(storage, THEME_PREFERENCES_KEY, {
    style: params.get('style'),
    palette: params.get('palette') ?? 'studio',
    mode: params.get('mode') ?? 'light',
    textScale: 'default',
  });
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <>
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={window}
        scroll={new ScrollMemory(null)}
      />
      {params.get('dialogToggle') === '1' ? <ToggleDialog /> : null}
      {params.get('dialog') === '1' ? (
        <Dialog
          open
          onClose={() => undefined}
          title="Stop this ferret?"
          closeLabel="Close"
          footer={
            <>
              <Button variant="secondary">Keep working</Button>
              <Button variant="primary">Stop it</Button>
            </>
          }
        >
          <p>Mika is part way through the rate limit work. Its notes stay, and you can wake it again later.</p>
        </Dialog>
      ) : null}
    </>,
  );

function ToggleDialog() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        data-speed-open
        onClick={() => setOpen(true)}
        style={{ position: 'fixed', right: 8, bottom: 8, zIndex: 5, padding: 12 }}
        type="button"
      >
        Open dialog
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Stop this ferret?"
        closeLabel="Close"
        footer={
          <>
            <Button variant="secondary">Keep working</Button>
            <Button variant="primary">Stop it</Button>
          </>
        }
      >
        <p>Mika is part way through the rate limit work. Its notes stay, and you can wake it again later.</p>
      </Dialog>
    </>
  );
}
