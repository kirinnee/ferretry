/**
 * THE PASS THAT OPENS WHAT IS JOINED ALREADY BETWEEN FERRETS, on a real `asks.sqlite`, made-up names. The joined state is the one an older build wrote, made by
 * the fixture of it (no command makes it any more), so what the pass reads is what that build stored. The proof that decides: each
 * question is open again at its own ferret once, with everything that was written on it; what the owner answered stays answered and is handed over once; and
 * nothing is asked twice.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AskId, ItemDocument } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { joinedByAnOlderBuild } from '../../../support/daemon/joined-by-an-older-build.ts';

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
const clock = { now: () => new Date(START + tick * 1000).toISOString() };
const namesFail = false;
const name = (ferret: string): Promise<string> => {
  if (namesFail) throw new Error('the names cannot be read');
  return Promise.resolve(`Name-${ferret}`);
};
const service = (store = rig.store()) =>
  new TopicsService({
    store,
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => facts[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => facts[ferret]?.parent === lead,
    nameOf: name,
    ferretFacts: async ferret => (facts[ferret] === undefined ? undefined : { ended: false, ...facts[ferret] }),
    projectOf: async ferret => facts[ferret]?.project,
    tell: async () => undefined,
    mask: async texts => texts.map(text => text.replaceAll('hunter2-secret', '[secret]')),
  });
beforeAll(async () => {
  rig = await asksRig({ nameOf: name, now: () => clock.now() });
  topics = service();
});
beforeEach(() => {
  facts = Object.fromEntries(['mara', 'theo', 'ivo', 'nell', 'odo'].map(each => [each, { project: 'garden' }]));
});
afterAll(async () => await rig.dispose());
afterEach(async () => {
  await write("UPDATE asks SET state = 'dismissed' WHERE kind = 'agenda' AND state = 'open'");
  await write('UPDATE ask_objects SET verify_pending = NULL');
});

const num = (id: string): number => Number(id.slice(1));
const meta = (by = 'device:phone') => ({ requestId: crypto.randomUUID(), by });
const signs = () => `n${crypto.randomUUID().slice(0, 8)}`;
const rows = async (sql: string, params: readonly unknown[] = []) =>
  await rig.store().rows<Record<string, unknown>>({ sql: `${sql} LIMIT 100000`, params: [...params] });
/** A shape the program's own acts do not write, or what an older build would have left. */
async function write(sql: string, ...params: readonly (string | number | null)[]): Promise<void> {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql, params }],
    changes: [],
  });
  expect(done).toMatchObject({ ok: true });
}
const stateOf = async (id: string) => String((await rows('SELECT state FROM asks WHERE id = ?', [num(id)]))[0]?.state);
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const read = async (id: string) => {
  const found = await topics.readAgenda(id as AskId, { existing: false });
  if (found === undefined) throw new Error('no item');
  return found;
};
type Shape = Partial<Omit<ItemDocument, 'topic'>>;
const document = (topic: AskId, shape: Shape = {}): ItemDocument =>
  ({
    topic,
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
/** An item that only tells and waits for a Got it. */
const TELLS = {
  type: 'got-it',
  now: 'The report is ready.',
  options: undefined,
  recommended: undefined,
  why: undefined,
} as Shape;
const topicBy = new Map<string, AskId>();
const topicOf = async (by: string): Promise<AskId> => {
  const known = topicBy.get(by);
  if (known !== undefined) return known;
  const topic = { title: `Subject ${signs()} ${signs()}`, premise: `About ${signs()}`, tabs: [] };
  const { id } = await topics.createTopic('asks', { topic }, meta(by), undefined, { near: false });
  topicBy.set(by, id);
  return id;
};
const item = async (by: string, shape: Shape = {}): Promise<AskId> => {
  tick += 1;
  const doc = document(await topicOf(by), shape);
  return (await topics.createItem('asks', { item: doc }, meta(by), { near: false })).id;
};
const answer = async (id: string, reply: unknown = { type: 'choice', choice: 'south', text: 'only this week' }) => {
  tick += 1;
  const { etag } = await read(id);
  return await topics.answerAgenda('asks', id as AskId, { etag, reply } as never, meta());
};
/** What an older build left: the question of one ferret joined into an item of another (no command makes it any more). */
const join = async (by: string, mine: string, into: string, tells = false) => {
  tick += 1;
  await joinedByAnOlderBuild(topics, rig.store(), {
    mine,
    theirs: into,
    by,
    byName: `Name-${by}`,
    ...(tells ? { tells: true } : {}),
  });
};
/** Two open questions an older build's lead tied to each other (no ferret ties those of two any more): the owner's own tie writes the same, but for who. */
const tieThem = async (by: string, mine: AskId, theirs: AskId) => {
  await topics.joinItems('host', theirs, { from: [mine], why: 'the same question' });
  await write(
    "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.by', ?) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
    by,
    num(mine),
    num(mine),
  );
};
const undo = async (by: string, id: string) => {
  tick += 1;
  return await topics.unjoinItem(by, id as AskId);
};
const close = async (id: string, by: string, reason: 'withdrawn' | 'dismissed') => {
  tick += 1;
  await rig.service().close('asks', id as AskId, { reason }, meta(by));
};
const pass = async (): Promise<number> => {
  tick += 1;
  return await topics.reopenPass(message => {
    throw new Error(message);
  });
};
interface Sent {
  readonly id: string;
  readonly ferret: string;
  readonly text: string;
  readonly hold?: true;
  readonly from?: string;
  readonly at?: string;
  readonly wake?: string;
}
const sentTo = async (ferret: string, words: string): Promise<readonly Sent[]> =>
  (await rows("SELECT effect_id, payload FROM outbox WHERE kind = 'deliver' ORDER BY rowid"))
    .map(each => ({ id: String(each.effect_id), ...(JSON.parse(String(each.payload)) as Omit<Sent, 'id'>) }))
    .filter(each => each.ferret === ferret && each.text.includes(words));
/** Mara's question that stands with Theo's. */
const pair = async (mineShape: Shape = {}, theirShape: Shape = {}) => {
  const theirs = await item('theo', theirShape);
  const mine = await item('mara', mineShape);
  await join('mara', mine, theirs, mineShape === TELLS);
  return { mine, theirs };
};
const waitsOn = async (id: string) =>
  String((await rows('SELECT waiting FROM asks WHERE id = ?', [num(id)]))[0]?.waiting);
const toldOpened = async (ferret: string, id: string) =>
  (await sentTo(ferret, `^${id} is open again`)).filter(each => each.id.startsWith('reopened:'));

describe("a question that stood with another ferret's opens again at its own ferret", () => {
  test('open, once, by itself: its words stay, the tab leaves the other, its ferret is told in one quiet line, and twice is the same as once', async () => {
    const { mine, theirs } = await pair();
    const before = await read(mine);
    expect(await stateOf(mine)).toBe('archived');
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await waitsOn(mine)).toBe('owner');
    const after = await read(mine);
    expect(after.agenda.title).toBe(before.agenda.title);
    expect(after.agenda.rounds).toEqual(before.agenda.rounds);
    expect(JSON.stringify((await read(theirs)).page?.tabs ?? [])).not.toContain(before.agenda.title);
    const told = await toldOpened('mara', mine);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ hold: true });
    expect(told[0]?.text).toContain(`^${theirs} of another ferret`);
    expect(await pass()).toBe(0);
    expect(await toldOpened('mara', mine)).toHaveLength(1);
    // Theirs is untouched: the owner is asked it as before.
    expect(await stateOf(theirs)).toBe('open');
  });

  test('an Undo that comes after the pass is refused: the join is used up', async () => {
    const { mine } = await pair();
    await pass();
    const sentence = await refusal(undo('mara', mine));
    expect(sentence).toContain('there is no join');
  });

  test('a join the owner made stays; so does one inside a ferret and a notice that only tells', async () => {
    const theirs = await item('theo');
    const owners = await item('mara');
    tick += 1;
    await topics.joinItems('host', theirs, { from: [owners], why: 'the same question', same: true });
    const notice = await item('ivo', TELLS);
    const noticeInto = await item('theo', TELLS);
    await join('ivo', notice, noticeInto);
    expect(await pass()).toBe(0);
    expect(await stateOf(owners)).toBe('archived');
    expect(await stateOf(notice)).toBe('archived');
  });

  test('a ferret that is only stopped gets its question open again, one that ended for good keeps it joined', async () => {
    const stopped = await pair();
    facts.mara = { project: 'garden', stoppedAt: new Date(START).toISOString() };
    expect(await pass()).toBe(1);
    expect(await stateOf(stopped.mine)).toBe('open');
    facts.mara = { project: 'garden' };
    const gone = await pair();
    (facts.mara as Record<string, unknown>).ended = true;
    expect(await pass()).toBe(0);
    expect(await stateOf(gone.mine)).toBe('archived');
  });

  test('items only tied by a ferret that is no lead of both are untied; what a lead tied of its two helpers stays, however often it looks', async () => {
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden', parent: 'boss' };
    facts.theo = { project: 'garden', parent: 'boss' };
    const theirs = await item('theo');
    const mine = await item('mara');
    tick += 1;
    await tieThem('boss', mine, theirs);
    expect(await stateOf(mine)).toBe('open');
    expect(await pass()).toBe(0);
    expect(await pass()).toBe(0);
    expect(await pass()).toBe(0);
    const joined = await pair();
    await plainJoin(joined.mine);
    await write(
      `UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.by', 'boss') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
      num(joined.mine),
      num(joined.mine),
    );
    expect(await pass()).toBe(0);
    expect(await stateOf(joined.mine)).toBe('archived');
    // Tied by a ferret that is no lead of both: untied, once.
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.by', 'odo') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(mine),
      num(mine),
    );
    expect(await pass()).toBe(1);
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('open');
  });

  test('an item tied to one that was deleted is untied, not warned about for ever', async () => {
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden', parent: 'boss' };
    facts.theo = { project: 'garden', parent: 'boss' };
    const theirs = await item('theo');
    const mine = await item('mara');
    tick += 1;
    await tieThem('boss', mine, theirs);
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.by', 'odo') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(mine),
      num(mine),
    );
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.into', 987654321) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(mine),
      num(mine),
    );
    expect(await pass()).toBe(1);
    expect(await pass()).toBe(0);
  });
});

describe('what the owner said on the end', () => {
  const unheard = async (mine: string) =>
    await write(
      `UPDATE ask_versions SET content_json = json_set(json_remove(content_json, '$.tidy.stands.done'), '$.tidy.stands.heard', 0)
        WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
      num(mine),
      num(mine),
    );

  test('an answer there that its ferret did not hear is handed over once and the item stays closed with it', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    await write("DELETE FROM outbox WHERE effect_id LIKE 'stands:%'");
    await unheard(mine);
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('archived');
    const told = (await sentTo('mara', `^${theirs}`)).filter(each => each.id.startsWith('reopen-heard:'));
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('nothing is asked twice');
    expect(await pass()).toBe(0);
    expect((await sentTo('mara', `^${theirs}`)).filter(each => each.id.startsWith('reopen-heard:'))).toHaveLength(1);
  });

  test('an answer that was handed over already is not handed over again, and "Not needed" by the owner is an answer too', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    const heardBefore = (await sentTo('mara', `^${theirs}`)).length;
    expect(await pass()).toBe(0);
    expect((await sentTo('mara', `^${theirs}`)).length).toBe(heardBefore);
    expect(await stateOf(mine)).toBe('archived');
    const away = await pair();
    await close(away.theirs, 'device:phone', 'dismissed');
    expect(await pass()).toBe(0);
    expect(await stateOf(away.mine)).toBe('archived');
    // Clear all by the owner on the end counts the same, and so does Not needed on a ferret that is stopped: nothing is asked twice.
    facts.theo = { project: 'garden', stoppedAt: new Date(START).toISOString() };
    const cleared = await item('theo');
    const clearedMine = await item('mara');
    await join('mara', clearedMine, cleared);
    tick += 1;
    await rig
      .service()
      .close(
        'asks',
        cleared as AskId,
        { reason: 'dismissed' },
        { requestId: `agenda.clear:${cleared}` as never, by: 'host' },
      );
    const notNeeded = await item('theo');
    const notNeededMine = await item('mara');
    await join('mara', notNeededMine, notNeeded);
    await close(notNeeded, 'device:phone', 'dismissed');
    expect(await pass()).toBe(0);
    expect(await stateOf(clearedMine)).toBe('archived');
    expect(await stateOf(notNeededMine)).toBe('archived');
  });

  test('the other put away by its ferret, a lead above it, or with the stop window of its ferret opens it', async () => {
    const own = await pair();
    await close(own.theirs, 'theo', 'withdrawn');
    expect(await pass()).toBe(1);
    expect(await stateOf(own.mine)).toBe('open');
    const led = await pair();
    rig.leads.set('theo', 'boss');
    await close(led.theirs, 'boss', 'dismissed');
    rig.leads.delete('theo');
    expect(await pass()).toBe(1);
    expect(await stateOf(led.mine)).toBe('open');
    const swept = await pair();
    tick += 1;
    await rig.service().close(
      'asks',
      swept.theirs as AskId,
      { reason: 'dismissed', withItsFerret: true },
      {
        requestId: `agenda.stopped:${swept.theirs}` as never,
        by: 'host',
      },
    );
    expect(await pass()).toBe(1);
    expect(await stateOf(swept.mine)).toBe('open');
  });

  test('a chain A into B into C (three ferrets): A and B open, each at its own ferret, and C is the end whose answer is read', async () => {
    const c = await item('theo');
    const b = await item('mara');
    const a = await item('ivo');
    await join('ivo', a, b);
    await join('mara', b, c);
    expect(await stateOf(a)).toBe('archived');
    expect(await pass()).toBe(2);
    expect(await stateOf(a)).toBe('open');
    expect(await stateOf(b)).toBe('open');
    expect(await stateOf(c)).toBe('open');
    expect(await toldOpened('ivo', a)).toHaveLength(1);
    expect(await toldOpened('mara', b)).toHaveLength(1);
  });
});

describe('a daemon that ended in the middle', () => {
  test('finds the rest: what was opened stays open and what is left opens, never twice', async () => {
    const one = await pair();
    const two = await pair();
    expect(
      await topics.reopenPass(message => {
        throw new Error(message);
      }, 1),
    ).toBe(1);
    expect([await stateOf(one.mine), await stateOf(two.mine)].filter(state => state === 'open')).toHaveLength(1);
    expect(await pass()).toBe(1);
    expect(await stateOf(one.mine)).toBe('open');
    expect(await stateOf(two.mine)).toBe('open');
    expect(await pass()).toBe(0);
  });
});

// ─── what the first version of the pass lost, and what it must not do ─────────────────────────────────────────────

const handedOf = async (ferret: string, id: string) =>
  (await sentTo(ferret, `^${id}`)).filter(each => each.id.startsWith('reopen-heard:'));
/** The joined question as an older build left it: its ferret never heard what the owner said on the other. */
const unheardAnswer = async (mine: string) => {
  await write("DELETE FROM outbox WHERE effect_id LIKE 'stands:%'");
  await write(
    `UPDATE ask_versions SET content_json = json_set(json_remove(content_json, '$.tidy.stands.done'), '$.tidy.stands.heard', 0)
      WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
    num(mine),
    num(mine),
  );
  await write(
    "UPDATE ask_objects SET verify_pending = replace(verify_pending, '+stands', '') || '+stands' WHERE ask_id = ?",
    num(mine),
  );
};
/** A join that did not stand: only joined. */
const plainJoin = async (mine: string) => {
  await write(
    `UPDATE ask_versions SET content_json = json_remove(content_json, '$.tidy.stands')
      WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)`,
    num(mine),
    num(mine),
  );
  await write(
    "UPDATE ask_objects SET verify_pending = replace(verify_pending, '+stands', '') WHERE ask_id = ?",
    num(mine),
  );
};
const askBack = async (id: string) => {
  tick += 1;
  const { etag } = await read(id);
  await rig
    .service()
    .answerAgenda(
      'asks',
      id as AskId,
      { effect: 'needs-info', text: 'which one is nearer' },
      etag,
      meta(),
      () => undefined,
    );
};
const freshTopic = async (by: string): Promise<AskId> => {
  const topic = { title: `Subject ${signs()} ${signs()}`, premise: `About ${signs()}`, tabs: [] };
  return (await topics.createTopic('asks', { topic }, meta(by), undefined, { near: false })).id;
};
const putOn = async (id: string, topic: string) =>
  await write('UPDATE ask_objects SET topic_id = ? WHERE ask_id = ?', num(topic), num(id));
const topicOfItem = async (id: string) =>
  Number((await rows('SELECT topic_id FROM ask_objects WHERE ask_id = ?', [num(id)]))[0]?.topic_id);

describe('asking back is no answer', () => {
  test('on a join that did not stand: the owner only asked something there, and the question opens', async () => {
    const { mine, theirs } = await pair();
    await plainJoin(mine);
    await askBack(theirs);
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await handedOf('mara', theirs)).toEqual([]);
  });

  test('on a question that stood with it and did not hear: it is told, and then the question opens', async () => {
    const { mine, theirs } = await pair();
    await askBack(theirs);
    await unheardAnswer(mine);
    expect(await pass()).toBe(2);
    expect(await stateOf(mine)).toBe('open');
    expect(await handedOf('mara', theirs)).toHaveLength(1);
  });

  test('an asking back first and an answer after it: both are found, in that order, and the question stays closed', async () => {
    const { mine, theirs } = await pair();
    await askBack(theirs);
    // The owner's answer after it (the ferret answered the question back): a second act on the item, as the answer of an item that was answered is written.
    const other = await pair();
    await answer(other.theirs);
    // The number of the next act is the counter's, so it moves on with the row.
    await write("UPDATE counters SET value = value + 1 WHERE name = 'owner-seq'");
    await write(
      `INSERT INTO ask_acts (answer_id, seq, ask_id, raiser, raise_key, by, effect, answer_json, at)
       SELECT 'an_after' || seq, (SELECT value FROM counters WHERE name = 'owner-seq'), ?, raiser, raise_key, by, effect, answer_json, at
         FROM ask_acts WHERE ask_id = ? ORDER BY seq DESC LIMIT 1`,
      num(theirs),
      num(other.theirs),
    );
    await unheardAnswer(mine);
    expect(await pass()).toBe(2);
    expect(await stateOf(mine)).toBe('archived');
    const told = await handedOf('mara', theirs);
    expect(told).toHaveLength(2);
    expect(told[0]?.text).toContain('asked something back');
    expect(told[1]?.text).toContain('answered');
    expect(await pass()).toBe(0);
  });
});

describe('what cannot be read now is waited for', () => {
  test('a ferret with no record: nothing is written, and the question opens when it can be read', async () => {
    const { mine } = await pair();
    delete facts.mara;
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
    facts.mara = { project: 'garden' };
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
  });

  test('what a lead joined with its helper is not torn apart in a moment its record is unread', async () => {
    facts.theo = { project: 'garden', parent: 'mara' };
    const { mine } = await pair();
    await plainJoin(mine);
    const record = facts.mara;
    delete facts.mara;
    expect(await pass()).toBe(0);
    facts.mara = record as never;
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
  });
});

describe('the opened question is in sight', () => {
  const sleeping = async () => {
    const topic = await freshTopic('mara');
    const theirs = await item('theo');
    const mine = await item('mara');
    await join('mara', mine, theirs);
    await putOn(mine, topic);
    return { mine, theirs, topic };
  };

  test('its topic was put away by the machine meanwhile: it wakes, and the question is on it', async () => {
    const { mine, topic } = await sleeping();
    await write("UPDATE asks SET state = 'archived', closed_at = '2026-12-30T00:00:00.000Z' WHERE id = ?", num(topic));
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await stateOf(topic)).toBe('open');
    expect(await topicOfItem(mine)).toBe(num(topic));
  });

  test('its topic was closed by the owner: nobody would see it there, so it stays joined', async () => {
    const { mine, topic } = await sleeping();
    tick += 1;
    await topics.closeTopic('host', topic, 'it is over');
    expect(await stateOf(topic)).toBe('archived');
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
    expect(await stateOf(topic)).toBe('archived');
  });

  test('its topic was joined into another: it opens on the end of that chain', async () => {
    const { mine, topic } = await sleeping();
    const end = await freshTopic('mara');
    tick += 1;
    await topics.joinTopics('host', end, { from: [topic], why: 'one garden' });
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await topicOfItem(mine)).toBe(num(end));
  });

  test('items only tied are untied onto the topic they came from only while that is open', async () => {
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden', parent: 'boss' };
    facts.theo = { project: 'garden', parent: 'boss' };
    const was = await freshTopic('mara');
    const theirs = await item('theo');
    const mine = await item('mara');
    await putOn(mine, was);
    tick += 1;
    await tieThem('boss', mine, theirs);
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.by', 'odo') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(mine),
      num(mine),
    );
    tick += 1;
    await topics.closeTopic('host', was, 'it is over');
    const now = await topicOfItem(mine);
    expect(await pass()).toBe(1);
    expect(await topicOfItem(mine)).toBe(now);
    expect(await stateOf(mine)).toBe('open');
  });
});

describe("a lead's own question that stood with its helper's", () => {
  const leadPair = async () => {
    // The command refuses a lead's question onto its own helper's: it can only stand so when the other ferret came below the lead later.
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden' };
    const theirs = await item('mara');
    const mine = await item('boss');
    await join('boss', mine, theirs);
    facts.mara = { project: 'garden', parent: 'boss' };
    return { mine, theirs };
  };

  test("the owner answered the helper's: the lead hears it once and the question stays closed", async () => {
    const { mine, theirs } = await leadPair();
    await answer(theirs);
    await unheardAnswer(mine);
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('archived');
    expect(await handedOf('boss', theirs)).toHaveLength(1);
  });

  test("the helper closed its own without an answer: the lead's question opens", async () => {
    const { mine, theirs } = await leadPair();
    await close(theirs, 'mara', 'withdrawn');
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
  });
});

describe('the owner typed his answer in his own words', () => {
  const words = { type: 'words', text: 'take the south one' };

  test('on a question that stood with it: it is an answer, told once as answered, and the question stays closed', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs, words);
    await unheardAnswer(mine);
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('archived');
    const told = await handedOf('mara', theirs);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('The owner answered');
    expect(told[0]?.text).not.toContain('asked something back');
    expect(told[0]?.text).toContain('take the south one');
  });

  test('on a join that did not stand: the same, once', async () => {
    const { mine, theirs } = await pair();
    await plainJoin(mine);
    await answer(theirs, words);
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('archived');
    expect(await handedOf('mara', theirs)).toHaveLength(1);
    expect(await pass()).toBe(0);
  });
});

describe('no answer starts a ferret: what a question that stood is told is held until it runs', () => {
  test('an answer to a question that stood is held, and carries no line that starts it', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    await unheardAnswer(mine);
    await pass();
    const [told] = await handedOf('mara', theirs);
    expect(told).toMatchObject({ hold: true });
    expect(told).not.toHaveProperty('wake');
  });

  test('put away, asked back, an item that only tells, and a join that did not stand: held too', async () => {
    const away = await pair();
    await close(away.theirs, 'device:phone', 'dismissed');
    await unheardAnswer(away.mine);
    const back = await pair();
    await askBack(back.theirs);
    await unheardAnswer(back.mine);
    const tells = await pair(TELLS, TELLS);
    await answer(tells.theirs, { type: 'got-it' });
    await unheardAnswer(tells.mine);
    const plain = await pair();
    await plainJoin(plain.mine);
    await answer(plain.theirs);
    await pass();
    for (const each of [away, back, tells, plain]) {
      const told = await handedOf('mara', each.theirs);
      expect(told.length).toBeGreaterThan(0);
      for (const line of told) {
        expect(line.hold).toBe(true);
        expect(line.wake).toBeUndefined();
      }
    }
  });
});

describe('the ferret of the other item is gone for good', () => {
  test('unknown after the first hour of the daemon: the question does not wait for it any longer, it opens', async () => {
    const { mine } = await pair();
    delete facts.theo;
    const rest = { quiet: false };
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
    tick += 3601;
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    facts.theo = { project: 'garden' };
  });
});

describe('what cannot be read is waited for also by items only tied', () => {
  test('at the very first look the record is unread: nothing is untied and the pass does not rest; read, it is untied', async () => {
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden', parent: 'boss' };
    facts.theo = { project: 'garden', parent: 'boss' };
    const theirs = await item('theo');
    const mine = await item('mara');
    tick += 1;
    await tieThem('boss', mine, theirs);
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.by', 'odo') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(mine),
      num(mine),
    );
    const record = facts.mara;
    delete facts.mara;
    const rest = { quiet: false };
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(0);
    expect(rest.quiet).toBe(false);
    facts.mara = record as never;
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(1);
  });
});

describe('where the opened question stands', () => {
  test('an item on no topic (stored as its own number) opens where it is', async () => {
    const { mine } = await pair();
    await write('UPDATE ask_objects SET topic_id = ? WHERE ask_id = ?', num(mine), num(mine));
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await topicOfItem(mine)).toBe(num(mine));
  });

  test('a topic its own ferret closed wakes with the question; one the owner closed stays shut', async () => {
    const topic = await freshTopic('mara');
    const theirs = await item('theo');
    const mine = await item('mara');
    await join('mara', mine, theirs);
    await putOn(mine, topic);
    tick += 1;
    await topics.closeTopic('mara', topic, 'it is over');
    expect(await stateOf(topic)).toBe('archived');
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await stateOf(topic)).toBe('open');
  });

  test('the other became a Request or a yes hangs on it: mine opens, and its version and its tabs stay as they are', async () => {
    const asRequest = await pair();
    const hanging = await pair();
    const plan = await item('theo');
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'late')",
      num(asRequest.theirs),
      JSON.stringify({ kind: 'other', default: 'no', yes: ['north'] }),
    );
    await write(
      'INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES (?, ?, ?)',
      '#holds',
      `${String(num(hanging.theirs))}/${String(num(plan)).padStart(12, '0')}/yes`,
      num(plan),
    );
    const stored = async (id: string) =>
      (
        await rows(
          'SELECT a.version AS v, o.body_json AS body FROM asks a JOIN ask_objects o ON o.ask_id = a.id WHERE a.id = ?',
          [num(id)],
        )
      )[0];
    const etags = await Promise.all([asRequest.theirs, hanging.theirs].map(stored));
    expect(await pass()).toBe(2);
    expect(await stateOf(asRequest.mine)).toBe('open');
    expect(await stateOf(hanging.mine)).toBe('open');
    expect(await Promise.all([asRequest.theirs, hanging.theirs].map(stored))).toEqual(etags);
    await write("DELETE FROM raise_keys WHERE raiser = '#holds'");
  });
});

describe('its own ferret asked the same again', () => {
  test('under the same key: the owner has it once, and the old one stays joined', async () => {
    const { mine } = await pair();
    const again = await item('mara');
    await write("UPDATE asks SET raise_key = 'k:hedge' WHERE id IN (?, ?)", num(mine), num(again));
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
    expect(await stateOf(again)).toBe('open');
  });

  test('under another key but the same title word for word: the same', async () => {
    const { mine } = await pair();
    const again = await item('mara');
    await write(
      'UPDATE asks SET title = (SELECT title FROM (SELECT title FROM asks WHERE id = ?)) WHERE id = ?',
      num(mine),
      num(again),
    );
    expect(await pass()).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
  });
});

describe('an answer that gives a right, and the question it was given to', () => {
  const HOLDS = '#holds';
  test('theirs was made a Request, and its answer landed without mine: it is told to nobody and mine opens', async () => {
    const { mine, theirs } = await pair();
    const plan = await item('theo');
    await write(
      'INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES (?, ?, ?)',
      HOLDS,
      `${String(num(theirs))}/${String(num(plan)).padStart(12, '0')}/yes`,
      num(plan),
    );
    await answer(theirs);
    await write('DELETE FROM raise_keys WHERE raiser = ?', HOLDS);
    await unheardAnswer(mine);
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'late')",
      num(theirs),
      JSON.stringify({ kind: 'other', default: 'no', yes: ['north'] }),
    );
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await handedOf('mara', theirs)).toEqual([]);
  });

  test('the other wrote a new round since: the old answer is told with the old question, never beside the new one', async () => {
    const { mine, theirs } = await pair();
    await answer(theirs);
    await unheardAnswer(mine);
    tick += 1;
    const { etag } = await read(theirs);
    const next = document(await topicOf('theo'), {
      title: 'Which seeds go there',
      options: [{ label: 'Beans' }, { label: 'Peas' }],
      recommended: 'Beans',
      now: `It goes south. ${signs()}\n\nPick the seeds.`,
    });
    await topics.replaceItem('asks', theirs, { etag, item: next } as never, meta('theo'));
    expect(await pass()).toBe(1);
    const [alone] = await handedOf('mara', theirs);
    expect(alone?.text).toContain('only this week');
    expect(alone?.text).toContain(`the question was written anew since, read ^${theirs}`);
  });
});

describe('a join that did not stand and was answered at its end', () => {
  test('the end became a Request and the owner approved it: the question opens and hears nothing of the approval', async () => {
    const { mine, theirs } = await pair();
    await plainJoin(mine);
    await answer(theirs);
    // The other became a Request after the answer landed without its tell.
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, ?, 'request', '2027-01-02T00:00:00.000Z', 'late')",
      num(theirs),
      JSON.stringify({ kind: 'other', default: 'no', yes: ['north'] }),
    );
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('open');
    expect(await handedOf('mara', theirs)).toEqual([]);
  });

  test('its ferret hears it once, quiet and held, and the question stays closed with the answer to be read', async () => {
    const { mine, theirs } = await pair();
    await plainJoin(mine);
    await answer(theirs);
    expect(await pass()).toBe(1);
    expect(await stateOf(mine)).toBe('archived');
    const told = await handedOf('mara', theirs);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ hold: true });
    expect(told[0]?.text).toContain('was joined into it');
    expect(await pass()).toBe(0);
    expect(await handedOf('mara', theirs)).toHaveLength(1);
  });
});

describe('an answer on the end of a chain is being applied', () => {
  test('nothing of the chain opens meanwhile, and all of it when the answer stands', async () => {
    const c = await item('theo');
    const b = await item('mara');
    const a = await item('ivo');
    await join('ivo', a, b);
    await join('mara', b, c);
    await write("UPDATE ask_objects SET answering = 'applying' WHERE ask_id = ?", num(c));
    expect(await pass()).toBe(0);
    expect(await stateOf(a)).toBe('archived');
    expect(await stateOf(b)).toBe('archived');
    await write('UPDATE ask_objects SET answering = NULL WHERE ask_id = ?', num(c));
    expect(await pass()).toBe(2);
  });
});

describe('many at once, and rest', () => {
  test('ten opened at one start tell the owner nothing: every line is one held line to its own ferret', async () => {
    const [before] = await rows('SELECT coalesce(max(rowid), 0) AS n FROM outbox');
    const asksBefore = (await rows('SELECT count(*) AS n FROM asks'))[0]?.n;
    for (let each = 0; each < 10; each += 1) await pair();
    const made = (await rows('SELECT coalesce(max(rowid), 0) AS n FROM outbox'))[0]?.n;
    expect(await pass()).toBe(10);
    const lines = await rows('SELECT kind, payload FROM outbox WHERE rowid > ?', [Number(made)]);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.kind).toBe('deliver');
      expect(JSON.parse(String(line.payload))).toMatchObject({ hold: true });
    }
    expect(before).toBeDefined();
    expect(Number((await rows('SELECT count(*) AS n FROM asks'))[0]?.n) - Number(asksBefore)).toBe(20);
  });

  test('after one look that finds nothing to do the pass rests until the daemon starts again', async () => {
    const rest = { quiet: false };
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(0);
    expect(rest.quiet).toBe(true);
    const { mine } = await pair();
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(0);
    expect(await stateOf(mine)).toBe('archived');
    expect(await pass()).toBe(1);
  });

  test('a ferret that is deleted is waited for the first hour of the daemon and no longer', async () => {
    const { mine } = await pair();
    delete facts.mara;
    const rest = { quiet: false };
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(0);
    expect(rest.quiet).toBe(false);
    tick += 3601;
    expect(await topics.reopenPass(undefined, undefined, rest)).toBe(0);
    expect(rest.quiet).toBe(true);
    facts.mara = { project: 'garden' };
    expect(await stateOf(mine)).toBe('archived');
  });

  test('a look reads on past a full page, of the joined and of the tied', async () => {
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden', parent: 'boss' };
    facts.theo = { project: 'garden', parent: 'boss' };
    const joined = [await pair(), await pair(), await pair()];
    const tied: string[] = [];
    for (let each = 0; each < 3; each += 1) {
      const [theirs, mine] = [await item('theo'), await item('mara')];
      tick += 1;
      await tieThem('boss', mine, theirs);
      await write(
        "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.by', 'odo') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
        num(mine),
        num(mine),
      );
      tied.push(mine);
    }
    expect(await topics.reopenPass(undefined, undefined, undefined, 1)).toBe(6);
    for (const each of joined) expect(await stateOf(each.mine)).toBe('open');
    for (const each of tied)
      expect(
        await rows(
          "SELECT 1 FROM ask_versions WHERE ask_id = ? AND json_extract(content_json, '$.beside') IS NOT NULL",
          [num(each)],
        ),
      ).toEqual([]);
  });

  test('a tied item that cannot be read is said, and the others are untied all the same', async () => {
    facts.boss = { project: 'garden' };
    facts.mara = { project: 'garden', parent: 'boss' };
    facts.theo = { project: 'garden', parent: 'boss' };
    const made: string[] = [];
    for (let each = 0; each < 2; each += 1) {
      const [theirs, mine] = [await item('theo'), await item('mara')];
      tick += 1;
      await tieThem('boss', mine, theirs);
      await write(
        "UPDATE ask_versions SET content_json = json_set(content_json, '$.beside.by', 'odo') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
        num(mine),
        num(mine),
      );
      made.push(mine);
    }
    await write("UPDATE ask_objects SET body_json = 'x' WHERE ask_id = ?", num(made[0] as string));
    const warned: string[] = [];
    expect(await topics.reopenPass(message => void warned.push(message))).toBe(1);
    expect(warned).toEqual([expect.stringContaining(`the tied item ${made[0]} could not be looked at`)]);
  });
});
