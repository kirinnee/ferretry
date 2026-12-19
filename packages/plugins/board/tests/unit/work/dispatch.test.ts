import { expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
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
  expect(out.refused[0]?.why).toContain('ferret was stopped');
  // The key is spent: a replay would hand back the stopped ferret, so the next start is named by a fresh one.
  expect(r.tasks.get('F1')?.work?.starts).toBe(1);
});

test('a start whose key names the very ferret that stopped is refused once and takes a fresh key', async () => {
  const r = dispatchRig([running('F1', 'ferret-1')]);
  const first = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(first.refused[0]?.why).toContain('fresh key');
  expect(r.tasks.get('F1')?.assignee).toBe('ferret-1');
  expect(r.tasks.get('F1')?.work?.starts).toBe(1);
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

test('a make task is ordered of the taker with its start key, and no ferret is started', async () => {
  const r = dispatchRig([named('F1', { kind: 'make' })]);
  r.set.takers = [{ dispatch: async order => (r.orders.push(order), { taken: true as const }) }];
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.orders).toEqual([
    {
      action: 'start',
      task: 'F1',
      project: r.tasks.get('F1')?.projectId ?? '',
      as: 'helper',
      kind: 'make',
      key: 'work:F1:0',
      why: expect.any(String),
    },
  ]);
  expect(out.ordered).toEqual([{ task: 'F1', action: 'start' }]);
  expect(r.starts).toEqual([]);
});

test.each([
  ['nobody runs it', [], 'no one runs watch work'],
  ['the taker says no', [{ dispatch: async () => ({ taken: false as const, why: 'busy' }) }], 'no taker took it: busy'],
  ['the taker throws', [{ dispatch: async () => Promise.reject(new Error('down')) }], 'down'],
  ['the taker answers nonsense', [{ dispatch: async () => ({ ok: 1 }) as never }], 'no taker took it'],
  [
    'the first says no and the second takes it',
    [
      { dispatch: async () => ({ taken: false as const, why: 'no' }) },
      { dispatch: async () => ({ taken: true as const }) },
    ],
    undefined,
  ],
])('a watch task is ordered and %s', async (_name, takers, why) => {
  const r = dispatchRig([named('F1', { kind: 'watch' })]);
  r.set.takers = takers as never;
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  if (why === undefined) expect(out.ordered).toEqual([{ task: 'F1', action: 'start' }]);
  else expect(out.refused[0]?.why).toContain(why);
});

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
  expect(out.refused[0]?.why).toContain('changed before the lead');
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

// ── pausing an emergency's victim, never a lead session ──────────────────────────────────────────────────────────────

const running = (id: string, ferret: string, work = {}, over = {}) => named(id, work, { assignee: ferret, ...over });
const emergency = (victim: string, forTask = 'F9') =>
  planOf({ preempt: [{ pause: victim, for: forTask }], assign: [{ card: forTask, to: 'helper' }] });

test('a helper is marked paused, then stopped politely; its task keeps its assignee', async () => {
  const r = dispatchRig([running('F1', 'helper-1'), named('F9')]);
  r.live.add('helper-1');
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.stops).toEqual([{ ferret: 'helper-1', how: 'polite', reason: expect.stringContaining('emergency &F9') }]);
  expect(r.tasks.get('F1')?.work?.paused).toEqual({ at: expect.any(String), for: 'F9' });
  expect(r.tasks.get('F1')?.assignee).toBe('helper-1');
  expect(out.paused).toEqual([{ task: 'F1', for: 'F9' }]);
  expect(out.freed).toBe(true);
});

test('the emergency waits for the paused ferret to be gone, then starts on the next plan', async () => {
  const r = dispatchRig([running('F1', 'helper-1'), named('F9')]);
  r.live.add('helper-1');
  const waiting = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(waiting.refused[0]).toMatchObject({ task: 'F9', why: expect.stringContaining('to stop') });
  expect(r.starts).toEqual([]);
  r.set.stop = () => r.live.delete('helper-1');
  r.tasks.set('F1', running('F1', 'helper-1'));
  const gone = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(gone.started).toEqual([{ task: 'F9', ferret: 'ferret-1' }]);
});

test('a stop that fails takes the pause mark back and says so', async () => {
  const r = dispatchRig([running('F1', 'helper-1'), named('F9')]);
  r.live.add('helper-1');
  r.set.stop = () => {
    throw new Error('pane stuck');
  };
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.tasks.get('F1')?.work?.paused).toBeUndefined();
  expect(out.refused.some(each => each.task === 'F1' && each.why.includes('pane stuck'))).toBe(true);
  expect(out.paused).toEqual([]);
});

test('a pause whose task changed hands first is refused and stops nothing', async () => {
  const r = dispatchRig([running('F1', 'helper-1'), named('F9')]);
  r.live.add('helper-1');
  r.set.write = () => r.tasks.set('F1', running('F1', 'someone-else'));
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(out.refused[0]?.why).toContain('changed hands');
  expect(r.stops).toEqual([]);
});

test('a lead session is NEVER stopped to pause one of its tasks: the lead is told', async () => {
  const r = dispatchRig([running('F1', 'lead', { kind: 'make' }), named('F9')]);
  r.live.add('lead');
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.stops).toEqual([]);
  expect(r.told[0]?.message).toContain('Your session is not stopped');
  // Nothing was paused: the lead was told and the emergency waits on it.
  expect(out.paused).toEqual([]);
  expect(out.waiting).toEqual([{ task: 'F1', for: 'F9', why: 'waiting on lead' }]);
  expect(out.freed).toBe(false);
  expect(r.tasks.get('F1')?.work?.paused).toBeUndefined();
  expect(out.refused[0]).toMatchObject({ task: 'F9', why: expect.stringContaining('to stop') });
});

test('a make task with rounds is paused by asking its taker: the emergency waits while its round runs, then starts', async () => {
  const r = dispatchRig([named('F1', { kind: 'make' }), named('F9')]);
  let answer: { taken: true; running?: boolean } = { taken: true, running: true };
  r.set.takers = [{ dispatch: async order => (r.orders.push(order), answer) }];
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.orders[0]).toMatchObject({ action: 'pause', task: 'F1', for: 'F9' });
  expect(out.paused).toEqual([{ task: 'F1', for: 'F9' }]);
  // its round has not ended: the slot is not free, so the plan is not made again and the emergency waits
  expect(out.freed).toBe(false);
  expect(out.refused).toEqual([{ task: 'F9', why: expect.stringContaining('to stop') }]);
  expect(r.starts).toEqual([]);
  // its round ended (the taker says the work no longer runs): the slot is free, the emergency starts in this very pass
  answer = { taken: true };
  const ended = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  // no slot was freed by this pass (no ferret was stopped): the run is STOPPED (never kept held), and the emergency starts in this very pass
  expect(r.orders.map(order => order.action)).toEqual(['pause', 'pause', 'stop']);
  expect(ended.ordered).toEqual([
    { task: 'F1', action: 'pause' },
    { task: 'F1', action: 'stop' },
  ]);
  expect(ended.freed).toBe(false);
  expect(ended.paused).toEqual([{ task: 'F1', for: 'F9' }]);
  expect(ended.started).toEqual([{ task: 'F9', ferret: 'ferret-1' }]);
});

test('a make task whose rounds still have a live role keeps the emergency waiting, whatever the taker said', async () => {
  const r = dispatchRig([named('F1', { kind: 'make' }), named('F9')]);
  r.set.roundsLive = task => task === 'F1';
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(out.refused).toEqual([
    { task: 'F1', why: expect.stringContaining('nothing to pause') },
    { task: 'F9', why: expect.stringContaining('to stop') },
  ]);
  r.set.roundsLive = () => false;
  expect((await r.dispatcher.run(readable({ plan: emergency('F1') }), [])).started).toEqual([
    { task: 'F9', ferret: 'ferret-1' },
  ]);
});

test('a round-roles source that cannot answer is a refusal of the emergency, never "nothing runs"', async () => {
  const r = dispatchRig([named('F1', { kind: 'make' }), named('F9')]);
  r.set.roundsLive = () => {
    throw new Error('the roles list is full');
  };
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.starts).toEqual([]);
  expect(out.refused.find(each => each.task === 'F9')?.why).toContain('the roles list is full');
});

test.each([
  ['nobody takes it (no taker)', []],
  ['the taker says no', [{ dispatch: async () => ({ taken: false as const, why: 'no active rounds' }) }]],
  ['the taker throws', [{ dispatch: async () => Promise.reject(new Error('down')) }]],
])('a make task held by a live helper is paused as a helper is when %s', async (_name, takers) => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make' }), named('F9')]);
  r.live.add('h-9');
  r.set.takers = takers as never;
  r.set.stop = () => r.live.delete('h-9');
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.stops).toEqual([{ ferret: 'h-9', how: 'polite', reason: expect.stringContaining('emergency &F9') }]);
  expect(r.tasks.get('F1')?.work?.paused).toEqual({ at: expect.any(String), for: 'F9' });
  expect(out.paused).toEqual([{ task: 'F1', for: 'F9' }]);
  // the same tick: the emergency starts once the helper is gone
  expect(out.started).toEqual([{ task: 'F9', ferret: 'ferret-1' }]);
  expect(out.refused).toEqual([]);
});

test('a make task whose helper is paused goes on with ITS ferret, never a new one', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', paused: { at: NOW, for: 'F9' }, starts: 1 })]);
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.resumed).toEqual([{ task: 'F1', ferret: 'h-9' }]);
  expect(r.starts).toEqual([]);
});

test.each([
  ['it has no ferret running', named('F1'), 'nothing to pause'],
  ['it is no longer at work', running('F1', 'helper-1', { stage: 'built' }), 'no longer a task at work'],
  ['it is gone', undefined, 'no longer a task at work'],
])('a victim is refused when %s', async (_name, victim, why) => {
  const r = dispatchRig(victim === undefined ? [named('F9')] : [victim, named('F9')]);
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(out.refused.find(each => each.task === 'F1')?.why).toContain(why);
  expect(r.stops).toEqual([]);
});

test('a victim lookup that throws is a refusal, not a crash', async () => {
  const r = dispatchRig([named('F9')], {
    task: async id => (id === 'F1' ? Promise.reject(new Error('read failed')) : undefined),
  });
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(out.refused[0]?.why).toContain('read failed');
});

// ── resuming a paused helper ─────────────────────────────────────────────────────────────────────────────────────────

test('a paused helper goes on: ITS ferret is resumed, the mark clears, no new ferret starts', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { paused: { at: NOW, for: 'F9' }, starts: 1 })]);
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.resumes).toEqual([{ ferret: 'helper-1', message: expect.stringContaining('carry on with &F1') }]);
  expect(r.starts).toEqual([]);
  expect(r.tasks.get('F1')?.work?.paused).toBeUndefined();
  expect(r.tasks.get('F1')?.work?.starts).toBe(1);
  expect(out.resumed).toEqual([{ task: 'F1', ferret: 'helper-1' }]);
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
  return [work?.stage, work?.resumeTo, work?.paused];
};

test('GPT 1: a helper that FINISHED (signal done) is not replaced: the task goes to its lead once, and nothing starts again', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'finished';
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.starts).toEqual([]);
  expect(out.started).toEqual([]);
  expect(out.handedBack).toEqual([{ task: 'F1', why: 'finished' }]);
  // PARKED through Part A's moveTo, returning to the stage it left, and NOBODY holds it
  expect(stageAfter(r, 'F1')).toEqual(['parked', 'work', undefined]);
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

test('GPT 2: a paused helper whose resume is REFUSED is decided once: the pause clears and the end’s own rule applies', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { paused: { at: NOW, for: 'F9' }, starts: 1 })]);
  r.set.resume = failing('the owner cut off this ferret; a confirmed owner resume is required');
  r.set.end = () => 'stopped';
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(r.resumes).toHaveLength(1);
  expect(out.refused).toEqual([{ task: 'F1', why: expect.stringContaining('could not be resumed') }]);
  // the stop was the SCHEDULER'S own pause (the task carries its mark), not a choice of the owner
  expect(out.handedBack).toEqual([{ task: 'F1', why: 'paused' }]);
  expect(stageAfter(r, 'F1')).toEqual(['parked', 'work', undefined]);
  expect(r.told[0]?.message).toContain('paused for an emergency and could not be resumed');
  expect(r.told[0]?.message).not.toContain('by the owner');
  // never again: the task is no longer at work
  const again = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect([again.refused.length, r.resumes.length]).toEqual([1, 1]);
});

test('GPT 2: a refused resume of a helper that CRASHED replaces it under the next key, with the pause cleared', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { paused: { at: NOW, for: 'F9' }, starts: 1 })]);
  r.set.resume = failing('its pane is gone');
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.refused[0]?.why).toContain('its pane is gone');
  expect(out.started).toEqual([{ task: 'F1', ferret: 'ferret-1' }]);
  expect(r.starts.map(each => each.key)).toEqual(['work:F1:1']);
  expect(r.tasks.get('F1')?.work?.paused).toBeUndefined();
  expect(r.tasks.get('F1')?.history.at(-1)).toMatchObject({
    text: expect.stringContaining('could not be resumed (its pane is gone)'),
  });
});

test('Opus 2: an emergency behind a make task a live helper holds starts once the round ENDED: its run is stopped, the helper is paused and stopped', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make' }), named('F9')]);
  r.live.add('h-9');
  r.set.stop = () => r.live.delete('h-9');
  let answer: { taken: true; running?: boolean } = { taken: true, running: true };
  r.set.takers = [{ dispatch: async order => (r.orders.push(order), answer) }];
  // its round still runs: asked once, nobody is stopped, nothing was freed, the emergency waits
  const waiting = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect([waiting.paused, waiting.freed, r.stops, r.starts]).toEqual([[{ task: 'F1', for: 'F9' }], false, [], []]);
  // its round ended: the run is STOPPED, so the holder is marked and stopped, and the slot REALLY freed
  answer = { taken: true };
  const held = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.orders.map(order => order.action)).toEqual(['pause', 'pause', 'stop']);
  expect(r.stops).toEqual([{ ferret: 'h-9', how: 'polite', reason: expect.stringContaining('emergency &F9') }]);
  expect(r.tasks.get('F1')?.work?.paused).toEqual({ at: expect.any(String), for: 'F9' });
  expect([held.freed, held.started]).toEqual([true, [{ task: 'F9', ferret: 'ferret-1' }]]);
  // and it is resumed with its ferret AND an ordinary start order to the taker (a fresh run)
  const back = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(back.resumed).toEqual([{ task: 'F1', ferret: 'h-9' }]);
  expect(r.orders.at(-1)).toMatchObject({ action: 'start', task: 'F1' });
  expect(r.tasks.get('F1')?.work?.paused).toBeUndefined();
});

test('D14: a make task a lead holds is only told: its rounds are not asked to pause', async () => {
  const r = dispatchRig([running('F1', 'lead', { kind: 'make' }), named('F9')]);
  r.live.add('lead');
  r.set.takers = [{ dispatch: async order => (r.orders.push(order), { taken: true as const, running: true }) }];
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.orders).toEqual([]);
  expect(out.waiting).toEqual([{ task: 'F1', for: 'F9', why: 'waiting on lead' }]);
});

test('a paused make task with no run to resume resumes its ferret and no start order is taken', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', paused: { at: NOW, for: 'F9' }, starts: 1 })]);
  r.set.takers = [{ dispatch: async order => (r.orders.push(order), { taken: false as const, why: 'no plan' }) }];
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.resumed).toEqual([{ task: 'F1', ferret: 'h-9' }]);
  expect(r.orders.map(each => each.action)).toEqual(['start']);
  expect(out.ordered).toEqual([]);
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

test('a paused task that changed hands while its ferret resumed keeps whatever the new holder wrote', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { paused: { at: NOW, for: 'F9' } })]);
  r.set.resume = ok('helper-1');
  r.set.write = () => r.tasks.set('F1', running('F1', 'helper-1'));
  const out = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(out.resumed).toHaveLength(1);
  expect(r.tasks.get('F1')?.work?.paused).toBeUndefined();
  expect(r.changed).toEqual([]);
});

test('a victim already marked paused is not stopped or told again while its ferret finishes stopping', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { paused: { at: NOW, for: 'F9' } }), named('F9')]);
  r.live.add('helper-1');
  const out = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(r.stops).toEqual([]);
  expect(out.paused).toEqual([]);
  expect(out.freed).toBe(false);
  // and the emergency still waits for it
  expect(out.refused[0]).toMatchObject({ task: 'F9', why: expect.stringContaining('to stop') });
});

test('the log line says what a pass did, and nothing when it did none of it', async () => {
  expect(dispatchLine(undefined)).toBeUndefined();
  const r = dispatchRig([named('F1')]);
  expect(dispatchLine(await r.dispatcher.run(readable(), []))).toBeUndefined();
  expect(dispatchLine(await r.dispatcher.run(readable({ plan: assign('F1') }), []))).toBe(
    'the work dispatch: started 1, resumed 0, paused 0, stopped 0',
  );
});

// ── round 3: the board NEVER keeps a Loops run held across a holder change ───────────────────────────────────────────────

/**
 * A Loops-like taker holding ONE run, moved by the board's orders as Loops moves it: a `pause` lets the round end (after-round, then
 * held), a `stop` ends the run, a `start` restarts a run the scheduler's pause ended. `helperStart` is what a NEW holder's own
 * `start` meets: Loops answers 409 while any run is active (held or not), and takes it otherwise.
 */
const loopsRun = (r: ReturnType<typeof dispatchRig>) => {
  const run = {
    state: 'active' as 'active' | 'stopped',
    pause: 'none' as 'none' | 'after-round' | 'held',
    roundRunning: true,
    generation: 1,
  };
  /** What a restart says when the run's own checks refuse it (the spend gate, a changed config); `undefined`: it is taken. */
  const gate: { refuse: string | undefined } = { refuse: undefined };
  r.set.takers = [
    {
      dispatch: async order => {
        r.orders.push(order);
        if (order.action === 'start') {
          // As Loops' taker: only a run the BOARD'S pause ended (a pause row at its generation) is restarted; anything else is idle.
          if (run.state !== 'stopped' || run.pause === 'none')
            return { taken: false as const, why: 'nothing the pause ended', idle: true };
          if (gate.refuse !== undefined) return { taken: false as const, why: gate.refuse };
          Object.assign(run, { state: 'active', pause: 'none', roundRunning: true, generation: run.generation + 1 });
          return { taken: true as const };
        }
        if (run.state !== 'active') return { taken: false as const, why: 'no active rounds' };
        if (order.action === 'stop') {
          run.state = 'stopped';
          return { taken: true as const };
        }
        if (run.pause === 'none') run.pause = 'after-round';
        if (run.roundRunning) return { taken: true as const, running: true };
        return { taken: true as const };
      },
    },
  ];
  return {
    run,
    gate,
    /** The round ends: a pause asked for while it ran holds the run, and Loops ends a held run itself on its next tick. */
    endRound: () => {
      run.roundRunning = false;
      if (run.pause === 'after-round') run.pause = 'held';
    },
    /** Loops' own tick: a run whose pause took effect ENDS (stopped, the pause row stays). */
    loopsTick: () => {
      if (run.state === 'active' && run.pause === 'held') run.state = 'stopped';
    },
    /** The lead's (or the owner's, or the Warden's) own `fy round stop`: no pause row at this generation. */
    leadStops: () => {
      run.state = 'stopped';
    },
    /** A new holder's own `start`: the 409 of "already on rounds under <old>" while a run is active. */
    helperStart: (): 'taken' | '409' => {
      if (run.state === 'active') return '409';
      Object.assign(run, { state: 'active', pause: 'none', roundRunning: true });
      return 'taken';
    },
  };
};
const actions = (r: ReturnType<typeof dispatchRig>) => r.orders.map(order => order.action);

test('probe A: a refused resume of a crashed holder replaces it, and the new helper’s own start is taken (no 409)', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 }), named('F9')]);
  r.live.add('h-9');
  r.set.stop = () => r.live.delete('h-9');
  const loops = loopsRun(r);
  // tick 1: the pause is ordered while the round runs
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  loops.endRound();
  // tick 2: the round ended, so the run is STOPPED and the holder paused; the emergency starts
  const second = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(second.started).toEqual([{ task: 'F9', ferret: 'ferret-1' }]);
  expect(actions(r)).toEqual(['pause', 'pause', 'stop']);
  expect(loops.run.state).toBe('stopped');
  // tick 3: a slot is free, the resume is refused, the holder had crashed: a new helper takes the task
  r.set.resume = failing('its pane is gone');
  const third = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(third.started).toEqual([{ task: 'F1', ferret: 'ferret-2' }]);
  expect(r.tasks.get('F1')?.assignee).toBe('ferret-2');
  // no order was sent for the replacement: there is no run for it to find
  expect(actions(r)).toEqual(['pause', 'pause', 'stop']);
  expect(loops.helperStart()).toBe('taken');
});

test('probe B: a holder that crashes between the order and the round’s end is replaced, and the new helper’s own start is taken', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 }), named('F9')]);
  r.live.add('h-9');
  const loops = loopsRun(r);
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  // the holder crashes, then its round ends (the run is held, and no pause mark is on the task)
  r.live.delete('h-9');
  loops.endRound();
  const second = await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(second.paused).toEqual([{ task: 'F1', for: 'F9' }]);
  expect(second.started).toEqual([{ task: 'F9', ferret: 'ferret-1' }]);
  expect(actions(r)).toEqual(['pause', 'pause', 'stop']);
  expect(loops.run.state).toBe('stopped');
  // a crash is replaced under the next key
  const third = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(third.started).toEqual([{ task: 'F1', ferret: 'ferret-2' }]);
  expect(loops.helperStart()).toBe('taken');
});

test('probe C: a holder that finished goes to the lead with NO run, and a helper the lead ASSIGNS later starts its own rounds', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 }), named('F9')]);
  r.live.add('h-9');
  r.set.stop = () => r.live.delete('h-9');
  const loops = loopsRun(r);
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  loops.endRound();
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  r.set.resume = failing('its pane is gone');
  r.set.end = () => 'finished';
  const third = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(third.handedBack).toEqual([{ task: 'F1', why: 'finished' }]);
  expect(r.tasks.get('F1')?.assignee).toBeNull();
  expect(loops.run.state).toBe('stopped');
  expect(loops.helperStart()).toBe('taken');
});

test('a holder resumed after an emergency gets a FRESH run on the same task (an ordinary start), and nothing is held', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 }), named('F9')]);
  r.live.add('h-9');
  r.set.stop = () => r.live.delete('h-9');
  const loops = loopsRun(r);
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  loops.endRound();
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(loops.run).toMatchObject({ state: 'stopped', generation: 1 });
  const back = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(back.resumed).toEqual([{ task: 'F1', ferret: 'h-9' }]);
  expect(actions(r)).toEqual(['pause', 'pause', 'stop', 'start']);
  expect(loops.run).toMatchObject({ state: 'active', pause: 'none', generation: 2 });
});

// ── round 4: the LEVEL rule (no sequence of ticks strands a live holder whose rounds the board's own pause ended) ───────

/** A make task held by a live helper; the emergency is ordered while its round runs, the round ends and Loops ends the held run. */
const pausedThenWithdrawn = async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 }), named('F9')]);
  r.live.add('h-9');
  const loops = loopsRun(r);
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  loops.endRound();
  loops.loopsTick();
  return { r, loops };
};
const startsTaken = (out: { ordered: readonly { task: string; action: string }[] }) =>
  out.ordered.filter(order => order.action === 'start');

test('probe W: an emergency withdrawn after the pause order: the NEXT tick starts the rounds again, then one run is live and no second start is taken', async () => {
  const { r, loops } = await pausedThenWithdrawn();
  expect(loops.run).toMatchObject({ state: 'stopped', pause: 'held', generation: 1 });
  // the running task is never in the plan's assignments: the report names it as held by a live ferret
  const next = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect(startsTaken(next)).toEqual([{ task: 'F1', action: 'start' }]);
  expect(loops.run).toMatchObject({ state: 'active', pause: 'none', generation: 2 });
  expect(r.starts).toEqual([]);
  for (let tick = 0; tick < 3; tick += 1) {
    const again = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
    expect([startsTaken(again), again.refused]).toEqual([[], []]);
  }
  expect(loops.run).toMatchObject({ state: 'active', generation: 2 });
  expect(r.told).toEqual([]);
});

test('probe W: the same, when the plan still ASSIGNS the held task (no preemption this tick)', async () => {
  const { r, loops } = await pausedThenWithdrawn();
  const next = await r.dispatcher.run(readable({ plan: assign('F1', 'F9') }), []);
  expect(startsTaken(next)).toEqual([{ task: 'F1', action: 'start' }]);
  expect(loops.run).toMatchObject({ state: 'active', generation: 2 });
  const again = await r.dispatcher.run(readable({ plan: assign('F1', 'F9') }), []);
  expect(startsTaken(again)).toEqual([]);
  expect(loops.run.generation).toBe(2);
});

test('a lead’s own `fy round stop` (no pause row for that run) is NOT restarted on the next ticks', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 })]);
  r.live.add('h-9');
  const loops = loopsRun(r);
  loops.leadStops();
  for (let tick = 0; tick < 3; tick += 1) {
    const out = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
    expect([startsTaken(out), out.refused, out.stopped]).toEqual([[], [], []]);
  }
  expect(loops.run).toMatchObject({ state: 'stopped', pause: 'none', generation: 1 });
  expect(r.told).toEqual([]);
});

test('a pause that landed before the FIRST round (the run ended `after-round`, never held) is restarted when the holder is resumed', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 }), named('F9')]);
  r.live.add('h-9');
  r.set.stop = () => r.live.delete('h-9');
  const loops = loopsRun(r);
  loops.run.roundRunning = false;
  await r.dispatcher.run(readable({ plan: emergency('F1') }), []);
  expect(actions(r)).toEqual(['pause', 'stop']);
  expect(loops.run).toMatchObject({ state: 'stopped', pause: 'after-round' });
  const back = await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(back.resumed).toEqual([{ task: 'F1', ferret: 'h-9' }]);
  expect(loops.run).toMatchObject({ state: 'active', pause: 'none', generation: 2 });
});

test('a restart the run’s own checks refuse (the spend gate) is told to the holder in words, once per reason, and tried again until it is taken', async () => {
  const { r, loops } = await pausedThenWithdrawn();
  loops.gate.refuse = 'rounds 1 of &F1 stopped for an emergency and could not start again: the spend limit is reached';
  const first = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect(first.refused).toEqual([{ task: 'F1', why: expect.stringContaining('the spend limit is reached') }]);
  expect(r.told).toHaveLength(1);
  expect(r.told[0]?.ferret).toBe('h-9');
  expect(r.told[0]?.message).toContain('the spend limit is reached');
  expect(r.told[0]?.message).toContain('fy round start F1');
  const second = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect(second.refused).toHaveLength(1);
  // the same words are the same message key: one message, however many ticks refuse
  expect(r.told[1]?.key).toBe(r.told[0]?.key);
  expect(loops.run.state).toBe('stopped');
  loops.gate.refuse = undefined;
  const third = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect(startsTaken(third)).toEqual([{ task: 'F1', action: 'start' }]);
  expect(loops.run).toMatchObject({ state: 'active', generation: 2 });
});

test('the level rule leaves alone what is not a live helper’s make task, and what this tick preempts', async () => {
  const seen: string[] = [];
  const r = dispatchRig([
    running('F1', 'lead', { kind: 'make' }),
    running('F2', 'h-2', { kind: 'watch' }),
    running('F3', 'h-3', { kind: 'make', paused: { at: NOW, for: 'F9' } }),
    running('F4', 'h-4', { kind: 'make' }, { dropped: { reason: 'x', at: NOW } as never }),
    named('F5', { kind: 'make' }),
    running('F6', 'h-6', { kind: 'make' }),
    running('F7', 'gone', { kind: 'make' }),
    named('F9'),
  ]);
  for (const ferret of ['lead', 'h-2', 'h-3', 'h-4', 'h-6']) r.live.add(ferret);
  r.set.takers = [
    {
      dispatch: async order => {
        seen.push(`${order.action}:${order.task}`);
        return { taken: false, why: 'nothing the pause ended', idle: true };
      },
    },
  ];
  const out = await r.dispatcher.run(
    readable({
      plan: planOf({ preempt: [{ pause: 'F6', for: 'F9' }] }),
      holding: ['F1', 'F2', 'F3', 'F4', 'F5', 'F404', 'F6', 'F7', 'F1'],
    }),
    [],
  );
  // F6 is preempted this tick (a pause, never a start); F7's holder is gone; nothing else is a live helper's make task at work
  expect(seen.filter(each => each.startsWith('start'))).toEqual([]);
  expect(out.refused.filter(each => each.why.includes('restart'))).toEqual([]);
});

test('a taker that is idle, or no taker at all, is silent: nothing to start is not a refusal', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 })]);
  r.live.add('h-9');
  const none = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect([none.refused, r.told]).toEqual([[], []]);
  const loops = loopsRun(r);
  const idle = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect([idle.refused, r.told, loops.run.generation]).toEqual([[], [], 1]);
});

test('a taker that throws, or refuses without saying idle, is a refusal told to the holder', async () => {
  const r = dispatchRig([running('F1', 'h-9', { kind: 'make', starts: 1 })]);
  r.live.add('h-9');
  r.set.takers = [
    {
      dispatch: async () => {
        throw new Error('the rounds store is down');
      },
    },
  ];
  const out = await r.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect(out.refused).toEqual([{ task: 'F1', why: expect.stringContaining('the rounds store is down') }]);
  expect(r.told[0]?.message).toContain('the rounds store is down');
});

test('the level rule starts at most a pass’s worth of rounds, and a task it cannot read is a refusal in words', async () => {
  const ids = Array.from({ length: MAX_STARTS_PER_PASS + 1 }, (_, index) => `F${String(index + 10)}`);
  const r = dispatchRig(ids.map(id => running(id, `h-${id}`, { kind: 'make', starts: 1 })));
  for (const id of ids) r.live.add(`h-${id}`);
  r.set.takers = [{ dispatch: async () => ({ taken: true as const }) }];
  const out = await r.dispatcher.run(readable({ holding: ids }), []);
  expect(startsTaken(out)).toHaveLength(MAX_STARTS_PER_PASS);
  expect(out.refused).toEqual([{ task: ids.at(-1) as string, why: expect.stringContaining('at most') }]);
  const broken = dispatchRig([], {
    task: async () => {
      throw new Error('the board is down');
    },
  });
  const failed = await broken.dispatcher.run(readable({ holding: ['F1'] }), []);
  expect(failed.refused).toEqual([{ task: 'F1', why: expect.stringContaining('could not be restarted') }]);
});

test('the hand-back is a lead’s to undo: moved back to work with nobody holding it, the scheduler starts a NEW helper, never a silent bounce', async () => {
  const r = dispatchRig([running('F1', 'helper-1', { starts: 1 })]);
  r.set.end = () => 'finished';
  await r.dispatcher.run(readable({ plan: assign('F1') }), []);
  expect(stageAfter(r, 'F1')).toEqual(['parked', 'work', undefined]);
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
  expect(out.refused[0]?.why).toContain('deadline');
  expect([out.handedBack, r.tasks.get('F1')?.work?.stage]).toEqual([[], 'work']);
});
