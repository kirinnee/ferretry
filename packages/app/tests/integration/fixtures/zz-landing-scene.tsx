/**
 * SCRATCH (throwaway, never for the product): the real App over the repo's own fake machine (`mobile-fake-daemon.ts`), with a
 * richer set of MADE-UP ferrets, chats, asks, sends, panes and a drive hook (`window.__fy`) for the landing-page pictures.
 * No daemon, no network, nothing from any real machine: every name, folder and number is invented.
 *
 *   /d/ws/ferrets                       the ferret list          /d/ws/ferrets/<ferret>/chat   a ferret's chat
 *   /d/ws/find?list=mine                the Find page            /d/ws/insights                cost and tokens
 *   ?mode=light|dark                    the look is Paint with Watercolour, in that mode (what a fresh browser starts on)
 *   ?pages=1                            mika's browser page is open (a tab of its own)      ?terms=0  no terminals are listed
 *   ?unlock=1                           the machine asks for a passkey on opening (the real unlock sheet)
 *   ?done=1                             mika's chat is the finished job, and mika is waiting for its next task
 *
 * `window.__fakeRequests` lists every path the page asked for that the fake machine has no answer for (a probe aid).
 */
import { createRoot } from 'react-dom/client';
import type { SocketListeners, TransportAnswer, TransportRequest, TransportSocket } from '../../../src/client/transport.ts';
import { type DaemonlessPorts, registeredDaemonless, registeredPasskey } from '../../../src/connect/provides.ts';
import { WebCryptoRelayCrypto } from '../../../src/session/webcrypto.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { THEME_PREFERENCES_KEY, ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { answerFor } from './mobile-fake-daemon.ts';
import { voiceSocket, VOICE_ENGINE } from './zz-landing-voice.ts';
import { encodeBrowserStreamChunks } from '../../../../plugins/browsers/contract/wire/stream.ts';
import { frameEnvelope, PAGE, pageViewport, paneRoute } from './zz-landing-panes.ts';
import { landingConversationSync } from './zz-landing-sync.ts';
import {
  ASK_FULL,
  ASKS,
  type RowsByFerret,
  devServerLog,
  FERRETS,
  FIND_ITEMS,
  FIND_ITEMS_PUBLIC,
  FIND_LISTS,
  INSIGHT_INDEX,
  INSIGHT_ROWS,
  QUEUE_BY_FERRET,
  rowsByFerret,
  SENDS_BY_FERRET,
  summaryOf,
} from './zz-landing-data.ts';

const params = new URLSearchParams(window.location.search);
const surfaces = generated.surfaces;
const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;
const AT = new Date().toISOString();
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

/** The page's own scenario knobs. */
const scene = {
  /** `?done=1`: mika's job is finished and mika waits for its next task. */
  done: params.get('done') === '1',
};
const resting = (id: string): boolean => (scene.done && id === 'mika') || id === 'theo' || id === 'kai';

/** theo's open ask, in the older per-ferret shape the chat's agenda line and the "open" summary read. */
const THEO_ITEM = {
  id: 'A1',
  source: 'agent-raised',
  sourceRef: null,
  sourceSeq: 1,
  subject: ASKS[0]?.title ?? '',
  why: ASK_FULL.why,
  waitingSince: ago(6),
  howToResolve: 'Answer it here or on the agenda.',
  raisedBy: 'agent',
  raisedBySession: 'theo',
  raisedByName: 'theo',
  ask: { kind: 'multiple-choice', options: [{ label: '3 attempts' }, { label: '5 attempts' }] },
};

const DAY_MATCHER = /\{day="([^"]*)"\}/u;
const insightsAnswer = (request: TransportRequest): unknown => {
  const glob = DAY_MATCHER.exec(request.query?.q ?? '')?.[1] ?? null;
  const rows =
    glob === null
      ? INSIGHT_ROWS
      : INSIGHT_ROWS.filter(row => (glob.endsWith('*') ? row.day.startsWith(glob.slice(0, -1)) : row.day === glob));
  return {
    kind: 'raw',
    query: request.query?.q ?? '{}',
    parsed: {
      groupBy: [],
      matchers: glob === null ? [] : [{ label: 'day', op: '=', value: glob, wildcard: glob.endsWith('*') }],
    },
    scope: { allSessions: true, indexed: INSIGHT_ROWS.length, matched: rows.length },
    index: INSIGHT_INDEX,
    limit: 500,
    truncated: false,
    results: rows,
  };
};

const transport: FakeTransport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces));
  if (params.get('unlock') === '1' && request.path !== '/v1/health' && !request.path.startsWith('/v1/access'))
    return json({ code: 'unlock_required', error: 'this machine asks for a passkey' }, 401);
  const path = request.path.split('?')[0] ?? request.path;
  const ferretId = /^\/v1\/ferrets\/([^/]+)\//u.exec(path)?.[1];
  const pane = paneRoute(ferretId ?? 'mika', request, params);
  if (pane !== undefined) return pane;
  const live = FERRETS.map(f => (resting(f.id) ? { ...f, state: 'idle', stateAt: ago(1) } : f));
  if (path === '/v1/ferrets' && request.method === 'GET') return json(live);
  if (path === '/v1/registry-find' && request.method === 'GET') {
    const q = (request.query?.q ?? '').toLowerCase();
    const kind = request.query?.kind;
    const listId = request.query?.list;
    const only = request.query?.installed === 'true';
    const all = [...FIND_ITEMS, ...FIND_ITEMS_PUBLIC];
    const items = all.filter(
      item =>
        (listId === undefined || item.list.id === listId) &&
        (kind === undefined || item.kind === kind) &&
        (!only || item.installed) &&
        (q === '' || item.name.includes(q)),
    );
    return json({ items, lists: FIND_LISTS.filter(list => listId === undefined || list.id === listId), indexing: false });
  }
  if (path === '/v1/voice/engine' && request.method === 'GET') return json(VOICE_ENGINE);
  if (path === '/v1/usage/insights' && request.method === 'GET') return json(insightsAnswer(request));
  if (path === '/v1/agenda/asks' && request.method === 'GET')
    return json({ v: 1, entity: 'ask', rows: ASKS, next: null, version: 1, indexedAt: AT, total: { n: ASKS.length, exact: true } });
  if (path === '/v1/agenda/asks/A1' && request.method === 'GET') return json(ASK_FULL);
  if (path === '/v1/agenda/open' && request.method === 'GET') return json({ sessions: [{ sessionId: 'theo', items: [THEO_ITEM] }] });
  const ferretMatch = /^\/v1\/ferrets\/([^/]+)(\/.*)?$/u.exec(path);
  if (ferretMatch !== null && request.method === 'GET') {
    const [, id = '', rest = ''] = ferretMatch;
    if (rest === '') return json(resting(id) ? { ...summaryOf(id), state: 'idle' } : summaryOf(id));
    if (rest === '/prompt')
      return json({ turnState: FERRETS.some(f => f.id === id && f.state === 'working') && !resting(id) ? 'working' : 'your-turn', turnStateAt: AT });
    if (rest === '/sends') return json({ sends: [...(SENDS_BY_FERRET[id] ?? [])] });
    if (rest === '/queue') return json({ messages: [...(QUEUE_BY_FERRET[id] ?? [])], nextCursor: null });
    if (rest === '/agenda')
      return json({
        v: 1,
        sessionId: id,
        items: id === 'theo' ? [THEO_ITEM] : [],
        resolved: [],
        count: id === 'theo' ? 1 : 0,
        parseErrors: 0,
        updatedAt: ago(1),
      });
  }
  const answer = answerFor(request);
  if (answer !== undefined) return answer;
  unanswered.push(`${request.method} ${request.path}`);
  return json({ code: 'not_found', error: 'the fake machine has no answer' }, 404);
});
transport.autoOpenFeed = true;

/** Every stream the page opened: its route, whether it is still open, and what it sent (a terminal says its size there). */
const streams: { path: string; closed: boolean; listeners: SocketListeners }[] = [];
const termSizes = new Map<string, { cols: number; rows: number }>();
let frameSerial = 0;
transport.socket = (path, listeners): TransportSocket => {
  if (path.startsWith('/v1/voice/stream')) return voiceSocket(listeners);
  const record = { path, closed: false, listeners };
  streams.push(record);
  const socket: TransportSocket = {
    send: frame => {
      if (typeof frame !== 'string') return;
      try {
        const sent = JSON.parse(frame) as { type?: unknown; cols?: unknown; rows?: unknown };
        const id = /\/terminals\/([a-f0-9]{12})\/stream/u.exec(path)?.[1];
        if (sent.type === 'resize' && typeof sent.cols === 'number' && typeof sent.rows === 'number' && id !== undefined)
          termSizes.set(id, { cols: sent.cols, rows: sent.rows });
      } catch {
        // not JSON: a key press, nothing to learn
      }
    },
    close: () => {
      record.closed = true;
    },
  };
  // A stream the machine accepted: tell the pane it is open, shortly after it asked.
  if (path.includes('/browser/stream') || path.includes('/terminals/')) setTimeout(() => listeners.onOpen?.(), 120);
  return socket;
};

const openStream = (part: string): SocketListeners | undefined =>
  streams.find(s => s.path.includes(part) && !s.closed)?.listeners;

interface Drive {
  readonly sockets: () => string[];
  readonly unanswered: () => string[];
  /** The size the terminal's viewer last asked for, or null before it said. */
  readonly termSize: (id: string) => { readonly cols: number; readonly rows: number } | null;
  /** Write text (ANSI allowed) into one open terminal, as the machine's stream would. */
  readonly terminalWrite: (id: string, text: string) => string;
  /** The whole dev server log, cut to the width the terminal's viewer asked for. */
  readonly devServerLog: (id: string) => string;
  /** One JPEG frame for a browser page, from a base64 JPEG. `quarters` is the scale the pixels were drawn at, times 4. */
  readonly browserFrame: (pageId: string, jpegBase64: string, quarters?: number) => string;
  /** The page size the viewer last asked the machine for. */
  readonly pageViewport: () => unknown;
}
(window as unknown as { __fy: Drive }).__fy = {
  sockets: () => streams.map(s => `${s.closed ? 'x' : 'o'} ${s.path}`),
  unanswered: () => [...unanswered],
  termSize: id => termSizes.get(id) ?? null,
  terminalWrite: (id, text) => {
    const listeners = openStream(`/terminals/${id}/stream`);
    if (listeners === undefined) return 'no socket';
    listeners.onOpen?.();
    listeners.onFrame(new TextEncoder().encode(text));
    return 'ok';
  },
  devServerLog: id => devServerLog(termSizes.get(id)?.cols ?? 100),
  browserFrame: (pageId, jpegBase64, quarters = 8) => {
    const listeners = openStream('/browser/stream');
    if (listeners === undefined) return 'no socket';
    const jpeg = Uint8Array.from(atob(jpegBase64), c => c.charCodeAt(0));
    frameSerial += 1;
    for (const chunk of encodeBrowserStreamChunks(frameSerial, frameEnvelope(pageId, jpeg, quarters), 48_000))
      listeners.onFrame(chunk);
    return 'ok';
  },
  pageViewport: () => pageViewport(),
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
// The REAL passkey prompt (Access's), over a browser that holds no passkey for this machine.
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
const rows: RowsByFerret = rowsByFerret(scene.done);
landingConversationSync(runtime, rows);

const storage = memoryStore();
// The look a fresh browser starts on, said out loud so nothing else picks another: Paint with Watercolour, in the mode asked.
writeRecord(storage, THEME_PREFERENCES_KEY, {
  style: 'paint',
  palette: 'watercolour',
  keepPalette: false,
  mode: params.get('mode') === 'dark' ? 'dark' : 'light',
  textScale: 'default',
});
const themes = new ThemePreferenceStore(storage);
(window as unknown as { __fyThemes: ThemePreferenceStore }).__fyThemes = themes;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <App
      runtime={runtime}
      themes={themes}
      layouts={new DeviceLayoutStore(storage)}
      browser={window}
      scroll={new ScrollMemory(null)}
    />,
  );
