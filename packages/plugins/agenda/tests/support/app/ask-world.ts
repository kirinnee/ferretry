/**
 * A DEVICE AND A DAEMON FOR THE ASK READS (G1). The daemon serves `GET /v1/agenda/asks` in pages by `cursor` (`''` is the
 * first), each tagged by a digest of its JSON and answered `304` to a request that names that tag; the device is the sealed
 * store that outlives a page. `client()` is a new page load: a new client over the same store, so what one page held the next
 * can draw before the daemon answers. One ask, its child pages and the answer route are scripted beside the list.
 */

import { createHash } from 'node:crypto';
import { requestFlag } from '@ferretry/core-asks/contract/v2';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import type { AskFull, AskRow, AskRowsPage, AskTabsPage } from '../../../contract/index.ts';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';

/** One ask row, overridable field by field. */
export const row = (n: number, over: Partial<AskRow> = {}): AskRow => ({
  id: `A${n}` as AskRow['id'],
  ref: `^A${n}`,
  type: 'task',
  state: 'open',
  title: `Ask ${n}`,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'ferret-1',
  raisedBy: 'agent',
  at: `2026-12-09T10:${String(n % 60).padStart(2, '0')}:00.000Z`,
  ...over,
});

/** A row the machine itself raised under `raiseKey`, marked as a Request (or not) by the machine's own table. */
export const machineRow = (n: number, raiser: string, raiseKey: string, over: Partial<AskRow> = {}): AskRow => {
  const plain = row(n, { raisedBy: 'daemon', raiser, ...over });
  return { ...plain, ...requestFlag({ type: plain.type, raisedBy: plain.raisedBy, raiser, raiseKey }) };
};

/** The list as the machine serves it: `requests=only` and `requests=none` are two lists of the same rows (for `pagesFor`). */
export const sortedPages =
  (rows: () => readonly AskRow[]) =>
  (query: Record<string, string>): AskRowsPage =>
    page(
      rows().filter(each =>
        query.requests === undefined ? true : (query.requests === 'only') === (each.request !== undefined),
      ),
    );

/** The whole ask a row stands for. */
export const full = (n: number, over: Partial<AskFull> & { raiser?: string } = {}): AskFull =>
  ({ ...row(n), why: `Why ${n}`, version: 1, ...over }) as AskFull;

/** One page of rows. */
export const page = (
  rows: readonly AskRow[],
  next: string | null = null,
  extra: Partial<AskRowsPage> = {},
): AskRowsPage => ({
  v: 1,
  entity: 'ask',
  rows: [...rows],
  next,
  version: 1,
  indexedAt: '2026-12-09T10:00:00.000Z',
  ...extra,
});

/** One page of an ask's tabs. */
export const tabsPage = (rows: AskTabsPage['rows'], next: string | null = null): AskTabsPage => ({
  v: 1,
  entity: 'ask',
  rows: [...rows],
  next,
  version: 1,
  indexedAt: '2026-12-09T10:00:00.000Z',
});

interface Asked {
  readonly route: string;
  readonly query: Record<string, string> | undefined;
  readonly params: Record<string, string> | undefined;
  readonly body: unknown;
  readonly headers: Record<string, string> | undefined;
  readonly ifNoneMatch: string | undefined;
}

export interface AskWorld {
  readonly store: ReturnType<typeof memoryHeldStore>;
  readonly daemon: {
    /** The list pages by `cursor` (`''` is the first). */
    pages: Record<string, AskRowsPage>;
    /** The whole asks by id. */
    asks: Record<string, AskFull>;
    /** The E7a agendas by id (`GET /v1/agendas/:id`). */
    agendas: Record<string, unknown>;
    /** Child pages by `<ask>/<child>` (the first page; `<ask>/<child>/<cursor>` for later ones). */
    children: Record<string, unknown>;
    /** The answer route's answer, or a refusal status. */
    answer: { status: number; code?: string; message?: string; did?: string };
    /** Every request that reached the daemon. */
    readonly asked: Asked[];
    /** While set, the list never answers. */
    hang: boolean;
    /** While set, the list refuses with this status. */
    refuse: number | undefined;
    /** The list page for one query (by its `state`, `type` and `cursor`), when a test scripts several lists: `undefined` falls back to `pages`. */
    pagesFor?: (query: Record<string, string>) => AskRowsPage | undefined;
    /** Routes beside the asks (a topic, the search, the audit log): a function answers, an Error is thrown as a refusal. */
    routes?: Record<string, (init: { params?: Record<string, string>; query?: Record<string, string> }) => unknown>;
  };
  /** Says `asks.v2.changed` to every client of this daemon (an ask was written, rewritten or answered), naming the ask where one is given. */
  readonly changed: (ask?: string) => void;
  /** A new page load's client over the device's store. */
  readonly client: () => AgendaCall & {
    readonly subscribe: (event?: unknown, listener?: (payload: never) => void) => () => void;
  };
}

const tagOf = (value: unknown): string => `"${createHash('sha256').update(JSON.stringify(value)).digest('base64url')}"`;

export const askWorld = (pages: Record<string, AskRowsPage> = {}, now: () => number = () => 1_000): AskWorld => {
  const store = memoryHeldStore({ now });
  const daemon: AskWorld['daemon'] = {
    pages,
    asks: {},
    children: {},
    agendas: {},
    answer: { status: 200 },
    asked: [],
    hang: false,
    refuse: undefined,
  };
  const record = (route: string, init: Partial<Asked> & { query?: Record<string, string> } = {}): void => {
    daemon.asked.push({
      route,
      query: init.query,
      params: init.params,
      body: init.body,
      headers: init.headers,
      ifNoneMatch: init.ifNoneMatch,
    });
  };
  const heard = new Set<(payload?: { readonly ask: string }) => void>();
  const client = (): AskWorld['client'] extends () => infer C ? C : never => ({
    subscribe: (_event: unknown, listener?: (payload: never) => void) => {
      if (listener === undefined) return () => undefined;
      const call = listener as unknown as (payload?: { readonly ask: string }) => void;
      heard.add(call);
      return () => void heard.delete(call);
    },
    heldStore: store,
    keeps: () => true,
    call: (async (
      route: string,
      init: {
        params?: Record<string, string>;
        query?: Record<string, string>;
        body?: unknown;
        headers?: Record<string, string>;
      } = {},
    ) => {
      record(route, init);
      const scripted = daemon.routes?.[route];
      if (scripted !== undefined) {
        const answer = scripted(init);
        if (answer instanceof Error) throw answer;
        return answer;
      }
      if (route === 'GET /v1/agenda/asks/:ask') {
        const ask = daemon.asks[init.params?.ask ?? ''];
        if (ask === undefined) throw Object.assign(new Error('not found'), { status: 404, code: 'not-found' });
        return ask;
      }
      if (route === 'GET /v1/agenda/asks/:ask/:child') {
        const key = `${init.params?.ask}/${init.params?.child}`;
        const cursor = init.query?.cursor;
        const body = daemon.children[cursor === undefined ? key : `${key}/${cursor}`];
        // An ask with no tabs answers an empty page, as the machine does.
        if (body === undefined && init.params?.child === 'tabs') return tabsPage([]);
        if (body === undefined) throw Object.assign(new Error('not found'), { status: 404, code: 'not-found' });
        return body;
      }
      if (route === 'GET /v1/agendas/:id') {
        const agenda = daemon.agendas[init.params?.id ?? ''];
        if (agenda === undefined) throw Object.assign(new Error('not found'), { status: 404, code: 'not-found' });
        return agenda;
      }
      if (route === 'PUT /v1/agendas/:id/ticks') return { changed: true };
      if (route === 'POST /v1/agendas/:id/answer') {
        if (daemon.answer.status >= 400)
          throw Object.assign(new Error(daemon.answer.message ?? 'refused'), {
            status: daemon.answer.status,
            code: daemon.answer.code ?? 'refused',
          });
        return { answered: true };
      }
      if (route === 'POST /v1/ferrets/:ferretId/agenda' || route === 'POST /v1/machine/agenda') {
        if (daemon.answer.status >= 400)
          throw Object.assign(new Error(daemon.answer.message ?? 'refused'), {
            status: daemon.answer.status,
            code: daemon.answer.code ?? 'refused',
          });
        return { ok: true, ...(daemon.answer.did === undefined ? {} : { did: daemon.answer.did }) };
      }
      throw Object.assign(new Error(`not served here: ${route}`), { status: 404 });
    }) as AgendaCall['call'],
    conditional: (async (
      route: string,
      _params: unknown,
      init?: { ifNoneMatch?: string; query?: Record<string, string> },
    ) => {
      record(route, { query: init?.query, ifNoneMatch: init?.ifNoneMatch });
      if (route !== 'GET /v1/agenda/asks') throw Object.assign(new Error('not served here'), { status: 404 });
      if (daemon.hang) return await new Promise(() => undefined);
      if (daemon.refuse !== undefined)
        throw Object.assign(new Error('refused'), { status: daemon.refuse, code: 'refused' });
      const body = daemon.pagesFor?.(init?.query ?? {}) ?? daemon.pages[init?.query?.cursor ?? ''];
      if (body === undefined) throw Object.assign(new Error('not found'), { status: 404 });
      const etag = tagOf(body);
      return init?.ifNoneMatch === etag ? { status: 304, etag } : { status: 200, etag, body };
    }) as AgendaCall['conditional'],
  });
  return {
    store,
    daemon,
    client,
    changed: ask => {
      for (const listener of [...heard]) listener(ask === undefined ? undefined : { ask });
    },
  };
};
