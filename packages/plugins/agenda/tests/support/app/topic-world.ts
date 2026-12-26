/**
 * A TOPIC'S DAEMON, SCRIPTED (Work E16): `GET /v1/topics/:id`, the agendas routes and the answer route over a plain table, each
 * request recorded. A topic page draws from `runtime.client`, `runtime.connection` and `runtime.answers` only, so the runtime here is exactly that.
 */

import { type ClosedCursor, closedCursorBefore } from '@ferretry/core-asks/contract/v2';
import { MemoryAgendaOutboxBackend } from '../../../app/features/outbox/agenda-outbox.ts';
import { NO_RETRY_TIMERS } from './outbox-no-retry.ts';
import { AgendaAnswers } from '../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { full } from './ask-world.ts';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import { closedPlace } from '../../../app/lib/topic-model.ts';
import type { AgendaOpenRead } from '../../../app/lib/topic-read.ts';
import type { AgendaSummaryRead, TopicReadView } from '@ferretry/core-asks/contract/v2';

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

/** When agenda `n` ended in the scripted daemons below: later ones later, an hour apart. */
export const endedAtOf = (n: number): string => new Date(Date.UTC(2026, 11, 1) + n * 3_600_000).toISOString();

/** An agenda the owner answered, ended at {@link endedAtOf} unless said otherwise. */
export const ended = (n: number, over: Partial<AgendaSummaryRead> = {}): AgendaSummaryRead =>
  summary(n, { state: 'answered', at: endedAtOf(n), closedAt: endedAtOf(n), ...over });

/** The place of agenda `n` in the closed list (what a page goes on from). */
export const placeOf = (n: number): ClosedCursor => closedPlace(ended(n));

/** Closed agendas newest end first, ties by id (the order Asks serves them in). */
const closedOrder = (rows: readonly AgendaSummaryRead[]): AgendaSummaryRead[] =>
  [...rows].sort((left, right) =>
    closedPlace(left) === closedPlace(right) ? 0 : closedCursorBefore(closedPlace(left), closedPlace(right)) ? 1 : -1,
  );

/** The topic read of a daemon that holds `rows` closed: its first twenty and where the rest go on from. */
export const liveClosed = (rows: readonly AgendaSummaryRead[], over: Partial<TopicReadView> = {}): TopicReadView => {
  const sorted = closedOrder(rows);
  const first = sorted.slice(0, 20);
  const last = first.at(-1);
  return topicRead({
    agendas: first,
    ...(sorted.length > 20 && last !== undefined ? { moreClosed: closedPlace(last) } : {}),
    ...over,
  });
};

/** `GET /v1/agendas?state=closed` over `rows` as Asks serves it: after the place `before`, `limit` at a time, `next` the place the page ended at. */
export const closedServer =
  (rows: () => readonly AgendaSummaryRead[]) =>
  (query: Record<string, string>): { agendas: AgendaSummaryRead[]; next?: string } => {
    const below = closedOrder(rows()).filter(
      row => query.before === undefined || closedCursorBefore(closedPlace(row), query.before as ClosedCursor),
    );
    const limit = Number(query.limit ?? '20');
    const page = below.slice(0, limit);
    const last = page.at(-1);
    return { agendas: page, ...(below.length > limit && last !== undefined ? { next: closedPlace(last) } : {}) };
  };

export const openAgenda = (n: number, over: Partial<AgendaOpenRead> = {}): AgendaOpenRead => ({
  id: `A${n}` as AgendaOpenRead['id'],
  etag: `etag-${n}`,
  agenda: { title: `Agenda ${n}`, premise: 'p', whereWeAre: `Where we are on ${n}.`, links: { tasks: [] } },
  action: {
    type: 'choice',
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ],
    recommended: 'yes',
    why: 'It is cheaper.',
  } as AgendaOpenRead['action'],
  ...over,
});

export interface TopicWorld {
  readonly runtime: AgendaRuntime;
  readonly asked: { readonly route: string; readonly init: Record<string, unknown> | undefined }[];
  topic: TopicReadView | { status: number };
  /** What `GET /v1/topics/:id/previous` answers (the version the last rewrite replaced); none: refused 404. */
  previous: unknown;
  agendas: Record<string, AgendaOpenRead>;
  /** The whole ask (`GET /v1/agenda/asks/:ask`) by id: its raiser and raise key. None: an ordinary board ask. `null`: the read fails. */
  asks: Record<string, { raiser?: string; raiseKey?: string } | null>;
  closed: { agendas: AgendaSummaryRead[]; next?: string } | { status: number };
  /** When set, answers every read of a page of closed agendas (the daemon's own paging, see {@link closedServer}) in place of `closed`. */
  closedFn:
    | ((query: Record<string, string>) => { agendas: AgendaSummaryRead[]; next?: string } | { status: number })
    | undefined;
  /** While set, a page of closed agendas waits for it before answering (a read still in flight). */
  closedGate: Promise<void> | undefined;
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
    agendas: {},
    asks: {},
    closed: { agendas: [] },
    closedFn: undefined,
    closedGate: undefined,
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
        await world.closedGate;
        const answer = world.closedFn === undefined ? world.closed : world.closedFn(init?.query ?? {});
        if ('status' in answer) return refuse(answer.status);
        return answer;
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
  Object.assign(world, {
    runtime: {
      client,
      answers: new AgendaAnswers(
        new AskStore(),
        () => client as never,
        () => undefined,
        { backend: new MemoryAgendaOutboxBackend(), ...NO_RETRY_TIMERS },
      ),
      // the Agenda's own half reads `connection`; the topic page (Topics) reads `daemon`
      connection: { daemonId: 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      daemon: 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    },
    changed: () => notify('asks.v2.changed'),
    boardChanged: () => notify('board.changed'),
  });
  return world;
};
