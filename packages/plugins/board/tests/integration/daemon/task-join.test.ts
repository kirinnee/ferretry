/** Tasks about one thing are joined, and parted again, over the real Board half, its real file and the real `fy` (docs/board.md § Joining tasks). */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { requiredSections, type Task, triageDepth } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { closeHome, okay, openHome, refused, type Stored, typed, type World, world } from './flow-world.ts';
import { as, boot } from './harness.ts';

setDefaultTimeout(60_000);
beforeAll(openHome);
afterAll(closeHome);

const LEAD = 'ferret:f1';
const SPEC = [
  '# Spec',
  ...requiredSections('make', triageDepth(triage())).flatMap(name => [
    `## ${name}`,
    name === 'Decisions' ? '- as it was [rule]' : 'said',
    '',
  ]),
  '## Fits with the open work',
  '- nothing fits: these tests are about something else',
  '',
].join('\n');

interface Seen {
  readonly openAsks?: readonly unknown[];
  readonly joinedInto?: { readonly id: string; readonly by: string; readonly why: string; readonly first?: string };
  readonly joinedFrom?: readonly {
    readonly id: string;
    readonly brief: string;
    readonly ask: { readonly text: string };
  }[];
}
const page = async (w: World, id: string) =>
  (await w.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{ task: Task & Seen }>().task;
const join = async (w: World, from: readonly string[], into: string, who = LEAD) =>
  await w.send(who, `/${into}/merge`, { from, why: 'the same garden bed' });
const undo = async (w: World, old: string, who = LEAD) => await w.send(who, `/${old}/merge/undo`, {});
const leftOf = (answer: { readonly body: string }): readonly string[] =>
  (JSON.parse(answer.body) as { left: string[] }).left;

/** Two tasks of `f1`: the bean bed, which its helper `h1` holds, and the garden it belongs to. */
const two = async () => {
  const w = await world();
  const old = await w.wish('Bean bed', 'Dig a bed for the beans.', { brief: 'By the fence.' });
  const into = await w.wish('Garden plan', 'Plan the whole garden.');
  return { w, old, into };
};
/** Its plan is written and waits for the owner. */
const planned = async (w: World, id: string): Promise<void> => {
  await w.change(id, { kind: 'make', stage: 'spec', triage: triage() });
  okay(await w.send('owner', `/${id}/spec`, { markdown: SPEC }, 'PUT'));
};
const questions = (w: World, id: string): readonly string[] =>
  w
    .everyAsk()
    .filter(ask => ask.raiseKey?.startsWith(`board.spec:${id}:`) === true)
    .map(ask => ask.state);

type Row = Readonly<Record<string, unknown>>;
/** Every table of the board's file, whole. */
const dump = async (w: World): Promise<ReadonlyMap<string, readonly Row[]>> => {
  const rows = async (sql: string): Promise<readonly Row[]> => {
    const read = await w.db.read<Row>(sql);
    if (!read.ok) throw new Error(JSON.stringify(read.error));
    return read.value;
  };
  const tables = (await rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map(row =>
    String(row.name),
  );
  const all = new Map<string, readonly Row[]>();
  for (const name of tables)
    if (!name.startsWith('sqlite_') && !/_(?:fts|data|idx|content|docsize|config)$/u.test(name))
      all.set(name, await rows(`SELECT * FROM "${name}"`));
  return all;
};
/** What a write always adds or counts: the story, the requests answered, the feed, and what the story's facts say of it. */
const quietly = (name: string, row: Row): Row => {
  if (name !== 'tasks') return row;
  const { version: _v, updated_at: _u, body, ...rest } = row;
  const { facts: _facts, ...still } = JSON.parse(String(body)) as Record<string, unknown>;
  return { ...rest, body: still };
};
const ALWAYS = /^(?:card_events|requests|changes|meta|fy_|_)/u;
const changed = (before: ReadonlyMap<string, readonly Row[]>, after: ReadonlyMap<string, readonly Row[]>) =>
  [...after].flatMap(([name, rows]) => {
    if (ALWAYS.test(name)) return [];
    const was = (before.get(name) ?? []).map(row => JSON.stringify(quietly(name, row)));
    const now = rows.map(row => JSON.stringify(quietly(name, row)));
    return [
      ...was.filter(row => !now.includes(row)).map(row => `- ${name} ${row}`),
      ...now.filter(row => !was.includes(row)).map(row => `+ ${name} ${row}`),
    ];
  });

describe('a join, by the command a lead types', () => {
  test('the old number leads on, the words are there once, and every table is as before after the undo but for the story', async () => {
    const { w, old, into } = await two();
    const part = await w.wish('Pick beans', 'Choose the beans.', { parent: { id: old } });
    const waiter = await w.wish('Water beans', 'Water them.');
    okay(await w.send('owner', `/${waiter}`, { action: 'depend', task: { id: old }, until: 'done-after' }));
    okay(await w.send('owner', `/${old}`, { action: 'assign', assignee: 'h1' }));
    okay(await w.send(LEAD, `/${old}`, { action: 'link', branch: 'feat/beans' }));
    const before = await dump(w);

    await typed(w, `fy task merge ${old} --into ${into} --why "the same garden bed"`);
    expect((await page(w, old)).joinedInto).toMatchObject({ id: into, why: 'the same garden bed' });
    expect((await page(w, into)).joinedFrom).toEqual([
      expect.objectContaining({
        id: old,
        brief: 'By the fence.',
        ask: expect.objectContaining({ text: 'Dig a bed for the beans.' }),
      }),
    ]);
    expect([(await w.get(part))?.parent, (await w.get(waiter))?.dependsOn.map(each => each.task.id)]).toEqual([
      { id: into },
      [into],
    ]);
    // Nobody is stopped; the helper that held it hears one line.
    expect(await w.heard('h1')).toContain(`&${old} was joined into &${into}: go on there.`);
    expect(w.ferrets.stops).toEqual([]);
    expect(changed(before, await dump(w)).length).toBeGreaterThan(0);

    await typed(w, `fy task merge --undo ${old}`);
    const left = changed(before, await dump(w)).filter(line => !line.includes('joined-into'));
    expect(left).toEqual([]);
    expect((await page(w, old)).joinedInto).toBeUndefined();
    await w.host.stop();
  });

  test('a lead that joins two of its own stands on the old one again after the undo, so its done is about that one', async () => {
    const { w, old, into } = await two();
    const stands = async () => (await dump(w)).get('focus_rows')?.find(row => row.ferret === 'f1');
    okay(await w.send(LEAD, `/${old}`, { action: 'focus' }));
    const before = await stands();
    okay(await join(w, [old], into));
    expect(await stands()).toEqual({ ...before, task: `{"id":"${into}"}`, anchor: `{"id":"${into}"}` });
    okay(await undo(w, old));
    expect(await stands()).toEqual(before);
    await w.done('f1', 'dug');
    const said = async (id: string) => JSON.stringify((await w.get(id))?.history).includes('done: dug');
    expect([await said(old), await said(into)]).toEqual([true, false]);
    await w.host.stop();
  });

  test('one that took another task since keeps that; what it hands on goes under the old one again', async () => {
    const { w, old, into } = await two();
    const other = await w.wish('Shed', 'A shed.');
    okay(await w.send(LEAD, `/${old}`, { action: 'focus' }));
    okay(await join(w, [old], into));
    okay(await w.send(LEAD, `/${other}`, { action: 'note', text: 'Oak.' }));
    okay(await undo(w, old));
    expect((await dump(w)).get('focus_rows')?.find(row => row.ferret === 'f1')).toMatchObject({
      task: `{"id":"${other}"}`,
      anchor: `{"id":"${old}"}`,
    });
    await w.host.stop();
  });

  test('a chain leads to its end and is undone backwards', async () => {
    const { w, old, into } = await two();
    const end = await w.wish('Whole estate', 'All of it.');
    okay(await join(w, [old], into));
    okay(await join(w, [into], end));
    expect((await page(w, old)).joinedInto).toMatchObject({ id: end, first: into });
    expect(refused(await undo(w, old))).toContain(`undo &${into} into &${end} first`);
    okay(await undo(w, into));
    okay(await undo(w, old));
    expect((await w.get(old))?.dropped).toBeNull();
    await w.host.stop();
  });
});

describe('a yes of the owner', () => {
  test('the open question about the old plan is taken back, and after the undo asked again, once', async () => {
    const { w, old, into } = await two();
    await planned(w, old);
    expect(questions(w, old)).toEqual(['open']);
    okay(await join(w, [old], into));
    expect([questions(w, old), questions(w, into)]).toEqual([['dismissed'], []]);
    okay(await undo(w, old));
    await w.host.runJob('board-dropped-asks');
    expect(questions(w, old)).toEqual(['dismissed', 'open']);
    await w.host.stop();
  });

  test('a plan that has its yes keeps it to itself, and is not asked again after the undo', async () => {
    const { w, old, into } = await two();
    await w.change(old, { kind: 'make', stage: 'work', triage: triage(), spec: APPROVED_SPEC });
    expect(leftOf(await join(w, [old], into))).toContain(
      `The yes to the plan of &${old} stays there: &${into} goes by its own plan.`,
    );
    expect((await w.get(into))?.work.spec).toBeUndefined();
    okay(await undo(w, old));
    await w.host.runJob('board-dropped-asks');
    expect([(await w.get(old))?.work.spec?.approved?.via, questions(w, old)]).toEqual(['owner', []]);
    await w.host.stop();
  });

  test('pressed in the same moment: it lands on its own plan or is refused, never on the other task', async () => {
    for (const first of ['yes', 'join']) {
      const { w, old, into } = await two();
      await planned(w, old);
      const yes = async () => await w.send('owner', `/${old}/spec/approve`, { version: 1 });
      const both = first === 'yes' ? [yes(), join(w, [old], into)] : [join(w, [old], into), yes()];
      const [one, other] = await Promise.all(both);
      const [said, joined] = first === 'yes' ? [one, other] : [other, one];
      okay(joined as never);
      const { work } = (await w.get(old)) as Stored;
      // What the answer said is what stands.
      expect(work.spec?.approved === undefined).toBe((said?.status ?? 0) >= 400);
      expect(said?.status).toBeLessThan(500);
      expect((await w.get(into))?.work.spec).toBeUndefined();
      expect(questions(w, old)).not.toContain('open');
      await w.host.stop();
    }
  });

  test('words of the owner to the old number in the same moment are on exactly one of the two', async () => {
    const { w, old, into } = await two();
    const [joined, said] = await Promise.all([
      join(w, [old], into),
      w.send('owner', `/${old}`, { action: 'clarify', text: 'Only runner beans.', source: 'chat, Monday' }),
    ]);
    okay(joined);
    okay(said);
    const holds = async (id: string) => JSON.stringify((await w.get(id))?.clarifications).includes('runner beans');
    expect([await holds(old), await holds(into)].filter(Boolean)).toHaveLength(1);
    // From now on they go to the task that goes on.
    okay(await w.send('owner', `/${old}`, { action: 'clarify', text: 'And peas.', source: 'chat, Tuesday' }));
    expect(JSON.stringify((await w.get(into))?.clarifications)).toContain('And peas.');
    await w.host.stop();
  });
});

describe('two at once, or a stop in the middle', () => {
  test('two joins that cross: one is made, the other is told where to go', async () => {
    const { w, old, into } = await two();
    const answers = await Promise.all([join(w, [old], into), join(w, [into], old)]);
    expect(answers.map(each => each.status).toSorted()).toEqual([200, 400]);
    const dropped = [(await w.get(old))?.dropped, (await w.get(into))?.dropped];
    expect(dropped.filter(each => each === null)).toHaveLength(1);
    await w.host.stop();
  });

  test('one task into two others at once goes into one of them; the same press sent twice is one join', async () => {
    const { w, old, into } = await two();
    const other = await w.wish('Pond', 'A pond.');
    const answers = await Promise.all([join(w, [old], into), join(w, [old], other)]);
    expect(answers.map(each => each.status).toSorted()).toEqual([200, 400]);
    const held = [await page(w, into), await page(w, other)].map(task => task.joinedFrom?.length ?? 0);
    expect(held.toSorted()).toEqual([0, 1]);

    const last = await w.wish('Shed', 'A shed.');
    const press = async () =>
      await w.host.request('POST', `/v1/board/tasks/${into}/merge`, {
        body: { from: [last], why: 'once' },
        headers: { ...as(LEAD), 'x-fy-request-id': 'press-1' },
      });
    const [one, again] = await Promise.all([press(), press()]);
    expect([one.status, again.status, again.body]).toEqual([200, 200, one.body]);
    expect((await w.get(into))?.history.filter(event => JSON.stringify(event).includes(': once'))).toHaveLength(1);
    await w.host.stop();
  });

  test('a write that is refused leaves both as they were, and it can be done again', async () => {
    const { w, old, into } = await two();
    const before = await dump(w);
    w.refuseWrites(sql => sql.includes('joined-into'));
    expect((await join(w, [old], into)).status).toBeGreaterThanOrEqual(500);
    w.refuseWrites(null);
    expect(changed(before, await dump(w))).toEqual([]);
    expect([(await w.get(old))?.dropped, await w.heard('f1')]).toEqual([null, '']);
    okay(await join(w, [old], into));
    await w.host.stop();
  });

  test('a stop right after the write: the next start takes the question back and says the line, once', async () => {
    const { w, old, into } = await two();
    await planned(w, old);
    okay(await w.send('owner', `/${old}`, { action: 'assign', assignee: 'h1' }));
    w.failReadsAfterNextCommit();
    await join(w, [old], into);
    w.restoreReads();
    await w.host.runJob('board-dropped-asks');
    await w.host.runJob('board-dropped-asks');
    expect((await page(w, old)).joinedInto?.id).toBe(into);
    expect(questions(w, old)).toEqual(['dismissed']);
    expect((await w.heard('h1')).match(/was joined into/gu)).toHaveLength(1);
    // Another daemon over the same file knows it too.
    const again = await boot({ cards: w.cards, store: w.asks });
    const read = await again.host.request('GET', `/v1/board/tasks/${old}`, { headers: as('owner') });
    expect(read.json<{ task: Seen }>().task.joinedInto?.id).toBe(into);
    await again.host.stop();
    await w.host.stop();
  });
});

describe('who may, over the roads a ferret has', () => {
  test('its helper and another lead are refused and nothing is written; a body that is no request too', async () => {
    const { w, old, into } = await two();
    const theirs = await w.wish('Their pond', 'Dig a pond.', { assignee: 'f2' });
    const before = await dump(w);
    expect(refused(await join(w, [old], into, 'ferret:h1'))).toContain("can't join tasks");
    expect(refused(await join(w, [old], into, 'ferret:f2'))).toContain('fy send');
    expect(refused(await join(w, [theirs], into))).toContain('fy send');
    expect(refused(await w.send(LEAD, `/${into}/merge`, { from: [], why: 'x' }))).not.toBe('');
    expect(refused(await w.send(LEAD, '/nonsense/merge', { from: [old], why: 'x' }))).toContain('not usable');
    expect(refused(await undo(w, old))).toContain('is not joined into another task');
    expect(changed(before, await dump(w))).toEqual([]);
    await w.host.stop();
  });

  test('the task of a lead that ended for good may be joined by another one of the project, and that lead hears it if it runs again', async () => {
    const { w, into } = await two();
    const theirs = await w.wish('Their pond', 'Dig a pond.', { assignee: 'f2' });
    const long = '2026-01-01T00:00:00.000Z' as never;
    const stop = { at: long, act: 'stop', actor: { kind: 'owner' } } as const;
    w.ferrets.add({ id: ferretId('f2'), state: 'stopped', stateAt: long, cause: { kind: 'stopped' } } as never);
    // Nobody can read who stopped it: it is taken for a living one.
    w.ferrets.setCauses(ferretId('f2'), { kind: 'unavailable' });
    expect(refused(await join(w, [theirs], into))).toContain('fy send');
    w.ferrets.setCauses(ferretId('f2'), { kind: 'read', causes: [stop as never] });
    okay(await join(w, [theirs], into));
    expect(await w.heard('f2')).toBe('');

    w.ferrets.setState(ferretId('f2'), 'working');
    for (let times = 0; times < 3; times += 1) {
      await w.observe('ferret.changed', { ferret: 'f2', state: 'starting', previous: 'stopped', change: 'state' });
      await w.host.settle();
    }
    expect((await w.heard('f2')).match(/was joined into/gu)).toHaveLength(1);
    // What it adds under the old number is on the other task, and its done ends nothing there.
    okay(await w.send('ferret:f2', `/${theirs}`, { action: 'note', text: 'The hole is dug.' }));
    okay(await w.send('ferret:f2', `/${theirs}`, { action: 'focus' }));
    const stage = (await w.get(into))?.work.stage;
    await w.done('f2', 'dug');
    const now = (await w.get(into)) as Stored;
    expect([JSON.stringify(now.history).includes('The hole is dug.'), now.work.stage]).toEqual([true, stage as never]);
    expect(refused(await w.send('ferret:f2', `/${theirs}`, { action: 'block', reason: 'rain' }))).toContain(
      `do this on &${into}`,
    );
    await w.host.stop();
  });

  test('what changes the old task by itself is refused with the number to use, and the join stays whole', async () => {
    const { w, old, into } = await two();
    okay(await join(w, [old], into));
    const before = await dump(w);
    for (const [path, body, method] of [
      ['stage', { stage: 'spec', reason: 'go on' }, 'POST'],
      ['triage', { triage: triage() }, 'POST'],
      ['spec', { markdown: SPEC }, 'PUT'],
      ['design/withdraw', {}, 'POST'],
    ] as const)
      for (const who of [LEAD, 'owner'])
        expect(refused(await w.send(who, `/${old}/${path}`, body, method))).toContain(`do this on &${into}`);
    expect(changed(before, await dump(w))).toEqual([]);
    const other = await w.wish('Shed', 'A shed.');
    const now = await dump(w);
    for (const [path, body] of [
      [`/${other}`, { action: 'depend', task: { id: old }, until: 'done-after' }],
      [`/${other}`, { action: 'reparent', parent: { id: old } }],
      [
        '',
        {
          kind: 'feature',
          title: 'Spade',
          assignee: 'f1',
          ask: { text: 'A spade.', source: 'owner' },
          parent: { id: old },
        },
      ],
    ] as const)
      expect(refused(await w.send('owner', path, body))).toContain(`name &${into} instead`);
    for (const body of [
      { action: 'claim' },
      { action: 'block', reason: 'rain' },
      { action: 'file', file: 'beds/' },
      { action: 'assign', assignee: 'h1' },
      { action: 'drop', reason: 'no' },
      { action: 'edit', title: 'Beans' },
    ])
      expect(refused(await w.send(LEAD, `/${old}`, body))).not.toBe('');
    expect(changed(now, await dump(w))).toEqual([]);
    await w.host.stop();
  });

  test('the owner’s bring back on a joined task takes the join back', async () => {
    const { w, old, into } = await two();
    okay(await join(w, [old], into));
    okay(await w.send('owner', `/${old}`, { action: 'bring-back' }));
    expect([(await w.get(old))?.dropped, (await page(w, into)).joinedFrom]).toEqual([null, undefined]);
    await w.host.stop();
  });
});

describe('questions that name the old number', () => {
  test('stand on the task that goes on while the join stands', async () => {
    const { w, old, into } = await two();
    const asked = async (id: string) => (await page(w, id)).openAsks?.length ?? 0;
    await w.asks.view('f1').raise(
      {
        ...{
          kind: 'choice',
          title: `Beans or peas for &${old}?`,
          why: 'The bed is dug.',
          raisedBy: 'agent',
          from: 'f1',
        },
        ...{ about: { kind: 'task', ref: old }, options: [{ label: 'Beans' }, { label: 'Peas' }] },
      } as never,
      { requestId: 'own-1' },
    );
    w.host.emit(AsksChangedV2, { ask: 'A1' as never } as never);
    await w.host.settle();
    const there = await asked(old);
    expect(there).toBe(1);
    okay(await join(w, [old], into));
    expect([await asked(old), await asked(into)]).toEqual([0, there]);
    await w.host.stop();
  });
});
