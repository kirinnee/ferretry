/**
 * AN ITEM THE OWNER ANSWERED STAYS ASLEEP (the owner, 2026-12-25: "it should stay slepted … until a new requirement from me comes up"): what a
 * ferret writes on it afterwards wakes it only when it waits for the owner: it ASKS something new, or it is a Got it they have to press, and the owner's answer stands exactly once, on what it was given to.
 */
import { closedWithOthers } from '@ferretry/core-asks/contract/v2';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { ASKED_TAIL } from '../../../../contract/v2/reply-part.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { MAX_OPEN_PER_FERRET } from '../../../../daemon/lib/store/statements.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
const LEAD = 'f-asleep';
const lead = agentIn(LEAD);
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
let topic = '';
let asked = 0;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

const send = async (method: string, path: string, who: object, body?: unknown) =>
  await call({ method, path, headers: who as never, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ok = async (sent: ReturnType<typeof send>) => {
  const done = await sent;
  expect([done.status, done.status === 200 ? '' : JSON.stringify(done.body)]).toEqual([200, '']);
  return jsonBody(done) as { id: string };
};

interface Read {
  readonly state: string;
  readonly waiting: string;
  readonly etag: string;
  readonly agenda: { readonly title: string; readonly rounds: readonly { reply?: { answer: { choice?: string } } }[] };
  readonly page?: { readonly ticks: { readonly done: Readonly<Record<string, string>> } };
}
const read = async (id: string) => jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as unknown as Read;
const turn = async (id: string) => {
  const { state, waiting } = await read(id);
  return { state, waiting };
};
const ASLEEP = { state: 'open', waiting: 'ferret' };
const NEEDS_THE_OWNER = { state: 'open', waiting: 'owner' };

const got = (title: string, where: string) =>
  itemFile({
    topic,
    title,
    type: 'got-it',
    context:
      'The house is painted this spring, one part after the other. The walls are done and the shutters are next. It comes up now because the dry weather ends soon.',
    about: 'You asked for it.',
    where,
    need: 'Press Got it.',
    tabs: 'not-needed',
    after: 'Nothing more.',
  });
const pick = (title: string, over: Record<string, unknown> = {}) =>
  itemFile({
    ...got(title, 'Nothing is done.'),
    type: 'choice',
    need: 'Pick one.',
    options: [{ label: 'Yes' }, { label: 'No' }],
    recommended: 'Yes',
    why: 'It is the plan.',
    ...over,
  });
const STEPS = [
  { id: 'wash', text: 'Wash the door' },
  { id: 'dry', text: 'Let it dry' },
];
const put = async (id: string, item: object) =>
  await send('PUT', `/v1/agendas/${id}`, lead, { etag: (await read(id)).etag, item });
const raise = async (item: object) => (await ok(send('POST', '/v1/agendas', lead, { item }))).id;
const answer = async (id: string, reply: object) =>
  await ok(send('POST', `/v1/agendas/${id}/answer`, human, { etag: (await read(id)).etag, reply }));
/** An item with its question, answered Yes. */
const answered = async (): Promise<{ id: string; title: string }> => {
  asked += 1;
  const title = `Paint door number ${asked}?`;
  const id = await raise(pick(title));
  await answer(id, { type: 'choice', choice: 'yes' });
  expect(await turn(id)).toEqual({ state: 'answered', waiting: 'ferret' });
  return { id, title };
};
/** The answers that stand on each round, in order. */
const replies = async (id: string) => (await read(id)).agenda.rounds.map(round => round.reply?.answer.choice);

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
  topic = (await ok(send('POST', '/v1/topics', lead, { topic: { title: 'The doors', premise: 'P', tabs: [] } }))).id;
});
afterAll(async () => await rig.dispose());

describe('what does not wake it', () => {
  test('what came out (`done --result`), and the answer stays on the question', async () => {
    const { id } = await answered();
    await topics.finishAgenda(id as never, 'The door is green.', { requestId: `sleep-${id}`, by: LEAD });
    expect(await turn(id)).toEqual(ASLEEP);
    expect(await replies(id)).toEqual(['yes', undefined]);
  });

  test('a Got it, an update of it and a second Got it: the answer is filed exactly once, on what it was given to', async () => {
    const { id, title } = await answered();
    for (const where of ['I bought the paint.', 'I painted one side.', 'Both sides are painted.']) {
      await ok(put(id, got(title, where)));
      expect(await turn(id)).toEqual(ASLEEP);
    }
    // Other words on the item are not what the yes was given to: that is on its own round, and nothing says this one was answered.
    await ok(put(id, got('The door is done', 'It dries until Monday.')));
    expect(await turn(id)).toEqual(ASLEEP);
    expect(await replies(id)).toEqual(['yes', undefined]);
  });

  test('a list whose steps are all done, told as a Got it', async () => {
    const id = await raise({ ...got('Two jobs on the door', 'Dirty.'), type: 'todo', steps: STEPS });
    for (const step of STEPS)
      await ok(send('PUT', `/v1/agendas/${id}/ticks`, human, { round: 1, step: step.id, text: step.text, done: true }));
    await answer(id, { type: 'form', values: {} });
    await ok(put(id, got('Two jobs on the door', 'Thank you, the paint holds.')));
    expect(await turn(id)).toEqual(ASLEEP);
  });

  test('a Got it written the older way (a whole document with its rounds)', async () => {
    const round = (action: object) => ({ action, after: 'I carry on.' });
    const question = round({
      type: 'choice',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
      recommended: 'yes',
      why: 'It is cheap.',
    });
    const agenda = (rounds: object[], whereWeAre: string) => ({
      title: 'Paint the old gate?',
      topic,
      premise: 'The gate is bare.',
      context: '',
      whereWeAre,
      rounds,
      links: { tasks: [], artifacts: [] },
    });
    const id = (await ok(send('POST', '/v1/agendas', lead, { agenda: agenda([question], 'Waiting.') }))).id;
    await answer(id, { type: 'choice', choice: 'yes' });
    const write = async (last: object, where: string) =>
      await ok(
        send('PUT', `/v1/agendas/${id}`, lead, {
          etag: (await read(id)).etag,
          agenda: agenda([question, last], where),
        }),
      );
    await write(round({ type: 'got-it' }), 'It is painted.');
    expect(await turn(id)).toEqual(ASLEEP);
    await write(round({ type: 'later' }), 'The second coat waits for spring.');
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
  });

  test('an item of the older kind that is finished after its answer; one never answered still needs a look', async () => {
    const ask = async (title: string) =>
      await rig.service().raise(
        LEAD,
        {
          kind: 'choice',
          title,
          why: 'Because',
          about: { kind: 'ferret', ref: LEAD },
          raisedBy: 'agent',
          from: LEAD,
          options: [{ label: 'Red' }, { label: 'Green' }],
        } as never,
        { requestId: `old-${title.length}` } as never,
      );
    const finish = async (ref: string) =>
      await rig.service().finish(ref as never, 'It is painted.', { requestId: `end-${ref}`, by: LEAD });
    const given = await ask('Which red?');
    await rig
      .service()
      .answer('host', given as never, { effect: 'choose', choice: 'Red' }, { requestId: 'old-answer', by: 'host' });
    await finish(given);
    expect(await rig.service().show(given)).toMatchObject({ type: 'notice', ...ASLEEP });
    const left = await ask('Which green?');
    await finish(left);
    expect(await rig.service().show(left)).toMatchObject({ type: 'notice', ...NEEDS_THE_OWNER });
  });
});

describe('what wakes it, on the same item', () => {
  test('a new question at once, and a new question after a Got it; each answer stands on its own round', async () => {
    const { id, title } = await answered();
    await ok(put(id, pick('A lighter green?')));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
    await answer(id, { type: 'choice', choice: 'no' });
    await ok(put(id, got(title, 'I bought the dark one.')));
    expect(await turn(id)).toEqual(ASLEEP);
    await ok(put(id, pick('A second coat?')));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
    expect(await replies(id)).toEqual(['yes', 'no', undefined]);
  });

  test('a list with a step left open: what is written beside it is no news, and a step that is new is', async () => {
    const id = await raise({ ...got('Two jobs on the gate', 'Dirty.'), type: 'todo', steps: STEPS });
    await answer(id, { type: 'form', values: {} });
    await ok(put(id, { ...got('Two jobs on the gate', 'I brought the soap.'), type: 'todo', steps: STEPS }));
    expect(await turn(id)).toEqual(ASLEEP);
    const steps = [...STEPS, { id: 'oil', text: 'Oil the hinge' }];
    await ok(put(id, { ...got('Two jobs on the gate', 'I brought the soap.'), type: 'todo', steps }));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
  });

  test('the question already answered is refused, also after a Got it; its words say what to do instead', async () => {
    const { id, title } = await answered();
    const again = async () => {
      const refused = await put(id, pick(title, { where: 'I still wonder.' }));
      expect(refused.status).toBe(400);
      const said = String((jsonBody(refused) as { error?: string }).error);
      expect(said).toContain('the owner already answered this, and the item sleeps');
      expect(said).toContain(`fy agenda done ${id} --result`);
    };
    await again();
    await ok(put(id, got(title, 'I bought the paint.')));
    await again();
    expect(await turn(id)).toEqual(ASLEEP);
  });

  test('when the words of then are no longer kept, the question passes: a real one is never swallowed', async () => {
    const { id, title } = await answered();
    await ok(put(id, got(title, 'I bought the paint.')));
    await rig.db().mutate({
      request: { caller: 'test', requestId: 'drop-versions', digest: 'x', result: '{}' },
      statements: [{ sql: 'DELETE FROM ask_versions WHERE ask_id = ?', params: [Number(id.slice(1))] }],
    });
    await ok(put(id, pick(title)));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
  });
});

describe('a Got it that waits for a press', () => {
  /** Nothing is left open: a ferret may hold only so many. */
  afterEach(async () => {
    const { rows } = await rig.service().find('owner', { in: `ferret:${LEAD}`, type: ['agenda'], limit: 200 });
    for (const row of rows.filter(each => each.gotIt !== undefined && each.waiting === 'owner'))
      await answer(String(row.id), { type: 'got-it' });
  });

  const words = (text: string) => ({ type: 'words', text });
  /** An item they answered with a question of their own. */
  const askedBack = async (): Promise<{ id: string; title: string }> => {
    asked += 1;
    const title = `Paint wall number ${asked}?`;
    const id = await raise(pick(title));
    await answer(id, words('Why is it so dear? Tell me when the paint is here.'));
    return { id, title };
  };
  const said = async (id: string) =>
    (await rig.service().find('owner', { in: 'me', limit: 200 })).rows.find(row => String(row.id) === id)?.gotIt;

  test('the answer to their words is read and waits for no press; one they must see comes back once, says so, and sleeps after the press', async () => {
    const { id, title } = await askedBack();
    await ok(put(id, got(title, 'It is the good paint.')));
    expect(await turn(id)).toEqual(ASLEEP);
    expect(await said(id)).toBeUndefined();
    await ok(put(id, { ...got(title, 'The good paint is sold out.'), ack: true }));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
    expect(await said(id)).toBe('again');
    // An update of it before the press is the same one.
    await ok(put(id, got(title, 'The good paint is sold out, in every shop.')));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
    await answer(id, { type: 'got-it' });
    expect(await said(id)).toBeUndefined();
    await ok(put(id, got(title, 'The wall is painted.')));
    expect(await turn(id)).toEqual(ASLEEP);
  });

  test('`ack: false` has nothing to press, and neither has the answer that follows', async () => {
    const { id, title } = await askedBack();
    await ok(put(id, { ...got(title, 'I look it up.'), ack: false }));
    expect(await turn(id)).toEqual(ASLEEP);
    expect(await said(id)).toBeUndefined();
    await ok(put(id, got(title, 'The paint is here.')));
    expect(await turn(id)).toEqual(ASLEEP);
  });

  test('finished after such a line it says "Finished", never that they did not answer; a new question left open still says so', async () => {
    const finish = async (id: string) =>
      await topics.finishAgenda(id as never, 'The paint is here.', { requestId: `lead-${id}`, by: LEAD });
    const where = async (id: string) =>
      (jsonBody(await send('GET', `/v1/agendas/${id}`, human)) as { agenda: { whereWeAre: string } }).agenda.whereWeAre;
    const { id, title } = await askedBack();
    await ok(put(id, { ...got(title, 'I look it up.'), ack: false }));
    await finish(id);
    expect(await where(id)).toBe('Finished: The paint is here.');
    expect(await turn(id)).toEqual(ASLEEP);
    const again = await askedBack();
    await ok(
      put(
        again.id,
        pick('Paint the ceiling instead?', { where: 'The wall is too wet.', need: 'Choose for the ceiling.' }),
      ),
    );
    await finish(again.id);
    expect(await where(again.id)).toStartWith('You did not answer this: Paint the ceiling instead?');
  });

  test('`ack: true`: what they decided by a press could not be done, so they see it', async () => {
    const { id, title } = await answered();
    await ok(put(id, { ...got(title, 'The shop is closed: it is not painted.'), ack: true }));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
    expect(await said(id)).toBe('again');
  });

  test('`done --result` follows the same rule, and says otherwise with ack', async () => {
    const finish = async (id: string, ack?: boolean) =>
      await topics.finishAgenda(id as never, 'It is done.', { requestId: `press-${id}`, by: LEAD }, ack);
    const asking = await askedBack();
    await finish(asking.id);
    expect(await turn(asking.id)).toEqual(ASLEEP);
    const decidedInWords = await askedBack();
    await finish(decidedInWords.id, false);
    expect(await turn(decidedInWords.id)).toEqual(ASLEEP);
    const failed = await answered();
    await finish(failed.id, true);
    expect(await turn(failed.id)).toEqual(NEEDS_THE_OWNER);
  });

  test('written the older way (a whole document with its rounds), the answer to their words waits for no press either', async () => {
    const round = (type: string) => ({ action: { type }, after: 'Nothing more.' });
    const agenda = {
      title: 'Which nails do we take?',
      topic,
      premise: 'P',
      context: '',
      whereWeAre: 'W',
      links: { tasks: [], artifacts: [] },
    };
    const id = (await ok(send('POST', '/v1/agendas', lead, { agenda: { ...agenda, rounds: [round('got-it')] } }))).id;
    await answer(id, words('Which ones do you mean?'));
    const rounds = [round('got-it'), round('got-it')];
    const { etag } = await read(id);
    await ok(
      send('PUT', `/v1/agendas/${id}`, lead, { etag, agenda: { ...agenda, whereWeAre: 'The long ones.', rounds } }),
    );
    expect(await turn(id)).toEqual(ASLEEP);
  });

  test('the first Got it of an item says so; one that only asks does not', async () => {
    asked += 1;
    const id = await raise(got(`The ${asked}. wall is dry`, 'Dry.'));
    expect(await said(id)).toBe('first');
    const question = await raise(pick(`Paint the roof of house ${asked}?`));
    expect(await said(question)).toBeUndefined();
    await answer(question, { type: 'choice', choice: 'yes' });
  });

  test('`ack` belongs to a Got it, and a new one always waits', async () => {
    for (const [item, words] of [
      [pick('Paint the well?', { ack: true }), 'ack belongs to a got-it: a choice always waits for the owner'],
      [{ ...got('The well is dry', 'Dry.'), ack: false }, 'asks nothing of the owner'],
    ] as const) {
      const refused = await send('POST', '/v1/agendas', lead, { item });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(jsonBody(refused))).toContain(words);
    }
  });
});

test('results that sleep never keep their ferret from asking: they do not count toward its most open asks', async () => {
  const other = agentIn('f-asleep-many');
  const own = (await ok(send('POST', '/v1/topics', other, { topic: { title: 'Many jobs', premise: 'P', tabs: [] } })))
    .id;
  const ask = async (n: number) =>
    (await ok(send('POST', '/v1/agendas', other, { item: pick(`Job number ${n}?`, { topic: own }) }))).id;
  for (let n = 0; n < MAX_OPEN_PER_FERRET; n += 1) {
    const id = await ask(n);
    await answer(id, { type: 'choice', choice: 'yes' });
    await topics.finishAgenda(id as never, 'It is done.', { requestId: `many-${n}`, by: 'f-asleep-many' });
  }
  const real = await ask(MAX_OPEN_PER_FERRET);
  expect(await turn(real)).toEqual(NEEDS_THE_OWNER);
}, 60_000);

describe('a second item beside the one they answered', () => {
  // The door as the daemon opens it: with the check on a second item, which the other rows of this file leave out.
  const add = async (item: object, more: object = {}, who: object = lead) => {
    const done = await routeDispatcher(topicRoutes(topics))({
      method: 'POST',
      path: '/v1/agendas',
      headers: who as never,
      body: JSON.stringify({ item, ...more }),
    });
    if (done.status === 200) made.push((jsonBody(done) as { id: string }).id);
    return done;
  };
  // What a row here left open is taken back, so no later one goes onto it.
  const made: string[] = [];
  afterEach(async () => {
    for (const id of made.splice(0))
      if ((await read(id)).state === 'open')
        await rig
          .service()
          .close('asks', id as never, { reason: 'withdrawn' }, { requestId: `tidy-${id}`, by: 'host' });
  });
  const putAway = async (id: string) =>
    await rig
      .service()
      .close('asks', id as never, { reason: 'dismissed' }, { requestId: `away-${id}`, by: 'device:phone' });
  const refusal = async (item: object) => {
    const done = await add(item);
    return [done.status, String((jsonBody(done) as { error?: string }).error)];
  };

  test('is refused for the same question, just answered or asleep; its result, a reason and a different question pass', async () => {
    const id = await raise(pick('Move the bird house to the oak?'));
    await answer(id, { type: 'choice', choice: 'yes' });
    const told = [
      400,
      expect.stringContaining(
        `The owner answered ^${id} «Move the bird house to the oak?»: fy agenda show ${id}. What came of it goes on it: fy agenda done ${id} --result`,
      ),
    ];
    expect(await refusal(pick('Move the bird house to the oak?'))).toEqual(told);
    await ok(put(id, got('Move the bird house to the oak?', 'It hangs there.')));
    expect(await refusal(pick('Move the bird house to the oak?'))).toEqual(told);
    await ok(add(pick('Move the bird bath to the lawn?')));
    await ok(add(got('Move the bird house to the oak', 'It hangs there.')));
    await ok(add(pick('Move the bird house to the oak?'), { newItem: { reason: 'a second bird house' } }));
  });

  test('lets the next one of its kind through: the next pull request after a yes to the one before', async () => {
    const id = await raise(pick('Merge PR 5143?'));
    await answer(id, { type: 'choice', choice: 'yes' });
    expect((await refusal(pick('Merge PR 5143?')))[0]).toBe(400);
    await ok(add(pick('Merge PR 5144?')));
  });

  test('lets every next step of the same work through, after a yes and after "Not needed", and says that the old answer is not for it', async () => {
    const steps = [
      ['Merge the login fix?', 'Merge the login fix and release it?'],
      ['Merge the mail fix?', 'The mail fix is merged. Release it to everybody?'],
      ['Plan for moving the photos', 'Moving the photos: start now?'],
      ['Turn on the new login page for you?', 'Turn on the new login page for everybody?'],
      ['Delete the old backups?', 'Delete the old backups of the photos too?'],
      ['Send the letter to Anna?', 'Send the letter to Anna and Ben?'],
      ['Restart the daemon now?', 'Restart the daemon again, with the new settings?'],
      ['Buy the domain garden.example?', 'The domain garden.example costs 40 dollars a year, still buy it?'],
      ['Try the agenda search on your phone', 'The agenda search on the phone: which size for the text?'],
      // From here on they need not look alike; one that does is told the same way.
      ['Merge the shop search?', 'Release the shop search to everybody?'],
      ['Stop the import of the old orders?', 'Start the import of the old orders again?'],
      ['Approve the plan for the bike shed?', 'Approve the design of the bike shed?'],
      ['Do we keep the old map page?', 'When does the old map page go?'],
      ['Which timber for the barn?', 'The timber for the barn is here: build it on Saturday?'],
      ['Which plan for the kitchen?', 'The kitchen plan is written: may I start on it?'],
    ] as const;
    let ferret = 0;
    for (const away of [false, true])
      for (const [at, [before, next]] of steps.entries()) {
        // A ferret of its own for each: what stands open is compared by another rule.
        ferret += 1;
        const who = agentIn(`f-step-${String(ferret)}`);
        const asks = async (title: string, corner: string) =>
          await add({ ...pick(title), topic: undefined, newTopic: `Corner ${String(ferret)} ${corner}` }, {}, who);
        const { id } = await ok(asks(before, 'one'));
        if (away) await putAway(id);
        else await answer(id, { type: 'choice', choice: 'yes' });
        const done = await asks(next, 'two');
        expect([next, done.status === 200 ? '' : JSON.stringify(done.body)]).toEqual([next, '']);
        const { id: made2, hint } = jsonBody(done) as { id: string; hint?: string };
        if (at >= 9 && hint === undefined) continue;
        expect([next, hint]).toEqual([
          next,
          expect.stringContaining(
            `${made2} looks like ^${id} «${before}», which the owner ${away ? 'put away as not needed' : 'answered'} on 20`,
          ),
        ]);
        expect(hint).toContain('that was about that question alone and says nothing for this one');
        expect(hint).toEndWith(`(fy agenda dismiss ${made2}) and read theirs: fy agenda show ${id}`);
      }
  });

  /** Whether the answer of an add holds the line that it looks like one the owner answered (its own open ones are listed after it). */
  const saysLike = (hint: string | undefined): boolean => hint?.includes('that was about that question alone') === true;

  test('says no such line of a result, after --new, of another thing, or of what another ferret was answered', async () => {
    const id = await raise(pick('Which soap for the workshop sink?'));
    await answer(id, { type: 'choice', choice: 'yes' });
    const hint = async (item: object, more: object = {}, who: object = lead) =>
      saysLike(((await ok(add(item, more, who))) as { hint?: string }).hint);
    expect(await hint(got('The soap for the sink in the workshop is bought', 'It stands there.'))).toBe(false);
    expect(await hint(pick('Buy soap for the workshop sink?'), { newItem: { reason: 'the next step' } })).toBe(false);
    expect(await hint(pick('Shall the parrot learn to sing?'))).toBe(false);
    const theirs = { ...pick('Fill the soap of the workshop sink?'), topic: undefined, newTopic: 'The other corner' };
    expect(await hint(theirs, {}, agentIn('f-other'))).toBe(false);
  });

  test('is refused after "Not needed" word for word and when it is only turned round; a reason passes', async () => {
    const id = await raise(pick('Where do we put the rain barrel?'));
    await putAway(id);
    for (const title of ['Where do we put the rain barrel?', 'The rain barrel: where do we put the barrel?']) {
      const [status, said] = await refusal(pick(title));
      expect([title, status]).toEqual([title, 400]);
      expect(said).toContain(
        `The owner put ^${id} «Where do we put the rain barrel?» away as not needed: fy agenda show ${id}. If yours is another question: add it with --new.`,
      );
      expect(said).not.toContain('agenda done');
    }
    await ok(
      add(pick('Where do we put the rain barrel?'), { newItem: { reason: 'the old place is under water now' } }),
    );
  });

  test('is a new question when nobody judged the first one: it went with its stopped ferret, with all of them, or its lead put it away', async () => {
    for (const [title, by, requestId] of [
      ['Is the ladder long enough?', 'device:phone', closedWithOthers.stopped],
      ['Do the hens need a lamp?', 'device:phone', closedWithOthers.cleared],
      ['Shall the scarecrow get a hat?', 'f-asleep-lead', () => 'lead-away'],
    ] as const) {
      const id = await raise(pick(title));
      if (by === 'f-asleep-lead') rig.leads.set(LEAD, by);
      await rig.service().close('asks', id as never, { reason: 'dismissed' }, { requestId: requestId(id), by });
      rig.leads.delete(LEAD);
      expect((await read(id)).state).toBe('dismissed');
      const again = (await ok(add(pick(title)))) as { hint?: string };
      expect([title, saysLike(again.hint)]).toEqual([title, false]);
    }
  });

  test('is a new question when its own ferret took the first one back, and three days after "Not needed"', async () => {
    const back = await raise(pick('Who waters the tomatoes?'));
    await rig.service().close('asks', back as never, { reason: 'withdrawn' }, { requestId: 'tomatoes-back', by: LEAD });
    await ok(add(pick('Who waters the tomatoes?')));
    const old = await raise(pick('Shall the pond have a bridge?'));
    await rig
      .service()
      .close('asks', old as never, { reason: 'dismissed' }, { requestId: 'bridge-away', by: 'device:phone' });
    const done = await rig.db().mutate({
      request: { caller: 'row', requestId: 'bridge-older', digest: 'x', result: '{}' },
      statements: [
        {
          sql: 'UPDATE asks SET closed_at = ? WHERE id = ?',
          params: [new Date(Date.now() - 73 * 3_600_000).toISOString(), Number(old.replace(/\D/gu, ''))],
        },
      ],
    });
    expect(done.ok).toBe(true);
    await ok(add(pick('Shall the pond have a bridge?')));
  });

  test('is a new question once they pressed Got it on the result', async () => {
    const id = await raise(pick('Feed the hedgehog tonight?'));
    await answer(id, { type: 'choice', choice: 'yes' });
    await ok(put(id, got('Feed the hedgehog tonight?', 'It ate.')));
    await answer(id, { type: 'got-it' });
    await ok(add(pick('Feed the hedgehog tonight?')));
  });

  test('is a new question after three days', async () => {
    const id = await raise(pick('Water the ferns twice?'));
    await answer(id, { type: 'choice', choice: 'yes' });
    const long = new Date(Date.now() - 73 * 60 * 60 * 1_000).toISOString();
    await rig.db().mutate({
      request: { caller: 'test', requestId: 'long-ago', digest: 'x', result: '{}' },
      statements: [{ sql: 'UPDATE asks SET closed_at = ? WHERE id = ?', params: [long, Number(id.slice(1))] }],
    });
    await ok(add(pick('Water the ferns twice?')));
  });
});

test('an item the owner never answered keeps its place when it becomes a Got it: they have not seen it yet', async () => {
  const id = await raise(pick('Paint the shed?'));
  await ok(put(id, got('Paint the shed?', 'I did it, it was one hour.')));
  expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
});

describe('the label of a pick goes to the ferret, the id stays the answer', () => {
  const told = async (title: string) => {
    const rows = await rig
      .db()
      .read<{ payload: string }>(`SELECT payload FROM outbox WHERE payload LIKE '%${title}%' LIMIT 5`);
    return rows.ok ? rows.value.map(row => (JSON.parse(row.payload) as { text?: string }).text) : rows;
  };

  test('the ferret reads the label with its id behind it; the stored answer is still the id every yes is compared with', async () => {
    const title = 'Which budget for the shed?';
    const id = await raise(
      pick(title, { options: [{ label: '500 dollars' }, { label: 'Not now' }], recommended: '500 dollars' }),
    );
    await answer(id, { type: 'choice', choice: 'option-1' });
    expect(await told(title)).toEqual([
      `The owner answered ^${id} (${title}): chose\n500 dollars (option-1)\n\nWhat you asked: Pick one.\nThe choices: 500 dollars (picked) | Not now`,
    ]);
    expect((await read(id)).agenda.rounds.at(-1)?.reply?.answer.choice).toBe('option-1');
  });

  test('a label whose id is a plain slug is said the same way', async () => {
    const title = 'Which colour for the gate?';
    const id = await raise(pick(title, { options: [{ label: 'Green' }, { label: 'Blue' }], recommended: 'Green' }));
    await answer(id, { type: 'choice', choice: 'blue' });
    expect(await told(title)).toEqual([
      `The owner answered ^${id} (${title}): chose\nBlue (blue)\n\nWhat you asked: Pick one.\nThe choices: Green | Blue (picked)`,
    ]);
    expect((await read(id)).agenda.rounds.at(-1)?.reply?.answer.choice).toBe('blue');
  });
});

describe('the owner’s own words instead of a press', () => {
  const words = (text: string) => ({ type: 'words', text });

  test('answer the item: it sleeps, the words stand on the question, its ferret is told them once, and what it answers waits for no press', async () => {
    const id = await raise(pick('Paint the bench?'));
    await answer(id, words('Yes, but only the outside.'));
    expect(await turn(id)).toEqual({ state: 'answered', waiting: 'ferret' });
    expect((await read(id)).agenda.rounds.at(-1)?.reply).toMatchObject({
      by: 'host',
      answer: { effect: 'clarify', text: 'Yes, but only the outside.' },
    });
    const told = await rig
      .db()
      .read<{ payload: string }>("SELECT payload FROM outbox WHERE payload LIKE '%Paint the bench%' LIMIT 5");
    expect(told.ok ? told.value.map(row => (JSON.parse(row.payload) as { text?: string }).text) : told).toEqual([
      `The owner answered ^${id} (Paint the bench?) (${ASKED_TAIL}): clarify\nYes, but only the outside.\n\nWhat you asked: Pick one.\nThe choices: Yes | No`,
    ]);
    await ok(put(id, got('Paint the bench?', 'The outside is green.')));
    expect(await turn(id)).toEqual(ASLEEP);
  });

  const FORM = {
    type: 'form',
    fields: [{ id: 'size', type: 'text', label: 'How big?' }],
  };
  const form = (title: string, where: string) => itemFile({ ...got(title, where), need: 'Fill it in.', ...FORM });

  test('leave a form unfilled: it may be put again once it is explained, also after a Got it; unexplained it is refused', async () => {
    const id = await raise(form('The new shelf', 'I need its size.'));
    await answer(id, words('What do you mean by big?'));
    const same = await put(id, form('The new shelf', 'I need its size.'));
    expect(same.status).toBe(400);
    expect(String((jsonBody(same) as { error?: string }).error)).toContain(
      'If their words asked you something back, answer it in `now` and say in its last paragraph what is still open',
    );
    await ok(put(id, form('The new shelf', 'Big is how wide it is, in centimetres.')));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
    await answer(id, words('I measure it tonight.'));
    await ok(put(id, got('The new shelf', 'I wait for the size.')));
    const old = await put(id, form('The new shelf', 'Big is how wide it is, in centimetres.'));
    expect([old.status, String((jsonBody(old) as { error?: string }).error)]).toEqual([
      400,
      expect.stringContaining('already answered this'),
    ]);
    await ok(put(id, form('The new shelf', 'The wood is here: I need the width now.')));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
  });

  test('are not a filled form: one that was filled in is refused as before, whatever `now` says', async () => {
    const id = await raise(form('The old shelf', 'I need its size.'));
    await answer(id, { type: 'form', values: { size: '80' } });
    const again = await put(id, form('The old shelf', 'It is 80 wide.'));
    expect(again.status).toBe(400);
    expect(String((jsonBody(again) as { error?: string }).error)).not.toContain('asked you something back');
    await ok(put(id, got('The old shelf', 'It stands.')));
    expect((await put(id, form('The old shelf', 'It stands, 80 wide.'))).status).toBe(400);
  });

  test('on a choice: the same question is refused with the way out, and another need asks it', async () => {
    const id = await raise(pick('Paint the fence?'));
    await answer(id, words('Which side do you mean?'));
    const same = await put(id, pick('Paint the fence?', { where: 'I mean the street side.' }));
    expect(same.status).toBe(400);
    expect(String((jsonBody(same) as { error?: string }).error)).toContain('asked you something back');
    await ok(
      put(id, pick('Paint the fence?', { where: 'I mean the street side.', need: 'Say yes for the street side.' })),
    );
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
  });

  test('a wish of their own on a choice: put again word for word it is refused, and with the new last paragraph their ferret is told of, it is theirs again', async () => {
    const id = await raise(pick('Paint the ladder?'));
    await answer(id, words('The footer says 2025.'));
    const same = await put(id, pick('Paint the ladder?'));
    expect([same.status, String((jsonBody(same) as { error?: string }).error)]).toEqual([
      400,
      expect.stringContaining('already answered this'),
    ]);
    expect(await turn(id)).toEqual({ state: 'answered', waiting: 'ferret' });
    await ok(put(id, pick('Paint the ladder?', { need: 'This is still open: pick one.' })));
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
    expect((await read(id)).agenda.rounds.at(-1)?.reply).toBeUndefined();
  });

  test('leave the steps of a list as they were ticked: words finish no step, and the same step does not ask again', async () => {
    const id = await raise({ ...got('One job on the bench', 'Dirty.'), type: 'todo', steps: STEPS.slice(0, 1) });
    await answer(id, words('I do it tomorrow.'));
    await ok(put(id, { ...got('One job on the bench', 'I wait.'), type: 'todo', steps: STEPS.slice(0, 1) }));
    expect(await turn(id)).toEqual(ASLEEP);
    expect((await read(id)).page?.ticks.done).toEqual({});
  });

  test('are refused where only a press counts: a part of the machine asks', async () => {
    const id = await topics.raiseAgenda(
      'board',
      {
        agenda: {
          title: 'Approve the invented plan?',
          topic: topic as never,
          premise: 'The plan is ready.',
          context: '',
          whereWeAre: 'It waits for a yes.',
          rounds: [
            {
              action: {
                type: 'choice',
                options: [
                  { id: 'yes', label: 'Approve' },
                  { id: 'no', label: 'Not now' },
                ],
                recommended: 'yes',
                why: 'It is small.',
              },
              after: 'The work starts.',
            },
          ],
          links: { tasks: [], artifacts: [] },
        },
        urgency: 1,
      },
      { requestId: 'words-board', raiseKey: 'board.spec:F3:v1:words' },
    );
    const refused = await send('POST', `/v1/agendas/${id}/answer`, human, {
      etag: (await read(id)).etag,
      reply: words('Yes'),
    });
    expect(refused.status).toBe(400);
    expect(String((jsonBody(refused) as { error?: string }).error)).toContain('press one of its buttons');
    expect(await turn(id)).toEqual(NEEDS_THE_OWNER);
  });
});
