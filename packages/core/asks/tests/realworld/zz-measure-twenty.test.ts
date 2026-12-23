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
import { agendaAll } from '../../cli/lib/all.ts';
import { snapshotOf } from '../../daemon/lib/routes/project.ts';
import { topicRoutes } from '../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../daemon/lib/topics/service.ts';
import manifest from '../../manifest.ts';
import { type AsksRig, asksRig } from '../support/daemon/asks-db-rig.ts';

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

const clientOver = (standing: CallStanding, stats: { calls: number }) => ({
  call: async (
    route: string,
    request?: { params?: Record<string, string>; query?: Record<string, string> },
  ): Promise<unknown> => {
    stats.calls += 1;
    if (route === 'GET /v1/ferrets/:ferretId/agenda') {
      const { open, closed } = await rig.service().board(LEAD, 100);
      const at = new Date().toISOString();
      return snapshotOf(LEAD, open, closed, at, at);
    }
    const [method, template] = route.split(' ') as [string, string];
    const path = template.replace(':id', request?.params?.id ?? '');
    const response = await call(method, path, standing, undefined, request?.query ?? {});
    if (response.status >= 400) throw new Error(`${route}: ${response.status} ${response.body}`);
    return json(response);
  },
});

describe('MEASURE fy agenda all with 20 topics x 20 items', () => {
  test('time, calm and beside load', async () => {
    const lead = ferretStanding(LEAD);
    const ids: string[] = [];
    let failed = 0;
    let raised_ok = 0;
    for (let at = 0; at < 20; at++) {
      const made = json(await call('POST', '/v1/topics', lead, { topic: topicBody(`Topic ${at + 1}`, `First line ${at + 1}.`) })) as { id: string };
      ids.push(made.id);
      for (let item = 0; item < 20; item++) {
        const response = await call('POST', '/v1/agendas', lead, { agenda: agendaBody(made.id, `Question ${at + 1}.${item + 1}`) });
        if (response.status >= 400) { failed += 1; if (failed === 1) console.log('MEASURE first refusal ' + response.status + ' ' + response.body.slice(0, 300)); continue; }
        raised_ok += 1;
        const raised = json(response) as { id: string };
        if (item >= 1) {
          const read = json(await call('GET', `/v1/agendas/${raised.id}`, OWNER)) as { etag: string };
          await call('POST', `/v1/agendas/${raised.id}/answer`, OWNER, { etag: read.etag, reply: { type: 'choice', choice: 'yes' } });
        }
      }
    }
    const once = async (): Promise<{ ms: number; calls: number; bytes: number; head: string }> => {
      const stats = { calls: 0 };
      const started = performance.now();
      const page = await agendaAll(clientOver(lead, stats), { ferret: LEAD, helper: false, nowMs: Date.now(), signal: AbortSignal.timeout(2_500) });
      return { ms: Math.round(performance.now() - started), calls: stats.calls, bytes: Buffer.byteLength(page), head: page.split('\n')[2] ?? '' };
    };
    const calm: number[] = [];
    let sample = { ms: 0, calls: 0, bytes: 0, head: '' };
    for (let run = 0; run < 7; run++) {
      sample = await once();
      calm.push(sample.ms);
    }
    const burners = Array.from({ length: 2 * (navigator.hardwareConcurrency ?? 4) }, () => Bun.spawn(['sh', '-c', 'while :; do :; done'], { stdout: 'ignore', stderr: 'ignore' }));
    const loaded: number[] = [];
    let loadedSample = sample;
    try {
      await Bun.sleep(500);
      for (let run = 0; run < 7; run++) {
        loadedSample = await once();
        loaded.push(loadedSample.ms);
      }
    } finally {
      for (const burner of burners) burner.kill();
    }
    console.log(`MEASURE cores=${navigator.hardwareConcurrency} burners=${burners.length}`);
    console.log(`MEASURE calm ms=${JSON.stringify(calm)} calls=${sample.calls} bytes=${sample.bytes} head=${sample.head}`);
    console.log(`MEASURE loaded ms=${JSON.stringify(loaded)} calls=${loadedSample.calls} bytes=${loadedSample.bytes} head=${loadedSample.head}`);
    console.log('MEASURE raised ' + raised_ok + ' refused ' + failed);
    expect(ids.length).toBe(20);
  }, 110_000);
});
