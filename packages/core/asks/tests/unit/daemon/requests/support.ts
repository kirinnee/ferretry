/** The rig the Requests tests share: a real asks.sqlite, the topics and requests services over it, and the routes, on a clock a test moves. */
import type { RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { RequestsService } from '../../../../daemon/lib/requests/service.ts';
import { requestRoutes } from '../../../../daemon/lib/routes/request-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { jsonBody, routeDispatcher } from '../routes/support.ts';

const START = Date.parse('2026-12-18T12:00:00.000Z');
export const minutes = (n: number): number => n * 60_000;

export interface RequestsRig {
  readonly rig: AsksRig;
  readonly topics: TopicsService;
  readonly requests: RequestsService;
  /** The clock: set or move it. */
  at: number;
  /** How far every READ of the clock moves it (0: it stands still). */
  tick: number;
  iso(offsetMs?: number): string;
  send(method: string, path: string, who: object, body?: unknown): ReturnType<ReturnType<typeof routeDispatcher>>;
  /** A daemon restart: the database closes and opens again, and the services are made again over it. */
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

export async function requestsRig(
  options: {
    readonly applyDeadlineMs?: number;
    readonly topicsLive?: () => boolean;
    /** The one project every ferret works in; absent: nobody says which. */
    readonly project?: string;
  } = {},
): Promise<RequestsRig> {
  const state = { at: START, tick: 0 };
  const now = (): string => {
    state.at += state.tick;
    return new Date(state.at).toISOString();
  };
  const rig = await asksRig({ now, ...options });
  const wire = () => {
    const topics = new TopicsService({
      store: rig.store(),
      asks: rig.service(),
      clock: { now },
      publish: { changed: () => undefined },
      activity: () => 'unavailable',
      ...(options.topicsLive === undefined ? {} : { topicsLive: options.topicsLive }),
      ...(options.project === undefined
        ? {}
        : { ferretFacts: async () => ({ ended: false, project: options.project as string }) }),
    });
    const requests = new RequestsService({
      store: rig.store(),
      topics,
      asks: rig.service(),
      lineage: { isLeadOf: async (lead, ferret) => rig.leads.get(ferret) === lead },
      clock: { now },
      publish: {
        changed: () => undefined,
        answered: payload => void rig.published.answered.push(payload),
      },
    });
    const call = routeDispatcher({
      ...topicRoutes(
        topics,
        (caller, body, meta, near) => requests.create(caller, body, meta, undefined, { near }),
        false,
      ),
      ...requestRoutes(requests),
    });
    return { topics, requests, call };
  };
  let wired = wire();
  return {
    rig,
    get topics() {
      return wired.topics;
    },
    get requests() {
      return wired.requests;
    },
    get at() {
      return state.at;
    },
    set at(value: number) {
      state.at = value;
    },
    get tick() {
      return state.tick;
    },
    set tick(value: number) {
      state.tick = value;
    },
    iso: (offset = 0) => new Date(state.at + offset).toISOString(),
    send: (method, path, who, body) =>
      wired.call({
        method,
        path,
        headers: who as never,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    restart: async () => {
      await rig.restart();
      wired = wire();
    },
    dispose: async () => await rig.dispose(),
  };
}

export const CHOICE: RequestRaiseInput['round'] = {
  action: {
    type: 'choice',
    options: [
      { id: 'allow', label: 'Allow once' },
      { id: 'deny', label: 'Deny' },
    ],
    recommended: 'deny',
    why: 'Deny is the safe side.',
  },
  after: 'The ferret carries on, or parks.',
};

export const GOT_IT: RequestRaiseInput['round'] = { action: { type: 'got-it' }, after: 'The Request is closed.' };

export const bodyOf = (response: Awaited<ReturnType<ReturnType<typeof routeDispatcher>>>): never =>
  jsonBody(response) as never;
