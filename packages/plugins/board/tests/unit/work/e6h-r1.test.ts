import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { HandOverSender } from '../../../daemon/adapters/hand-over-send.ts';
import { unitStepsOf } from '../../../daemon/lib/work/unit-steps.ts';
import { dispatchRig, named, planOf, readable } from '../../support/dispatch-rig.ts';
import { rig, LATER } from '../../support/work-plan-rig.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { OTHER_PROJECT } from '../../support/board.ts';

const cap = { capacity: { machine: { maxRunning: 8 }, defaultProject: { maxRunning: 8 } } };
const continued = () => readable({ continues: [{ task: 'F2', ferret: 'helper-1' }] });
const held = () => readable({ delivering: ['F2'] });
const assignments = () => readable({ plan: planOf({ assign: [{ card: 'F2', to: 'helper' }] }) });
const step = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}) =>
  named(id, work, { files: ['a.ts'], ...over });
const done = () => step('F1', { stage: 'done' }, { assignee: 'helper-1' });
const source = () => step('F1', { stage: 'built' }, { assignee: 'helper-1' });
const block = [{ kind: 'owner-action', on: null, freedBy: 'owner-done', since: LATER, note: 'owner needed' }] as never;
const intent = () => ({
  key: 'work-next:work:F2:0',
  ferret: 'helper-1',
  message: 'take F2',
  retries: 0,
  attemptedAt: '2026-10-30T09:00:00.000Z',
});

// Each case reproduces one of the eight round-one blockers at 56e8ed5.
describe('E6h round one regressions', () => {
  test('GPT 1 / Opus 2: dispatch and the real sender retry the SAME durable identity after Conversation returns and a restart', async () => {
    let api: unknown;
    let now = Date.parse(LATER);
    const sends: string[] = [];
    const sender = () =>
      new HandOverSender(
        () => api as never,
        () => now,
        { warn: () => undefined },
      );
    const r = dispatchRig([source(), step('F2')], { delivery: sender(), now: () => new Date(now).toISOString() });
    r.live.add('helper-1');
    await r.dispatcher.run(continued(), []);
    const assigned = r.tasks.get('F2')!;
    expect(assigned.assignee).toBe('helper-1');
    expect(assigned.work?.starts).toBe(1);
    api = {
      sendRecord: async () => undefined,
      send: async (_id: string, _caller: unknown, request: { sendId: string }) => {
        sends.push(request.sendId);
        return { ok: true, value: { disposition: 'delivered' } };
      },
    };
    // A new dispatcher and sender: only the persisted task carries the held message across restart.
    now += 60_000;
    const after = dispatchRig([source(), assigned], { delivery: sender(), now: () => new Date(now).toISOString() });
    after.live.add('helper-1');
    await after.dispatcher.run(held(), []);
    expect(sends).toEqual(['work-next:work:F2:0']);
    expect(assigned.work?.delivery?.key).toBe('work-next:work:F2:0');
  });

  test('GPT 2: a switch turned off during fateOf prevents the retry', async () => {
    const r = dispatchRig([step('F2', { starts: 1, delivery: intent() }, { assignee: 'helper-1' })], {
      delivery: {
        send: async () => 'failed',
        fateOf: async () => {
          r.set.enabled = false;
          return 'failed';
        },
        retry: async () => {
          retries++;
          return 'pending';
        },
      },
    });
    let retries = 0;
    r.live.add('helper-1');
    await r.dispatcher.run(held(), []);
    expect(retries).toBe(0);
  });

  test('GPT 2: every stop taker crosses the gate after the previous taker awaited', async () => {
    const r = dispatchRig([step('F2', { kind: 'make', stage: 'failed' })]);
    let calls = 0;
    r.set.takers = [
      {
        dispatch: async () => {
          calls++;
          r.set.enabled = false;
          return { taken: false, why: 'declined' };
        },
      },
      {
        dispatch: async () => {
          calls++;
          return { taken: true };
        },
      },
    ];
    await r.dispatcher.run(readable(), ['F2']);
    expect(calls).toBe(1);
  });

  test('GPT 3: an admitted continuation gaining an open block is neither delivered nor assigned', async () => {
    const r = dispatchRig([source(), step('F2', {}, { worldBlocks: block })]);
    r.live.add('helper-1');
    const result = await r.dispatcher.run(continued(), []);
    expect(result.continued).toEqual([]);
    expect(r.tasks.get('F2')?.assignee).toBeNull();
    expect(r.told).toEqual([]);
  });

  test.each(['no topic lead', 'no project folder', 'limited-device start authority'])(
    'GPT 4 / Opus 1: six ticks with %s write one stall, one note and take no slot',
    async why => {
      const r = rig([step('F2')], cap, {
        dispatching: true,
        startability: async tasks => new Map(tasks.map(task => [task.id, why])),
      });
      for (let tick = 0; tick < 6; tick++) {
        const result = await r.planner.tick();
        expect(result.plan?.assign).toEqual([]);
        expect(r.tasks.get('F2')?.work?.stage).toBe('stalled');
      }
      expect(r.changed).toEqual(['F2']);
      expect(r.writes).toEqual(['F2']);
      expect(r.tasks.get('F2')?.history.filter(event => event.type === 'note')).toHaveLength(1);
    },
  );

  test('GPT 5: a retired reservation does not spend the final replacement', async () => {
    const r = dispatchRig([step('F2', { starts: 3 }, { assignee: 'crashed' })]);
    r.set.start = () => err('the launch never ran: use a new request id');
    await r.dispatcher.run(assignments(), []);
    const retiredStarts = r.tasks.get('F2')?.work?.starts;
    r.set.start = () => ok('new-helper');
    const result = await r.dispatcher.run(assignments(), []);
    expect(r.starts.map(job => job.key)).toEqual(['work:F2:3', 'work:F2:4']);
    expect(result.started).toEqual([{ task: 'F2', ferret: 'new-helper' }]);
    expect(retiredStarts).toBe(3);
    expect(r.tasks.get('F2')?.work?.launches).toBe(4);
  });

  test('GPT 6: unreadable W2 eligibility holds ALL dispatch planning', async () => {
    const r = rig([step('F2'), step('F3', {}, { files: ['b.ts'] })], cap, {
      dispatching: true,
      eligible: async () => {
        throw new Error('W2 unavailable');
      },
    });
    const result = await r.planner.tick();
    expect(result.plan).toBeNull();
    expect(result.problem).toContain('W2 unavailable');
    expect(r.changed).toEqual([]);
  });

  test('GPT 7: plans holders and live round roles are busy, even with a finished continuity source', async () => {
    const plans = unitStepsOf(
      [step('F1', { stage: 'plans' }, { assignee: 'helper-1' }), step('F2')],
      new Set(['helper-1']),
    );
    expect(plans.candidates.size).toBe(0);
    const r = rig([source(), step('F2'), step('F3', {}, { files: ['z.ts'] })], cap, {
      dispatching: true,
      mayContinue: async () => true,
      roles: async () => [{ task: 'F3', ferret: 'helper-1', project: source().projectId }],
    });
    r.set.live.add('helper-1');
    expect((await r.planner.preview()).continues).toEqual([]);
  });

  test('GPT 8: a file-only completion keeps its idle agent without widening W2 eligibility', () => {
    const next = step('F2');
    const result = unitStepsOf([next], new Set(['helper-1']), { all: [done(), next] });
    expect([...result.units]).toEqual([['F2', 'unit-F2']]);
    expect(result.candidates.get('F2')).toEqual(['helper-1']);
  });

  test('GPT 8: a dependency on a completed task in another project cannot carry its helper across projects', async () => {
    const before = { ...done(), projectId: OTHER_PROJECT };
    const next = step('F2', {}, { dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] as never });
    const r = rig([before, next], cap, {
      dispatching: true,
      eligible: async () => [next],
      taskById: async () => before,
      mayContinue: async () => true,
    });
    r.set.live.add('helper-1');
    expect((await r.planner.preview()).continues).toEqual([]);
  });
});

test('the real sender re-enters the act gate after its awaited Mailbox record read', async () => {
  let reads = 0;
  let retries = 0;
  const api = {
    sendRecord: async () => {
      if (++reads === 2) r.set.enabled = false;
      return { fate: 'unaccounted', acceptedAt: '2026-10-30T09:00:00.000Z', attempt: 1 };
    },
    retrySend: async () => {
      retries++;
      return { ok: true, value: { fate: 'delivered' } };
    },
  };
  const sender = new HandOverSender(
    () => api as never,
    () => Date.parse(LATER),
    { warn: () => undefined },
  );
  const r = dispatchRig([step('F2', { starts: 1, delivery: intent() }, { assignee: 'helper-1' })], {
    delivery: sender,
  });
  r.live.add('helper-1');
  await r.dispatcher.run(held(), []);
  expect(reads).toBe(2);
  expect(retries).toBe(0);
});

test('four durable failed retries back off by a minute doubling and then exclude the abandoned carrier', async () => {
  let now = Date.parse(LATER);
  let retries = 0;
  const r = dispatchRig(
    [
      source(),
      step('F2', { starts: 1, launches: 0, delivery: { ...intent(), attemptedAt: LATER } }, { assignee: 'helper-1' }),
    ],
    {
      now: () => new Date(now).toISOString(),
      delivery: {
        send: async () => 'failed',
        fateOf: async () => 'failed',
        retry: async () => {
          retries++;
          return 'failed';
        },
      },
    },
  );
  r.live.add('helper-1');
  for (let attempt = 0; attempt < 4; attempt++) {
    await r.dispatcher.run(held(), []);
    expect(retries).toBe(attempt);
    now += 60_000 * 2 ** attempt;
    await r.dispatcher.run(held(), []);
    expect(retries).toBe(attempt + 1);
  }
  await r.dispatcher.run(held(), []);
  const target = r.tasks.get('F2')!;
  expect(target.assignee).toBeNull();
  expect(target.work?.delivery?.abandoned).toBe(true);
  const facts = unitStepsOf([source(), target], r.live, { all: [source(), target] });
  expect(facts.candidates.get('F2')).toBeUndefined();
});

test('start preflight also holds an ended ordered holder waiting without reserving a slot', async () => {
  const r = rig([step('F2', { kind: 'make', starts: 1 }, { assignee: 'crashed' })], cap, {
    dispatching: true,
    startability: async tasks => new Map(tasks.map(task => [task.id, 'no project folder'])),
  });
  for (let tick = 0; tick < 4; tick++) expect((await r.planner.tick()).plan?.assign).toEqual([]);
  expect(r.changed).toEqual(['F2']);
});

test('a plan whose snapshot was read with dispatch off is held if the switch turns on during the read', async () => {
  const target = step('F2');
  const r = rig([target], cap, {
    dispatching: true,
    board: async () => ({
      tasks: [target],
      eligible: [target],
      index: new BoardIndex([target], target.machineId),
      revision: 1,
      dispatchMode: 'off',
    }),
  });
  expect((await r.planner.tick()).problem).toContain('dispatch changed during the board read');
});

test('missing W2 data is not replaced by an open-board unit calculation', async () => {
  const r = rig([step('F2')], cap, { dispatching: true, eligible: async () => undefined as never });
  expect((await r.planner.tick()).problem).toContain('complete W2 snapshot');
});

test('a failed helper is not stopped when dispatch switches off during its lineage read', async () => {
  const r = dispatchRig([step('F2', { stage: 'failed' }, { assignee: 'helper-1' })]);
  r.live.add('helper-1');
  r.set.helper = () => {
    r.set.enabled = false;
    return true;
  };
  const result = await r.dispatcher.run(readable(), ['F2']);
  expect(result.held).toBe('dispatch off');
  expect(r.stops).toEqual([]);
});

test('exhaustion never stops a carrier that currently holds another open step', async () => {
  const pending = { ...intent(), retries: 4 };
  const r = dispatchRig(
    [
      source(),
      step('F2', { starts: 1, delivery: pending }, { assignee: 'helper-1' }),
      step('F9', {}, { assignee: 'helper-1', files: ['z.ts'] }),
    ],
    { delivery: { send: async () => 'failed', fateOf: async () => 'failed', retry: async () => 'gone' } },
  );
  r.live.add('helper-1');
  await r.dispatcher.run(held(), []);
  expect(r.stops).toEqual([]);
  expect(r.tasks.get('F2')?.assignee).toBeNull();
  expect(r.tasks.get('F9')?.assignee).toBe('helper-1');
});

test('an exhausted carrier is kept untouched when dispatch turns off during its lineage read', async () => {
  const r = dispatchRig(
    [source(), step('F2', { starts: 1, delivery: { ...intent(), retries: 4 } }, { assignee: 'helper-1' })],
    { delivery: { send: async () => 'failed', fateOf: async () => 'failed', retry: async () => 'gone' } },
  );
  r.live.add('helper-1');
  r.set.helper = () => {
    r.set.enabled = false;
    return true;
  };
  const out = await r.dispatcher.run(held(), []);
  expect(out.held).toBe('dispatch off');
  expect(r.stops).toEqual([]);
  expect(r.tasks.get('F2')?.assignee).toBe('helper-1');
});
