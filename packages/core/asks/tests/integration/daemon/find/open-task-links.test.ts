import { afterAll, expect, test } from 'bun:test';
import { OPEN_TASK_LINKS_SQL } from '../../../../daemon/find/plans.ts';
import { markOf } from '../../../../contract/v2/index.ts';
import { asksTheOwner } from '../../../../daemon/lib/topics/new-need.ts';
import { STANDS_MARKS } from '../../../../daemon/lib/topics/standing-items.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const topics = new TopicsService({
  store: rig.store(),
  asks: rig.service(),
  clock: { now: () => new Date().toISOString() },
  publish: { changed: () => undefined },
  activity: () => 'unavailable',
});
const topic = await topics.createTopic(
  'asks',
  { topic: { title: 'Shop', premise: 'The made-up shop.', tabs: [] }, urgency: 1 },
  { requestId: 'topic', by: 'host' },
);
let raised = 0;
/** An agenda item on the topic, raised by a ferret (as a ferret's `fy agenda add` leaves it), naming these tasks in its links. */
const ask = async (
  tasks: readonly string[],
  ferret = 'ferret-a',
  action: 'later' | 'got-it' = 'later',
): Promise<number> => {
  raised += 1;
  const agenda = {
    title: `question ${String(raised)}`,
    topic: topic.id,
    premise: 'It waits.',
    context: '',
    whereWeAre: 'Waiting.',
    rounds: [{ action: { type: action }, after: 'It is put away.' }],
    links: { tasks: [...tasks], artifacts: [] },
  };
  const meta = { requestId: `ask-${String(raised)}`, by: 'host' as const };
  const id = Number((await topics.createAgenda('asks', { agenda, urgency: 1 }, meta)).id.slice(1));
  await change("UPDATE asks SET raised_by = 'agent', from_ferret = ? WHERE id = ?", ferret, id);
  return id;
};
const change = async (sql: string, ...params: readonly unknown[]): Promise<void> => {
  await rig.store().writeIndex([{ sql, params: [...params] }]);
};
/** Every pair, page by page, the way a reader walks it. */
const pairs = async (size = 200) => {
  const found: { id: number; task: string; waiting: string; from: string | null; told: boolean }[] = [];
  let after: { id: number; task: string } | undefined;
  do {
    const page = await rig.service().openTaskLinks(after, size);
    found.push(...page.rows);
    after = page.next ?? undefined;
  } while (after !== undefined);
  return found;
};
const of = async (...ids: number[]) =>
  (await pairs()).filter(pair => ids.includes(pair.id)).map(pair => `${pair.id}:${pair.task}:${pair.waiting}`);

test('an agenda item on a topic names its task in its links, and one read gives the pair (today’s way)', async () => {
  const id = await ask(['F5001']);
  expect(await of(id)).toEqual([`${id}:F5001:owner`]);
});

test('an item that shows a task’s document only in a tab names that task too, once, page by page; a tab of its own names none', async () => {
  const id = await ask([]);
  const both = await ask(['F5011']);
  const page = (links: readonly string[], tabs: readonly unknown[]) =>
    JSON.stringify({ links: { tasks: links }, rounds: [], page: { type: 'choice', tabs } });
  const spec = { id: 'spec', fromWork: 'spec', task: 'F5011' };
  const other = { id: 'design', fromWork: 'design', task: 'F5012' };
  const set = 'UPDATE ask_objects SET body_json = ? WHERE ask_id = ?';
  await change(
    set,
    page(
      [],
      [spec, { ...spec, id: 'again' }, other, { id: 'own', title: 'Mine', body: 'F5013' }, 'F5014', { task: 7 }],
    ),
    id,
  );
  await change(set, page(['F5011'], [spec]), both);
  const wanted = [`${id}:F5011`, `${id}:F5012`, `${both}:F5011`];
  for (const size of [1, 200])
    expect(
      (await pairs(size)).filter(pair => pair.id === id || pair.id === both).map(pair => `${pair.id}:${pair.task}`),
    ).toEqual(wanted);
  await change("UPDATE asks SET state = 'answered' WHERE id = ?", id);
  expect(await of(id)).toEqual([]);
});

test('an ask ABOUT a task (the old way) gives its pair too, once, with the same mark', async () => {
  const id = await ask([]);
  await change("UPDATE asks SET about_kind = 'task', about_ref = 'F5701' WHERE id = ?", id);
  expect(await of(id)).toEqual([`${id}:F5701:owner`]);
});

test('one question that names three tasks is three pairs, and each task once', async () => {
  const id = await ask(['F5101', 'F5102', 'F5103', 'F5101']);
  expect((await of(id)).sort()).toEqual([`${id}:F5101:owner`, `${id}:F5102:owner`, `${id}:F5103:owner`]);
});

test('an answered question, a notice and an item nobody’s ferret raised give no pair', async () => {
  const [over, human] = [await ask(['F5201']), await ask(['F5201'])];
  await change("UPDATE asks SET state = 'answered' WHERE id = ?", over);
  await change("UPDATE asks SET raised_by = 'human' WHERE id = ?", human);
  const notice = await ask(['F5201']);
  await change("UPDATE asks SET kind = 'notice' WHERE id = ?", notice);
  expect(await of(over, human, notice)).toEqual([]);
});

test('a thing that only tells (its one action is Got it) is no question: its pair carries the told flag, and markOf gives it no mark', async () => {
  const [told, asks] = [await ask(['F5801'], 'ferret-a', 'got-it'), await ask(['F5801'])];
  const found = (await pairs()).filter(pair => pair.id === told || pair.id === asks);
  expect(found.map(pair => `${pair.id}:${String(pair.told)}`).sort()).toEqual([`${asks}:false`, `${told}:true`].sort());
  expect(markOf({ waiting: 'owner', raisedByHelper: false, told: true })).toBeNull();
});

test('a to-do of one step is a job for the owner and is no told thing; ticked, it is told', async () => {
  const id = await ask(['F5802'], 'ferret-a', 'got-it');
  const page = (done: Record<string, unknown>) =>
    JSON.stringify({
      links: { tasks: ['F5802'] },
      rounds: [],
      page: { type: 'todo', steps: [{ id: 's1', text: 'Restart the laptop' }], ticks: { done } },
    });
  await change('UPDATE ask_objects SET body_json = ? WHERE ask_id = ?', page({}), id);
  expect((await pairs()).find(pair => pair.id === id)?.told).toBe(false);
  await change('UPDATE ask_objects SET body_json = ? WHERE ask_id = ?', page({ s1: { at: 'then' } }), id);
  expect((await pairs()).find(pair => pair.id === id)?.told).toBe(true);
});

test('a question the program raised ABOUT a task gives its pair, with no ferret', async () => {
  const id = await ask([], 'ferret-a', 'later');
  await change(
    "UPDATE asks SET about_kind = 'task', about_ref = 'F5901', raised_by = 'daemon', from_ferret = NULL WHERE id = ?",
    id,
  );
  expect(
    (await pairs()).filter(pair => pair.id === id).map(pair => `${pair.task}:${String(pair.from)}:${pair.waiting}`),
  ).toEqual(['F5901:null:owner']);
});

test('the program’s plan to approve is an agenda about the machine that names its task in its links: one pair, no ferret; answered, none', async () => {
  const id = await ask(['F5902'], 'ferret-a', 'later');
  await change("UPDATE asks SET raised_by = 'daemon', from_ferret = NULL WHERE id = ?", id);
  expect(
    (await pairs())
      .filter(pair => pair.id === id)
      .map(pair => `${pair.task}:${String(pair.from)}:${pair.waiting}:${String(pair.told)}`),
  ).toEqual(['F5902:null:owner:false']);
  // The program in a helper's name is still the program's: it is no ferret's question, so it can never be a helper's to its lead.
  await change("UPDATE asks SET from_ferret = 'helper-b' WHERE id = ?", id);
  expect((await pairs()).find(pair => pair.id === id)).toMatchObject({ from: 'helper-b', byAgent: false });
  await change("UPDATE asks SET state = 'answered' WHERE id = ?", id);
  expect((await pairs()).filter(pair => pair.id === id)).toEqual([]);
});

test("a helper's Request that names a task is not a question to its lead: it waits for the owner, a plain item of the helper still rests on its lead", async () => {
  const plain = await ask(['F5904'], 'helper-b', 'later');
  const request = await ask(['F5905'], 'helper-b', 'later');
  await change(
    "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, '{}', 'x', '2099-01-01T00:00:00.000Z', 'k')",
    request,
  );
  const found = await pairs();
  expect(found.find(pair => pair.id === plain)).toMatchObject({ byAgent: true });
  expect(found.find(pair => pair.id === request)).toMatchObject({ byAgent: false });
});

test('a plain Got it about a task is no question by either half, and one that also names the task in its links is still one pair', async () => {
  const [told, both] = [await ask([], 'ferret-a', 'got-it'), await ask(['F5903'], 'ferret-a', 'later')];
  await change("UPDATE asks SET about_kind = 'task', about_ref = 'F5903' WHERE id IN (?, ?)", told, both);
  const found = (await pairs()).filter(pair => pair.id === told || pair.id === both);
  expect(found.map(pair => `${pair.id === told ? 'told' : 'both'}:${String(pair.told)}`)).toEqual([
    'told:true',
    'both:false',
  ]);
});

test('TOLD_SQL and asksTheOwner say the same on every case (one rule in two spellings)', async () => {
  const todo = (steps: readonly string[], done: readonly string[]) =>
    JSON.stringify({
      links: { tasks: ['F5950'] },
      page: {
        type: 'todo',
        steps: steps.map(id => ({ id, text: id })),
        ticks: { done: Object.fromEntries(done.map(id => [id, { at: 'then' }])) },
      },
    });
  const cases: {
    name: string;
    action: 'got-it' | 'later' | 'choice' | 'form';
    body: string;
    page?: { type: 'todo'; steps: { id: string }[]; ticks: { done: Record<string, unknown> } };
  }[] = [
    {
      name: 'one open step',
      action: 'got-it',
      body: todo(['s1'], []),
      page: { type: 'todo', steps: [{ id: 's1' }], ticks: { done: {} } },
    },
    {
      name: 'all ticked',
      action: 'got-it',
      body: todo(['s1'], ['s1']),
      page: { type: 'todo', steps: [{ id: 's1' }], ticks: { done: { s1: 1 } } },
    },
    { name: 'no steps', action: 'got-it', body: todo([], []), page: { type: 'todo', steps: [], ticks: { done: {} } } },
    { name: 'plain Got it', action: 'got-it', body: JSON.stringify({ links: { tasks: ['F5950'] } }) },
    { name: 'choice', action: 'choice', body: JSON.stringify({ links: { tasks: ['F5950'] } }) },
    { name: 'form', action: 'form', body: JSON.stringify({ links: { tasks: ['F5950'] } }) },
    { name: 'later', action: 'later', body: JSON.stringify({ links: { tasks: ['F5950'] } }) },
    { name: 'broken document, Got it', action: 'got-it', body: '{"links":{"tasks":["F5950"' },
  ];
  for (const one of cases) {
    const id = await ask([], 'ferret-a', 'later');
    await change('UPDATE ask_objects SET body_json = ?, action = ? WHERE ask_id = ?', one.body, one.action, id);
    await change("UPDATE asks SET about_kind = 'task', about_ref = 'F5950' WHERE id = ?", id);
    const told = (await pairs()).find(pair => pair.id === id)?.told;
    expect({ case: one.name, told }).toEqual({
      case: one.name,
      told: !asksTheOwner({ type: one.action }, one.page as never),
    });
  }
});

test('a broken document gives no task and takes nothing from the others', async () => {
  const [mine, broken, bare] = [await ask(['F5301']), await ask(['F5301']), await ask(['F5301'])];
  await change('UPDATE ask_objects SET body_json = ? WHERE ask_id = ?', '{"links":{"tasks":["F5301"', broken);
  await change('UPDATE ask_objects SET body_json = ? WHERE ask_id = ?', '{"links":{"tasks":[7,null,["F5301"]]}}', bare);
  expect(await of(mine, broken, bare)).toEqual([`${mine}:F5301:owner`]);
});

test('says who the question waits on: the owner now, put off for later (and back by the clock), the ferret’s turn', async () => {
  const [now, later, past, turn] = [
    await ask(['F5401']),
    await ask(['F5401']),
    await ask(['F5401']),
    await ask(['F5401']),
  ];
  await change('UPDATE asks SET snoozed_until = ? WHERE id = ?', '2999-01-01T00:00:00.000Z', later);
  await change('UPDATE asks SET snoozed_until = ? WHERE id = ?', '2001-01-01T00:00:00.000Z', past);
  await change("UPDATE asks SET waiting = 'ferret' WHERE id = ?", turn);
  expect((await of(now, later, past, turn)).sort()).toEqual(
    [`${now}:F5401:owner`, `${later}:F5401:snoozed`, `${past}:F5401:owner`, `${turn}:F5401:ferret`].sort(),
  );
});

test('markOf: owner, owner-later, and lead for a helper’s question or the ferret’s turn', () => {
  const q = { told: false };
  expect(markOf({ waiting: 'owner', raisedByHelper: false, ...q })).toBe('owner');
  expect(markOf({ waiting: 'snoozed', raisedByHelper: false, ...q })).toBe('owner-later');
  expect(markOf({ waiting: 'ferret', raisedByHelper: false, ...q })).toBe('lead');
  expect(markOf({ waiting: 'owner', raisedByHelper: true, ...q })).toBe('lead');
  expect(markOf({ waiting: 'snoozed', raisedByHelper: true, ...q })).toBe('lead');
});

test('walks in pages with no silent limit: more than one page gives every pair once, in order', async () => {
  const ids: number[] = [];
  for (let at = 0; at < 7; at += 1) ids.push(await ask([`F${String(6000 + at)}`, `F${String(6100 + at)}`]));
  const small = (await pairs(3)).filter(pair => ids.includes(pair.id));
  const whole = (await pairs(200)).filter(pair => ids.includes(pair.id));
  expect(small).toHaveLength(14);
  expect(small).toEqual(whole);
  expect(new Set(small.map(pair => `${pair.id}/${pair.task}`)).size).toBe(14);
});

test('reads by its index and looks into one document a row: no scan of asks or ask_objects', async () => {
  const read = await rig
    .db()
    .read<{ detail: string }>(`EXPLAIN QUERY PLAN ${OPEN_TASK_LINKS_SQL}`, [
      ...[0, '', 201, 0, '', 201, 0, '', 201],
      ...[STANDS_MARKS, 0, '', 201, 201],
    ]);
  if (!read.ok) throw new Error(`explain failed: ${read.error.kind}`);
  const lines = read.value.map(row => row.detail);
  const bad = lines.filter(
    // The index of the marked rows holds nothing else, so to walk it is to read just those.
    line =>
      /^SCAN /u.test(line) &&
      !/^SCAN o USING INDEX ask_objects_verify$/u.test(line) &&
      !/^SCAN (linked|json_each|s|d) .*VIRTUAL TABLE|^SCAN \(subquery-\d+\)$/u.test(line),
  );
  expect({ lines, bad }).toEqual({ lines, bad: [] });
});

test('time: 1,000 open items on 300 tasks, a read, then ten answers one after the other, each read again, stays far under a second', async () => {
  const ids: number[] = [];
  for (let at = 0; at < 1000; at += 1)
    ids.push(await ask([`F${String(7000 + (at % 300))}`, `F${String(7000 + ((at * 7) % 300))}`]));
  const times: number[] = [];
  const timed = async (): Promise<number> => {
    const from = performance.now();
    const found = await pairs();
    times.push(performance.now() - from);
    return found.length;
  };
  const before = await timed();
  expect(before).toBeGreaterThan(1000);
  for (const id of ids.slice(0, 10)) {
    await change("UPDATE asks SET state = 'answered' WHERE id = ?", id);
    await timed();
  }
  const worst = Math.max(...times);
  console.log(`open-task-links: ${String(before)} pairs, reads in ms: ${times.map(time => time.toFixed(0)).join(' ')}`);
  expect(worst).toBeLessThan(1000);
});
