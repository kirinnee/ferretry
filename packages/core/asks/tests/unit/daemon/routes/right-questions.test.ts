import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  ANSWER_IN_APP,
  answerEnd,
  dayEndMark,
  GH_FINAL_QUESTION_KEY,
  GH_FOR_HOUR,
  GH_FOR_TODAY,
  GH_LEAVE_QUESTION_KEY,
  GH_QUESTION_KEY,
  isRightQuestion,
  MERGE_QUESTION_KEY,
  OWNER_ANSWERS,
  READ_FIRST,
  requireDeviceForRight,
  requireVersionForRight,
  WORDS_STAY,
} from '../../../../contract/v2/index.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, device, human, jsonBody, routeDispatcher, warden } from './support.ts';

/**
 * A YES THAT GIVES A RIGHT IS TAKEN FROM A PAIRED DEVICE ALONE (`right-questions.ts`): the merge, the push, the topic's "Keep going on its own", at
 * both answer doors, over the real routes and the real store.
 */
const FERRET = 'f-own';
const LEAD = 'f-lead';
const NOW = '2026-12-08T13:00:00.000Z';
/** An approved Claude connector: it acts as the owner everywhere else (`isHumanAdminActor`). */
const connector = {
  actor: 'connector:cg_abcdefghij',
  credential: { kind: 'authenticated', tokenClass: 'connector', grant: 'cg_abcdefghij' },
} as const;
const NO_DEVICE = [
  ['fy with the machine’s own access', human],
  ['the app’s own token at the machine', { ...human, actor: 'admin-ui' }],
  ['a Claude connector', connector],
  ['the Warden', warden],
  ['the ferret itself', agentIn(FERRET)],
  ['its lead', agentIn(LEAD)],
] as const;

let rig: AsksRig;
let older: ReturnType<typeof routeDispatcher>;
let newer: ReturnType<typeof routeDispatcher>;
let topics: TopicsService;
beforeAll(async () => {
  rig = await asksRig();
  rig.leads.set(FERRET, LEAD);
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  newer = routeDispatcher(topicRoutes(topics));
  older = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: NO_SUB_FERRETS,
        focus: { focusOf: async () => null },
        near: false,
        reach: { mayTouch: async () => true, startedByWarden: async () => false },
      },
      { now: () => NOW },
    ),
  );
});
afterAll(async () => await rig.dispose());

const meta = () => ({ requestId: crypto.randomUUID() });
/** As Git accounts raises it. */
const mergeQuestion = async (raiser = 'git-accounts', key = MERGE_QUESTION_KEY): Promise<string> =>
  await rig
    .service()
    .view(raiser)
    .raise(
      {
        kind: 'yesno',
        title: 'Willow wants to merge orchard#12',
        why: 'Yes lets only this one merge through.',
        about: { kind: 'ferret', ref: FERRET },
        raisedBy: 'daemon',
      },
      { ...meta(), raiseKey: `${key}${crypto.randomUUID()}` },
    );
/** As the board raises a topic's one question. */
const topicQuestion = async (): Promise<string> => {
  const made = await topics.createTopic(
    'asks',
    { topic: { title: 'Apples', premise: 'The apples need an order.', tabs: [] } },
    { ...meta(), by: 'host' },
  );
  const options = [
    { id: 'own', label: 'Keep going on its own' },
    { id: 'ask', label: 'Ask me every time' },
  ];
  return await topics.raiseAgenda(
    'board',
    {
      agenda: {
        title: 'How should this topic run?',
        topic: made.id,
        premise: 'It needs one answer.',
        context: 'It holds for the whole topic.',
        whereWeAre: 'No answer yet.',
        rounds: [
          {
            action: { type: 'choice', options, recommended: 'ask', why: 'Choose whether each spec needs your yes.' },
            after: 'Your pick is the topic’s word.',
          },
        ],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    } as never,
    { ...meta(), raiseKey: `board.autonomy:${made.id}` },
  );
};

/** As the board raises the owner's yes to a design: the one line of the list that the owner may answer without a paired device. */
const designQuestion = async (raiser = 'board', key = 'board.design:'): Promise<string> => {
  const made = await topics.createTopic(
    'asks',
    { topic: { title: 'Pears', premise: 'The pears need a plan.', tabs: [] } },
    { ...meta(), by: 'host' },
  );
  const options = [
    { id: 'approve', label: 'Approve' },
    { id: 'change', label: 'Change it' },
    { id: 'not-now', label: 'Not now' },
  ];
  return await topics.raiseAgenda(
    raiser,
    {
      agenda: {
        title: 'Approve the design: Pears',
        topic: made.id,
        premise: 'The design waits for your yes: 2 pages.',
        context: 'It is about the pears.',
        whereWeAre: 'No answer yet.',
        rounds: [
          {
            action: { type: 'choice', options, recommended: 'approve', why: 'Only if this is how you want it.' },
            after: 'Its ferret writes the plan.',
          },
        ],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    } as never,
    { ...meta(), raiseKey: `${key}${crypto.randomUUID()}:v3` },
  );
};

const versionOf = async (id: string): Promise<number> => (await rig.service().show(id as never))?.version ?? 0;
const byOlder = async (who: object, id: string, choice: string, askVersion?: number | null) =>
  await older({
    method: 'POST',
    path: `/v1/ferrets/${FERRET}/agenda`,
    headers: who as never,
    body: JSON.stringify({
      action: 'resolve',
      id,
      response: { kind: 'multiple-choice', choice },
      ...(askVersion === null ? {} : { askVersion: askVersion ?? (await versionOf(id)) }),
    }),
  });
const byNewer = async (who: object, id: string, choice: string) => {
  const etag = `${id}.v${String(await versionOf(id))}`;
  return await newer({
    method: 'POST',
    path: `/v1/agendas/${id}/answer`,
    headers: who as never,
    body: JSON.stringify({ etag, reply: { type: 'choice', choice } }),
  });
};
/** Nothing of it was stored: the question waits as before. */
const untouched = async (id: string, raiser: string): Promise<void> => {
  expect((await rig.service().show(id as never))?.state).toBe('open');
  expect(
    (
      await rig
        .service()
        .view(raiser)
        .answers({ ask: id as never })
    ).rows,
  ).toEqual([]);
};

describe('a yes that gives a right', () => {
  test.each(NO_DEVICE)('is refused at both doors and leaves the question open: %s', async (_name, who) => {
    const owner = who === human || who === connector || (who as { actor?: string }).actor === 'admin-ui';
    const merge = await mergeQuestion();
    for (const choice of ['Yes', 'yes']) {
      const refused = await byOlder(who, merge, choice);
      expect(refused.status).toBe(403);
      // Those the machine takes for the owner everywhere else hear where the yes is given.
      if (owner) expect(jsonBody(refused)).toMatchObject({ error: ANSWER_IN_APP });
      expect((await byNewer(who, merge, choice)).status).toBeGreaterThanOrEqual(400);
    }
    await untouched(merge, 'git-accounts');

    const topic = await topicQuestion();
    const refused = await byNewer(who, topic, 'own');
    expect(refused.status).toBe(403);
    if (owner) expect(jsonBody(refused)).toMatchObject({ error: ANSWER_IN_APP });
    for (const choice of ['own', 'Keep going on its own'])
      expect((await byOlder(who, topic, choice)).status).toBeGreaterThanOrEqual(400);
    await untouched(topic, 'board');
  });

  test('is heard from a paired device, once', async () => {
    const merge = await mergeQuestion();
    expect((await byOlder(device(), merge, 'Yes')).status).toBe(200);
    expect((await byOlder(device(), merge, 'Yes')).status).toBe(409);
    const topic = await topicQuestion();
    expect((await byNewer(device(), topic, 'own')).status).toBe(200);
    for (const [id, raiser] of [
      [merge, 'git-accounts'],
      [topic, 'board'],
    ] as const) {
      const { rows } = await rig
        .service()
        .view(raiser)
        .answers({ ask: id as never });
      expect(rows.map(row => row.by)).toEqual(['device:phone']);
    }
  });

  test('a no gives nothing: the machine’s own access still says it, and a connector at the older door', async () => {
    for (const who of [human, connector]) expect((await byOlder(who, await mergeQuestion(), 'No')).status).toBe(200);
    expect((await byNewer(human, await topicQuestion(), 'ask')).status).toBe(200);
    // An item of the new form is answered over the MCP server only where a ferret asks for itself (answered-in-app.test.ts).
    expect((await byNewer(connector, await topicQuestion(), 'ask')).status).toBe(403);
  });

  test('is known by the raiser and the key, never by the words: the same question of anyone else is answered as before', async () => {
    for (const [raiser, key] of [
      ['git-accounts', 'other:'],
      ['pulls', MERGE_QUESTION_KEY],
    ] as const)
      expect((await byOlder(connector, await mergeQuestion(raiser, key), 'Yes')).status).toBe(200);
  });
});

describe('the yes to a design', () => {
  test('is taken from the owner’s fy as from a paired device; a yes to a merge from the same fy is refused as before', async () => {
    for (const who of [human, device()])
      expect((await byNewer(who, await designQuestion(), 'approve')).status).toBe(200);
    expect((await byOlder(human, await mergeQuestion(), 'Yes')).status).toBe(403);
    expect((await byNewer(human, await topicQuestion(), 'own')).status).toBe(403);
  });

  test('is no ferret’s, no lead’s and not the Warden’s', async () => {
    const id = await designQuestion();
    for (const who of [warden, agentIn(FERRET), agentIn(LEAD)])
      expect((await byNewer(who, id, 'approve')).status).toBeGreaterThanOrEqual(400);
    await untouched(id, 'board');
    const question = { raiser: 'board', raiseKey: 'board.design:C12:v3' };
    const yes = { effect: 'choose', choice: 'approve' } as const;
    for (const by of [LEAD, 'warden', 'agenda', 'admin-ui'])
      expect(() => requireDeviceForRight(by, question, yes), by).toThrow(OWNER_ANSWERS);
    expect(() => requireDeviceForRight(LEAD, question, { ...yes, choice: 'change' })).not.toThrow();
  });

  test('names the version it was given to: an older one is refused, and the question stays', async () => {
    const id = await designQuestion();
    const before = `${id}.v${String(await versionOf(id))}`;
    const read = await topics.readAgenda(id as never, { existing: false });
    const rounds = read?.agenda.rounds.map(({ reply: _reply, ...round }) => round);
    const next = { ...read?.agenda, premise: 'The design waits for your yes: 3 pages.', rounds };
    await topics.replaceAgenda('board', id as never, { etag: read?.etag, agenda: next } as never, meta());
    const late = await newer({
      method: 'POST',
      path: `/v1/agendas/${id}/answer`,
      headers: human as never,
      body: JSON.stringify({ etag: before, reply: { type: 'choice', choice: 'approve' } }),
    });
    expect(late.status).toBe(409);
    await untouched(id, 'board');
    expect(() =>
      requireVersionForRight(
        { raiser: 'board', raiseKey: 'board.design:C12:v3' },
        { effect: 'choose', choice: 'approve' },
      ),
    ).toThrow(READ_FIRST);
    expect(isRightQuestion({ raiser: 'board', raiseKey: 'board.design:C12:v3' })).toBe(true);
    expect(isRightQuestion({ raiser: 'pulls', raiseKey: 'board.design:C12:v3' })).toBe(false);
  });
});

describe('a question for a right keeps its words', () => {
  const OWNERS = ['host', 'device:phone'];
  const STRANGERS = ['admin-ui', 'connector:cg_abcdefghij', 'agenda', LEAD, FERRET];
  /** Every way to write an item, by `by`: an older item has its document, its result and the topic spelling; an agenda its two forms and its result. */
  const plain = {
    'its document': async (id: string, by: string) => {
      const read = await rig.service().document('host', id as never);
      const document = { ...read?.document, title: 'Other words', why: 'Nothing happens.', etag: read?.etag };
      await rig.service().patch(by, id as never, document as never, meta());
    },
    'its result': async (id: string, by: string) => {
      await rig.service().finish(id as never, 'It is all done.', { ...meta(), by });
    },
    'the topic spelling': async (id: string, by: string) => {
      const topic = { title: 'Other words', premise: 'Nothing happens.', context: '', tabs: [] };
      const etag = `${id}.v${String(await versionOf(id))}`;
      await topics.replaceTopic(by, id as never, { etag, topic } as never, meta());
    },
  };
  const agenda = {
    'its rounds': async (id: string, by: string) => {
      const read = await topics.readAgenda(id as never, { existing: false });
      const next = { ...read?.agenda, title: 'Other words', premise: 'Nothing happens.' };
      const rounds = read?.agenda.rounds.map(({ reply: _reply, ...round }) => round);
      await topics.replaceAgenda(by, id as never, { etag: read?.etag, agenda: { ...next, rounds } } as never, meta());
    },
    'an item': async (id: string, by: string) => {
      const read = await topics.readAgenda(id as never, { existing: false });
      const item = itemFile({
        type: 'got-it',
        topic: read?.agenda.topic,
        title: 'Other words',
        about: 'The apples.',
        where: 'Nothing happens.',
        need: 'Press Got it.',
        tabs: 'not-needed',
        after: 'It will be done.',
      });
      await topics.replaceItem(by, id as never, { etag: read?.etag, item } as never, meta());
    },
    'its result': async (id: string, by: string) => {
      await topics.finishAgenda(id as never, 'It is all done.', { ...meta(), by });
    },
  };
  const said = async (run: Promise<unknown>): Promise<string> =>
    await run.then(
      () => 'written',
      (error: unknown) => (error as Error).message,
    );

  const QUESTIONS = [
    ['a merge or a push', mergeQuestion, plain, 'git-accounts', 'Yes'],
    ['a GitHub command', () => mergeQuestion('git-accounts', GH_QUESTION_KEY), plain, 'git-accounts', 'Yes'],
    [
      'one nobody can take back',
      () => mergeQuestion('git-accounts', GH_FINAL_QUESTION_KEY),
      plain,
      'git-accounts',
      'Yes',
    ],
    ['keep going on its own', topicQuestion, agenda, 'board', 'own'],
    ['the yes to a design', designQuestion, agenda, 'board', 'approve'],
  ] as const;
  for (const [name, ask, ways, raiser, yes] of QUESTIONS) {
    test(`${name}: nobody but its raiser writes it, and the yes after such a try is for the words that stand`, async () => {
      const id = await ask();
      const before = await rig.service().show(id as never);
      for (const [way, write] of Object.entries(ways))
        for (const by of [...OWNERS, ...STRANGERS]) {
          const heard = await said(write(id, by));
          // The owner's own access, a device included, hears the rule; everybody else was no writer of it before either.
          if (OWNERS.includes(by)) expect(heard, `${way} by ${by}`).toBe(WORDS_STAY);
          else expect(heard, `${way} by ${by}`).not.toBe('written');
        }
      expect(await rig.service().show(id as never)).toEqual(before as never);
      const heard = raiser === 'board' ? await byNewer(device(), id, yes) : await byOlder(device(), id, yes);
      expect(heard.status).toBe(200);
    });

    test(`${name}: its raiser writes it each way; the same item of anyone else is the owner's to write`, async () => {
      for (const [way, write] of Object.entries(ways))
        expect(await said(write(await ask(), raiser)), way).toBe('written');
    });
  }

  test('an item under another key, or of another raiser, is the owner’s to write as before', async () => {
    for (const [raiser, key] of [
      ['git-accounts', 'other:'],
      ['pulls', MERGE_QUESTION_KEY],
    ] as const)
      for (const [way, write] of Object.entries(plain))
        expect(await said(write(await mergeQuestion(raiser, key), 'host')), way).toBe('written');
  });

  test('a yes names the version it was given to: without one, or with an older one, it is refused and the question stays', async () => {
    const merge = await mergeQuestion();
    const without = await byOlder(device(), merge, 'Yes', null);
    expect([without.status, jsonBody(without)]).toMatchObject([409, { error: READ_FIRST, code: 'ask_changed' }]);
    await plain['its document'](merge, 'git-accounts');
    expect((await byOlder(device(), merge, 'Yes', 1)).status).toBe(409);
    await untouched(merge, 'git-accounts');
    expect((await byOlder(device(), merge, 'Yes', 2)).status).toBe(200);

    const topic = await topicQuestion();
    const old = `${topic}.v${String(await versionOf(topic))}`;
    await agenda['its rounds'](topic, 'board');
    const late = await newer({
      method: 'POST',
      path: `/v1/agendas/${topic}/answer`,
      headers: device() as never,
      body: JSON.stringify({ etag: old, reply: { type: 'choice', choice: 'own' } }),
    });
    expect(late.status).toBe(409);
    await untouched(topic, 'board');
  });

  /** An item as the chat card has it: in the list of its ferret, open or closed, and read alone. */
  const shown = async (id: string): Promise<{ id: string; askVersion?: number }[]> => {
    const read = async (path: string) =>
      jsonBody(await older({ method: 'GET', path, headers: device() as never, body: '' }));
    const list = (await read(`/v1/ferrets/${FERRET}/agenda`)) as {
      items: { id: string }[];
      resolved: { id: string }[];
    };
    const alone = (await read(`/v1/ferrets/${FERRET}/agenda/${id}`)) as { id: string };
    return [...[...list.items, ...list.resolved].filter(item => item.id === id), alone];
  };
  /** A page of before: it names a version only when the item came with one. */
  const byOldPage = async (id: string, item: { askVersion?: number } | undefined) =>
    await byOlder(device(), id, 'Yes', item?.askVersion ?? null);

  test('it is sent with its version from the first one on, open and closed, so a page of before is heard at the first press', async () => {
    const merge = await mergeQuestion();
    const seen = await shown(merge);
    expect(seen.map(item => item.askVersion)).toEqual([1, 1]);
    expect((await byOldPage(merge, seen[0])).status).toBe(200);
    // The answer is the item's next version.
    expect((await shown(merge)).map(item => item.askVersion)).toEqual([2, 2]);

    // What such a page read before the words changed is still no yes to the new ones; what it reads then is.
    const changed = await mergeQuestion();
    const [before] = await shown(changed);
    await plain['its document'](changed, 'git-accounts');
    expect((await byOldPage(changed, before)).status).toBe(409);
    await untouched(changed, 'git-accounts');
    expect((await byOldPage(changed, (await shown(changed))[0])).status).toBe(200);
  });

  test('every other item still leaves its first version out', async () => {
    const other = await mergeQuestion('git-accounts', 'other:');
    for (const item of await shown(other)) expect(item).not.toHaveProperty('askVersion');
    await plain['its document'](other, 'host');
    expect((await shown(other)).map(item => item.askVersion)).toEqual([2, 2]);
  });

  test('a no gives nothing, so it needs no version; nor does a yes to any other question', async () => {
    expect((await byOlder(device(), await mergeQuestion(), 'No', null)).status).toBe(200);
    expect((await byOlder(device(), await mergeQuestion('git-accounts', 'other:'), 'Yes', null)).status).toBe(200);
  });
});

test('the end of a yes that lasts an hour counts from now, on that button of that question alone', () => {
  const leave = { raiser: 'git-accounts', raiseKey: `${GH_LEAVE_QUESTION_KEY}1` };
  expect(answerEnd(leave, GH_FOR_HOUR, 1_000)).toBe(3_601_000);
  for (const choice of ['Allow once', 'For today', 'No']) expect(answerEnd(leave, choice, 1_000)).toBeUndefined();
  expect(answerEnd({ ...leave, raiser: 'board' }, GH_FOR_HOUR, 1_000)).toBeUndefined();
  expect(answerEnd({ ...leave, raiseKey: `${GH_FINAL_QUESTION_KEY}1` }, GH_FOR_HOUR, 1_000)).toBeUndefined();
  expect(answerEnd({ raiser: 'git-accounts' }, GH_FOR_HOUR, 1_000)).toBeUndefined();
});

test('the end of today is the next midnight of the computer that asked, whenever the page is read', () => {
  const midnight = Date.parse('2026-12-28T08:00:00Z');
  const question = { raiser: 'git-accounts', raiseKey: `${GH_LEAVE_QUESTION_KEY}ab12:${dayEndMark(midnight)}c:1` };
  const end = (now: string) => new Date(answerEnd(question, GH_FOR_TODAY, Date.parse(now)) ?? 0).toISOString();
  expect(end('2026-12-27T20:00:00Z')).toBe('2026-12-28T08:00:00.000Z');
  expect(end('2026-12-28T07:59:59Z')).toBe('2026-12-28T08:00:00.000Z');
  expect(end('2026-12-28T08:00:00Z')).toBe('2026-12-29T08:00:00.000Z');
});
