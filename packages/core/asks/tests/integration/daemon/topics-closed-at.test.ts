import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import {
  ApiError,
  type ApiRequest,
  type ApiResponse,
  type CallStanding,
  errorResponse,
  type FerretId,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { owner, RouteTable, testArrival } from '@ferretry/kernel/testing';
import { topicRoutes } from '../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';
import { topicRouteDecls } from '../../topic-route-decls.ts';
import manifest from '../../../manifest.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';

/**
 * The two reads of the version a rewrite replaced (`GET /v1/topics/:id/previous`, `GET /v1/agendas/:id/previous`), over REAL SQLite
 * and the manifest's own descriptors, admitted by the kernel's route table with a caller's standing: a ferret, the owner and a
 * device read it, a caller with no credential is refused, and every standing is answered exactly as the sibling read of the same
 * object (`GET /v1/topics/:id`, `GET /v1/agendas/:id`): the descriptor is the same `read`, so the previous version can never be
 * reached by someone who cannot read the object. (A device's grants narrow routes that name a capability; `read` names none, so a
 * device whose grants are all off reads the object and its previous version alike. That is Asks' declared descriptor, not new here.)
 *
 * The previous version is the version row a rewrite replaced, which the write already capped at the object's byte limit
 * (`MAX_OBJECT_BYTES`, 768 KiB: the cap is on the version row), so no further cap exists to test here.
 */
/**
 * WHEN AN AGENDA ENDED over REAL SQLite and the kernel's route table: the topic read and a page of the closed list carry `closedAt` beside
 * `at` (the raised time) for an ended agenda, and none for an open one. The topic page's Log orders an ended agenda by it, so an agenda raised
 * at 9 and answered at 11 sits after a task that moved at 10. A counting clock keeps the instants real and ordered.
 */
let rig: AsksRig;
let handlers: Record<string, RouteHandler>;
let tick = 0;
const clock = (): string => {
  tick += 1;
  return new Date(Date.parse('2026-12-19T09:00:00.000Z') + tick * 60_000).toISOString();
};

beforeAll(async () => {
  rig = await asksRig({ now: clock });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: clock },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  handlers = topicRoutes(topics, undefined, false) as unknown as Record<string, RouteHandler>;
});
afterAll(async () => await rig.dispose());

const LEAD = 'f-lead' as FerretId;
const OWNER = ownerStanding('cli');
const FERRET = ferretStanding(LEAD);

const call = async (
  method: string,
  path: string,
  standing: CallStanding | undefined,
  body?: unknown,
): Promise<ApiResponse> => {
  const declared = [...(manifest.actions?.routes ?? []), ...topicRouteDecls].filter(
    route => handlers[route.key] !== undefined,
  );
  const table = new RouteTable(declared);
  const request: ApiRequest = {
    method,
    path: path.split('?')[0] as string,
    query: new Map([...new URLSearchParams(path.split('?')[1] ?? '')].map(([k, v]) => [k, [v]])),
    headers: new Map([['x-fy-request-id', crypto.randomUUID()]]),
    arrival: testArrival(owner()),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
  const found = table.lookup(method, path.split('?')[0] as string);
  if (found.kind === 'not-found') return errorResponse(404, 'not found', 'not_found');
  if (found.kind === 'method-not-allowed') return errorResponse(405, 'method not allowed', 'method_not_allowed');
  const decision = new StandInAdmission(() => standing).admit({
    table: 'route',
    descriptor: found.route,
    request,
    params: found.params,
  });
  if (decision.outcome === 'refused') return decision.response;
  try {
    return await (handlers[found.route.key] as RouteHandler)({ request, params: found.params, ...(standing ?? {}) });
  } catch (error) {
    // As the kernel's dispatcher answers a refusal.
    if (error instanceof ApiError) return errorResponse(error.status, error.message, error.code, error.extra);
    throw error;
  }
};
const json = (response: ApiResponse): Record<string, unknown> => JSON.parse(response.body) as Record<string, unknown>;

const TOPIC = { title: 'Release 5', premise: 'We ship 5.0.', context: '', tabs: [] };
const agenda = (topic: string, title: string) => ({
  title,
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds: [{ action: { type: 'got-it' }, after: 'Closed.' }],
  links: { tasks: [], artifacts: [] },
});
type Summary = { id: string; at: string; closedAt?: string; state: string };

describe('when an agenda ended, on the topic read and the closed list', () => {
  test('an agenda raised at 9 and answered at 11 says both; an open one says only when it was raised', async () => {
    const topic = (json(await call('POST', '/v1/topics', FERRET, { topic: TOPIC })) as { id: string }).id;
    const ended = json(await call('POST', '/v1/agendas', FERRET, { agenda: agenda(topic, 'Answered') })) as {
      id: string;
      etag: string;
    };
    const open = json(await call('POST', '/v1/agendas', FERRET, { agenda: agenda(topic, 'Still open') })) as {
      id: string;
    };
    const answered = await call('POST', `/v1/agendas/${ended.id}/answer`, OWNER, {
      etag: ended.etag,
      reply: { type: 'got-it' },
    });
    expect(answered.status).toBe(200);

    const read = json(await call('GET', `/v1/topics/${topic}`, OWNER)) as { agendas: Summary[] };
    const first = read.agendas.find(each => each.id === ended.id) as Summary;
    const second = read.agendas.find(each => each.id === open.id) as Summary;
    expect(first.state).toBe('answered');
    expect(Date.parse(first.closedAt as string)).toBeGreaterThan(Date.parse(first.at));
    expect(second.closedAt).toBeUndefined();

    const page = json(await call('GET', `/v1/agendas?topic=${topic}&state=closed`, OWNER)) as { agendas: Summary[] };
    expect(page.agendas.map(each => each.id)).toEqual([ended.id]);
    expect(page.agendas[0]).toMatchObject({ at: first.at, closedAt: first.closedAt });
  });
});
