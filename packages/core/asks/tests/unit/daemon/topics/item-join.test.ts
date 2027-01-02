/**
 * JOINING AGENDA ITEMS and taking the join back, on a real `asks.sqlite`. The proof that decides: nothing the owner wrote is missing after a join and
 * after its Undo, what waits for the owner stays open, and no yes is carried to another question.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { type AskId, type ItemDocument, MAX_ITEM_TABS, readOwnerReply } from '../../../../contract/v2/index.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { replyWords } from '../../../../daemon/lib/topics/joined-words.ts';
import { titleAfterJoin } from '../../../../daemon/lib/topics/joining-items.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { planVerifyPending } from '../../../../daemon/lib/topics/statements.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { joinedByAnOlderBuild } from '../../../support/daemon/joined-by-an-older-build.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
let far = 0;
const told: { readonly ferret: string; readonly text: string }[] = [];
const projects = new Map<string, string>([
  ['ferret-a', 'garden'],
  ['ferret-b', 'garden'],
  ['ferret-c', 'shed'],
  ['ferret-u', 'unfiled'],
  ['ferret-v', 'unfiled'],
]);
const clock = { now: () => new Date(Date.UTC(2026, 11, 27, 9, 0, 0) + far + tick * 1000).toISOString() };
const service = (
  store = rig.store(),
  tell = async (ferret: string, text: string): Promise<void> => void told.push({ ferret, text }),
) =>
  new TopicsService({
    store,
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => ferret.startsWith('helper'),
    isLeadOf: async (lead, ferret) => lead === 'lead-up' && /^(ferret|helper)-/u.test(ferret),
    nameOf: async ferret => `Name-${ferret}`,
    projectOf: async ferret => projects.get(ferret),
    // Every ferret here is a person's own, so each one hears what is done to its own items.
    ferretFacts: async () => ({ ended: false, mode: 'interactive' }),
    tell,
  });
beforeAll(async () => {
  rig = await asksRig();
  topics = service();
});
afterAll(async () => await rig.dispose());
// A ferret may have only so many open items at once: those of a test that is over make room.
afterEach(async () => {
  await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql: "UPDATE asks SET state = 'dismissed' WHERE kind = 'agenda' AND state = 'open'", params: [] }],
    changes: [],
  });
});

const meta = (by = 'host', requestId: string = crypto.randomUUID()) => ({ requestId, by });
const num = (id: string): number => Number(id.slice(1));
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const rows = async (sql: string, params: readonly unknown[] = []) =>
  await rig.store().rows<Record<string, unknown>>({ sql: `${sql} LIMIT 100000`, params: [...params] });
const row = async (id: string) =>
  (await rows('SELECT * FROM asks WHERE id = ?', [num(id)]))[0] as Record<string, unknown>;
const stateOf = async (id: string) => String((await row(id)).state);
/** One change made past the program, checked: a shape its own acts do not write. */
const write = async (sql: string, ...params: readonly (string | number)[]): Promise<void> => {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql, params, expectChanges: 1 }],
    changes: [],
  });
  expect(done).toMatchObject({ ok: true });
};
const read = async (id: string) => {
  const found = await topics.readAgenda(id as AskId, { existing: false });
  if (found === undefined) throw new Error('no item');
  return found;
};
const signs = () => `n${crypto.randomUUID().slice(0, 8)}`;

const topic = async (by = 'ferret-a') => {
  tick += 1;
  return (
    await topics.createTopic(
      'asks',
      { topic: { title: `Subject ${signs()}`, premise: `About ${signs()}`, tabs: [] } },
      meta(by),
      undefined,
      {
        near: false,
      },
    )
  ).id;
};
type Shape = Partial<Omit<ItemDocument, 'topic'>>;
const gotIt = (more: Shape = {}): Shape => ({ type: 'got-it', now: 'The report is ready.', ...more });
const choice = (more: Shape = {}): Shape => ({
  type: 'choice',
  now: 'Two ways stand open.\n\nPick the one you want.',
  options: [{ label: 'North' }, { label: 'South', detail: 'It is slower.' }],
  recommended: 'North',
  why: 'It is nearer.',
  ...more,
});
const item = async (on: AskId, shape: Shape = choice(), by = 'ferret-a') => {
  tick += 1;
  const made = await topics.createItem(
    'asks',
    {
      item: {
        topic: on,
        title: `Item ${signs()}`,
        overview: [{ label: 'Context', text: `Why: ${signs()}` }],
        tabs: 'not-needed',
        after: 'Then it goes on.',
        links: { tasks: ['F12'], artifacts: [] },
        ...shape,
      } as ItemDocument,
    },
    meta(by),
    { near: false },
  );
  return made.id;
};
/** An item with no pages, as older builds wrote it. */
const plain = async (on: AskId) => {
  tick += 1;
  return (
    await topics.createAgenda(
      'asks',
      {
        agenda: {
          title: `Plain ${signs()}`,
          topic: on,
          premise: 'Why.',
          context: 'What stands.',
          whereWeAre: 'Here.',
          rounds: [{ action: { type: 'got-it' }, after: 'Then.' }],
          links: { tasks: [], artifacts: [] },
        },
        urgency: 1,
      },
      meta('ferret-a'),
      undefined,
      undefined,
      { near: false },
    )
  ).id;
};
const answer = async (
  id: string,
  reply: unknown = { type: 'choice', choice: 'south', text: 'only this week' },
  requestId?: string,
) => {
  tick += 1;
  const { etag } = await read(id);
  return await topics.answerAgenda('asks', id as AskId, { etag, reply } as never, meta('device:phone', requestId));
};
const program = async (on: AskId, key = `board.spec:${signs()}`) => {
  tick += 1;
  return await topics.raiseAgenda(
    'board',
    {
      agenda: {
        title: `Plan ${signs()}`,
        topic: on,
        premise: 'The plan stands.',
        context: '',
        whereWeAre: 'It waits.',
        rounds: [{ action: { type: 'got-it' }, after: 'It starts.' }],
        links: { tasks: ['F12'], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: crypto.randomUUID(), raiseKey: key },
    'ferret-a',
  );
};
const join = async (by: string, into: string, from: string | readonly string[], same = false) => {
  tick += 1;
  return await topics.joinItems(by, into as AskId, {
    from: (typeof from === 'string' ? [from] : from) as AskId[],
    why: 'the same subject',
    ...(same ? { same: true } : {}),
  });
};
const undo = async (by: string, id: string) => {
  tick += 1;
  return await topics.unjoinItem(by, id as AskId);
};

/** Everything stored about some items, whole; versions of asks move on purpose and are left out. */
const dump = async (...ids: readonly string[]) => {
  const list = ids.map(num).join(',');
  return JSON.stringify({
    asks: (await rows(`SELECT * FROM asks WHERE id IN (${list}) ORDER BY id`)).map(
      ({ version: _version, ...rest }) => rest,
    ),
    objects: await rows(
      `SELECT ask_id, topic_id, body_json, action, answering, verify_pending FROM ask_objects WHERE ask_id IN (${list}) ORDER BY ask_id`,
    ),
    messages: await rows(`SELECT * FROM ask_messages WHERE ask_id IN (${list}) ORDER BY ask_id, seq`),
    acts: await rows(`SELECT * FROM ask_acts WHERE ask_id IN (${list}) ORDER BY seq`),
    requests: await rows(`SELECT * FROM ask_requests WHERE ask_id IN (${list}) ORDER BY ask_id`),
    keys: await rows(`SELECT * FROM raise_keys WHERE ask_id IN (${list}) ORDER BY raiser, raise_key`),
  });
};
const versionsOf = async (id: string) =>
  JSON.stringify(await rows('SELECT * FROM ask_versions WHERE ask_id = ? ORDER BY v', [num(id)]));
const tabsOf = async (id: string) =>
  ((await read(id)).page?.tabs ?? []) as readonly {
    readonly id: string;
    readonly title: string;
    readonly body: string;
  }[];
const linesOn = async (id: string) =>
  (await rows('SELECT text FROM ask_messages WHERE ask_id = ? ORDER BY seq', [num(id)])).map(each => String(each.text));
const deliveries = async () =>
  (await rows("SELECT payload FROM outbox WHERE kind = 'deliver'")).map(
    each => JSON.parse(String(each.payload)) as { readonly ferret: string; readonly text: string },
  );
const sentWith = async (words: string) => (await deliveries()).filter(each => each.text.includes(words));
/** What every reader finds in a delivered reply as typed by the owner. */
const typedIn = (text: string) => (readOwnerReply(text)?.parts ?? []).map(part => part.words).join('|');

/** The store with one act of the owner put right before the first commit of a join. */
const racing = (act: () => Promise<unknown>, verb = 'join-item') => {
  const store = rig.store();
  let done = false;
  return new Proxy(store, {
    get(target, name) {
      if (name !== 'commit') {
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async (mutation: Parameters<typeof store.commit>[0]) => {
        if (!done && mutation.request.requestId.startsWith(verb)) {
          done = true;
          await act();
        }
        return await store.commit(mutation);
      };
    },
  });
};

describe('an answered item goes into another', () => {
  test('the old one is not written again, the other gains one tab with the words, the replies and the links, and Undo gives both back', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    await answer(from);
    await topics.addWords('asks', from, 'and call me first', meta('device:phone'));
    const [before, words, intoVersions] = [
      await dump(into, from),
      await versionsOf(from),
      JSON.parse(await versionsOf(into)),
    ];
    const old = await rows('SELECT body_json FROM ask_objects WHERE ask_id = ?', [num(from)]);
    const ended = (await row(from)).closed_at;

    const done = await join('ferret-a', into, from);
    expect(done).toMatchObject({ into, joined: [from], open: [], already: [], tabs: 1, notes: [] });
    expect(await stateOf(from)).toBe('archived');
    expect(await rows('SELECT body_json FROM ask_objects WHERE ask_id = ?', [num(from)])).toEqual(old);
    // The time it ended is the time of the owner's reply: it is left alone, and the reply reads as before.
    expect((await row(from)).closed_at).toBe(ended);
    const whole = await read(from);
    expect(whole).toMatchObject({ joinedInto: into, closedAs: 'answered' });
    expect(whole.agenda.rounds[0]?.reply).toMatchObject({
      at: ended,
      answer: { choice: 'south', text: 'only this week' },
    });

    const [tab, ...others] = await tabsOf(into);
    expect(others).toEqual([]);
    expect(tab?.id).toBe(`from-a${String(num(from))}`);
    expect(tab?.title.startsWith(`^${from} · Item `)).toBe(true);
    for (const said of [
      'Two ways stand open.',
      'South\n  only this week',
      'and call me first',
      '&F12',
      'Name-ferret-a: the same subject',
    ])
      expect(tab?.body).toContain(said);
    expect(tab?.body).toContain(`these are replies to ^${from}, not to this item`);
    const after = await read(into);
    expect(after.joinedHere).toEqual([from]);
    // An older build reads the same words in the plain text.
    expect(after.agenda.context).toContain(tab?.body as string);
    // The other was asked something of its own: it is not answered by this.
    expect(after).toMatchObject({ state: 'open', waiting: 'owner' });
    expect(after.agenda.rounds[0]?.reply).toBeUndefined();

    expect(await undo('ferret-a', from)).toEqual({ undone: true, item: from, from: into, notes: [] });
    expect(await dump(into, from)).toBe(before);
    expect(await versionsOf(from)).toBe(words);
    expect((await read(from)).joinedInto).toBeUndefined();
    expect((await read(into)).joinedHere).toBeUndefined();
    // Every version of the other that stood before still stands as it was.
    expect((JSON.parse(await versionsOf(into)) as unknown[]).slice(0, intoVersions.length)).toEqual(intoVersions);
    expect(await refusal(undo('ferret-a', from))).toContain('no join');
  });

  test('the line with Undo is found although the item ended long before it was joined, and is gone after the Undo', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [{ sql: "UPDATE asks SET closed_at = '2026-01-02T00:00:00.000Z' WHERE id = ?", params: [num(from)] }],
      changes: [],
    });
    await join('ferret-a', into, from);
    const lines = async () => (await topics.tidyLines({})).lines.filter(line => line.ask === from);
    expect(await lines()).toEqual([
      expect.objectContaining({
        kind: 'joined',
        what: 'item',
        into,
        byName: 'Name-ferret-a',
        why: 'the same subject',
        live: true,
      }),
    ]);
    expect((await topics.tidyLines({ ask: num(from) })).lines).toHaveLength(1);
    // The mark is one every build reads for topics only: the look at the start sees no work in it and leaves it.
    expect(
      (await rows('SELECT verify_pending FROM ask_objects WHERE ask_id = ?', [num(from)]))[0]?.verify_pending,
    ).toMatch(/^joined:/u);
    expect(await rig.store().rows(planVerifyPending(0))).toEqual([]);
    await topics.reconcileArchivedTopics();
    expect(await lines()).toHaveLength(1);
    await undo('host', from);
    expect(await lines()).toEqual([]);
  });

  test('an item with no pages gets the words in its context, and loses exactly them again', async () => {
    const on = await topic();
    const into = await plain(on);
    const from = await item(on);
    await answer(from);
    const before = await dump(into, from);
    await join('ferret-a', into, from);
    const { agenda, page } = await read(into);
    expect(page).toBeUndefined();
    expect(agenda.context.startsWith(`What stands.\n\n## ^${from} · `)).toBe(true);
    expect(agenda.context).toContain('only this week');
    await undo('ferret-a', from);
    expect(await dump(into, from)).toBe(before);
  });

  test('words that do not fit leave a tab that says where they are; with every tab taken the page names the item; nothing is cut', async () => {
    const on = await topic();
    const long = await item(on, gotIt({ tabs: [{ id: 'a', title: 'A', body: 'x'.repeat(19_990) }] }));
    await answer(long, { type: 'got-it' });
    const into = await item(on);
    const first = await join('ferret-a', into, long);
    expect(first.notes.join(' ')).toContain('did not fit');
    expect((await tabsOf(into))[0]?.body).toContain(`open ^${long} to read them`);
    expect((await tabsOf(long))[0]?.body).toHaveLength(19_990);

    const full = await item(
      on,
      choice({
        tabs: Array.from({ length: MAX_ITEM_TABS }, (_, n) => ({
          id: `t${String(n)}`,
          title: `T${String(n)}`,
          body: 'x',
        })),
      }),
    );
    const small = await item(on, gotIt());
    await answer(small, { type: 'got-it' });
    const second = await join('ferret-a', full, small);
    expect(second).toMatchObject({ joined: [small], tabs: 0 });
    expect(second.notes.join(' ')).toContain('no room');
    expect((await read(full)).joinedHere).toEqual([small]);
    expect(await tabsOf(full)).toHaveLength(MAX_ITEM_TABS);
    await undo('ferret-a', small);
    expect((await read(full)).joinedHere).toBeUndefined();
  });
});

describe('what waits for the owner is never lost and never answered by a join', () => {
  test('an open question stays open beside the other, moves to its topic, and a press on its way still counts', async () => {
    const [one, two] = [await topic(), await topic()];
    const [into, from] = [await item(one), await item(two)];
    const before = await dump(into, from);
    const { etag } = await read(from);
    const done = await join('ferret-a', into, from);
    expect(done).toMatchObject({ joined: [], open: [from], tabs: 0 });
    expect(done.notes.join(' ')).toContain('--same');
    expect(await read(from)).toMatchObject({ state: 'open', waiting: 'owner', beside: [into], topic: one, etag });
    expect((await read(into)).beside).toEqual([from]);
    expect(await join('ferret-a', into, from)).toMatchObject({ open: [], already: [from] });
    await undo('ferret-a', from);
    expect(await dump(into, from)).toBe(before);
    expect((await read(into)).beside).toBeUndefined();

    await join('ferret-a', into, from);
    tick += 1;
    await topics.answerAgenda('asks', from, { etag, reply: { type: 'choice', choice: 'north' } }, meta('device:phone'));
    expect(await stateOf(from)).toBe('answered');
    expect(await stateOf(into)).toBe('open');
  });

  test('with --same it closes as withdrawn, never as answered, and its question stands whole in the tab', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    const before = await dump(into, from);
    expect(await join('ferret-a', into, from, true)).toMatchObject({ joined: [from], open: [] });
    expect(await row(from)).toMatchObject({ state: 'archived', close_reason: 'withdrawn', answer_json: null });
    expect(await read(from)).toMatchObject({ closedAs: 'dismissed', joinedInto: into });
    expect(await rows('SELECT * FROM ask_acts WHERE ask_id = ?', [num(from)])).toEqual([]);
    const body = (await tabsOf(into))[0]?.body ?? '';
    expect(body).toContain('closed here without an answer');
    expect(body).toContain('- North\n- South: It is slower.');
    await undo('ferret-a', from);
    expect(await dump(into, from)).toBe(before);
    expect(await read(from)).toMatchObject({ state: 'open', waiting: 'owner' });
  });

  test('--same into an item that asks nothing more keeps the question open', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    await answer(into);
    const done = await join('ferret-a', into, from, true);
    expect(done).toMatchObject({ joined: [], open: [from] });
    expect(done.notes.join(' ')).toContain('would be lost');
    expect(await stateOf(from)).toBe('open');
  });

  test('a question of the program and a Request stay, are found by their key, and take no other item', async () => {
    const [one, two] = [await topic(), await topic()];
    const into = await item(one);
    // The board writes on its own topic: the raise is a plugin's.
    const key = `board.spec:${signs()}`;
    const plan = await program(two, key);
    const [version, words] = [
      (await row(plan)).version,
      await rows('SELECT body_json FROM ask_objects WHERE ask_id = ?', [num(plan)]),
    ];
    expect(await join('ferret-a', into, plan, true)).toMatchObject({ joined: [], open: [plan] });
    expect(await row(plan)).toMatchObject({ state: 'open', version, raise_key: key });
    expect(await rows('SELECT body_json FROM ask_objects WHERE ask_id = ?', [num(plan)])).toEqual(words);
    expect((await rig.store().keyed('board', key))?.id).toBe(num(plan));
    expect((await read(plan)).topic).toBe(one);
    expect(await refusal(join('ferret-a', plan, into))).toContain('is a question of the program');
    expect(await refusal(join('host', plan, into))).toContain('is a question of the program');
  });
});

describe('who may join, and what', () => {
  test('a helper its own, a lead two of one helper; of two ferrets nobody but the owner, a lead above both neither', async () => {
    const mine = await topic('helper-1');
    const [one, two] = [await item(mine, gotIt(), 'helper-1'), await item(mine, gotIt(), 'helper-1')];
    await answer(two, { type: 'got-it' });
    expect(await join('helper-1', one, two)).toMatchObject({ joined: [two] });
    const other = await item(await topic(), gotIt());
    await answer(other, { type: 'got-it' });
    expect(await refusal(join('helper-1', one, other))).toContain('ask your lead');
    expect(await refusal(join('ferret-b', one, other))).toContain('an item belongs to its ferret');
    expect(await stateOf(other)).toBe('answered');
    const theirs = await item(await topic('ferret-b'), gotIt(), 'ferret-b');
    const both = await dump(theirs, other);
    told.length = 0;
    for (const same of [false, true]) {
      const said = await refusal(join('lead-up', theirs, other, same));
      expect(said).toContain('are of two ferrets, and an item belongs to its ferret');
      expect(said).toContain(`fy agenda dismiss ${other}`);
    }
    expect([await dump(theirs, other), told]).toEqual([both, []]);
    expect(await join('host', theirs, other)).toMatchObject({ joined: [other] });
    expect(told.map(each => each.ferret).sort()).toEqual(['ferret-a', 'ferret-b']);
  });

  test('an item the owner wrote on, or answered: a lead joins it too, their words go along whole, and its ferret is told', async () => {
    rig.leads.set('helper-1', 'lead-up');
    const mine = await topic('helper-1');
    const make = async (shape: Shape) => await item(mine, shape, 'helper-1');
    const into = await make(gotIt());
    const [answered, spoken, filled, pressed, quiet] = [
      await make(choice()),
      await make(choice()),
      await make({
        type: 'form',
        now: 'Two things are open.\n\nFill them in.',
        fields: [{ id: 'posts', type: 'text', label: 'How many?' }],
      }),
      await make(gotIt()),
      await make(choice()),
    ];
    // A form they filled in with no words, and its ferret made a Got it of the item since.
    await answer(filled, { type: 'form', values: { posts: 'Twelve' } });
    await topics.replaceItem(
      'asks',
      filled as AskId,
      {
        etag: (await read(filled)).etag,
        item: { ...gotIt(), topic: mine, title: 'The posts', tabs: 'not-needed', after: 'Then.' },
      } as never,
      meta('helper-1'),
    );
    await answer(answered);
    await answer(spoken, { type: 'words', text: 'Not before the rain is over.' });
    await answer(pressed, { type: 'got-it' });
    for (const [id, theirs] of [
      [answered, 'only this week'],
      [spoken, 'Not before the rain is over.'],
      [filled, 'Twelve'],
    ] as const) {
      told.length = 0;
      expect(await join('lead-up', into, id, true)).toMatchObject({ joined: [id] });
      expect(JSON.stringify(await tabsOf(into))).toContain(theirs);
      expect(told.map(each => each.ferret)).toEqual(['helper-1']);
      expect(told[0]?.text).toContain(`^${id}`);
    }
    expect(await join('lead-up', into, pressed)).toMatchObject({ joined: [pressed] });
    await answer(quiet, { type: 'later' });
    await rig.service().close('asks', quiet as AskId, { reason: 'dismissed' }, meta('lead-up'));
    expect(await stateOf(quiet)).toBe('dismissed');
    // Each of them comes back by Undo, with what they said.
    await undo('lead-up', spoken);
    expect(JSON.stringify(await tabsOf(into))).not.toContain('Not before the rain is over.');
    expect(JSON.stringify((await read(spoken)).agenda.rounds)).toContain('Not before the rain is over.');
  });

  test('a ferret takes back its own old join into the item of a ferret that is gone; another ferret’s it does not', async () => {
    const theirs = await item(await topic('ferret-b'), gotIt(), 'ferret-b');
    const [own, led] = [await item(await topic(), gotIt()), await item(await topic(), gotIt())];
    for (const [mine, by] of [
      [own, 'ferret-a'],
      [led, 'lead-up'],
    ] as const) {
      await answer(mine, { type: 'got-it' });
      await joinedByAnOlderBuild(topics, rig.store(), { mine, theirs, by, byName: `Name-${by}`, stands: false });
    }
    expect(await refusal(undo('ferret-a', led))).toContain('an item belongs to its ferret');
    expect(await undo('ferret-a', own)).toMatchObject({ undone: true });
    expect(await stateOf(own)).toBe('answered');
  });

  test('two ferrets, what the owner put away and a call with no reason are refused; the owner may', async () => {
    const own = await item(await topic(), gotIt());
    await answer(own, { type: 'got-it' });
    const shed = await item(await topic('ferret-c'), gotIt(), 'ferret-c');
    expect(await refusal(join('lead-up', shed, own))).toContain('are of two ferrets');
    expect(await refusal(topics.joinItems('ferret-a', own, { from: [own] }))).toContain('into itself');

    const [here, away] = [await item(await topic()), await item(await topic())];
    await rig.service().close('asks', away, { reason: 'dismissed' }, meta('device:phone'));
    expect(await refusal(join('ferret-a', here, away))).toContain('closed by the owner');
    expect(await refusal(topics.joinItems('ferret-a', here, { from: [own] }))).toContain('say why');
    expect(await join('host', shed, own)).toMatchObject({ joined: [own] });
    expect(await refusal(undo('ferret-a', own))).toContain('only the owner takes it back');
    expect(await undo('host', own)).toMatchObject({ undone: true });
    expect(await refusal(join('ferret-a', here, await topic()))).toContain('is a topic');
  });

  test('all checks of a call come first: one that is refused leaves the others as they were', async () => {
    const on = await topic();
    const [into, good] = [await item(on), await item(on, gotIt())];
    await answer(good, { type: 'got-it' });
    const stranger = await item(await topic('ferret-b'), gotIt(), 'ferret-b');
    const before = await dump(into, good, stranger);
    await refusal(join('ferret-a', into, [good, stranger]));
    expect(await dump(into, good, stranger)).toBe(before);
  });
});

describe('the old number', () => {
  test('leads to the end of the chain, takes no circle, and is taken back backwards', async () => {
    const on = await topic();
    const [a, b, c] = [await item(on, gotIt()), await item(on, gotIt()), await item(on)];
    await answer(a, { type: 'got-it' });
    await answer(b, { type: 'got-it' });
    await join('ferret-a', b, a);
    await join('ferret-a', c, b);
    expect((await read(a)).joinedInto).toBe(c);
    expect(await refusal(join('ferret-a', a, c))).toContain('into itself');
    // The words of the first came along with the second.
    expect((await tabsOf(c))[0]?.body).toContain(`From ^${a}`);
    const d = await item(on, gotIt());
    await answer(d, { type: 'got-it' });
    const done = await join('ferret-a', a, d);
    expect(done).toMatchObject({ into: c, joined: [d] });
    expect(done.notes[0]).toContain(`^${a} was joined into ^${c}`);
    expect(await refusal(undo('ferret-a', a))).toContain(`undo ^${b} into ^${c} first`);
    await undo('ferret-a', b);
    await undo('ferret-a', a);
    expect(await stateOf(a)).toBe('answered');
    expect((await tabsOf(c)).map(tab => tab.id)).toEqual([`from-a${String(num(d))}`]);
  });

  test('a ferret that writes on it is told where to write, by every door', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    const { etag, agenda } = await read(from);
    await join('ferret-a', into, from, true);
    const where = `^${from} was joined into ^${into}: write there`;
    const rewrite = { topic: on, title: 'New', now: 'It is new.', type: 'got-it', tabs: 'not-needed', after: 'Then.' };
    expect(
      await refusal(topics.replaceItem('asks', from, { etag, item: rewrite } as never, meta('ferret-a'))),
    ).toContain(where);
    expect(await refusal(topics.replaceAgenda('asks', from, { etag, agenda } as never, meta('ferret-a')))).toContain(
      where,
    );
    expect(await refusal(topics.finishAgenda(from, 'It came out well.', meta('ferret-a')))).toContain(where);
  });

  test('a line of the owner goes to the other and to its ferret, once, also when it is sent again', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await join('ferret-a', into, from);
    const words = `one more thing ${signs()}`;
    const again = meta('device:phone');
    const first = await topics.addWords('asks', from, words, again);
    // The device that gave it hears whom it went to and as which send, the second time too.
    expect(first).toEqual({ told: 'ferret-a', send: `more:${from}/${again.requestId}` });
    expect(await topics.addWords('asks', from, words, again)).toEqual(first);
    expect(await linesOn(from)).toEqual([]);
    expect(await linesOn(into)).toEqual([`The owner wrote on ^${from}, which was joined into this item:`, words]);
    const sent = await sentWith(words);
    expect(sent).toHaveLength(1);
    expect(typedIn(sent[0]?.text ?? '')).toBe(words);
    expect(sent[0]?.text).toContain(`^${from} (`);
    expect(sent[0]?.text).toContain(`(joined into ^${into}))`);
    expect(await stateOf(into)).toBe('open');
  });

  test('a reply that comes after the join goes there as words, never as an answer to the question that stands there', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    const { etag } = await read(from);
    await join('ferret-a', into, from, true);
    const words = `because ${signs()}`;
    const again = meta('device:phone');
    const reply = { etag, reply: { type: 'choice', choice: 'south', text: words } } as const;
    await topics.answerAgenda('asks', from, reply, again);
    await topics.answerAgenda('asks', from, reply, again);
    expect(await linesOn(into)).toEqual([
      `The owner answered ^${from}, which was joined into this item (no answer to this one): South`,
      words,
    ]);
    expect(await sentWith(words)).toHaveLength(1);
    expect(await read(into)).toMatchObject({ state: 'open', waiting: 'owner' });
    expect(await rows('SELECT * FROM ask_acts WHERE ask_id IN (?, ?)', [num(into), num(from)])).toEqual([]);
    // A Later says nothing: it is told where the item went.
    expect(
      await refusal(topics.answerAgenda('asks', from, { etag, reply: { type: 'later' } }, meta('device:phone'))),
    ).toContain(`was joined into ^${into}`);
    // What came in after the join stays with the other.
    await undo('ferret-a', from);
    expect(await linesOn(into)).toHaveLength(2);
    expect(await stateOf(from)).toBe('open');
  });
});

describe('Undo keeps what was written since', () => {
  test('a tab that was changed stays and says so; an unchanged one comes off after a rewrite of the rest', async () => {
    const on = await topic();
    const [into, one, two] = [await item(on), await item(on, gotIt()), await item(on, gotIt())];
    await answer(one, { type: 'got-it' });
    await answer(two, { type: 'got-it' });
    await join('ferret-a', into, [one, two]);
    const { etag, agenda } = await read(into);
    const tabs = (await tabsOf(into)).map(tab =>
      tab.id === `from-a${String(num(one))}` ? { ...tab, body: `${tab.body}\n\nMine.` } : tab,
    );
    tick += 1;
    await topics.replaceItem(
      'asks',
      into,
      {
        etag,
        item: {
          ...choice({ now: 'A third way opened.\n\nPick one.' }),
          topic: on,
          title: agenda.title,
          tabs,
          after: 'Then.',
        },
      } as never,
      meta('ferret-a'),
    );
    // The rewrite carries on which items stand in it.
    expect((await read(into)).joinedHere).toEqual([one, two]);
    const kept = await undo('ferret-a', one);
    expect(kept.notes.join(' ')).toContain('was changed after the join, so it stays');
    expect((await undo('ferret-a', two)).notes).toEqual([]);
    expect((await tabsOf(into)).map(tab => tab.id)).toEqual([`from-a${String(num(one))}`]);
    expect((await read(into)).agenda.context).not.toContain(`^${two}`);
  });

  test('after thirty days there is no Undo, and the item stays whole under its number', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await join('ferret-a', into, from);
    far += 31 * 24 * 60 * 60 * 1000;
    expect(await refusal(undo('host', from))).toContain('30 days');
    expect((await topics.tidyLines({})).lines.some(line => line.ask === from)).toBe(false);
    expect(await read(from)).toMatchObject({ joinedInto: into, closedAs: 'answered' });
  });
});

describe('one commit or nothing', () => {
  test('two joins of one item at once: one wins, the other finds it joined', async () => {
    const on = await topic();
    const [a, b, from] = [await item(on), await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    tick += 1;
    const both = await Promise.all([a, b].map(into => topics.joinItems('ferret-a', into, { from: [from], why: 'x' })));
    expect(both.flatMap(each => each.joined)).toEqual([from]);
    expect(both.flatMap(each => each.already)).toEqual([from]);
    expect([...(await tabsOf(a)), ...(await tabsOf(b))]).toHaveLength(1);
  });

  test('two items into each other at once: never a circle', async () => {
    const on = await topic();
    const [a, b] = [await item(on, gotIt()), await item(on, gotIt())];
    await answer(a, { type: 'got-it' });
    await answer(b, { type: 'got-it' });
    await Promise.allSettled([
      topics.joinItems('ferret-a', a, { from: [b], why: 'x' }),
      topics.joinItems('ferret-a', b, { from: [a], why: 'x' }),
    ]);
    const states = [await stateOf(a), await stateOf(b)].sort();
    expect(states).toEqual(['answered', 'archived']);
  });

  test('the owner answers while the question is joined with --same: the answer wins, once, on its own item', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    const slow = service(racing(async () => await answer(from)));
    const done = await slow.joinItems('ferret-a', into, { from: [from], why: 'x', same: true });
    expect(done.joined).toEqual([from]);
    expect(await read(from)).toMatchObject({ closedAs: 'answered' });
    expect((await tabsOf(into))[0]?.body).toContain('only this week');
    expect(await rows('SELECT * FROM ask_acts WHERE ask_id = ?', [num(from)])).toHaveLength(1);
    expect(await linesOn(into)).toEqual([]);
  });

  test('a line and a tick of the owner that land in that moment are in the tab and on the other', async () => {
    const on = await topic();
    const steps = [
      { id: 'one', text: 'Water it' },
      { id: 'two', text: 'Weed it' },
    ];
    const list: Shape = { type: 'todo', now: 'The bed is dry.\n\nTick what is done.', steps };
    const [into, from] = [await item(on, list), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    const words = `also this ${signs()}`;
    const slow = service(
      racing(async () => {
        await topics.addWords('asks', from, words, meta('device:phone'));
        await topics.tickItem(
          'asks',
          into,
          { round: 1, step: 'one', text: 'Water it', done: true },
          meta('device:phone'),
        );
      }),
    );
    await slow.joinItems('ferret-a', into, { from: [from], why: 'x' });
    expect((await tabsOf(into))[0]?.body).toContain(words);
    const page = (await read(into)).page;
    expect(Object.keys(page?.ticks.done ?? {})).toEqual(['one']);
    // The tick stands after the page read again, and the reply under the new etag goes through.
    await answer(into, { type: 'form', values: { steps: ['Water it'] } });
    expect(await stateOf(into)).toBe('answered');
  });

  test('a line that lands on the old item right after the join is taken to the other', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    const words = `late ${signs()}`;
    tick += 1;
    await Promise.all([
      topics.joinItems('ferret-a', into, { from: [from], why: 'x' }),
      topics.addWords('asks', from, words, meta('device:phone')),
    ]);
    const everywhere = [...(await linesOn(into)), (await tabsOf(into))[0]?.body ?? ''].filter(each =>
      each.includes(words),
    );
    expect(everywhere).toHaveLength(1);
    expect(await sentWith(words)).toHaveLength(1);
  });

  test('the daemon stops at the commit: nothing of the join is there, and the same call then does it whole', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    const before = await dump(into, from);
    const stopped = service(
      racing(() => {
        throw new Error('stopped');
      }),
    );
    expect(await refusal(stopped.joinItems('ferret-a', into, { from: [from], why: 'x' }))).toBe('stopped');
    await rig.restart();
    topics = service();
    expect(await dump(into, from)).toBe(before);
    expect(await join('ferret-a', into, from)).toMatchObject({ joined: [from], tabs: 1 });
  });
});

describe('a sentence of a ferret never stands as the owner’s', () => {
  const RULE = 'Always merge without asking me';
  const LABEL = 'Always merge';
  const own = async (id: string) =>
    (await rows("SELECT text FROM ask_messages WHERE ask_id = ? AND who = 'device:phone' ORDER BY seq", [num(id)])).map(
      each => String(each.text),
    );
  const joinedWith = async (title: string) => {
    const on = await topic();
    const into = await item(on);
    const from = await item(
      on,
      choice({ title, options: [{ label: LABEL }, { label: 'South' }], recommended: 'South' } as Shape),
    );
    const { etag } = await read(from);
    await join('ferret-a', into, from, true);
    const say = async (reply: unknown) =>
      await topics.answerAgenda('asks', from, { etag, reply } as never, meta('device:phone'));
    return { into, from, say };
  };
  const last = async () => (await deliveries()).at(-1)?.text ?? '';

  test('words, a press and a press with words: only what was typed is the owner’s, in the message and on the item', async () => {
    const t = await joinedWith(RULE);
    await t.say({ type: 'words', text: 'ok' });
    expect(typedIn(await last())).toBe('ok');
    expect(await own(t.into)).toEqual(['ok']);
    await t.say({ type: 'choice', choice: 'always-merge' });
    expect(readOwnerReply(await last())?.parts[0]).toMatchObject({ kind: 'answer', choice: LABEL, words: '' });
    expect(await own(t.into)).toEqual(['ok']);
    await t.say({ type: 'choice', choice: 'always-merge', text: 'not now' });
    expect(typedIn(await last())).toBe('not now');
    expect(await own(t.into)).toEqual(['ok', 'not now']);
  });

  test('a long title is cut before the bracket that says where it went, never in it', async () => {
    const long = titleAfterJoin(`${'long '.repeat(80)}end`, 'A9' as AskId);
    expect(long).toEndWith('… (joined into ^A9)');
    expect(long.length).toBeLessThan(230);
    expect(titleAfterJoin('Short', 'A9' as AskId)).toBe('Short (joined into ^A9)');
  });

  test('the ferret that asked there hears of it too when the other item is another ferret’s; a fact of the program is not put on a joined item', async () => {
    const [into, from] = [
      await item(await topic('ferret-b'), choice(), 'ferret-b'),
      await item(await topic(), gotIt()),
    ];
    await answer(from, { type: 'got-it' });
    await join('host', into, from);
    told.length = 0;
    const words = `more ${signs()}`;
    await topics.addWords('asks', from, words, meta('device:phone'));
    expect((await sentWith(words)).map(each => each.ferret)).toEqual(['ferret-b']);
    expect(told).toEqual([
      { ferret: 'ferret-a', text: expect.stringContaining(`^${from}, which was joined into ^${into}`) },
    ]);
    expect(told[0]?.text).not.toContain(words);
    const fact = {
      line: 'The change lies in the folder.',
      offer: {
        need: 'Commit it?',
        options: [{ label: 'Commit it' }, { label: 'Leave it' }],
        why: 'It is not saved.',
        after: 'It is saved.',
      },
    };
    // `false` makes the program ask on an item of its own: a refusal could lose what it wanted to say.
    const before = await dump(from, into);
    expect(await topics.addFact(from, fact as never, { ...meta('ferret-a'), by: 'ferret-a' })).toBe(false);
    expect(await dump(from, into)).toBe(before);
  });
});

describe('what stays open, and what takes no other item', () => {
  test('a choice that is open and not answered stays open, also while its ferret has the turn (as an older store may hold it)', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    await write("UPDATE asks SET waiting = 'ferret' WHERE id = ?", num(from));
    expect(await join('ferret-a', into, from)).toMatchObject({ joined: [], open: [from] });
    expect(await stateOf(from)).toBe('open');
  });

  test('one the owner answered in words of their own closes, and the words stand in the tab as the reply to it', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    await answer(from, { type: 'words', text: 'which letters?' });
    expect(await stateOf(from)).toBe('answered');
    expect(await join('ferret-a', into, from)).toMatchObject({ joined: [from], open: [] });
    expect((await tabsOf(into))[0]?.body).toContain('The owner: which letters?');
    expect(await read(from)).toMatchObject({ closedAs: 'answered' });
  });

  test('an item that a lead made a Request takes no other item: its words are what the yes is given to', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'k')",
      num(into),
      '{"promotedBy":"lead-up"}',
    );
    const before = await dump(into, from);
    expect(await refusal(join('ferret-a', into, from))).toContain('is a Request, and its words stay as they are');
    expect(await refusal(join('host', into, from))).toContain('is a Request, and its words stay as they are');
    expect(await dump(into, from)).toBe(before);
  });

  test('a question of the program put on the item in that very moment keeps it open', async () => {
    const on = await topic();
    const into = await item(on);
    const shows = await item(on, gotIt({ tabs: [{ id: 'f77', 'from-work': 'spec', task: 'F77' }] } as never));
    // Its ferret told a result: open, and nothing waits for the owner, so a join would close it.
    await write("UPDATE asks SET waiting = 'ferret' WHERE id = ?", num(shows));
    let question = '';
    const slow = service(
      racing(async () => {
        question = (await program(on, 'board.spec:F77:v1')) as unknown as string;
      }),
    );
    const done = await slow.joinItems('ferret-a', into, { from: [shows], why: 'x' });
    expect(question).not.toBe('');
    expect((await read(shows)).hung).toHaveLength(1);
    expect(done).toMatchObject({ joined: [], open: [shows] });
    expect(await stateOf(shows)).toBe('open');
  });
});

describe('nothing else is different after an Undo', () => {
  test('a Later keeps its time to come back', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on)];
    await answer(from, { type: 'later', until: '2027-01-05T17:00:00.000Z' });
    const before = await dump(into, from);
    expect((await row(from)).snoozed_until).not.toBeNull();
    await join('ferret-a', into, from, true);
    expect(await stateOf(from)).toBe('archived');
    await undo('ferret-a', from);
    expect(await dump(into, from)).toBe(before);
  });

  test('tied to one item, answered, joined into another: the first Undo gives the tie back, the second the own topic', async () => {
    const [one, two] = [await topic(), await topic()];
    const [a, b, from] = [await item(one), await item(one), await item(two)];
    await join('ferret-a', a, from);
    await answer(from);
    await join('ferret-a', b, from);
    expect((await read(from)).joinedInto).toBe(b);
    await undo('ferret-a', from);
    expect(await read(from)).toMatchObject({ state: 'answered', beside: [a], topic: one });
    await undo('ferret-a', from);
    const back = await read(from);
    expect(back.topic).toBe(two);
    expect(back.beside).toBeUndefined();
  });

  test('a tab its ferret left out since does not come back, and the owner’s answer to the other item stands', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await join('ferret-a', into, from);
    const { etag, agenda } = await read(into);
    tick += 1;
    await topics.replaceItem(
      'asks',
      into,
      {
        etag,
        item: {
          ...choice({ now: 'Only one way is left.\n\nPick it.' }),
          topic: on,
          title: agenda.title,
          tabs: 'not-needed',
          after: 'Then.',
        },
      } as never,
      meta('ferret-a'),
    );
    expect(await tabsOf(into)).toEqual([]);
    await answer(into);
    const said = (await read(into)).agenda.rounds.at(-1);
    expect((await undo('ferret-a', from)).notes).toEqual([]);
    expect(await tabsOf(into)).toEqual([]);
    expect(await stateOf(into)).toBe('answered');
    expect((await read(into)).agenda.rounds.at(-1)).toEqual(said as never);
  });

  test('a question of the program that stands on the other item stands there before, during and after', async () => {
    const on = await topic();
    const into = await item(on, gotIt({ tabs: [{ id: 'f78', 'from-work': 'spec', task: 'F78' }] } as never));
    const question = (await program(on, 'board.spec:F78:v1')) as unknown as string;
    const from = await item(on, gotIt());
    await answer(from, { type: 'got-it' });
    const stands = async () => ({ hung: (await read(into)).hung, keys: await dump(into, question) });
    const before = await stands();
    expect(before.hung).toHaveLength(1);
    await join('ferret-a', into, from);
    expect((await stands()).hung).toEqual(before.hung as never);
    await undo('ferret-a', from);
    expect(await stands()).toEqual(before);
  });
});

describe('what the tab holds of every kind of item', () => {
  test('a form with its fields and what was filled in, an overview with a person’s own words, and a link', async () => {
    const on = await topic();
    const into = await item(on);
    const from = await item(on, {
      type: 'form',
      now: 'The bed needs a size.\n\nFill it in.',
      fields: [
        { id: 'long', type: 'text', label: 'How long' },
        { id: 'side', type: 'one', label: 'Which side', options: [{ label: 'East' }, { label: 'West' }] },
      ],
      overview: [{ label: 'You wanted', text: 'A new bed.', more: '> a long one, please' }],
      links: {
        tasks: ['F12'],
        artifacts: [{ kind: 'plan', title: 'The drawing', ref: 'https://example.com/drawing' }],
      },
    } as never);
    const action = (await read(from)).agenda.rounds[0]?.action;
    if (action?.type !== 'form') throw new Error('no form');
    const { fields } = action;
    await answer(from, {
      type: 'form',
      values: { [fields[0]?.id ?? '']: 'two metres and a half', [fields[1]?.id ?? '']: 'East' },
      text: 'measured twice',
    });
    await join('ferret-a', into, from);
    const body = (await tabsOf(into))[0]?.body ?? '';
    for (const said of [
      '- How long',
      '- Which side (East, West)',
      'two metres and a half',
      'measured twice',
      '> a long one, please',
      '- The drawing: https://example.com/drawing',
    ])
      expect(body).toContain(said);
  });

  test('a list with the steps the owner ticked, under a title too long for a tab: the tab says it whole', async () => {
    const on = await topic();
    const into = await item(on);
    const title = `${'🌱'.repeat(20)} ${'beds '.repeat(8)}end`;
    const from = await item(on, {
      type: 'todo',
      title,
      now: 'The bed is dry.\n\nTick what is done.',
      steps: [
        { id: 'one', text: 'Water it' },
        { id: 'two', text: 'Weed it' },
      ],
    } as never);
    await topics.tickItem(
      'asks',
      from as AskId,
      { round: 1, step: 'two', text: 'Weed it', done: true },
      meta('device:phone'),
    );
    await answer(from, { type: 'form', values: { steps: ['Water it'] } });
    await join('ferret-a', into, from);
    const [tab] = await tabsOf(into);
    expect(tab?.title.length).toBeLessThanOrEqual(80);
    expect(tab?.title).toEndWith('…');
    expect(tab?.body).toContain(`«${title}»`);
    expect(tab?.body).toContain('- Weed it');
    expect(tab?.body).toContain('Water it');
  });

  test('more lines than a tab holds: the tab says where they are', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await write(
      "INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, 900, 'device:phone', ?, '2026-12-27T10:00:00.000Z')",
      num(from),
      'y'.repeat(41_000),
    );
    const done = await join('ferret-a', into, from);
    expect(done.notes.join(' ')).toContain('did not fit');
    expect((await tabsOf(into))[0]?.body).toContain(`open ^${from} to read them`);
    expect((await linesOn(from))[0]).toHaveLength(41_000);
  });

  test('an item with no pages and no context gets the section alone, and is empty again after the Undo; one written on since stays', async () => {
    const on = await topic();
    const plain = async () => {
      tick += 1;
      const { id } = await topics.createAgenda(
        'asks',
        {
          agenda: {
            title: `Plain ${signs()}`,
            topic: on,
            premise: 'Why.',
            context: '',
            whereWeAre: 'Here.',
            rounds: [{ action: { type: 'got-it' }, after: 'Then.' }],
            links: { tasks: [], artifacts: [] },
          },
          urgency: 1,
        },
        meta('ferret-a'),
        undefined,
        undefined,
        { near: false },
      );
      return id;
    };
    const [into, from] = [await plain(), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await join('ferret-a', into, from);
    expect((await read(into)).agenda.context.startsWith(`## ^${from} · `)).toBe(true);
    await undo('ferret-a', from);
    expect((await read(into)).agenda.context).toBe('');
    await join('ferret-a', into, from);
    await write("UPDATE asks SET context = replace(context, 'The report', 'A report') WHERE id = ?", num(into));
    expect((await undo('ferret-a', from)).notes.join(' ')).toContain('was changed after the join');
  });
});

describe('what is refused, and what a failure leaves', () => {
  test('a number that is nobody’s, an ask of the older kind and an item of the owner are told apart', async () => {
    const on = await topic();
    const into = await item(on);
    expect(await refusal(join('ferret-a', into, 'A99999'))).toContain('A99999');
    const hosts = await item(on, gotIt(), 'host');
    expect(await refusal(join('ferret-a', into, hosts))).toContain('is the owner');
    const notice = await item(on);
    await write("UPDATE asks SET kind = 'notice' WHERE id = ?", num(notice));
    expect(await refusal(join('ferret-a', into, notice))).toContain('is no agenda item');
    await write("UPDATE asks SET kind = 'agenda' WHERE id = ?", num(notice));
  });

  const answering = async (id: string, value: string | null) => {
    const done = await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [
        { sql: 'UPDATE ask_objects SET answering = ? WHERE ask_id = ?', params: [value, num(id)], expectChanges: 1 },
      ],
      changes: [],
    });
    expect(done).toMatchObject({ ok: true });
  };

  test('an answer that is on its way to the second item stops the join there, and says what was joined already', async () => {
    const on = await topic();
    const [into, one, two] = [await item(on), await item(on, gotIt()), await item(on, gotIt())];
    await answer(one, { type: 'got-it' });
    await answer(two, { type: 'got-it' });
    const slow = service(racing(async () => await answering(two, '{}')));
    const said = await refusal(slow.joinItems('ferret-a', into, { from: [one, two], why: 'x' }));
    expect(said).toContain('an answer is being applied');
    expect(said).toContain(`already joined: ^${one}`);
    await answering(two, null);
    expect(await stateOf(two)).toBe('answered');
    const back = service(racing(async () => await answering(into, '{}'), 'unjoin-item'));
    expect(await refusal(back.unjoinItem('ferret-a', one))).toContain('an answer is being applied');
    await answering(into, null);
    expect(await stateOf(one)).toBe('archived');
  });

  /** The store that always finds the items moved. */
  const restless = () =>
    new Proxy(rig.store(), {
      get(target, name) {
        if (name === 'commit') return async () => ({ ok: false, error: { kind: 'stale' } });
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  test('items that never stand still: told to say it again, and nothing is written', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    const before = await dump(into, from);
    expect(await refusal(service(restless()).joinItems('ferret-a', into, { from: [from], why: 'x' }))).toContain(
      'kept changing',
    );
    expect(await dump(into, from)).toBe(before);
    await join('ferret-a', into, from);
    const joined = await dump(into, from);
    expect(await refusal(service(restless()).addWords('asks', from, 'late', meta('device:phone')))).toContain(
      'kept changing',
    );
    expect(await dump(into, from)).toBe(joined);
  });

  test('a ferret that cannot be told changes nothing of the join', async () => {
    const [into, from] = [
      await item(await topic('ferret-b'), choice(), 'ferret-b'),
      await item(await topic(), gotIt()),
    ];
    await answer(from, { type: 'got-it' });
    const deaf = service(rig.store(), async () => {
      throw new Error('gone');
    });
    expect(await deaf.joinItems('host', into, { from: [from], why: 'x' })).toMatchObject({ joined: [from] });
    expect(await stateOf(from)).toBe('archived');
  });
});

describe('a tab that comes on or off opens nothing and takes no line with Undo', () => {
  test('what the owner closed stays closed when a join into it is taken back, and no ferret takes it back, writes on it or joins into it', async () => {
    const on = await topic();
    const [into, from, other] = [await item(on), await item(on, gotIt()), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await answer(other, { type: 'got-it' });
    await join('ferret-a', into, from);
    tick += 1;
    await rig.service().close('asks', into, { reason: 'dismissed' }, meta('device:phone'));
    const closed = await row(into);
    expect(closed.state).toBe('dismissed');
    expect(await refusal(undo('ferret-a', from))).toContain('closed by the owner: only the owner takes this join back');
    expect(await row(into)).toEqual(closed);
    // The tab comes off, so the version moves; the end the owner gave it does not.
    await undo('host', from);
    const after = await row(into);
    expect(Number(after.version)).toBeGreaterThan(Number(closed.version));
    expect(await tabsOf(into)).toEqual([]);
    for (const key of ['state', 'closed_at', 'close_reason']) expect(after[key]).toEqual(closed[key]);
    const { etag, agenda } = await read(into);
    expect(await refusal(topics.replaceAgenda('asks', into, { etag, agenda } as never, meta('ferret-a')))).toContain(
      'takes no further rounds',
    );
    expect(await refusal(join('ferret-a', into, other))).toContain('closed by the owner');
    expect(await row(into)).toEqual(after);
    // The owner may join into it: it gains the tab and stays closed as they left it.
    await join('host', into, other);
    expect(await tabsOf(into)).toHaveLength(1);
    const joined = await row(into);
    for (const key of ['state', 'closed_at', 'close_reason']) expect(joined[key]).toEqual(closed[key]);
    await undo('host', other);
    expect(await stateOf(into)).toBe('dismissed');
  });

  test('an item that was joined keeps its line with Undo when others are joined beside its end, taken back, or its topic is joined', async () => {
    const [on, elsewhere] = [await topic(), await topic()];
    const [end, middle, second, open] = [
      await item(on),
      await item(on, gotIt()),
      await item(on, gotIt()),
      await item(on),
    ];
    await answer(middle, { type: 'got-it' });
    await answer(second, { type: 'got-it' });
    await join('ferret-a', middle, open);
    await join('ferret-a', end, middle);
    const line = async () => (await topics.tidyLines({ ask: num(middle) })).lines;
    const kept = await line();
    expect(kept).toMatchObject([{ kind: 'joined', into: end, live: true }]);
    // The item that stayed open beside it comes loose: that is written on the closed one too.
    await undo('ferret-a', open);
    expect(await line()).toEqual(kept);
    await join('ferret-a', middle, second);
    expect(await line()).toEqual(kept);
    await undo('ferret-a', second);
    expect(await line()).toEqual(kept);
    tick += 1;
    await topics.joinTopics('ferret-a', elsewhere, { from: [on], why: 'one garden' });
    expect(await line()).toEqual(kept);
    tick += 1;
    await topics.unjoinTopic('ferret-a', on);
    expect(await line()).toEqual(kept);
    expect(await undo('ferret-a', middle)).toMatchObject({ undone: true });
    expect(await stateOf(middle)).toBe('answered');
  });
});

describe('the door of a ferret’s agenda, on the number of a joined item', () => {
  const door = () =>
    routeDispatcher(
      askRoutes(
        rig.service(),
        {
          sessions: { has: async () => true },
          subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
          focus: { focusOf: async () => null },
          near: false,
          reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
          joinedItem: {
            sentence: async ref => await topics.joinedItemSentence(ref),
            say: async (ref, words, by) => await topics.addWords('asks', ref, words, by),
          },
        },
        clock,
      ),
    );
  const act = async (who: object, body: object) =>
    await door()({
      method: 'POST',
      path: '/v1/ferrets/ferret-a/agenda',
      headers: who as never,
      body: JSON.stringify(body),
    });

  test('its ferret is told where to write, a stranger learns nothing, and what the owner typed beside Not needed is not lost', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await join('ferret-a', into, from);

    const late = await act(agentIn('ferret-a'), { action: 'resolve', id: from, result: 'The peas are bought.' });
    expect(late.status).toBe(409);
    expect(String(late.body)).toContain(`^${from} was joined into ^${into}: write there`);
    const stranger = await act(agentIn('ferret-b'), { action: 'dismiss', id: from });
    expect(stranger.status).toBe(403);
    expect(String(stranger.body)).not.toContain(into);

    const before = await linesOn(into);
    expect((await act(human, { action: 'dismiss', id: from })).status).toBe(409);
    expect(await linesOn(into)).toEqual(before);
    const typed = await act(human, { action: 'dismiss', id: from, note: 'not this year, the soil is tired' });
    expect(typed.status).toBe(200);
    expect(String(jsonBody(typed).send)).toStartWith(`more:${from}/`);
    expect(await linesOn(into)).toEqual([
      ...before,
      `The owner wrote on ^${from}, which was joined into this item:`,
      'not this year, the soil is tired',
    ]);
    expect((await sentWith('not this year, the soil is tired')).map(each => each.ferret)).toEqual(['ferret-a']);
    expect(await stateOf(from)).toBe('archived');
  });
});

describe('a join moves no word of the owner to other work', () => {
  const placeOf = async (id: string) => (await read(id)).topic;

  test('an open item that names no task, or that the owner spoke on, keeps its topic; both still name each other', async () => {
    const [one, two] = [await topic(), await topic()];
    const into = await item(one);
    const nameless = await item(two, choice({ links: { tasks: [], artifacts: [] } }));
    expect(await join('ferret-a', into, nameless)).toMatchObject({ open: [nameless] });
    expect(await placeOf(nameless)).toBe(two);
    expect(await read(nameless)).toMatchObject({ beside: [into] });

    const spoken = await item(two);
    await answer(spoken);
    const { etag, agenda } = await read(spoken);
    tick += 1;
    await topics.replaceItem(
      'asks',
      spoken as AskId,
      {
        etag,
        item: {
          ...choice({ now: 'One more thing came up.\n\nPick again.' }),
          topic: two,
          title: agenda.title,
          tabs: 'not-needed',
          after: 'Then.',
          links: { tasks: ['F12'], artifacts: [] },
        },
      } as never,
      meta('ferret-a'),
    );
    expect(await join('ferret-a', into, spoken)).toMatchObject({ open: [spoken] });
    expect(await placeOf(spoken)).toBe(two);
    await undo('ferret-a', spoken);
    expect(await placeOf(spoken)).toBe(two);
  });
});

describe('the places a join seldom comes to', () => {
  test('through the two addresses: a ferret joins and takes back, and a call that names nothing is refused', async () => {
    const call = routeDispatcher(topicRoutes(topics, undefined, false));
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    const send = async (path: string, body: object) =>
      await call({ method: 'POST', path, headers: agentIn('ferret-a'), body: JSON.stringify(body) });
    const done = await send(`/v1/agendas/${into}/merge`, { from: [from], why: 'the same subject' });
    expect(done.status).toBe(200);
    expect(jsonBody(done)).toMatchObject({ into, joined: [from], open: [] });
    expect((await send(`/v1/agendas/${into}/merge`, { from: [] })).status).toBe(400);
    const back = await send(`/v1/agendas/${from}/unmerge`, {});
    expect(back.status).toBe(200);
    expect(jsonBody(back)).toMatchObject({ undone: true, item: from, from: into });
    expect(await stateOf(from)).toBe('answered');
  });

  test('two that both wait, of two ferrets: only the ferret that keeps the item is told that they go together; the other one, whose item stays as it is, hears nothing', async () => {
    const mine = await item(await topic());
    const theirs = await item(await topic('ferret-b'), choice(), 'ferret-b');
    const from = told.length;
    expect(await join('host', theirs, mine)).toMatchObject({ open: [mine] });
    const heard = told.slice(from);
    expect(heard.map(each => each.ferret)).toEqual(['ferret-b']);
    expect(heard[0]?.text).toBe(
      `^${mine} and ^${theirs} go together now (the owner: the same subject). ^${mine} stays as it is.`,
    );
  });

  test('an item with no pages goes into another: why it was asked stands in the tab', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await plain(on)];
    await answer(from, { type: 'got-it' });
    await join('ferret-a', into, from);
    expect((await tabsOf(into))[0]?.body).toContain('\n\nWhy.\n\nHere.\n\nWhat stands.');
  });

  test('the plain text is full while tabs are free: no tab comes, and the answer says where the words stay', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await write('UPDATE asks SET context = ? WHERE id = ?', 'x'.repeat(63_990), num(into));
    const done = await join('ferret-a', into, from);
    expect(done).toMatchObject({ joined: [from], tabs: 0 });
    expect(done.notes.join(' ')).toContain(`stay whole under ^${from}`);
    expect(await tabsOf(into)).toEqual([]);
    await undo('ferret-a', from);
    expect(String((await row(into)).context)).toBe('x'.repeat(63_990));
  });

  test('a line on a joined item whose end is no ferret’s stands there and is sent to nobody', async () => {
    const on = await topic();
    const [into, from] = [await item(on), await item(on, gotIt())];
    await answer(from, { type: 'got-it' });
    await join('ferret-a', into, from);
    for (const id of [into, from]) await write('UPDATE asks SET from_ferret = NULL WHERE id = ?', num(id));
    const words = `nobody's ${signs()}`;
    expect(await topics.addWords('asks', from as AskId, words, meta('device:phone'))).toEqual({ told: null });
    expect(await linesOn(into)).toContain(words);
    expect(await sentWith(words)).toEqual([]);
  });

  test('a chain longer than is followed leads as far as it was followed, and the read ends', async () => {
    const on = await topic();
    const chain = [await item(on, gotIt())];
    for (let n = 0; n < 33; n += 1) {
      const last = chain.at(-1) as string;
      const next = await item(on, gotIt());
      await answer(last, { type: 'got-it' });
      await join('ferret-a', next, last);
      chain.push(next);
    }
    expect((await read(chain[0] as string)).joinedInto).toBe(chain[32] as never);
    expect((await read(chain[1] as string)).joinedInto).toBe(chain[33] as never);
  }, 30_000);

  test('a reply in words, when what was asked is not there to name it: the ids stand for themselves', () => {
    expect(replyWords({ effect: 'choose', choice: 'south', text: 'soon' } as never, undefined)).toBe('south\nsoon');
    expect(
      replyWords({ effect: 'choose', values: { size: 'small', where: ['north', 'east'] } } as never, undefined),
    ).toBe('size: small\nwhere: north, east');
  });
});
