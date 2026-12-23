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
import { agendaAll } from '../../../cli/lib/all.ts';
import { topicRoutes } from '../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';
import manifest from '../../../manifest.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';

/**
 * `fy agenda all` over the REAL routes and REAL SQLite (the same rig as the previous-version routes): six topics and nine items
 * written by a lead ferret (made-up words), one answered by the owner while the ferret was busy. The page must name that item as
 * the ferret's turn, list every own topic and item, hold under 8 KB, and ignore another ferret's topics.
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
  handlers = topicRoutes(topics) as unknown as Record<string, RouteHandler>;
});
afterAll(async () => await rig.dispose());

const LEAD = 'f-lead' as FerretId;
const OTHER = 'f-other' as FerretId;
const OWNER = ownerStanding('cli');

const call = async (
  method: string,
  path: string,
  standing: CallStanding,
  body?: unknown,
  query: Record<string, string> = {},
): Promise<ApiResponse> => {
  const declared = (manifest.actions?.routes ?? []).filter(route => handlers[route.key] !== undefined);
  const table = new RouteTable(declared);
  const request: ApiRequest = {
    method,
    path,
    query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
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
    return await (handlers[found.route.key] as RouteHandler)({ request, params: found.params, ...standing });
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error.status, error.message, error.code, error.extra);
    throw error;
  }
};
const json = (response: ApiResponse): Record<string, unknown> => JSON.parse(response.body) as Record<string, unknown>;

const topicBody = (title: string, first: string) => ({
  title,
  premise: `Why ${title} exists.`,
  context: '',
  tabs: [{ id: 'status', title: 'Status', type: 'markdown', body: `# Status\n\n${first}\n` }],
});
const agendaBody = (topic: string, title: string) => ({
  title,
  topic,
  premise: `Pick one for ${title}.`,
  whereWeAre: 'Waiting on you.',
  rounds: [
    {
      action: {
        type: 'choice',
        options: [
          { id: 'yes', label: 'Yes', detail: 'Do it.' },
          { id: 'no', label: 'No', detail: 'Leave it.' },
        ],
        recommended: 'yes',
        why: 'It is cheap.',
      },
      after: 'I carry on.',
    },
  ],
  links: { tasks: [], artifacts: [] },
});

/** The routes a CLI would call, answered by the real handlers as `standing`. */
const clientFor = (standing: CallStanding) => ({
  call: async (
    route: string,
    request?: { params?: Record<string, string>; query?: Record<string, string> },
  ): Promise<unknown> => {
    if (route === 'GET /v1/ferrets/:ferretId/agenda')
      return {
        v: 1,
        sessionId: 'f-lead',
        items: [],
        resolved: [],
        count: 0,
        parseErrors: 0,
        updatedAt: '2026-12-23T00:00:00.000Z',
      };
    const [method, template] = route.split(' ') as [string, string];
    const path = template.replace(':id', request?.params?.id ?? '');
    const response = await call(method, path, standing, undefined, request?.query ?? {});
    if (response.status >= 400) throw new Error(`${route}: ${response.status} ${response.body}`);
    return json(response);
  },
});

describe('fy agenda all over the real routes', () => {
  const answered: string[] = [];
  beforeAll(async () => {
    const lead = ferretStanding(LEAD);
    const ids: string[] = [];
    for (let at = 1; at <= 6; at++) {
      const made = json(
        await call('POST', '/v1/topics', lead, { topic: topicBody(`Topic ${at}`, `Where topic ${at} stands.`) }),
      ) as { id: string };
      ids.push(made.id);
    }
    // nine items over the six topics: 2, 2, 2, 1, 1, 1
    const spread = [0, 0, 1, 1, 2, 2, 3, 4, 5];
    const items: string[] = [];
    for (const [at, topicAt] of spread.entries()) {
      const made = json(
        await call('POST', '/v1/agendas', lead, { agenda: agendaBody(ids[topicAt] as string, `Question ${at + 1}`) }),
      ) as { id: string };
      items.push(made.id);
    }
    // somebody else's topic with an item: never on this page
    const foreign = json(
      await call('POST', '/v1/topics', ferretStanding(OTHER), { topic: topicBody('Not mine', 'Elsewhere.') }),
    ) as { id: string };
    await call('POST', '/v1/agendas', ferretStanding(OTHER), { agenda: agendaBody(foreign.id, 'Foreign question') });
    // the owner answers one while the lead is busy
    const target = items[2] as string;
    const read = json(await call('GET', `/v1/agendas/${target}`, OWNER)) as { etag: string };
    const answer = await call('POST', `/v1/agendas/${target}/answer`, OWNER, {
      etag: read.etag,
      reply: { type: 'choice', choice: 'yes' },
    });
    expect(answer.status).toBe(200);
    answered.push(target);
  });

  test('names the item answered while the ferret was busy, every own topic and item, and nothing of another ferret', async () => {
    const page = await agendaAll(clientFor(ferretStanding(LEAD)), {
      ferret: LEAD,
      helper: false,
      nowMs: Date.now(),
      signal: new AbortController().signal,
    });
    expect(page).toContain('6 open topics');
    for (const at of [1, 2, 3, 4, 5, 6]) expect(page).toContain(`Topic ${at}`);
    expect(page).not.toContain('Not mine');
    expect(page).not.toContain('Foreign question');
    expect(page).toContain(`${answered[0]}  [choice]  ANSWERED by him, your turn`);
    expect(page).toContain('his answer: choose "yes"');
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(8 * 1024);
  });
});
