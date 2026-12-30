/**
 * A TOPIC'S DAEMON, SCRIPTED (Work E16): `GET /v1/topics/:id`, the agendas routes and the answer route over a plain table, each
 * request recorded. A topic page draws from `runtime.client` and `runtime.connection` only, so the runtime here is exactly that.
 */

import { noteClientDaemon } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { AgendaSummaryRead, TopicReadView } from '../../../contract/index.ts';
import type { TopicRuntime } from '../../../app/lib/topic-runtime.ts';

/** The one machine every scripted topic world is on. */
export const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

/** The whole ask `GET /v1/agenda/asks/:ask` answers for ask `n`: made-up words, overridable field by field. */
const full = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: `A${n}`,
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
  why: `Why ${n}`,
  version: 1,
  ...over,
});

export const summary = (n: number, over: Partial<AgendaSummaryRead> = {}): AgendaSummaryRead => ({
  id: `A${n}` as AgendaSummaryRead['id'],
  title: `Agenda ${n}`,
  state: 'open',
  waiting: 'owner',
  action: 'choice',
  urgency: 1,
  at: '2026-12-18T10:00:00.000Z',
  ...over,
});

export const topicRead = (over: Partial<TopicReadView> = {}): TopicReadView => ({
  id: 'A1' as TopicReadView['id'],
  etag: 'e1',
  state: 'open',
  topic: {
    title: 'Ship the topic page',
    premise: 'The owner reads one topic on one page.',
    context: 'Work wiring E16.',
    tabs: [{ id: 'status', title: 'Status', type: 'status', body: 'Building.' }],
    pinned: [],
  },
  agendas: [],
  updatedAt: '2026-12-18T09:00:00.000Z',
  ...over,
});

export interface TopicWorld {
  /** What the topic page reads a machine through. */
  readonly runtime: TopicRuntime;
  /** The machine's client, as the shell hands it to a screen. */
  readonly client: PluginClient;
  readonly asked: { readonly route: string; readonly init: Record<string, unknown> | undefined }[];
  topic: TopicReadView | { status: number };
  /** The ferrets the machine lists (`GET /v1/ferrets`), by id and name: none unless a test says. */
  ferrets: { id: string; name: string }[];
  /** What `GET /v1/topics/:id/previous` answers (the version the last rewrite replaced); none: refused 404. */
  previous: unknown;
  agendas: Record<string, unknown>;
  /** The whole ask (`GET /v1/agenda/asks/:ask`) by id: its raiser and raise key. None: an ordinary board ask. `null`: the read fails. */
  asks: Record<string, { raiser?: string; raiseKey?: string } | null>;
  closed: { agendas: AgendaSummaryRead[]; next?: string } | { status: number };
  /** The open agendas past the topic read's first page, by the `before` cursor a page is asked with: its answer, or a status to refuse with. */
  openPages: Record<string, { agendas: AgendaSummaryRead[]; next?: string } | { status: number }>;
  /** While set, a page of open agendas waits for it before answering (a read still in flight). */
  openGate: Promise<void> | undefined;
  answer: { status: number; message?: string } | undefined;
  /** Board's ranked decisions for the topic: its answer, or a status to refuse with (a machine with no board is 404). */
  ranking: unknown;
  /** The board's task history for the topic (`GET /v1/board/history`), by the `before` cursor a page is asked with ('' for the first), or a status to refuse with; none: a machine with no board (404). */
  history: Record<
    string,
    { entries: { task: string; title: string; at: string; text: string }[]; next: string | null } | { status: number }
  >;
  /** Notifies every `asks.v2.changed` listener. */
  changed: () => void;
  /** Notifies every `board.changed` listener. */
  boardChanged: () => void;
}

export const topicWorld = (options: { readonly noSubscribe?: boolean } = {}): TopicWorld => {
  const heard = new Map<string, Set<() => void>>();
  const notify = (name: string): void => {
    for (const listener of heard.get(name) ?? []) listener();
  };
  const asked: TopicWorld['asked'] = [];
  const world = {
    asked,
    topic: topicRead(),
    ferrets: [],
    agendas: {},
    asks: {},
    closed: { agendas: [] },
    openPages: {},
    openGate: undefined,
    answer: undefined,
    ranking: { status: 404 },
    history: {},
  } as unknown as TopicWorld;
  const refuse = (status: number, message = 'refused'): never => {
    throw Object.assign(new Error(message), { status, code: 'refused' });
  };
  const client = {
    call: async (route: string, init?: { params?: Record<string, string>; query?: Record<string, string> }) => {
      asked.push({ route, init: init as Record<string, unknown> | undefined });
      if (route === 'GET /v1/topics/:id') {
        if ('status' in world.topic) {
          if (world.topic.status === 0) throw 'the session dropped';
          return refuse(world.topic.status);
        }
        return world.topic;
      }
      if (route === 'GET /v1/ferrets') return world.ferrets;
      if (route === 'GET /v1/topics/:id/previous') return world.previous ?? refuse(404);
      if (route === 'GET /v1/agenda/asks/:ask') {
        const found =
          world.asks[init?.params?.ask ?? ''] === undefined ? { raiser: 'board' } : world.asks[init?.params?.ask ?? ''];
        return found === null ? refuse(502) : full(Number((init?.params?.ask ?? 'A0').slice(1)), found as never);
      }
      if (route === 'GET /v1/agendas/:id') {
        const found = world.agendas[init?.params?.id ?? ''];
        return found ?? refuse(404);
      }
      if (route === 'GET /v1/agendas' && init?.query?.state === 'open') {
        await world.openGate;
        const page = world.openPages[init.query.before ?? ''];
        if (page === undefined) return { agendas: [] };
        return 'status' in page ? refuse(page.status) : page;
      }
      if (route === 'GET /v1/agendas') {
        if ('status' in world.closed) return refuse(world.closed.status);
        return world.closed;
      }
      if (route === 'GET /v1/board/history') {
        const page = world.history[init?.query?.before ?? ''];
        if (page === undefined) return refuse(404);
        return 'status' in page ? refuse(page.status) : page;
      }
      if (route === 'GET /v1/board/work/decisions') {
        const ranking = world.ranking as { status?: number };
        return typeof ranking.status === 'number' ? refuse(ranking.status) : world.ranking;
      }
      if (route === 'POST /v1/agendas/:id/answer') {
        if (world.answer?.status === 0) throw 'the session dropped';
        if (world.answer !== undefined) return refuse(world.answer.status, world.answer.message);
        return { answered: true };
      }
      return refuse(404);
    },
    subscribe: (event: { readonly name: string }, listener: () => void) => {
      const set = heard.get(event.name) ?? new Set<() => void>();
      set.add(listener);
      heard.set(event.name, set);
      return () => void set.delete(listener);
    },
  };
  if (options.noSubscribe === true) delete (client as { subscribe?: unknown }).subscribe;
  noteClientDaemon(client as never, DAEMON);
  Object.assign(world, {
    client,
    runtime: { client, daemon: DAEMON },
    changed: () => notify('asks.v2.changed'),
    boardChanged: () => notify('board.changed'),
  });
  return world;
};
