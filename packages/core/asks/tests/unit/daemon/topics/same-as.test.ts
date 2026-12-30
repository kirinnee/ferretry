/**
 * A NEW ITEM MADE STANDING WITH ANOTHER FERRET'S (`fy agenda add --file f --same-as A17 --reason "…"`), on a real `asks.sqlite`, made-up names. The proof
 * that decides: nobody ever reads two open ones, and where the join refuses nothing is there: no item, no topic, no number taken.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { AskRefusedError, type AskId, type ItemDocument } from '../../../../contract/v2/index.ts';
import { insertOffers } from '../../../../daemon/lib/hung/statements.ts';
import type { AsksStorePort } from '../../../../daemon/lib/store/ports.ts';
import { nothingMade, orNothingMade } from '../../../../daemon/lib/topics/nothing-made.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { standingOn } from '../../../../daemon/lib/topics/standing-items.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 30, 9, 0, 0);
interface Facts {
  readonly project?: string;
  readonly parent?: string;
  readonly stoppedAt?: string;
}
let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
let facts: Record<string, Facts> = {};
let told: { readonly ferret: string; readonly text: string }[] = [];
let onChange: (ask: string) => Promise<void> = async () => undefined;
let looks: Promise<void>[] = [];
let live = true;
const clock = { now: () => new Date(START + tick * 1000).toISOString() };
const service = (store: AsksStorePort = rig.store()) =>
  new TopicsService({
    store,
    asks: rig.service(),
    clock,
    topicsLive: () => live,
    publish: { changed: ({ ask }: { readonly ask: string }) => void looks.push(onChange(ask)) },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => facts[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => facts[ferret]?.parent === lead,
    nameOf: async ferret => `Name-${ferret}`,
    ferretFacts: async ferret => (facts[ferret] === undefined ? undefined : { ended: false, ...facts[ferret] }),
    projectOf: async ferret => facts[ferret]?.project,
    tell: async (ferret, text) => void told.push({ ferret, text }),
    mask: async texts => texts.map(text => text.replaceAll('hunter2-secret', '[secret]')),
  });
const num = (id: string): number => Number(id.slice(1));
const meta = (by = 'device:phone', requestId: string = crypto.randomUUID()) => ({ requestId, by });
const signs = () => `n${crypto.randomUUID().slice(0, 8)}`;
const rows = async (sql: string, params: readonly unknown[] = []) =>
  await rig.store().rows<Record<string, unknown>>({ sql: `${sql} LIMIT 100000`, params: [...params] });
async function commit(statements: readonly { readonly sql: string; readonly params: readonly unknown[] }[]) {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: statements as never,
    changes: [],
  });
  expect(done).toMatchObject({ ok: true });
}
const write = async (sql: string, ...params: readonly (string | number | null)[]) => await commit([{ sql, params }]);
beforeAll(async () => {
  rig = await asksRig({ now: () => clock.now() });
  topics = service();
});
beforeEach(() => {
  live = true;
  facts = Object.fromEntries(['mara', 'theo', 'ivo', 'nell', 'odo'].map(each => [each, { project: 'garden' }]));
  told = [];
  looks = [];
  onChange = async () => undefined;
});
afterAll(async () => await rig.dispose());
afterEach(async () => {
  await write("UPDATE asks SET state = 'dismissed' WHERE kind = 'agenda' AND state = 'open'");
  await write('UPDATE ask_objects SET verify_pending = NULL');
  await write("DELETE FROM raise_keys WHERE raiser LIKE '#%'");
});

type Shape = Partial<Omit<ItemDocument, 'topic'>>;
const file = (where: { topic?: AskId; newTopic?: string }, shape: Shape = {}): ItemDocument =>
  ({
    ...where,
    title: `Item ${signs()} ${signs()}`,
    type: 'choice',
    overview: [{ label: 'Context', text: `Why: ${signs()}` }],
    now: 'Two ways stand open.\n\nPick the one you want.',
    tabs: 'not-needed',
    options: [{ label: 'North' }, { label: 'South', detail: 'It is slower.' }],
    recommended: 'North',
    why: 'It is nearer.',
    after: 'Then it goes on.',
    links: { tasks: ['F12'], artifacts: [] },
    ...shape,
  }) as ItemDocument;
const TELLS = {
  type: 'got-it',
  now: 'The report is ready.',
  options: undefined,
  recommended: undefined,
  why: undefined,
} as Shape;
const newTopic = async (by: string): Promise<AskId> => {
  const topic = { title: `Subject ${signs()} ${signs()}`, premise: `About ${signs()}`, tabs: [] };
  return (await topics.createTopic('asks', { topic }, meta(by), undefined, { near: false })).id;
};
const topicBy = new Map<string, Promise<AskId>>();
const topicOf = async (by: string): Promise<AskId> => {
  const known = topicBy.get(by) ?? newTopic(by);
  topicBy.set(by, known);
  return await known;
};
const item = async (by: string, shape: Shape = {}): Promise<AskId> => {
  tick += 1;
  const doc = file({ topic: await topicOf(by) }, shape);
  return (await topics.createItem('asks', { item: doc }, meta(by), { near: false })).id;
};
const WHY = 'one answer settles both of them';
const same = async (by: string, into: string, doc?: ItemDocument, requestId?: string, on = topics) => {
  tick += 1;
  const written = doc ?? file({ topic: await topicOf(by) });
  return await on.createItem('asks', { item: written, sameAs: { id: into as AskId, why: WHY } }, meta(by, requestId));
};
const read = async (id: string) => {
  const found = await topics.readAgenda(id as AskId, { existing: false });
  if (found === undefined) throw new Error('no item');
  return found;
};
const answer = async (id: string) => {
  tick += 1;
  const { etag } = await read(id);
  const reply = { type: 'choice', choice: 'south', text: 'only this week' };
  return await topics.answerAgenda('asks', id as AskId, { etag, reply } as never, meta());
};
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const stateOf = async (id: string) => String((await rows('SELECT state FROM asks WHERE id = ?', [num(id)]))[0]?.state);
/** Everything that could be left behind: rows, words, lines, the numbers given out. */
const everything = async () =>
  JSON.stringify([
    await rows('SELECT id, version, state, title FROM asks ORDER BY id'),
    await rows('SELECT ask_id, v FROM ask_versions ORDER BY ask_id, v'),
    await rows('SELECT ask_id, seq FROM ask_messages ORDER BY ask_id, seq'),
    await rows('SELECT name, value FROM counters ORDER BY name'),
  ]);
/** Refused, with its reason and the way that is left, and not a trace of it anywhere. */
const refused = async (run: () => Promise<unknown>, ...words: readonly string[]): Promise<string> => {
  const before = await everything();
  const said = await refusal(run());
  for (const each of ['Nothing was made: ', '--new --reason', ...words]) expect(said).toContain(each);
  expect(said).not.toContain('A0');
  expect(await everything()).toBe(before);
  return said;
};

describe('the item is made standing with the other', () => {
  test('nobody ever reads it open: every look at a change finds one question, its words in a tab, and the answer reaches both', async () => {
    const theirs = await item('theo');
    const seen: string[] = [];
    await topicOf('mara');
    onChange = async ask => {
      seen.push(`${ask} ${await stateOf(ask)}`);
    };
    const mine = file({ topic: await topicOf('mara') }, { title: 'Which way hunter2 goes' });
    const made = await same('mara', theirs, {
      ...mine,
      overview: [{ label: 'Context', text: 'The hunter2-secret opens it.' }],
    });
    await Promise.all(looks);
    expect(seen).toEqual([`${made.id} archived`, `${theirs} open`]);
    expect(made).toMatchObject({ topic: await topicOf('mara'), etag: `${made.id}.v2`, joined: { into: theirs } });
    expect(made.beside).toBeUndefined();
    expect(made.joined?.notes.join()).toContain(`^${made.id} stands with ^${theirs} now: the owner is asked once`);
    expect(Date.parse(made.joined?.undoUntil ?? '') - Date.parse(clock.now())).toBe(30 * 24 * HOUR);
    expect((await standingOn(rig.store(), num(theirs))).map(each => each.id)).toEqual([num(made.id)]);
    const tab = JSON.stringify((await read(theirs)).page?.tabs);
    expect(tab).toContain('South: It is slower.');
    expect(tab).toContain('[secret] opens it');
    // Why it was not asked for itself is for its history: the owner reads the question.
    expect(tab).not.toContain(WHY);
    expect(
      JSON.stringify(await rows('SELECT content_json FROM ask_versions WHERE ask_id = ?', [num(made.id)])),
    ).toContain(WHY);
    expect(told.map(each => each.ferret)).toEqual(['theo']);
    expect(told[0]?.text).toContain(`^${made.id} was joined into your ^${theirs} by Name-mara`);
    await answer(theirs);
    const sent = (await rows("SELECT payload FROM outbox WHERE kind = 'deliver'")).map(
      each => JSON.parse(String(each.payload)) as { readonly ferret: string; readonly text: string },
    );
    for (const ferret of ['theo', 'mara'])
      expect(sent.filter(each => each.ferret === ferret && each.text.includes(`^${theirs}`))).toHaveLength(1);
  });

  test('two that only tell stand together too, and one that has no page of its own subject', async () => {
    const theirs = await item('theo', TELLS);
    expect(await same('mara', theirs, file({ topic: await topicOf('mara') }, TELLS))).toMatchObject({
      joined: { into: theirs },
    });
  });

  test('one that tells what it found stands with a question: it lies there before the owner answers, and their answer starts nobody', async () => {
    const theirs = await item('theo');
    const found = file({ topic: await topicOf('mara') }, { ...TELLS, now: 'Three sheds were found near the gate.' });
    const made = await same('mara', theirs, found);
    expect(made).toMatchObject({ joined: { into: theirs } });
    expect(JSON.stringify((await read(theirs)).page?.tabs)).toContain('Three sheds were found near the gate.');
    expect(await topics.standingPass(() => undefined)).toBe(0);
    await answer(theirs);
    const sent = (await rows("SELECT payload FROM outbox WHERE kind = 'deliver'"))
      .map(each => JSON.parse(String(each.payload)) as { ferret: string; text: string; wake?: string })
      .filter(each => each.ferret === 'mara' && each.text.includes(`^${theirs}`));
    expect(sent.map(each => [each.text.includes(`your item ^${made.id} stood with it`), each.wake])).toEqual([
      [true, undefined],
    ]);
    // A press on another question is no receipt.
    expect(sent[0]?.text).toContain('nobody knows whether they read it');
    // Writing on it now leads to the answer, never to asking a second time.
    const late = await refusal(topics.finishAgenda(made.id, 'It is done.', meta('mara')));
    expect(late).toContain(`What came of it: fy topic agenda show ${theirs}`);
    expect(late).not.toContain('--undo');
    // Put away with "Not needed": the same, and no word that it was read.
    const away = await item('theo');
    await same('mara', away, file({ topic: await topicOf('mara') }, TELLS));
    tick += 1;
    await rig.service().close('asks', away, { reason: 'dismissed' }, meta());
    const said = (await rows("SELECT payload FROM outbox WHERE kind = 'deliver'")).map(each => String(each.payload));
    expect(
      said.filter(each => each.includes(`put ^${away} of`) && each.includes('nobody knows whether they read it')),
    ).toHaveLength(1);
    // Withdrawn without an answer: what it found is told to the owner by itself again.
    const other = await item('theo');
    const next = await same('mara', other, file({ topic: await topicOf('mara') }, TELLS));
    tick += 1;
    await rig.service().close('asks', other, { reason: 'withdrawn' }, meta('theo'));
    expect(await topics.standingPass(() => undefined)).toBe(1);
    expect(await stateOf(next.id)).toBe('open');
  });

  test('newTopic: makes none: it stands on the topic of the other, also when it is taken back', async () => {
    const theirs = await item('theo');
    const before = (await rows("SELECT id FROM asks WHERE kind = 'topic'")).length;
    const made = await same('mara', theirs, file({ newTopic: 'A subject of its own' }));
    const theirTopic = await topicOf('theo');
    expect(made.topic).toBe(theirTopic);
    expect(made.joined?.notes.at(-1)).toBe(
      `No topic was made: ^${made.id} stands on #T${String(num(theirTopic))}, the topic of ^${theirs}`,
    );
    expect(await rows("SELECT id FROM asks WHERE kind = 'topic'")).toHaveLength(before);
    tick += 1;
    await topics.unjoinItem('mara', made.id);
    expect(await read(made.id)).toMatchObject({ state: 'open', waiting: 'owner', topic: theirTopic });
    expect(JSON.stringify((await read(theirs)).page?.tabs)).not.toContain(made.id);
  });

  test('the other stands on no topic: so does the new one', async () => {
    const theirs = await topics.createItem('asks', { item: file({ newTopic: 'left out' }) }, meta('theo'), {
      near: false,
      topicsOff: true,
    });
    const made = await same('mara', theirs.id, file({ newTopic: 'A subject of its own' }));
    expect(made.topic).toBe(made.id);
    expect(made.joined?.notes.at(-1)).toContain('stands on none');
  });

  test('while topics are off: both stand on none, or on the one their file named, and the answer reaches both', async () => {
    live = false;
    const other = await topics.createItem('asks', { item: file({ newTopic: 'left out' }) }, meta('theo'), {
      near: false,
    });
    const before = (await rows("SELECT id FROM asks WHERE kind = 'topic'")).length;
    for (const doc of [file({ newTopic: 'left out too' }), file({})]) {
      const made = await same('mara', other.id, doc);
      expect(made).toMatchObject({ topic: made.id, joined: { into: other.id } });
    }
    expect(await rows("SELECT id FROM asks WHERE kind = 'topic'")).toHaveLength(before);
    expect(await standingOn(rig.store(), num(other.id))).toHaveLength(2);
    tick += 1;
    await answer(other.id);
    expect(await standingOn(rig.store(), num(other.id))).toEqual([]);
  });

  test('the other was joined on since: it goes to the end of the chain, and says so', async () => {
    const first = await item('theo');
    const last = await item('theo');
    await topics.joinItems('theo', last, { from: [first], why: 'the same', same: true });
    const made = await same('mara', first);
    expect(made.joined).toMatchObject({ into: last });
    expect(made.joined?.notes[0]).toBe(`^${first} was joined into ^${last}: everything went there`);
  });

  test('a ferret with as many open ones as it may have is not held up: this one takes no place among them', async () => {
    const theirs = await item('theo');
    for (let n = 0; n < 20; n += 1) await item('nell');
    expect(await refusal(item('nell'))).toContain('already has the most open asks');
    expect(await same('nell', theirs)).toMatchObject({ joined: { into: theirs } });
    expect(await refusal(item('nell'))).toContain('already has the most open asks');
  });

  test('its topic is not woken by an item that is closed when it is made', async () => {
    const quiet = await newTopic('mara');
    await write("UPDATE asks SET state = 'archived', closed_at = ? WHERE id = ?", clock.now(), num(quiet));
    await same('mara', await item('theo'), file({ topic: quiet }));
    expect(await stateOf(quiet)).toBe('archived');
  });
});

describe('asked once', () => {
  test('the same request again, at once and after a restart, answers the one that was made', async () => {
    const theirs = await item('theo');
    const doc = file({ newTopic: 'A subject of its own' });
    const request = crypto.randomUUID();
    const [one, two] = await Promise.all([same('mara', theirs, doc, request), same('mara', theirs, doc, request)]);
    expect(two.id).toBe(one.id);
    // It is answered from its stamp even when the other was answered since.
    await answer(theirs);
    expect(await same('mara', theirs, doc, request, service())).toMatchObject({ id: one.id, joined: { into: theirs } });
    expect(await rows('SELECT id FROM asks WHERE title = ?', [doc.title])).toHaveLength(1);
  });

  test('typed twice, or beside an open one of its own that asks it: refused with the number that stands', async () => {
    const theirs = await item('theo');
    const doc = file({ topic: await topicOf('mara') }, { title: 'Which wood for the garden fence' });
    const both = await Promise.allSettled([same('mara', theirs, doc), same('mara', theirs, doc)]);
    expect(both.map(each => each.status)).toEqual(['fulfilled', 'rejected']);
    const made = (both[0] as PromiseFulfilledResult<{ id: string }>).value.id;
    await refused(async () => await same('mara', theirs, doc), `^${made} of yours`, 'stands with');
    const own = await item('ivo', { title: 'Which wood for the garden fence' });
    const other = file({ topic: await topicOf('ivo') }, { title: 'Which wood for the garden fence' });
    await refused(async () => await same('ivo', theirs, other), `fy agenda merge ${own} --into ${theirs} --same`);
  });
});

describe('where the join refuses, nothing is made', () => {
  test('another project, no project, its own, one of a ferret below it, one that is not there or no item', async () => {
    const theirs = await item('theo');
    for (const project of ['shed', undefined]) {
      facts.theo = project === undefined ? {} : { project };
      await refused(async () => await same('mara', theirs), 'in one project');
      // A project that was found is known for a minute: this looks for the first time.
      const anew = service();
      const said = await refused(
        async () => await same('mara', theirs, file({ newTopic: 'Another one' }), undefined, anew),
        'one project',
      );
      expect(said).not.toContain('Name-theo');
    }
    facts.theo = { project: 'garden', parent: 'mara' };
    await refused(async () => await same('mara', theirs), 'works for you');
    const own = await item('mara');
    await refused(async () => await same('mara', own), `^${own} is your own`, `fy agenda put ${own} --file f`);
    await refused(async () => await same('mara', 'A999999'), 'A999999');
    await refused(async () => await same('mara', await topicOf('theo')), 'is a topic');
  });

  test('its ferret stopped a short while ago, or its topic takes no item of this one', async () => {
    const theirs = await item('theo');
    facts.theo = { project: 'garden', stoppedAt: new Date(START - HOUR).toISOString() };
    await refused(async () => await same('mara', theirs), 'nobody would act on the answer there');
    facts.theo = { project: 'garden' };
    const made = file({ newTopic: 'Another one' });
    await write("UPDATE asks SET raise_key = 'made-by-a-part' WHERE id = ?", num(await topicOf('theo')));
    await refused(async () => await same('mara', theirs, made), 'where your items may not stand', 'topic: T12');
    await write('UPDATE asks SET raise_key = NULL WHERE id = ?', num(await topicOf('theo')));
    const closed = await newTopic('mara');
    await topics.closeTopic('device:phone', closed, undefined);
    await refused(async () => await same('mara', theirs, file({ topic: closed })), 'closed');
  });

  test('answered, put away, written on, a Request, a question of the program', async () => {
    const answered = await item('theo');
    await answer(answered);
    await refused(async () => await same('mara', answered), 'does not wait', `fy topic agenda show ${answered}`);
    const away = await item('theo');
    await rig.service().close('asks', away, { reason: 'dismissed' }, meta());
    await refused(async () => await same('mara', away), 'closed by the owner');
    const request = await item('theo');
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'k7')",
      num(request),
      JSON.stringify({ kind: 'other', default: 'no', yes: ['north'] }),
    );
    await refused(async () => await same('mara', request), 'is a Request');
    const busy = await item('theo');
    await write("UPDATE ask_objects SET answering = '{}' WHERE ask_id = ?", num(busy));
    expect(await refusal(same('mara', busy))).toContain('Nothing was made');
    await write('UPDATE ask_objects SET answering = NULL WHERE ask_id = ?', num(busy));
  });

  test('money, one that tells beside one that asks, a secret in its title, words too long, no tab, a fourth', async () => {
    const theirs = await item('theo');
    const mine = async (shape: Shape) => file({ topic: await topicOf('mara') }, shape);
    const heavy = await refused(async () => await same('mara', theirs, await mine({ title: 'Buy the till' })), 'money');
    expect(heavy).toContain('yours is about money');
    const costs = await mine({ ...TELLS, title: 'The bill is 400 dollars' });
    await refused(async () => await same('mara', theirs, costs), 'yours is about money');
    const tells = await item('theo', TELLS);
    await refused(async () => await same('mara', tells, await mine({})), 'a Got it there would be no answer');
    const secret = await mine({ title: 'Where hunter2-secret goes' });
    expect(await refused(async () => await same('mara', theirs, secret), 'holds a secret')).not.toContain('hunter2');
    const page = (id: string, size: number) => ({ id, title: `Page ${id}`, body: 'Long words. '.repeat(size) });
    const long = await mine({ tabs: [page('one', 1000), page('two', 1000)] } as never);
    await refused(async () => await same('mara', theirs, long), 'no room for the words of yours');
    const full = await item('theo', { tabs: [...'abcdefgh'].map(id => page(id, 3)) } as never);
    await refused(async () => await same('mara', full), 'no room for another tab');
    for (const ferret of ['mara', 'ivo', 'nell']) await same(ferret, theirs);
    await topicOf('odo');
    await refused(async () => await same('odo', theirs), '3 questions of other ferrets stand');
  });

  test('a form or a to-do stands only with one that asks for the same; what it found may lie on a form', async () => {
    const none = { options: undefined, recommended: undefined, why: undefined };
    const form = (...labels: string[]) =>
      ({
        ...none,
        type: 'form',
        fields: labels.map((label, at) => ({ id: `f${String(at)}`, type: 'text', label })),
      }) as Shape;
    const todo = (...steps: string[]) =>
      ({ ...none, type: 'todo', steps: steps.map((text, at) => ({ id: `s${String(at)}`, text })) }) as Shape;
    for (const [mine, theirs, words] of [
      [form('Opening hours'), {}, 'yours asks the owner to fill in «Opening hours»'],
      [form('Opening hours', 'Town'), form('Town'), 'yours asks the owner to fill in «Opening hours»'],
      [{}, form('Town'), 'is a form to fill in and yours asks something else'],
      [todo('Enter the key', 'Press Save'), {}, 'yours asks the owner to do «Enter the key», «Press Save»'],
      [todo('Press Save'), form('Town'), 'yours asks the owner to do «Press Save»'],
      [{}, todo('Press Save'), 'is a list of steps to do'],
    ] as const) {
      const into = await item('theo', theirs);
      const said = await refused(
        async () => await same('mara', into, file({ topic: await topicOf('mara') }, mine)),
        words,
      );
      expect(said).toContain('--new --reason');
    }
    const asked = await item('theo', form('Town', 'opening  hours'));
    expect(
      (await same('mara', asked, file({ topic: await topicOf('mara') }, form('Opening hours')))).joined,
    ).toMatchObject({
      into: asked,
    });
    const told = await same('ivo', asked, file({ topic: await topicOf('ivo') }, TELLS));
    expect(told.joined).toMatchObject({ into: asked });
  });

  test('one a yes hangs on: a plan it shows, or the plan of a task it names', async () => {
    const theirs = await item('theo');
    const shows = file({ topic: await topicOf('mara') }, {
      tabs: [{ id: 'plan', 'from-work': 'spec', task: 'F31' }],
    } as never);
    await refused(async () => await same('mara', theirs, shows), 'the owner says yes to');
    const plan = await item('nell');
    await commit(
      insertOffers({ ferret: 'mara', also: [], kind: 'spec', thing: 'F12', inner: false }, num(plan)) as never,
    );
    const before = (await rows('SELECT id FROM asks')).length;
    expect(await refusal(same('mara', theirs))).toContain('Nothing was made: a plan of yours waits');
    expect(await rows('SELECT id FROM asks')).toHaveLength(before);
  });

  test('not for the owner, and never as the same and as a new one at once', async () => {
    const theirs = await item('theo');
    expect(await refusal(same('device:phone', theirs))).toContain('only a ferret');
    const doc = file({ topic: await topicOf('mara') });
    const both = { item: doc, newItem: { reason: 'new' }, sameAs: { id: theirs, why: WHY } };
    expect(await refusal(topics.createItem('asks', both, meta('mara')))).toContain('one of the two');
    expect(await refusal(topics.createItem('asks', { item: file({}) }, meta('mara')))).toContain('name the topic');
  });

  test('a fault that is no refusal goes on as it is', async () => {
    const fault = new Error('the disk is gone');
    expect(nothingMade(fault)).toBe(fault);
    const busy = nothingMade(new AskRefusedError('it moves', 'busy')) as AskRefusedError;
    expect([busy.message, busy.code]).toEqual(['Nothing was made: it moves. Say the same command again.', 'busy']);
    expect(await orNothingMade(async () => 7)).toBe(7);
  });
});

describe('the other moves between the look and the write', () => {
  /** A store that lets `act` happen just before a commit that carries a new item. */
  const between = (act: () => Promise<unknown>, times = 1): AsksStorePort => {
    const store = rig.store();
    let left = times;
    return new Proxy(store, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== 'commit') return typeof value === 'function' ? value.bind(target) : value;
        return async (write: Parameters<AsksStorePort['commit']>[0]) => {
          if (left > 0 && write.statements.length > 5) {
            left -= 1;
            await act();
          }
          return await target.commit(write);
        };
      },
    });
  };

  test('answered in that moment: nothing is made, and it says where the answer is', async () => {
    const theirs = await item('theo');
    const doc = file({ topic: await topicOf('mara') });
    const slow = service(between(async () => await answer(theirs)));
    expect(await refusal(same('mara', theirs, doc, undefined, slow))).toContain(`fy topic agenda show ${theirs}`);
    expect(await rows('SELECT id FROM asks WHERE title = ?', [doc.title])).toEqual([]);
    expect((await read(theirs)).page?.tabs ?? []).toEqual([]);
  });

  test('a line written on it: it is looked at anew and joined once; one that never rests is refused as busy', async () => {
    const theirs = await item('theo');
    let line = 0;
    const move = async () => {
      line += 1;
      await write(
        "INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, ?, 'theo', 'hm', ?)",
        num(theirs),
        line,
        clock.now(),
      );
    };
    const doc = file({ topic: await topicOf('mara') });
    expect(await same('mara', theirs, doc, undefined, service(between(move)))).toMatchObject({
      joined: { into: theirs },
    });
    expect(await rows('SELECT id FROM asks WHERE title = ?', [doc.title])).toHaveLength(1);
    const next = file({ topic: await topicOf('ivo') });
    const said = await refusal(same('ivo', theirs, next, undefined, service(between(move, 99))));
    expect(said).toContain('Say the same command again');
    expect(await rows('SELECT id FROM asks WHERE title = ?', [next.title])).toEqual([]);
  });
});
