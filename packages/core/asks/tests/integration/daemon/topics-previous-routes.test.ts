import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { NO_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { deviceStanding, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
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
let rig: AsksRig;
let handlers: Record<string, RouteHandler>;

beforeAll(async () => {
  rig = await asksRig();
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  handlers = topicRoutes(topics, undefined, false) as unknown as Record<string, RouteHandler>;
});
afterAll(async () => await rig.dispose());

const LEAD = 'f-lead' as FerretId;
const OWNER = ownerStanding('cli');
const FERRET = ferretStanding(LEAD);
const GRANTED = deviceStanding('phone');
const BARE = deviceStanding('bare', NO_DEVICE_GRANTS);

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
    path,
    query: new Map(),
    headers: new Map([['x-fy-request-id', crypto.randomUUID()]]),
    arrival: testArrival(owner()),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
  const found = table.lookup(method, path);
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
const agenda = (topic: string, after: string) => ({
  title: 'Spec ready',
  topic,
  premise: 'The spec is done.',
  whereWeAre: 'Waiting on you.',
  rounds: [{ action: { type: 'got-it' }, after }],
  links: { tasks: [], artifacts: [] },
});

describe('who may read the previous version of a topic or an agenda', () => {
  let topic = '';
  let agendaId = '';
  beforeAll(async () => {
    const made = json(await call('POST', '/v1/topics', FERRET, { topic: TOPIC })) as { id: string; etag: string };
    topic = made.id;
    expect(
      (await call('PUT', `/v1/topics/${topic}`, FERRET, { etag: made.etag, topic: { ...TOPIC, premise: 'Two.' } }))
        .status,
    ).toBe(200);
    const created = json(await call('POST', '/v1/agendas', FERRET, { agenda: agenda(topic, 'One.') })) as {
      id: string;
      etag: string;
    };
    agendaId = created.id;
    expect(
      (await call('PUT', `/v1/agendas/${agendaId}`, FERRET, { etag: created.etag, agenda: agenda(topic, 'Two.') }))
        .status,
    ).toBe(200);
  });

  test.each([
    ['the owner', OWNER],
    ['a ferret', FERRET],
    ['a device holding the grants', GRANTED],
  ] as const)('%s reads the replaced version of a topic and of an agenda', async (_who, standing) => {
    const before = await call('GET', `/v1/topics/${topic}/previous`, standing);
    expect(before.status).toBe(200);
    expect((json(before).topic as { premise: string }).premise).toBe('We ship 5.0.');
    const old = await call('GET', `/v1/agendas/${agendaId}/previous`, standing);
    expect(old.status).toBe(200);
    expect((json(old).agenda as { rounds: { after: string }[] }).rounds[0]?.after).toBe('One.');
  });

  test('a caller with no credential is refused, and every standing is answered as the read of the object itself', async () => {
    for (const [object, path] of [
      [`/v1/topics/${topic}`, `/v1/topics/${topic}/previous`],
      [`/v1/agendas/${agendaId}`, `/v1/agendas/${agendaId}/previous`],
    ] as const) {
      expect((await call('GET', path, undefined)).status).toBe(401);
      for (const standing of [OWNER, FERRET, GRANTED, BARE]) {
        const sibling = await call('GET', object, standing);
        expect((await call('GET', path, standing)).status).toBe(sibling.status);
      }
    }
  });

  test('a topic is not an agenda: the other route finds nothing', async () => {
    expect((await call('GET', `/v1/agendas/${topic}/previous`, OWNER)).status).toBe(404);
    expect((await call('GET', `/v1/topics/${agendaId}/previous`, OWNER)).status).toBe(404);
  });
});
