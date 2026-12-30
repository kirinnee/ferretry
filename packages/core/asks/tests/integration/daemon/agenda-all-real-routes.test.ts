import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { Database } from 'bun:sqlite';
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
import { snapshotOf } from '../../../daemon/lib/routes/project.ts';
import { topicRoutes } from '../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';
import { topicRouteDecls } from '../../topic-route-decls.ts';
import manifest from '../../../manifest.ts';
import { type AsksRig, asksRig } from '../../support/daemon/asks-db-rig.ts';

/**
 * `fy agenda all` over the REAL routes and REAL SQLite (the same rig as the previous-version routes): six topics and nine items
 * written by a lead ferret (made-up words), one answered by the owner while the ferret was busy. The page must name that item as
 * the ferret's turn, list every own topic and item, hold under 8 KB, and ignore another ferret's topics.
 */
let rig: AsksRig;
let handlers: Record<string, RouteHandler>;
/** The same store with the Topics plugin off (`topicsLive` says false): what a ferret's page gets then. */
let offHandlers: Record<string, RouteHandler>;
let topicsOffNow = false;

beforeAll(async () => {
  rig = await asksRig();
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    // Both ferrets work in one project.
    ferretFacts: async () => ({ ended: false, project: 'orchard' }),
  });
  handlers = topicRoutes(topics) as unknown as Record<string, RouteHandler>;
  const off = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    topicsLive: () => false,
  });
  offHandlers = topicRoutes(off) as unknown as Record<string, RouteHandler>;
});
afterAll(async () => await rig.dispose());

/** Nine made-up questions, each its own: the daemon refuses a question that looks like one already open. */
const TOPICS = ['Release plan', 'Speed numbers', 'Docs sweep', 'Server tidy', 'Colour picks', 'Quiet notes'];
const QUESTIONS = [
  'Release day',
  'Cache lifetime',
  'Module naming',
  'Guide trimming',
  'Search rebuild',
  'Log deletion',
  'Disk relocation',
  'Button colours',
  'Night theme',
];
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
  const active = topicsOffNow ? offHandlers : handlers;
  const declared = [...(manifest.actions?.routes ?? []), ...topicRouteDecls].filter(
    route => active[route.key] !== undefined,
  );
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
    return await (active[found.route.key] as RouteHandler)({ request, params: found.params, ...standing });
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
    // The old board: the real store's rows through the daemon's own projection (the route adds only who may read it).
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

describe('fy agenda all over the real routes', () => {
  const answered: string[] = [];
  beforeAll(async () => {
    const lead = ferretStanding(LEAD);
    const ids: string[] = [];
    for (let at = 1; at <= 6; at++) {
      const made = json(
        await call('POST', '/v1/topics', lead, {
          topic: topicBody(TOPICS[at - 1] as string, `Where ${TOPICS[at - 1]} stands.`),
        }),
      ) as { id: string };
      ids.push(made.id);
    }
    // nine items over the six topics: 2, 2, 2, 1, 1, 1
    const spread = [0, 0, 1, 1, 2, 2, 3, 4, 5];
    const items: string[] = [];
    for (const [at, topicAt] of spread.entries()) {
      const response = await call('POST', '/v1/agendas', lead, {
        agenda: agendaBody(ids[topicAt] as string, QUESTIONS[at] as string),
        // the daemon refuses a question that looks like one already open; these nine are different
        newItem: { reason: 'a different question from the others' },
      });
      expect([response.status, response.status === 200 ? '' : response.body]).toEqual([200, '']);
      items.push((json(response) as { id: string }).id);
    }
    // somebody else's topic with an item: never on this page
    const foreign = json(
      await call('POST', '/v1/topics', ferretStanding(OTHER), { topic: topicBody('Not mine', 'Elsewhere.') }),
    ) as { id: string };
    await call('POST', '/v1/agendas', ferretStanding(OTHER), { agenda: agendaBody(foreign.id, 'Foreign question') });
    // the owner answers one while the lead is busy
    const target = items[2] as string;
    // The etag is read as the ferret that raised it: the owner's read is the older shape, which carries none.
    const read = json(await call('GET', `/v1/agendas/${target}`, lead)) as { etag: string };
    const answer = await call('POST', `/v1/agendas/${target}/answer`, OWNER, {
      etag: read.etag,
      reply: { type: 'choice', choice: 'yes' },
    });
    expect([answer.status, answer.status === 200 ? '' : answer.body]).toEqual([200, '']);
    answered.push(target);
    // The old board: a form he filled in, a choice with a note beside it, a task he marked Done, raised by the lead and answered by him.
    const asks = rig.service();
    const raise = async (name: string, input: Record<string, unknown>): Promise<string> =>
      (await asks.raise(
        LEAD,
        {
          ...input,
          title: name,
          why: 'It matters.',
          about: { kind: 'ferret', ref: LEAD },
          raisedBy: 'agent',
          from: LEAD,
        } as never,
        { requestId: `raise-${name.replaceAll(' ', '-')}`, by: LEAD } as never,
      )) as string;
    const form = await raise('Pick the region', {
      kind: 'form',
      fields: [{ id: 'region', type: 'text', label: 'Which region?' }],
    });
    const choice = await raise('Keep the cache', { kind: 'choice', options: [{ label: 'Keep' }, { label: 'Drop' }] });
    const task = await raise('Do the cleanup', { kind: 'task' });
    await asks.answer('asks', form as never, { effect: 'done', values: { region: 'EU' } } as never, {
      requestId: 'a-form',
      by: 'host',
    });
    await asks.answer(
      'asks',
      choice as never,
      { effect: 'choose', choice: 'Keep', text: 'but only for a week' } as never,
      {
        requestId: 'a-choice',
        by: 'host',
      },
    );
    await asks.answer('asks', task as never, { effect: 'done' } as never, { requestId: 'a-task', by: 'host' });
  });

  test('names the item answered while the ferret was busy, every own topic and item, and nothing of another ferret', async () => {
    const page = await agendaAll(clientFor(ferretStanding(LEAD)), {
      ferret: LEAD,
      helper: false,
      nowMs: Date.now(),
      signal: new AbortController().signal,
    });
    expect(page).toContain('6 open topics');
    for (const title of TOPICS) expect(page).toContain(title);
    // Another ferret's topic is named on the one line of the others, and nothing of it stands anywhere else.
    expect(page.split('\n').filter(line => line.includes('Not mine'))).toEqual([
      expect.stringMatching(
        /^Other ferrets have 1 open topic here \(titles only; your item may go on one that fits\): T\d+ «Not mine» \(all: fy topic ls\)$/u,
      ),
    ]);
    expect(page).not.toContain('Foreign question');
    expect(page).toContain(`${answered[0]}  [choice]  ANSWERED by him, your turn`);
    expect(page).toContain('his answer: choose "yes"');
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(8 * 1024);
  });

  test('what he answered on the old board (a form, a choice, a task marked Done) is on the page, before the topics', async () => {
    const page = await agendaAll(clientFor(ferretStanding(LEAD)), {
      ferret: LEAD,
      helper: false,
      nowMs: Date.now(),
      signal: new AbortController().signal,
    });
    expect(page).toContain('3 old-kind items he answered');
    expect(page).toMatch(/Pick the region .*he form answered: 1\. Which region: EU/u);
    expect(page).toMatch(/Keep the cache .*he chose "Keep"/u);
    expect(page).toMatch(/Do the cleanup .*he marked it done, or answered in his own words/u);
    expect(page.indexOf('Pick the region')).toBeLessThan(page.indexOf('Release plan'));
  });

  test('an item made through the one door (the body `fy agenda add --file` sends) is on the page, and an answered one names the new way to finish it', async () => {
    const lead = ferretStanding(LEAD);
    const made = json(
      await call('POST', '/v1/topics', lead, { topic: topicBody('Garden shed', 'Where the shed stands.') }),
    ) as { id: string };
    const item = json(
      await call('POST', '/v1/agendas', lead, {
        item: itemFile({
          topic: made.id,
          title: 'Three jobs on the frame',
          type: 'todo',
          about: 'The frame needs three jobs.',
          context:
            'The shed in the garden is being built, one part after the other. Its base stands and the frame comes next. It comes up now because the dry weather ends soon.',
          where: 'The base is level.',
          need: 'Tick them as you finish.',
          tabs: 'not-needed',
          steps: [
            { id: 'level', text: 'Check the base' },
            { id: 'brace', text: 'Fit the braces' },
          ],
          after: 'Then the roof is ordered.',
        }),
      }),
    ) as { id: string };
    const page = await agendaAll(clientFor(lead), {
      ferret: LEAD,
      helper: false,
      nowMs: Date.now(),
      signal: new AbortController().signal,
    });
    expect(page).toContain('Garden shed');
    expect(page).toContain(item.id);
    expect(page).toContain('Three jobs on the frame');
    // An answered item (from the six topics above) tells the ferret how to finish it: done --result, not the old topic verb.
    expect(page).toContain('`fy agenda done <id> --result "<what came out>"`');
    expect(page).not.toContain('fy topic agenda put');
  });

  test('does what the start text says: a choice and a to-do from its shapes, listed by all, put whole, his answer, the next round, his ticks kept, done --result', async () => {
    const lead = ferretStanding('f-text' as FerretId);
    const topic = (
      json(await call('POST', '/v1/topics', lead, { topic: topicBody('Fence build', 'Where the fence stands.') })) as {
        id: string;
      }
    ).id;
    const choice = itemFile({
      type: 'choice',
      topic,
      title: 'Pick the post wood',
      about: 'The posts decide how long the fence lasts.',
      context: 'The old fence fell in the storm. A new one is being built, and the posts come first.',
      where: 'Two woods are in the shop.',
      need: 'Pick one wood.',
      tabs: 'not-needed',
      options: [
        { label: 'Cedar', detail: 'Lasts longest.' },
        { label: 'Pine', detail: 'Cheaper.' },
      ],
      recommended: 'Cedar',
      why: 'It outlasts pine.',
      after: 'I order the posts.',
    });
    const todo = itemFile({
      type: 'todo',
      topic,
      title: 'Three jobs on the fence',
      about: 'The fence needs three jobs.',
      context: 'The old fence fell in the storm. The new one is ready to be put up.',
      where: 'The ground is dug.',
      need: 'Tick them as you finish.',
      tabs: 'not-needed',
      steps: [
        { id: 'posts', text: 'Set the posts' },
        { id: 'rails', text: 'Fit the rails' },
        { id: 'boards', text: 'Nail the boards' },
      ],
      after: 'Then I paint it.',
    });
    const ids: string[] = [];
    for (const body of [choice, todo]) {
      // The other tests of this file have open items about a fence too, by other ferrets.
      const made = await call('POST', '/v1/agendas', lead, { item: body, newItem: { reason: 'a fence of its own' } });
      expect([made.status, made.status === 200 ? '' : made.body]).toEqual([200, '']);
      ids.push((json(made) as { id: string }).id);
    }
    const all = (): Promise<string> =>
      agendaAll(clientFor(lead), {
        ferret: 'f-text' as FerretId,
        helper: false,
        nowMs: Date.now(),
        signal: new AbortController().signal,
      });
    const page = await all();
    expect(page).toContain('Pick the post wood');
    expect(page).toContain('Three jobs on the fence');
    // His two ticks, then the answer to the choice.
    for (const [step, words] of [
      ['posts', 'Set the posts'],
      ['rails', 'Fit the rails'],
    ] as const)
      expect(
        (await call('PUT', `/v1/agendas/${ids[1]}/ticks`, OWNER, { round: 1, step, text: words, done: true })).status,
      ).toBe(200);
    const read = json(await call('GET', `/v1/agendas/${ids[0]}`, lead)) as { etag: string };
    expect(
      (
        await call('POST', `/v1/agendas/${ids[0]}/answer`, OWNER, {
          etag: read.etag,
          reply: { type: 'choice', choice: 'cedar' },
        })
      ).status,
    ).toBe(200);
    expect(await all()).toContain('ANSWERED by him, your turn');
    // The next round is the same put, whole: the answered choice becomes a Got it, nothing else asked.
    const answered = json(await call('GET', `/v1/agendas/${ids[0]}`, lead)) as { etag: string };
    const next = await call('PUT', `/v1/agendas/${ids[0]}`, lead, {
      etag: answered.etag,
      item: itemFile({
        type: 'got-it',
        topic,
        title: 'Posts are cedar',
        about: 'He chose cedar.',
        where: 'The posts are ordered.',
        need: 'Press Got it.',
        tabs: 'not-needed',
        after: 'Nothing is asked of you.',
      }),
    });
    expect([next.status, next.status === 200 ? '' : next.body]).toEqual([200, '']);
    // The list keeps his ticks through a whole rewrite.
    const list = json(await call('GET', `/v1/agendas/${ids[1]}`, lead)) as {
      etag: string;
      page?: { ticks?: { done: Record<string, unknown> } };
    };
    const rewrite = await call('PUT', `/v1/agendas/${ids[1]}`, lead, {
      etag: list.etag,
      stillTrue: ['overview', 'steps'],
      item: { ...todo, now: todo.now.replace('The ground is dug.', 'The posts and rails are in.') },
    });
    expect([rewrite.status, rewrite.status === 200 ? '' : rewrite.body]).toEqual([200, '']);
    const after = json(await call('GET', `/v1/agendas/${ids[1]}`, lead)) as {
      page?: { ticks?: { done: Record<string, unknown> } };
    };
    expect(Object.keys(after.page?.ticks?.done ?? {}).sort()).toEqual(['posts', 'rails']);
    // done --result on an object is the Topics service's own door: finish-agenda.test.ts runs it over the same routes' store.
  });

  test('a FERRET reads its own open items with their topics, never another ferret’s, and the page goes on when the topic list says off', async () => {
    const lead = ferretStanding(LEAD);
    const mine = await call('GET', '/v1/agendas', lead, undefined, { ferret: LEAD });
    expect(mine.status).toBe(200);
    const own = (
      json(mine) as { agendas: { id: string; state: string; waiting: string; at: string; topic?: string }[] }
    ).agendas;
    expect(own.length).toBeGreaterThanOrEqual(9);
    expect(own.every(item => item.topic !== undefined && item.at !== '')).toBe(true);
    // another ferret's id is refused for a ferret; the owner may read any
    expect((await call('GET', '/v1/agendas', lead, undefined, { ferret: OTHER })).status).toBe(403);
    expect((await call('GET', '/v1/agendas', ferretStanding(OTHER), undefined, { ferret: LEAD })).status).toBe(403);
    const others = (
      json(await call('GET', '/v1/agendas', OWNER, undefined, { ferret: OTHER })) as { agendas: { title: string }[] }
    ).agendas;
    expect(others.map(item => item.title)).toEqual(['Foreign question']);
    // with no topic and no ferret it is the refusal it always was
    expect((await call('GET', '/v1/agendas', lead)).status).toBe(400);

    // topics off (the plugin says so): the answer has no topics, and the page still lists every open item of the lead and says so
    topicsOffNow = true;
    let page: string;
    try {
      page = await agendaAll(clientFor(lead), {
        ferret: LEAD,
        helper: false,
        nowMs: Date.now(),
        signal: new AbortController().signal,
      });
    } finally {
      topicsOffNow = false;
    }
    expect(page).toContain('Open items (topics are off, so none is shown with its topic):');
    expect(page).toContain('Topics are off on this machine');
    expect(page).toContain('Release day');
    expect(page).not.toContain('Foreign question');
    // the item the owner answered while the lead was busy (state answered, no close reason) is given with his words
    expect(page).toContain('that he answered, newest first (your turn):');
    expect(page).toMatch(/his answer: .*yes/u);
    expect(own.some(item => item.state === 'answered')).toBe(true);

    // a Got it he pressed is answered but is not "your turn": it is left out of the answered list, a real answer stays
    const gotIt = json(
      await call('POST', '/v1/agendas', lead, {
        agenda: {
          title: 'The shed is painted',
          topic: own[0]?.topic,
          premise: 'Told for the record.',
          whereWeAre: 'Done.',
          rounds: [{ action: { type: 'got-it' }, after: 'Nothing is asked of you.' }],
          links: { tasks: [], artifacts: [] },
        },
        newItem: { reason: 'a different question from the others' },
      }),
    ) as { id: string };
    const read = json(await call('GET', `/v1/agendas/${gotIt.id}`, lead)) as { etag: string };
    const pressed = await call('POST', `/v1/agendas/${gotIt.id}/answer`, OWNER, {
      etag: read.etag,
      reply: { type: 'got-it' },
    });
    expect([pressed.status, pressed.status === 200 ? '' : pressed.body]).toEqual([200, '']);
    const afterPress = (
      json(await call('GET', '/v1/agendas', lead, undefined, { ferret: LEAD })) as {
        agendas: { id: string; state: string }[];
      }
    ).agendas;
    expect(afterPress.find(item => item.id === gotIt.id)).toBeUndefined();
    expect(afterPress.filter(item => item.state === 'answered').length).toBeGreaterThanOrEqual(1);

    // a Request is an item too, and the list marks it (a Request row is written beside the lead's first open item)
    const first = own.find(item => item.state === 'open') as { id: string };
    const raw = new Database(rig.path);
    raw.exec('PRAGMA busy_timeout = 5000');
    raw
      .prepare(
        "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, '{}', 'request', '2999-01-01T00:00:00.000Z', 'p-1')",
      )
      .run(Number(first.id.slice(1)));
    raw.close();
    const again = (
      json(await call('GET', '/v1/agendas', lead, undefined, { ferret: LEAD })) as {
        agendas: { id: string; request?: true }[];
      }
    ).agendas;
    expect(again.find(item => item.id === first.id)?.request).toBe(true);
  });

  test('the topics come in the same answer: a quiet topic stays, an item somebody else raised on the ferret’s topic stays, a ferret reads only its own, topics off leaves them out', async () => {
    const lead = ferretStanding(LEAD);
    const quiet = json(
      await call('POST', '/v1/topics', lead, { topic: topicBody('Silent harbour', 'Nothing is open here.') }),
    ) as { id: string };
    const answerOf = async (standing: CallStanding = lead) =>
      json(await call('GET', '/v1/agendas', standing, undefined, { ferret: LEAD })) as {
        topics?: { id: string; topic: { title: string }; agendas: { id: string; title: string }[] }[];
        topicsOff?: boolean;
      };
    // 1. a quiet topic with no open item is in the answer, and on the page
    const on = await answerOf();
    expect(on.topicsOff).toBeUndefined();
    expect(on.topics?.find(each => each.id === quiet.id)?.agendas).toEqual([]);
    // 2. what somebody else (the owner, as the Board does) raised on the ferret's topic is in that topic's read
    const target = on.topics?.find(each => each.topic.title === 'Release plan') as { id: string };
    const theirs = await call('POST', '/v1/agendas', OWNER, {
      agenda: agendaBody(target.id, 'Approve the plan for the night work'),
      newItem: { reason: 'raised by the owner on the lead’s topic' },
    });
    expect([theirs.status, theirs.status === 200 ? '' : theirs.body]).toEqual([200, '']);
    const after = await answerOf();
    expect(after.topics?.find(each => each.id === target.id)?.agendas.map(each => each.title)).toContain(
      'Approve the plan for the night work',
    );
    const page = await agendaAll(clientFor(lead), {
      ferret: LEAD,
      helper: false,
      nowMs: Date.now(),
      signal: new AbortController().signal,
    });
    expect(page).toContain('Silent harbour');
    expect(page).toContain('Approve the plan for the night work');
    // 3. a ferret reads only its own: the other ferret, naming the lead, is refused
    expect((await call('GET', '/v1/agendas', ferretStanding(OTHER), undefined, { ferret: LEAD })).status).toBe(403);
    // 4. topics off: no topics in the answer, and it says why
    topicsOffNow = true;
    try {
      const off = await answerOf();
      expect(off.topics).toBeUndefined();
      expect(off.topicsOff).toBe(true);
    } finally {
      topicsOffNow = false;
    }
  });
});
