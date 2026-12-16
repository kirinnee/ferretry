import { describe, expect, test } from 'bun:test';
import { CardSchema, type Task } from '../../../contract/index.ts';
import { cardParams, cardRow, CARD_COLUMNS, joinTask } from '../../../daemon/adapters/store/card-rows.ts';
import { boardTask } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';
import { workSpecOf } from '../../../contract/index.ts';

const local = () => true;
const row = (task: Task, category: Parameters<typeof cardRow>[1] = 'backlog') => cardRow(task, category, local);
const eventsOf = (task: Task) => task.history.map(event => JSON.stringify(event));

describe('the row of a Work task', () => {
  test('writes the stage and the lane derived from it, with the lane category', () => {
    const doing = row(workTask({ stage: 'work' }, { assignee: 'helper', laneId: 'todo' }), 'backlog');
    expect([doing.stage, doing.lane, doing.category, doing.closed_at]).toEqual(['work', 'doing', 'active', null]);
  });

  test('a finished stage is in a closed lane and gets a closed time', () => {
    const done = row(workTask({ stage: 'failed' }), 'backlog');
    expect([done.lane, done.category, done.closed_at === null]).toEqual(['done', 'closed', false]);
  });

  test('writes the derived lane into the body too, so the two never disagree', () => {
    const task = workTask({ stage: 'parked' }, { laneId: 'todo' });
    const stored = JSON.parse(row(task).body) as { laneId: string; work: { stage: string } };
    expect([stored.laneId, stored.work.stage]).toEqual(['parked', 'parked']);
  });

  test('the topic is indexed for a top task only', () => {
    const top = workTask({ topic: TOPIC });
    const child = workTask({ topic: TOPIC }, { id: 'F2', parent: { id: 'F1' } });
    expect([row(top).topic, row(child).topic]).toEqual(['lead/A7', null]);
  });

  test('a topic on a task whose parent is on another machine is not indexed either', () => {
    const away = workTask({ topic: TOPIC }, { parent: { id: 'F9', machineId: 'machine-2' } });
    expect(row(away).topic).toBeNull();
  });

  test('every column has a parameter, in order', () => {
    const task = workTask({ topic: TOPIC });
    const params = cardParams(row(task));
    expect(params).toHaveLength(CARD_COLUMNS.length);
    expect(params[CARD_COLUMNS.indexOf('stage')]).toBe('work');
    expect(params[CARD_COLUMNS.indexOf('topic')]).toBe('lead/A7');
  });
});

describe('the row of a task from before the block', () => {
  test('keeps its own lane and category, and has no stage or topic', () => {
    const unmarked = row(boardTask({ laneId: 'plan' }), 'active');
    expect([unmarked.lane, unmarked.category, unmarked.stage, unmarked.topic]).toEqual(['plan', 'active', null, null]);
  });

  test('keeps its body exactly: no work key, no changed lane', () => {
    const task = boardTask({ laneId: 'plan' });
    const stored = JSON.parse(row(task, 'active').body) as Record<string, unknown>;
    expect('work' in stored).toBe(false);
    expect(stored.laneId).toBe('plan');
  });
});

describe('joining a stored body', () => {
  test('a body written before the work block existed reads as a task with none', () => {
    const task = boardTask();
    const body = JSON.stringify((({ history: _h, facts: _f, ...rest }) => rest)(task));
    const joined = joinTask(task.id, body, eventsOf(task));
    expect(joined.ok).toBe(true);
    if (joined.ok) expect(joined.task.work).toBeUndefined();
  });

  test('a Work task survives the round trip through its row', () => {
    const task = CardSchema.parse(
      workTask(
        { stage: 'spec', topic: TOPIC, spec: workSpecOf({ version: 1, markdown: '## Goal\nx' }) },
        { laneId: 'todo' },
      ),
    );
    const joined = joinTask(task.id, row(task).body, eventsOf(task));
    expect(joined.ok).toBe(true);
    // The row keeps the spec's summary: its text lives in its own table and comes back on a point read.
    const { markdown: _text, ...summary } = task.work?.spec ?? { version: 1, bytes: 0 };
    if (joined.ok) expect(joined.task.work as unknown).toEqual({ ...(task.work as object), spec: summary });
  });

  test('a body whose block is damaged is reported, not half-read', () => {
    const task = boardTask();
    const body = JSON.stringify({ ...JSON.parse(row(task).body), work: { kind: 'make', stage: 'nowhere' } });
    expect(joinTask(task.id, body, eventsOf(task)).ok).toBe(false);
  });
});

describe('what the row keeps of the block', () => {
  test('the body holds the spec summary and never its text', () => {
    const task = workTask({ stage: 'spec', spec: workSpecOf({ version: 3, markdown: 'the words' }) });
    const stored = JSON.parse(row(task).body) as { work: { spec: Record<string, unknown> } };
    expect(stored.work.spec).toEqual({ version: 3, bytes: 9 });
    expect(row(task).body).not.toContain('the words');
  });

  test('a task with a parent keeps no topic in its body or its column, a top task keeps both', () => {
    const child = row(workTask({ topic: TOPIC }, { id: 'F2', parent: { id: 'F1' } }));
    const top = row(workTask({ topic: TOPIC }));
    expect([child.topic, 'topic' in (JSON.parse(child.body) as { work: object }).work]).toEqual([null, false]);
    expect([top.topic, 'topic' in (JSON.parse(top.body) as { work: object }).work]).toEqual(['lead/A7', true]);
  });
});
