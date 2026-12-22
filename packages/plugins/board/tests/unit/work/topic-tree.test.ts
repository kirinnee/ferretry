import { describe, expect, test } from 'bun:test';
import type { BoardDependency, Task } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { drawTopic, waitsOf } from '../../../daemon/lib/work/topic-tree.ts';
import { withSpecDecision } from '../../../daemon/lib/work/spec-rules.ts';
import { MACHINE, NOW } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const make = (id: string, work: Parameters<typeof workTask>[0] = {}, over: Partial<Task> = {}): Task =>
  workTask(work, { id, ...over });
const draw = (tasks: Task[], extra: Task[] = []) =>
  drawTopic({ tasks, index: new BoardIndex([...tasks, ...extra], MACHINE) });
const dep = (id: string, until = 'shipped', over: Partial<BoardDependency> = {}): BoardDependency => ({
  task: { id },
  until,
  ...over,
});

describe('a topic drawn from its tasks', () => {
  test('projects a real spec decision as approval, retaining genuine decisions and other waits', () => {
    const task = withSpecDecision(make('F1', { topic: TOPIC, stage: 'spec' }), 1, NOW);
    expect(task.worldBlocks?.[0]?.kind).toBe('decision');
    expect(draw([task]).tasks[0]!.waits).toEqual([
      { kind: 'approval', note: 'the owner’s yes to spec version 1 (spec:F1:v1)' },
    ]);
    const other = make(
      'F2',
      {},
      {
        worldBlocks: [{ kind: 'access', on: null, freedBy: 'spec-approval', since: NOW, note: 'credentials' }],
      },
    );
    expect(waitsOf(other, new BoardIndex([other], MACHINE))).toEqual([{ kind: 'access', note: 'credentials' }]);
  });
  test('lists the top tasks, the children under each, the lanes and the counts', () => {
    const drawn = draw([
      make('F2', { topic: TOPIC, stage: 'work' }, { assignee: 'helper' }),
      make('F1', { topic: TOPIC, stage: 'spec' }),
      make('F3', { stage: 'done' }, { parent: { id: 'F1' } }),
      make('F4', {}, { parent: { id: 'F1' } }),
    ]);
    expect(drawn.top).toEqual(['F1', 'F2']);
    expect(drawn.tasks.map(task => task.id)).toEqual(['F1', 'F2', 'F3', 'F4']);
    expect(drawn.tasks[0]!.children).toEqual(['F3', 'F4']);
    expect(drawn.tasks[2]).toMatchObject({ parent: 'F1', lane: 'done', open: false, stage: 'done', kind: 'make' });
    expect(drawn.lanes).toEqual({ spec: 1, doing: 1, ready: 1, done: 1 });
    expect(drawn.counts).toEqual({ total: 4, open: 3, closed: 1 });
  });

  test('the to-do list is the OPEN tasks, drawn on every read: a task that closes leaves it at once', () => {
    const open = [
      make('F1', { topic: TOPIC, stage: 'work' }, { title: 'Build it', assignee: 'helper' }),
      make('F2', {}, { parent: { id: 'F1' }, owner: 'lead', assignee: 'helper' }),
    ];
    expect(draw(open).todo.map(item => [item.id, item.who])).toEqual([
      ['F1', 'helper'],
      ['F2', 'helper'],
    ]);
    const closed = [open[0]!, { ...open[1]!, work: { ...open[1]!.work!, stage: 'done' as const } }];
    expect(draw(closed).todo.map(item => item.id)).toEqual(['F1']);
    expect(draw(closed).todo[0]).toMatchObject({ title: 'Build it', stage: 'work', lane: 'doing' });
  });

  test('a task waits on what is not freed: a task it depends on, or the world', () => {
    const blocker = make('F9', { stage: 'work' });
    const done = make('F8', { stage: 'done' });
    const waiter = make(
      'F1',
      { topic: TOPIC },
      {
        dependsOn: [
          dep('F9'),
          dep('F8'),
          dep('F404', 'shipped'),
          { task: { id: 'F7', machineId: 'elsewhere' }, until: 'shipped' },
        ],
        worldBlocks: [{ kind: 'decision', on: null, freedBy: 'owner-decision', since: NOW, note: 'which one?' }],
      },
    );
    const drawn = draw([waiter], [blocker, done]);
    expect(drawn.tasks[0]!.waits).toEqual([
      { kind: 'build-after', on: 'F9' },
      { kind: 'build-after', on: 'F404' },
      { kind: 'build-after' },
      { kind: 'decision', note: 'which one?' },
    ]);
    expect(drawn.todo[0]!.waits).toHaveLength(4);
  });

  test('a task whose parent is outside the tree is a top of what is shown, and a parent on another machine is no parent', () => {
    const drawn = draw([
      make('F2', {}, { parent: { id: 'F1' } }),
      make('F3', {}, { parent: { id: 'F9', machineId: 'elsewhere' } }),
    ]);
    expect(drawn.top).toEqual(['F2', 'F3']);
    expect(drawn.tasks.map(task => task.parent)).toEqual(['F1', null]);
  });

  test('an empty topic draws nothing', () => {
    expect(draw([])).toEqual({ top: [], tasks: [], lanes: {}, counts: { total: 0, open: 0, closed: 0 }, todo: [] });
  });

  test('waitsOf alone answers the same words', () => {
    const task = make('F1', {}, { blocked: { on: 'external', reason: 'the vendor', since: NOW } });
    expect(waitsOf(task, new BoardIndex([task], MACHINE))).toEqual([{ kind: 'someone-else', note: 'the vendor' }]);
  });
});
