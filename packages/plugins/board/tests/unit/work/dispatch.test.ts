import { expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { OPERATION_STANDINGS, mayDo, standingOf } from '../../../daemon/lib/board/index.ts';
import { MAX_STARTS_PER_PASS, dispatchLine, startablePlan } from '../../../daemon/lib/work/dispatch.ts';
import { NOW } from '../../support/board.ts';
import { dispatchRig, failing, named, planOf, readable } from '../../support/dispatch-rig.ts';

const assign = (...cards: string[]) => planOf({ assign: cards.map(card => ({ card, to: 'helper' as const })) });
const stageOf = (r: ReturnType<typeof dispatchRig>, id: string) => r.tasks.get(id)?.work?.stage;

// ── what a start needs ───────────────────────────────────────────────────────────────────────────────────────────────

test('a helper is started under its topic lead, named by the task, and handed the task', async () => {
  const r = dispatchRig([named('F1')]);
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts).toHaveLength(1);
  expect(r.starts[0]).toMatchObject({ lead: 'lead', key: 'work:F1:0', folder: '/work/p', title: 'Work &F1' });
  // The prompt names the task and how to read it: what the task says is read by the ferret, never baked into a key's request.
  expect(r.starts[0]?.prompt).toContain('task &F1');
  expect(r.starts[0]?.prompt).toContain('fy task show F1');
  expect(out.started).toEqual([{ task: 'F1', ferret: 'ferret-1' }]);
  const task = r.tasks.get('F1');
  expect(task?.assignee).toBe('ferret-1');
  expect(task?.work?.starts).toBe(1);
  expect(task?.history.at(-1)).toMatchObject({
    type: 'assigned',
    from: null,
    to: 'ferret-1',
    actor: { kind: 'daemon' },
  });
  expect(r.focused).toEqual(['ferret-1']);
  expect(r.changed).toEqual(['F1']);
  expect(out.freed).toBe(false);
});

test('a start the plan did not make is never made: no assignment, no start', async () => {
  const r = dispatchRig([named('F1'), named('F2')]);
  const out = await r.dispatcher.run(readable({ plan: assign('F2') }), []);
  expect(out.started.map(each => each.task)).toEqual(['F2']);
  expect(r.tasks.get('F1')?.assignee).toBeNull();
});

test.each([
  [
    'the board could not be read',
    readable({ plan: null, problem: 'the board could not be read' }),
    'could not be read',
  ],
  ['there is a problem', readable({ plan: assign('F1'), problem: 'roster unknown' }), 'roster unknown'],
  ['spend could not be read', readable({ plan: assign('F1'), spendUnread: true }), 'spend could not be read'],
  ['there is no plan and no problem', readable({ plan: null }), 'could not be read as a schedule'],
])('nothing starts when %s', async (_name, report, why) => {
  const r = dispatchRig([named('F1')]);
  const out = await r.dispatcher.run(report, []);
  expect(r.starts).toEqual([]);
  expect(out.started).toEqual([]);
  expect(out.held).toContain(why);
  expect(r.tasks.get('F1')?.assignee).toBeNull();
});

test('startablePlan hands over a readable plan and names why any other is not one to start on', () => {
  const plan = readable().plan;
  expect(startablePlan(readable())).toEqual({ plan } as never);
  expect(startablePlan(readable({ plan: null }))).toEqual({ held: expect.stringContaining('could not be read') });
  expect(startablePlan(readable({ spendUnread: true }))).toEqual({
    held: expect.stringContaining('a start costs money'),
  });
});

test('a task kept stalled for an unread spend limit, or in a project left alone, is refused', async () => {
  const r = dispatchRig([named('F1'), named('F2')]);
  const out = await r.dispatcher.run(
    readable({
      plan: assign('F1', 'F2'),
      kept: ['F1'],
      closed: [{ project: r.tasks.get('F2')?.projectId ?? '', why: 'its lanes' }],
    }),
    [],
  );
  expect(r.starts).toEqual([]);
  expect(out.refused.map(each => each.task)).toEqual(['F1', 'F2']);
  expect(out.refused[0]?.why).toContain('spend limit');
  expect(out.refused[1]?.why).toContain('left alone');
});

test.each([
  ['gone', undefined, 'gone'],
  ['no Work task', { ...named('F1'), work: undefined }, 'no longer a Work task'],
  ['dropped', { ...named('F1'), dropped: { reason: 'x', at: NOW } as never }, 'dropped'],
  ['not at work', named('F1', { stage: 'stalled', resumeTo: 'work' }), 'stalled now'],
  ['past its deadline', named('F1', { deadline: NOW }), 'deadline passed'],
])('a task that is %s at the start is refused and starts nothing', async (_name, task, why) => {
  const r = dispatchRig(task === undefined ? [] : [task as never]);
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts).toEqual([]);
  expect(out.refused[0]?.why).toContain(why);
});

test('a task a live ferret already holds is left alone: no start, no refusal', async () => {
  const r = dispatchRig([{ ...named('F1'), assignee: 'busy' }]);
  r.live.add('busy');
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts).toEqual([]);
  expect(out.refused).toEqual([]);
});

test('a helper with no topic lead, or no project folder, is refused before any start', async () => {
  const r = dispatchRig([named('F1')]);
  r.set.lead = undefined;
  expect((await r.dispatcher.run(readable({ plan: assign('F1') }), [])).refused[0]?.why).toContain(
    'always has a parent',
  );
  r.set.lead = 'lead';
  r.set.folder = undefined;
  expect((await r.dispatcher.run(readable({ plan: assign('F1') }), [])).refused[0]?.why).toContain('project folder');
  expect(r.starts).toEqual([]);
});

test('a start Ferrets refuses (or a port that throws) is a refusal with its reason, and writes nothing', async () => {
  const r = dispatchRig([named('F1'), named('F2')]);
  r.set.start = job =>
    job.key.includes('F1') ? failing('the model is not served') : Promise.reject(new Error('boom'));
  const out = await r.dispatcher.run(readable({ plan: assign('F1', 'F2') }), []);
  expect(out.refused.map(each => each.why)).toEqual([
    'no ferret was started: the model is not served',
    'it could not be started: boom',
  ]);
  expect(r.tasks.get('F1')?.assignee).toBeNull();
  expect(r.warnings.join('\n')).toContain('boom');
});

test('a close that races the start wins: the new ferret is stopped and the task is left as the close made it', async () => {
  const r = dispatchRig([named('F1')]);
  r.set.start = job => {
    r.tasks.set('F1', { ...(r.tasks.get('F1') as Task), dropped: { reason: 'x', at: NOW } as never });
    return ok(`ferret-for-${job.key}`);
  };
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.started).toEqual([]);
  expect(r.stops).toEqual([
    { ferret: 'ferret-for-work:F1:0', how: 'now', reason: expect.stringContaining('changed while') },
  ]);
  expect(r.tasks.get('F1')?.assignee).toBeNull();
  expect(out.refused.some(each => each.why.includes('ferret was stopped'))).toBe(true);
  // The key is spent: a replay would hand back the stopped ferret, so the next start is named by a fresh one.
  expect(r.tasks.get('F1')?.work?.starts ?? 0).toBe(0);
});

test('a start whose key names the very ferret that stopped is refused once and takes a fresh key', async () => {
  const r = dispatchRig([running('F1', 'ferret-1')]);
  const first = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(first.refused[0]?.why).toContain('fresh key');
  expect(r.tasks.get('F1')?.assignee).toBe('ferret-1');
  expect(r.tasks.get('F1')?.work?.startGeneration).toBe(1);
  expect(r.tasks.get('F1')?.work?.starts ?? 0).toBe(0);
  r.set.start = job => ok(`new-for-${job.key}`);
  const second = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(second.started).toEqual([{ task: 'F1', ferret: 'new-for-work:F1:1' }]);
});

test('a retired key is not spent on a task that moved on in the meantime', async () => {
  const r = dispatchRig([named('F1')]);
  r.set.start = job => {
    const current = r.tasks.get('F1') as Task;
    r.tasks.set('F1', { ...current, work: { ...(current.work as WorkBlock), stage: 'built' } });
    return ok(`ferret-for-${job.key}`);
  };
  await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.tasks.get('F1')?.work?.starts).toBeUndefined();
});

test('a start replayed after the task was edited is byte-identical, so Ferrets keeps the one ferret', async () => {
  const r = dispatchRig([named('F1')]);
  r.set.write = () => {
    r.set.write = undefined;
    throw new Error('the daemon died before the write');
  };
  await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  const edited = r.tasks.get('F1') as Task;
  r.tasks.set('F1', {
    ...edited,
    title: 'A new title',
    summary: 'a summary that changed',
    ask: { ...edited.ask, text: 'something else' },
  });
  await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts).toHaveLength(2);
  expect(r.starts[1]).toEqual(r.starts[0] as never);
});

test('a start replayed after a crash before it was recorded is the SAME ferret', async () => {
  const r = dispatchRig([named('F1')]);
  r.set.write = () => {
    r.set.write = undefined;
    throw new Error('the daemon died before the write');
  };
  const first = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(first.refused[0]?.why).toContain('the daemon died');
  expect(r.tasks.get('F1')?.assignee).toBeNull();
  const again = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(again.started).toEqual([{ task: 'F1', ferret: 'ferret-1' }]);
  expect(r.starts.map(each => each.key)).toEqual(['work:F1:0', 'work:F1:0']);
  expect(new Set(r.starts.map(each => each.key)).size).toBe(1);
});

test('the next hand-over of the same task is a new start (its count moved on)', async () => {
  const r = dispatchRig([named('F1', { starts: 2 })]);
  await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts[0]?.key).toBe('work:F1:2');
  expect(r.tasks.get('F1')?.work?.starts).toBe(3);
});

test('a pass starts at most a bounded number, and says the rest wait', async () => {
  const ids = Array.from({ length: MAX_STARTS_PER_PASS + 1 }, (_, each) => `F${String(each + 1)}`);
  const r = dispatchRig(ids.map(id => named(id)));
  const out = await r.dispatcher.run(readable({ plan: assign(...ids) }), []);
  expect(out.started).toHaveLength(MAX_STARTS_PER_PASS);
  expect(out.refused.map(each => each.task)).toEqual([ids.at(-1) ?? '']);
});

test('a roster that cannot be read starts nothing and says so; the dispatch never throws', async () => {
  const r = dispatchRig([named('F1')]);
  r.set.liveFails = true;
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.held).toContain('the roster is down');
  expect(r.starts).toEqual([]);
});

// ── a make or watch task: the one who runs rounds or a timer takes the order ──────────────────────────────────────────

test.each(['make', 'watch'] as const)(
  'a %s task nobody holds is not started here: its rounds or timer are the lead’s own, so nothing is ordered, started or refused',
  async kind => {
    const r = dispatchRig([named('F1', { kind })]);
    r.set.takers = [{ dispatch: async order => (r.orders.push(order), { taken: true as const }) }];
    const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
    expect(r.orders).toEqual([]);
    expect(r.starts).toEqual([]);
    expect(out.started).toEqual([]);
    expect(out.refused).toEqual([]);
  },
);

// ── a parent task: the topic's lead holds it ────────────────────────────────────────────────────────────────────────

const parent = (over: Parameters<typeof named>[2] = {}) => named('F1', { kind: 'make' }, over);
const lead = (...cards: string[]) => planOf({ assign: cards.map(card => ({ card, to: 'lead' as const })) });

test('a parent task goes to its live lead: the lead is told, the task is handed over, nothing is started', async () => {
  const r = dispatchRig([parent()]);
  r.live.add('lead');
  const out = await r.dispatcher.run(readable({ plan: lead('F1') }), []);
  expect(r.tasks.get('F1')?.assignee).toBe('lead');
  expect(r.told).toEqual([
    { ferret: 'lead', message: expect.stringContaining('gave you task &F1'), key: 'work-lead:work:F1:0' },
  ]);
  expect(r.starts).toEqual([]);
  expect(r.resumes).toEqual([]);
  expect(r.focused).toEqual([]);
  expect(out.resumed).toEqual([]);
});

test('a stopped lead is resumed with the hand-over as its message', async () => {
  const r = dispatchRig([parent()]);
  const out = await r.dispatcher.run(readable({ plan: lead('F1') }), []);
  expect(r.resumes).toEqual([{ ferret: 'lead', message: expect.stringContaining('gave you task &F1') }]);
  expect(out.resumed).toEqual([{ task: 'F1', ferret: 'lead' }]);
  expect(r.tasks.get('F1')?.assignee).toBe('lead');
});

test('a stopped lead that cannot be resumed, or a parent with no lead, is refused', async () => {
  const r = dispatchRig([parent()]);
  r.set.resume = failing('its login is gone');
  expect((await r.dispatcher.run(readable({ plan: lead('F1') }), [])).refused[0]?.why).toContain('its login is gone');
  r.set.lead = undefined;
  expect((await r.dispatcher.run(readable({ plan: lead('F1') }), [])).refused[0]?.why).toContain('no topic lead');
  expect(r.tasks.get('F1')?.assignee).toBeNull();
});

test('a parent the stopped lead already holds only resumes the lead: no second write', async () => {
  const r = dispatchRig([parent({ assignee: 'lead' })]);
  const out = await r.dispatcher.run(readable({ plan: lead('F1') }), []);
  expect(out.resumed).toEqual([{ task: 'F1', ferret: 'lead' }]);
  expect(r.changed).toEqual([]);
});

test('a parent that changed hands before the lead was given it is refused', async () => {
  const r = dispatchRig([parent()]);
  r.live.add('lead');
  r.set.told = () => r.tasks.set('F1', { ...(r.tasks.get('F1') as Task), assignee: 'someone' });
  const out = await r.dispatcher.run(readable({ plan: lead('F1') }), []);
  expect(out.refused.some(each => each.why.includes('changed before'))).toBe(true);
});

test('a lead that cannot be told is only warned of: the hand-over still stands', async () => {
  const r = dispatchRig([parent()]);
  r.live.add('lead');
  r.set.told = () => {
    throw new Error('mailbox full');
  };
  await r.dispatcher.run(readable({ plan: lead('F1') }), []);
  expect(r.tasks.get('F1')?.assignee).toBe('lead');
  expect(r.warnings.join('\n')).toContain('mailbox full');
});

const running = (id: string, ferret: string, work = {}, over = {}) => named(id, work, { assignee: ferret, ...over });

// ── an emergency is not acted on here (follow-up E6p) ─────────────────────────────────────────────────────────────────

test('an emergency the plan assigned is started like any task, and is not refused', async () => {
  const r = dispatchRig([named('F9')]);
  const out = await r.dispatcher.run(readable({ plan: assign('F9') }), []);
  expect(out.started).toHaveLength(1);
  expect(out.refused).toEqual([]);
});

test('a helper that stopped without a pause is REPLACED under the next start key, and the lead gets one note', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.refused).toEqual([]);
  expect(r.resumes).toEqual([]);
  expect(r.starts.map(each => each.key)).toEqual(['work:F1:1']);
  expect(out.started).toEqual([{ task: 'F1', ferret: 'ferret-1' }]);
  const task = r.tasks.get('F1');
  expect(task?.assignee).toBe('ferret-1');
  expect(task?.work?.starts).toBe(2);
  expect(task?.history.at(-2)).toMatchObject({ type: 'assigned', from: 'helper-1', to: 'ferret-1' });
  expect(task?.history.at(-1)).toMatchObject({
    type: 'note',
    text: 'helper-1 ended without anyone choosing it; ferret-1 took the task',
  });
  // the next pass: the new helper is live, so nothing is refused or started again
  r.live.add('ferret-1');
  const again = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect([again.started, again.refused, again.resumed]).toEqual([[], [], []]);
});

test('a replaced helper that the Warden revives is no longer the assignee: every board write of it is refused by authority', async () => {
  const r = dispatchRig([running('F1', 'helper-1')]);
  await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  const task = r.tasks.get('F1') as Task;
  expect(task.assignee).toBe('ferret-1');
  const old = { kind: 'ferret' as const, ferret: 'helper-1' };
  const standing = standingOf(old, task, []);
  expect(standing).toBe('reader');
  for (const operation of Object.keys(OPERATION_STANDINGS) as (keyof typeof OPERATION_STANDINGS)[])
    expect([operation, mayDo(operation, standing)]).toEqual([operation, false]);
  // the new holder is the one who may write
  expect(mayDo('note', standingOf({ kind: 'ferret', ferret: 'ferret-1' }, task, []))).toBe(true);
});

// ── a holder that ended: ONE decision (holderAction), never a loop of paid ferrets or a refusal repeated every tick ──────

const stageAfter = (r: ReturnType<typeof dispatchRig>, id: string) => {
  const work = r.tasks.get(id)?.work;
  return [work?.stage, work?.resumeTo];
};

test('GPT 1: a helper that FINISHED (signal done) is not replaced: the task goes to its lead once, and nothing starts again', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'finished';
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts).toEqual([]);
  expect(out.started).toEqual([]);
  expect(out.handedBack).toEqual([{ task: 'F1', why: 'finished' }]);
  // PARKED through Part A's moveTo, returning to the stage it left, and NOBODY holds it
  expect(stageAfter(r, 'F1')).toEqual(['parked', 'work']);
  expect(r.tasks.get('F1')?.assignee).toBeNull();
  expect(r.tasks.get('F1')?.history.at(-1)).toMatchObject({
    type: 'note',
    text: expect.stringContaining('finished its work'),
  });
  expect(r.told).toEqual([
    {
      ferret: 'lead',
      message: expect.stringContaining('Assign a helper to restart its rounds'),
      key: 'work-handed:F1:1',
    },
  ]);
  // the next plan can no longer assign it (it is not at work): nothing starts, nothing is told again
  const again = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect([again.started, again.handedBack, r.told.length]).toEqual([[], [], 1]);
});

test('GPT 1: the owner’s stop of a helper is not undone by a new one: the task goes to its lead with the owner’s stop said', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'stopped';
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts).toEqual([]);
  expect(out.handedBack).toEqual([{ task: 'F1', why: 'stopped' }]);
  expect(r.told[0]?.message).toContain('stopped by the owner');
});

test('GPT 1: a crash is replaced up to the cap, then the task goes to its lead saying it failed that many times', async () => {
  const r = dispatchRig([named('F1')]);
  // each helper "crashes": it is never live, and its end was nobody's choice
  for (let pass = 0; pass < 6; pass++) await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts.map(each => each.key)).toEqual(['work:F1:0', 'work:F1:1', 'work:F1:2', 'work:F1:3']);
  expect(r.tasks.get('F1')?.work?.stage).toBe('parked');
  expect(r.told).toHaveLength(1);
  expect(r.told[0]?.message).toContain('failed 4 times');
});

test('a hand-back that raced a change is refused and writes nothing', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'finished';
  r.set.write = () => r.tasks.set('F1', running('F1', 'someone-else', { starts: 1 }));
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.refused).toEqual([{ task: 'F1', why: expect.stringContaining('changed before it could be handed back') }]);
  expect([out.handedBack, r.told]).toEqual([[], []]);
  expect(r.tasks.get('F1')?.work?.stage).toBe('work');
});

test('a hand-back for a task with no lead says it on the task and tells nobody', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'finished';
  r.set.lead = undefined;
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect([out.handedBack, r.told]).toEqual([[{ task: 'F1', why: 'finished' }], []]);
});

// ── a task that failed: its work stops, a lead does not ───────────────────────────────────────────────────────────────

test('a failed task’s helper is stopped politely, and the plan is made again in the same tick', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { stage: 'failed' })]);
  r.live.add('helper-1');
  const out = await r.dispatcher.run(readable({ plan: null }), ['F1']);
  expect(r.stops).toEqual([{ ferret: 'helper-1', how: 'polite', reason: expect.stringContaining('&F1 failed') }]);
  expect(out.stopped).toEqual([{ task: 'F1', ferret: 'helper-1' }]);
  expect(out.freed).toBe(true);
});

test('a session is stopped ONLY when lineage proves it a helper that holds the card: a lead with no topic, an unclassified holder and a topic lead are told, never stopped', async () => {
  // r7 5: an overdue top-level task with no topic, held by its owner's live lead
  const none = dispatchRig([running('F1', 'owner-lead', { stage: 'failed' })]);
  none.set.lead = undefined;
  none.set.helper = ferret => ferret !== 'owner-lead';
  none.live.add('owner-lead');
  const told = await none.dispatcher.run(readable({ plan: null }), ['F1']);
  expect(none.stops).toEqual([]);
  expect(told.stopped).toEqual([]);
  expect(told.freed).toBe(false);
  expect(none.told).toEqual([
    { ferret: 'owner-lead', message: expect.stringContaining('deadline passed'), key: 'work-failed:F1' },
  ]);
  // a holder Ferrets cannot classify (its record is unreadable) is kept too
  const unknown = dispatchRig([running('F2', 'mystery', { stage: 'failed' })]);
  unknown.set.helper = () => false;
  unknown.live.add('mystery');
  await unknown.dispatcher.run(readable({ plan: null }), ['F2']);
  expect(unknown.stops).toEqual([]);
  expect(unknown.told).toHaveLength(1);
  // the helper of a topic is stopped, and so is one under a topic whose lead is somebody else
  const helper = dispatchRig([running('F3', 'helper-3', { stage: 'failed' })]);
  helper.live.add('helper-3');
  await helper.dispatcher.run(readable({ plan: null }), ['F3']);
  expect(helper.stops).toEqual([{ ferret: 'helper-3', how: 'polite', reason: expect.stringContaining('&F3 failed') }]);
});

test('a failed task a LEAD holds only tells the lead, a stopped holder is left, and a task that is gone is skipped', async () => {
  const r = dispatchRig([
    running('F1', 'lead', { stage: 'failed' }),
    running('F2', 'dead', { stage: 'failed' }),
    named('F3'),
  ]);
  r.live.add('lead');
  const out = await r.dispatcher.run(readable({ plan: null }), ['F1', 'F2', 'F3', 'F404', 'F1']);
  expect(r.stops).toEqual([]);
  expect(r.told).toHaveLength(1);
  expect(r.told[0]?.message).toContain('deadline passed');
  expect(out.stopped).toEqual([]);
  expect(out.freed).toBe(false);
});

test('a failed make task is asked of its taker; no taker is no noise; a stop that throws is a refusal', async () => {
  const r = dispatchRig([
    named('F1', { kind: 'make', stage: 'failed' }),
    running('F2', 'helper-2', { stage: 'failed' }),
  ]);
  r.live.add('helper-2');
  r.set.takers = [{ dispatch: async order => (r.orders.push(order), { taken: true as const }) }];
  const out = await r.dispatcher.run(readable({ plan: null }), ['F1']);
  expect(r.orders[0]).toMatchObject({ action: 'stop', task: 'F1' });
  expect(out.freed).toBe(true);
  r.set.takers = [];
  expect((await r.dispatcher.run(readable({ plan: null }), ['F1'])).refused).toEqual([]);
  r.set.stop = () => {
    throw new Error('stuck');
  };
  expect((await r.dispatcher.run(readable({ plan: null }), ['F2'])).refused[0]?.why).toContain('stuck');
});

test('a taker that throws, or answers badly, does not stop the pass: it is warned of and the next taker is asked', async () => {
  const r = dispatchRig([named('F1', { kind: 'make', stage: 'failed' })]);
  r.set.takers = [
    {
      dispatch: async () => {
        throw new Error('the rounds store is down');
      },
    },
    { dispatch: async () => ({ taken: 'maybe' }) as never },
    { dispatch: async order => (r.orders.push(order), { taken: true as const }) },
  ];
  const out = await r.dispatcher.run(readable({ plan: null }), ['F1']);
  expect(out.ordered).toEqual([{ task: 'F1', action: 'stop' }]);
  expect(r.orders).toHaveLength(1);
  expect(r.warnings.join('\n')).toContain('the rounds store is down');
  expect(r.warnings.filter(line => line.includes('could not stop the work of &F1'))).toHaveLength(2);
});

test('stage reads as the plan left it when nothing was planned', async () => {
  const r = dispatchRig([named('F1')]);
  await r.dispatcher.run(readable({ plan: assign('F1'), spendUnread: true }), []);
  expect(stageOf(r, 'F1')).toBe('work');
});

test('a focus that cannot be set is warned of: the start still stands', async () => {
  const r = dispatchRig([named('F1')]);
  r.set.focus = () => {
    throw new Error('focus store down');
  };
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.started).toHaveLength(1);
  expect(r.warnings.join('\n')).toContain('focus store down');
});

test('dispatch OFF starts, stops, orders and resumes NOTHING whatever the plan says, and reads the switch afresh each pass', async () => {
  const r = dispatchRig([
    named('F1'),
    running('F2', 'helper-2', { stage: 'failed' }),
    named('F3', { kind: 'make', stage: 'failed' }),
  ]);
  r.live.add('helper-2');
  r.set.takers = [{ dispatch: async order => (r.orders.push(order), { taken: true as const }) }];
  r.set.enabled = false;
  const off = await r.dispatcher.run(readable({ plan: assign('F1') }), ['F2', 'F3']);
  expect(off).toEqual({
    held: 'dispatch off',
    started: [],
    continued: [],
    resumed: [],
    ordered: [],
    stopped: [],
    handedBack: [],
    refused: [],
    freed: false,
  });
  expect([r.calls, r.stops, r.orders, r.told, r.focused]).toEqual([[], [], [], [], []]);
  expect(dispatchLine(off)).toBe('dispatch off');
  // switched on, the same plan and the same failures are acted on
  r.set.enabled = true;
  const on = await r.dispatcher.run(readable({ plan: assign('F1') }), ['F2', 'F3']);
  expect(on.started).toHaveLength(1);
  expect(on.stopped).toEqual([{ task: 'F2', ferret: 'helper-2' }]);
  expect(r.orders).toHaveLength(1);
});

test('the log line says what a pass did, and nothing when it did none of it', async () => {
  expect(dispatchLine(undefined)).toBeUndefined();
  const r = dispatchRig([named('F1')]);
  expect(dispatchLine(await r.dispatcher.run(readable(), []))).toBeUndefined();
  expect(dispatchLine(await r.dispatcher.run(readable({ plan: assign('F1') }), []))).toBe(
    'the work dispatch: started 1, continued 0, resumed 0, stopped 0',
  );
});

test('the hand-back is a lead’s to undo: moved back to work with nobody holding it, the scheduler starts a NEW helper, never a silent bounce', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'finished';
  await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(stageAfter(r, 'F1')).toEqual(['parked', 'work']);
  // the lead moves it back to work (Part A: a parked task returns to the stage it left)
  const parked = r.tasks.get('F1') as Task;
  r.tasks.set('F1', { ...parked, work: { ...(parked.work as WorkBlock), stage: 'work', resumeTo: undefined } });
  const again = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(again.handedBack).toEqual([]);
  expect(again.started).toEqual([{ task: 'F1', ferret: 'ferret-1' }]);
  expect(r.starts.map(each => each.key)).toEqual(['work:F1:1']);
});

test('a hand-back Part A refuses (a task with no triage record) is a refusal in words and writes nothing', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1, triage: undefined })]);
  r.set.end = () => 'finished';
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.refused).toEqual([
    { task: 'F1', why: expect.stringContaining('could not be handed back to its lead: it has no triage') },
  ]);
  expect([out.handedBack, r.told, r.tasks.get('F1')?.work?.stage]).toEqual([[], [], 'work']);
});

test('a hand-back for a task whose deadline passed while it was written is refused: the deadline sweep fails it', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'finished';
  r.set.write = () => {
    const task = r.tasks.get('F1') as Task;
    r.tasks.set('F1', {
      ...task,
      work: { ...(task.work as WorkBlock), deadline: '2000-01-01T00:00:00.000Z' as never },
    });
  };
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.refused[0]?.why).toContain('changed before');
  expect([out.handedBack, r.tasks.get('F1')?.work?.stage]).toEqual([[], 'work']);
});

const unitNamed: typeof named = (id, work = {}, over = {}) => named(id, work, { files: ['a.ts'], ...over });

// ── one agent per unit (W1): the next step goes to the unit's own idle agent ──────────────────────────────────────
const continues = (task: string, ferret: string) => readable({ plan: planOf(), continues: [{ task, ferret }] });

test('the next step of a unit is handed to the unit’s idle agent: no new ferret, the same agent is told and focused', async () => {
  const r = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')]);
  r.live.add('h1');
  const out = await r.dispatcher.run(continues('F2', 'h1'), []);
  expect(out.continued).toEqual([{ task: 'F2', ferret: 'h1' }]);
  expect(out.started).toEqual([]);
  expect(r.starts).toEqual([]);
  expect(r.tasks.get('F2')?.assignee).toBe('h1');
  expect(r.tasks.get('F2')?.work?.starts).toBe(1);
  expect(r.told).toEqual([
    { ferret: 'h1', message: expect.stringContaining('next step of your unit'), key: 'work-next:work:F2:0' },
  ]);
  expect(r.focused).toEqual(['h1']);
  expect(dispatchLine(out)).toBe('the work dispatch: started 0, continued 1, resumed 0, stopped 0');
});

test('an agent that is no live helper (ended, a lead, or unclassifiable) is refused in words and nothing changes', async () => {
  const gone = dispatchRig([unitNamed('F2')]);
  const goneOut = await gone.dispatcher.run(continues('F2', 'h1'), []);
  expect(goneOut.continued).toEqual([]);
  expect(goneOut.refused).toEqual([{ task: 'F2', why: expect.stringContaining('no live helper') }]);
  expect(gone.tasks.get('F2')?.assignee).toBeNull();
  const lead = dispatchRig([unitNamed('F2')]);
  lead.live.add('lead');
  const leadOut = await lead.dispatcher.run(continues('F2', 'lead'), []);
  expect(leadOut.continued).toEqual([]);
  expect(leadOut.refused[0]?.why).toContain('no live helper');
  const unclassified = dispatchRig([unitNamed('F2')]);
  unclassified.live.add('h1');
  unclassified.set.helper = () => false;
  expect((await unclassified.dispatcher.run(continues('F2', 'h1'), [])).continued).toEqual([]);
  expect(unclassified.tasks.get('F2')?.assignee).toBeNull();
});

test('a step a live ferret already holds, or one that left work, is not handed over', async () => {
  const held = dispatchRig([unitNamed('F2', {}, { assignee: 'h2' })]);
  held.live.add('h1').add('h2');
  expect((await held.dispatcher.run(continues('F2', 'h1'), [])).continued).toEqual([]);
  expect(held.tasks.get('F2')?.assignee).toBe('h2');
  const moved = dispatchRig([unitNamed('F2', { stage: 'built' })]);
  moved.live.add('h1');
  const out = await moved.dispatcher.run(continues('F2', 'h1'), []);
  expect(out.continued).toEqual([]);
  expect(out.refused[0]?.why).toContain('not at work');
});

test('nothing continues while the plan is not one to act on (a problem, spend unread) or dispatch is off', async () => {
  const r = dispatchRig([unitNamed('F2')]);
  r.live.add('h1');
  expect((await r.dispatcher.run({ ...continues('F2', 'h1'), problem: 'roster unknown' }, [])).continued).toEqual([]);
  r.set.enabled = false;
  expect((await r.dispatcher.run(continues('F2', 'h1'), [])).continued).toEqual([]);
  expect(r.tasks.get('F2')?.assignee).toBeNull();
});

test('a step that moved between the plan and the hand-over is refused and left as it is, and a failed focus or write is said and never stops the pass', async () => {
  const raced = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')]);
  raced.live.add('h1');
  raced.set.write = () => {
    raced.set.write = undefined;
    raced.tasks.set('F2', {
      ...(raced.tasks.get('F2') as Task),
      work: { ...(raced.tasks.get('F2') as Task).work, stage: 'built' } as never,
    });
  };
  const racedOut = await raced.dispatcher.run(continues('F2', 'h1'), []);
  expect(racedOut.continued).toEqual([]);
  expect(racedOut.refused.some(each => each.task === 'F2' && each.why.includes('changed before'))).toBe(true);
  expect(raced.tasks.get('F2')?.assignee).toBeNull();

  const unfocused = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')]);
  unfocused.live.add('h1');
  unfocused.set.focus = () => {
    throw new Error('no focus');
  };
  const unfocusedOut = await unfocused.dispatcher.run(continues('F2', 'h1'), []);
  expect(unfocusedOut.continued).toEqual([{ task: 'F2', ferret: 'h1' }]);
  expect(unfocused.warnings.join(' ')).toContain('could not focus h1');

  const broken = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')]);
  broken.live.add('h1');
  broken.set.write = () => {
    broken.set.write = undefined;
    throw new Error('the daemon died before the write');
  };
  const brokenOut = await broken.dispatcher.run(continues('F2', 'h1'), []);
  expect(brokenOut.refused[0]?.why).toContain('the daemon died');
  expect(broken.warnings.join(' ')).toContain('could not continue');
});

// ── E6h (r8 3): an ended helper of a make or watch task reaches holder recovery ──────────────────────────────────
test.each(['make', 'watch'] as const)(
  'a %s task whose helper ended is handed back once when the end was chosen, and replaced when it crashed (within the cap)',
  async kind => {
    const chosen = dispatchRig([unitNamed('F12', { kind, starts: 1 }, { assignee: 'gone' })]);
    chosen.set.end = () => 'finished';
    const handed = await chosen.dispatcher.run(readable({ plan: assign('F12') }), []);
    expect(handed.handedBack).toEqual([{ task: 'F12', why: 'finished' }]);
    expect(chosen.starts).toEqual([]);

    const crashed = dispatchRig([unitNamed('F12', { kind, starts: 1 }, { assignee: 'gone' })]);
    const replaced = await crashed.dispatcher.run(readable({ plan: assign('F12') }), []);
    expect(replaced.started).toEqual([{ task: 'F12', ferret: expect.any(String) }]);
    expect(crashed.starts[0]?.key).toBe('work:F12:1');

    const unassigned = dispatchRig([unitNamed('F12', { kind })]);
    expect((await unassigned.dispatcher.run(readable({ plan: assign('F12') }), [])).started).toEqual([]);
  },
);

// ── E6h (r9 1): the mode is captured with the plan and read again before each act ─────────────────────────────────
test('a plan made while dispatch was off is not applied when the switch turned on during the tick: it is planned again next tick', async () => {
  const r = dispatchRig([unitNamed('F1')]);
  const out = await r.dispatcher.run({ ...readable({ plan: assign('F1') }), dispatchMode: 'off' }, ['F1']);
  expect(out.held).toBe('the plan was made while dispatch was off: it is planned again next tick');
  expect([r.calls, r.stops, r.orders, r.told]).toEqual([[], [], [], []]);
  expect(r.tasks.get('F1')?.assignee).toBeNull();
});

test('turning dispatch off during a pass stops the NEXT start at once: the second task of the same pass starts nothing', async () => {
  const r = dispatchRig([unitNamed('F2'), unitNamed('F3')]);
  let minted = 0;
  r.set.start = () => {
    minted += 1;
    r.set.enabled = false;
    return ok(`ferret-${String(minted)}`);
  };
  const out = await r.dispatcher.run(readable({ plan: assign('F2', 'F3') }), []);
  expect(out.started).toEqual([]);
  expect(r.starts).toHaveLength(1);
  expect(r.tasks.get('F2')?.assignee).toBeNull();
  expect(out.held).toBe('dispatch off');
  expect(r.tasks.get('F3')?.assignee).toBeNull();
});

// ── E6h (W1 r1 3): a continuation goes through the holder decision ───────────────────────────────────────────────
test('a step whose previous holder ended by CHOICE goes to its lead, not to the unit’s agent; a crash within the cap is continued', async () => {
  const chosen = dispatchRig([unitNamed('F2', { starts: 1 }, { assignee: 'old-helper' })]);
  chosen.live.add('h1');
  chosen.set.end = () => 'stopped';
  const handed = await chosen.dispatcher.run(continues('F2', 'h1'), []);
  expect(handed.handedBack).toEqual([{ task: 'F2', why: 'stopped' }]);
  expect(handed.continued).toEqual([]);
  expect(chosen.tasks.get('F2')?.assignee).toBeNull();

  const crashed = dispatchRig([
    unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }),
    unitNamed('F2', { starts: 1 }, { assignee: 'old-helper' }),
  ]);
  crashed.live.add('h1');
  const continued = await crashed.dispatcher.run(continues('F2', 'h1'), []);
  expect(continued.continued).toEqual([{ task: 'F2', ferret: 'h1' }]);
  expect(crashed.tasks.get('F2')?.assignee).toBe('h1');

  const capped = dispatchRig([unitNamed('F2', { starts: 4 }, { assignee: 'old-helper' })]);
  capped.live.add('h1');
  const handedBack = await capped.dispatcher.run(continues('F2', 'h1'), []);
  expect(handedBack.handedBack).toEqual([{ task: 'F2', why: 'failed' }]);
  expect(handedBack.continued).toEqual([]);
});

// ── E6h (r8 4): a terminal start key is retired, and a refused start frees the place for the replan ─────────────
test('a start key Ferrets will never run again is spent: the next start takes a fresh key, so one dead key never blocks the task', async () => {
  const r = dispatchRig([unitNamed('F1')]);
  r.set.start = () =>
    err(
      'this request id already started a ferret that is gone, so nothing was started again: use a new request id to start another',
    );
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.refused[0]?.why).toContain('use a new request id');
  expect(out.freed).toBe(true);
  expect(r.tasks.get('F1')?.work?.startGeneration).toBe(1);
  expect(r.tasks.get('F1')?.work?.starts ?? 0).toBe(0);
  r.set.start = ({ key }) => ok(`ferret-for-${key}`);
  const next = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts.at(-1)?.key).toBe('work:F1:1');
  expect(next.started).toHaveLength(1);
});

test('a transient refusal keeps its key (the same start is tried again), and still frees the place for the second plan', async () => {
  const r = dispatchRig([unitNamed('F1')]);
  r.set.start = () => err('the model is not served');
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.freed).toBe(true);
  expect(r.tasks.get('F1')?.work?.starts ?? 0).toBe(0);
});

// ── E6h item 7: the hand-over is ONE durable send to the helper, followed to Ferrets' own fate ───────────────────
const delivery = (fates: { send?: string; fateOf?: string; retry?: string } = {}) => {
  const calls: string[] = [];
  const ports = {
    send: async (ferret: string, message: string, key: string) => {
      calls.push(`send ${ferret} ${key} ${message.includes('next step') ? 'next-step' : message}`);
      return (fates.send ?? 'pending') as never;
    },
    fateOf: async (ferret: string, key: string) => {
      calls.push(`fateOf ${ferret} ${key}`);
      return (fates.fateOf ?? 'none') as never;
    },
    retry: async (ferret: string, key: string) => {
      calls.push(`retry ${ferret} ${key}`);
      return (fates.retry ?? 'pending') as never;
    },
  };
  return { calls, ports };
};

test('a hand-over has a durable assignment intent before sending under its stable key', async () => {
  const d = delivery();
  const r = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')], {
    delivery: d.ports,
  });
  r.live.add('h1');
  const out = await r.dispatcher.run(continues('F2', 'h1'), []);
  expect(out.continued).toEqual([{ task: 'F2', ferret: 'h1' }]);
  expect(d.calls).toEqual(['send h1 work-next:work:F2:0 next-step']);
  expect(r.told).toEqual([]);
  expect(r.tasks.get('F2')?.assignee).toBe('h1');
});

test('a helper the delivery says is gone is refused in words and is handed nothing: the step starts a new helper by the holder rule', async () => {
  const d = delivery({ send: 'gone' });
  const r = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')], {
    delivery: d.ports,
  });
  r.live.add('h1');
  const out = await r.dispatcher.run(continues('F2', 'h1'), []);
  expect(out.continued).toEqual([]);
  expect(r.warnings.join(' ')).toContain('could not be delivered');
  expect(r.tasks.get('F2')?.assignee).toBeNull();
});

test('a failed send does not undo the hand-over: the message is in the ledger and is retried by the next ticks', async () => {
  const r = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')], {
    delivery: delivery({ send: 'failed' }).ports,
  });
  r.live.add('h1');
  expect((await r.dispatcher.run(continues('F2', 'h1'), [])).continued).toEqual([{ task: 'F2', ferret: 'h1' }]);
});

test('a delivery that throws is said and read as failed: the hand-over still stands', async () => {
  const r = dispatchRig([unitNamed('F1', { stage: 'built' }, { assignee: 'h1' }), unitNamed('F2')], {
    delivery: {
      send: async () => {
        throw new Error('ledger down');
      },
      fateOf: async () => 'none',
      retry: async () => 'failed',
    },
  });
  r.live.add('h1');
  expect((await r.dispatcher.run(continues('F2', 'h1'), [])).continued).toEqual([{ task: 'F2', ferret: 'h1' }]);
  expect(r.warnings.join(' ')).toContain('ledger down');
});

const pendingIntent = () => ({
  starts: 1,
  delivery: {
    key: 'work-next:work:F2:0',
    ferret: 'h1',
    message: 'next step',
    retries: 0,
    attemptedAt: '2026-10-30T09:00:00.000Z',
  },
});

const delivering = (...ids: string[]) => readable({ plan: planOf(), delivering: ids as never });

test('a held task is retried ONLY while its hand-over fate is failed: pending, delivered or no hand-over at all leave it alone', async () => {
  for (const [fate, retried] of [
    ['failed', true],
    ['pending', false],
    ['delivered', false],
    ['none', true],
  ] as const) {
    const d = delivery({ fateOf: fate });
    const r = dispatchRig([unitNamed('F2', pendingIntent(), { assignee: 'h1' })], { delivery: d.ports });
    r.live.add('h1');
    await r.dispatcher.run(delivering('F2'), []);
    expect(d.calls.some(call => call.startsWith('retry'))).toBe(retried);
    if (retried) expect(d.calls).toEqual(['fateOf h1 work-next:work:F2:0', 'retry h1 work-next:work:F2:0']);
  }
});

test('a hand-over given up on after retries releases its unreachable carrier for a new helper', async () => {
  const r = dispatchRig([unitNamed('F2', pendingIntent(), { assignee: 'h1' })], {
    delivery: delivery({ fateOf: 'failed', retry: 'gone' }).ports,
  });
  r.live.add('h1');
  await r.dispatcher.run(delivering('F2'), []);
  expect(r.warnings.join(' ')).toContain('could not be delivered after retries');
  expect(r.tasks.get('F2')?.assignee).toBeNull();
  expect(r.tasks.get('F2')?.work?.delivery?.abandoned).toBe(true);
});

test('following a delivery skips a task that is gone, not held by a live ferret, or no Work task, and says a delivery that throws', async () => {
  const d = delivery({ fateOf: 'failed' });
  const r = dispatchRig([unitNamed('F2', {}, { assignee: 'dead' }), unitNamed('F3')], { delivery: d.ports });
  await r.dispatcher.run(delivering('F2', 'F3', 'F9'), []);
  expect(d.calls).toEqual([]);
  const broken = dispatchRig([unitNamed('F2', pendingIntent(), { assignee: 'h1' })], {
    delivery: {
      send: async () => 'pending',
      fateOf: async () => {
        throw new Error('ledger down');
      },
      retry: async () => 'failed',
    },
  });
  broken.live.add('h1');
  await broken.dispatcher.run(delivering('F2'), []);
  expect(broken.warnings.join(' ')).toContain('ledger down');
});

test('without a delivery wired nothing is followed, and the hand-over is the plain told', async () => {
  const r = dispatchRig([unitNamed('F2', pendingIntent(), { assignee: 'h1' })]);
  r.live.add('h1');
  await r.dispatcher.run(delivering('F2'), []);
  expect(r.warnings).toEqual([]);
});

// ── E6h item 6: no ferret is started for a task a device without fleet.configure moved into work ────────────────────
test('a task a limited device moved into work is refused in words: no ferret is started, nothing is written', async () => {
  const limited = {
    ...unitNamed('F1'),
    history: [
      {
        seq: 1,
        at: NOW,
        actor: { kind: 'owner', via: 'limited-device' },
        type: 'staged',
        from: null,
        to: 'work',
        reason: null,
        lane: 'x',
      },
    ],
  } as never as Task;
  const r = dispatchRig([limited]);
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.started).toEqual([]);
  expect(r.starts).toEqual([]);
  expect(out.refused[0]?.why).toContain('fleet.configure');
});
