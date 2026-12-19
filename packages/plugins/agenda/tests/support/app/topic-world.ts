/**
 * A TOPIC'S DAEMON, SCRIPTED (Work E16): `GET /v1/topics/:id`, the agendas routes and the answer route over a plain table, each
 * request recorded. A topic page draws from `runtime.client` and `runtime.connection` only, so the runtime here is exactly that.
 */

import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import type { AgendaOpenRead, AgendaSummaryRead, TopicReadView } from '../../../app/lib/topic-read.ts';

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
  },
  agendas: [],
  ...over,
});

export const openAgenda = (n: number, over: Partial<AgendaOpenRead> = {}): AgendaOpenRead => ({
  id: `A${n}` as AgendaOpenRead['id'],
  etag: `etag-${n}`,
  agenda: { title: `Agenda ${n}`, premise: 'p', whereWeAre: `Where we are on ${n}.` },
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
  agendas: Record<string, AgendaOpenRead>;
  closed: { agendas: AgendaSummaryRead[]; next?: string } | { status: number };
  answer: { status: number; message?: string } | undefined;
  /** Board's ranked decisions for the topic: its answer, or a status to refuse with (a machine with no board is 404). */
  ranking: unknown;
  /** Notifies every `asks.v2.changed` listener. */
  changed: () => void;
}

export const topicWorld = (options: { readonly noSubscribe?: boolean } = {}): TopicWorld => {
  const listeners = new Set<() => void>();
  const asked: TopicWorld['asked'] = [];
  const world = {
    asked,
    topic: topicRead(),
    agendas: {},
    closed: { agendas: [] },
    answer: undefined,
    ranking: { status: 404 },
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
      if (route === 'GET /v1/agendas/:id') {
        const found = world.agendas[init?.params?.id ?? ''];
        return found ?? refuse(404);
      }
      if (route === 'GET /v1/agendas') {
        if ('status' in world.closed) return refuse(world.closed.status);
        return world.closed;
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
    subscribe: (_event: unknown, listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  if (options.noSubscribe === true) delete (client as { subscribe?: unknown }).subscribe;
  Object.assign(world, {
    runtime: { client, connection: { daemonId: 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } },
    changed: () => {
      for (const listener of listeners) listener();
    },
  });
  return world;
};
