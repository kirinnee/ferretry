import { describe, expect, test } from 'bun:test';
import {
  activeOf,
  blockedOf,
  cameBackOf,
  endOf,
  holdsOf,
  isWhole,
  noRoomOf,
  planReplacedOf,
  startOf,
  workAt,
} from '../../daemon/lib/story.ts';
import { at, BUILDER, builtTask, LEAD, moved, ms, owner, story, task } from '../support/world.ts';

const whole = { from: ms(0), to: ms(10) };

describe('when a wish began and where its clock stops', () => {
  test('the words, or the making of the task where nobody recorded the words', () => {
    expect(startOf(task('F1'))).toEqual({ at: ms(0), from: 'task' });
    expect(startOf(task('F1', { facts: { askedAt: at(-2) } }))).toEqual({ at: ms(-2), from: 'words' });
  });

  test('the first answer after it was built is the yes; without one it is done, and that is said', () => {
    expect(endOf(builtTask('F1'), [{ at: ms(2) }, { at: ms(9) }, { at: ms(7) }], ms(10))).toEqual({
      at: ms(7),
      kind: 'yes',
    });
    expect(endOf(builtTask('F1'), [{ at: ms(2) }], ms(10))).toEqual({ at: ms(8), kind: 'done' });
  });

  test('a move to done by the owner is a yes', () => {
    const history = story([
      { h: 0, type: 'created', laneId: 'new' },
      moved(5, 'work', 'built', 'built'),
      moved(8, 'built', 'done', 'done', { actor: owner }),
    ]);
    expect(endOf(builtTask('F1', { history }), [], ms(10))).toEqual({ at: ms(8), kind: 'yes' });
    // Straight to done, with the answer that did it a minute before the move.
    const straight = story([{ h: 0, type: 'created', laneId: 'new' }, moved(8, 'work', 'done', 'done')]);
    expect(endOf(builtTask('F1', { history: straight }), [{ at: ms(8) - 60_000 }], ms(10)).kind).toBe('yes');
  });

  test('an answer to an earlier build is not the yes to this one', () => {
    const history = story([
      { h: 0, type: 'created', laneId: 'new' },
      moved(2, 'work', 'built', 'built'),
      moved(4, 'built', 'work', 'doing'),
      moved(6, 'work', 'built', 'built'),
    ]);
    const again = task('F1', { laneId: 'built', lane: 'built', work: { kind: 'make', stage: 'built' }, history });
    expect(endOf(again, [{ at: ms(3) }], ms(10))).toEqual({ at: ms(10), kind: 'built' });
    expect(endOf(again, [{ at: ms(3) }, { at: ms(7) }], ms(10))).toEqual({ at: ms(7), kind: 'yes' });
    expect(cameBackOf(again)).toBe(1);
    expect(planReplacedOf(again)).toBe(0);
  });

  test('dropped, given up and still at work', () => {
    expect(endOf(task('F1'), [{ at: ms(1) }], ms(10))).toEqual({ at: ms(10), kind: 'open' });
    const gone = task('F1', {
      dropped: { reason: 'not wanted', at: at(3) },
      laneId: 'done',
      lane: 'done',
      work: { kind: 'make', stage: 'dropped' },
    });
    expect(endOf(gone, [], ms(10))).toEqual({ at: ms(3), kind: 'dropped' });
    const failed = task('F1', {
      laneId: 'done',
      lane: 'done',
      work: { kind: 'make', stage: 'failed' },
      history: story([{ h: 0, type: 'created', laneId: 'new' }, moved(4, 'work', 'failed', 'done')]),
    });
    expect(endOf(failed, [], ms(10))).toEqual({ at: ms(4), kind: 'dropped' });
  });
});

describe('who held it and what for', () => {
  test('the assignee from its first hour, the owner only while the task is worked on, and nobody while it lies still', () => {
    const spec = task('F1', {
      laneId: 'doing',
      lane: 'doing',
      work: { kind: 'make', stage: 'work' },
      assignee: BUILDER,
      history: story([
        { h: 0, type: 'created', laneId: 'new' },
        moved(1, 'triage', 'spec', 'spec'),
        moved(2, 'spec', 'work', 'ready'),
        { h: 4, type: 'assigned', from: null, to: BUILDER },
      ]),
    });
    const holds = holdsOf(spec, whole);
    expect(holds.map(({ ferret, from, to }) => [ferret, from, to])).toEqual([
      [LEAD, ms(1), ms(2)],
      [BUILDER, ms(4), ms(10)],
    ]);
    expect(holds.map(hold => workAt(hold, hold.from))).toEqual(['planning', 'building']);
    expect(activeOf(holds[1] as never)).toEqual([{ from: ms(4), to: ms(10) }]);
  });

  test('after the building it is the finishing, and work that finds something out is called so', () => {
    const [hold] = holdsOf(builtTask('F1'), whole);
    expect(hold).toBeDefined();
    if (hold === undefined) return;
    expect(workAt(hold, ms(6))).toBe('finishing');
    expect(workAt({ ...hold, findsOut: true }, ms(3))).toBe('finding-out');
    expect(workAt(hold, ms(0.2))).toBe('finding-out');
    expect(workAt(hold, ms(0.7))).toBe('building');
    expect(workAt(hold, ms(99))).toBe('other-work');
  });
});

describe('what the task itself waited for', () => {
  test('no room on the machine, until the next move', () => {
    const history = story([
      { h: 0, type: 'created', laneId: 'new' },
      moved(1, 'work', 'stalled', 'doing'),
      moved(2, 'stalled', 'work', 'doing'),
      moved(6, 'work', 'stalled', 'doing'),
    ]);
    expect(noRoomOf(task('F1', { history }), whole)).toEqual([
      { part: 'waiting-room', from: ms(1), to: ms(2) },
      { part: 'waiting-room', from: ms(6), to: ms(10) },
    ]);
  });

  test('another task: until it was freed, until it was taken off, or still', () => {
    const on = (id: string) => ({ machineId: 'box', id });
    const history = story([
      { h: 0, type: 'created', laneId: 'new' },
      { h: 1, type: 'depended', task: on('F2'), until: 'done' },
      { h: 2, type: 'depended', task: on('F3'), until: 'done' },
      { h: 3, type: 'depended', task: on('F4'), until: 'done' },
      { h: 4, type: 'unblocked', reason: null, on: on('F2') },
      { h: 5, type: 'undepended', task: on('F3'), reason: 'not needed' },
      { h: 6, type: 'depended', task: on('F5'), until: 'done' },
    ]);
    expect(blockedOf(task('F1', { history }), new Set(['F4']), whole)).toEqual([
      { part: 'waiting-ferret', from: ms(1), to: ms(4) },
      { part: 'waiting-ferret', from: ms(2), to: ms(5) },
      { part: 'waiting-ferret', from: ms(3), to: ms(10) },
    ]);
  });

  test('a replaced plan and a story that was cut', () => {
    const history = story([
      { h: 0, type: 'created', laneId: 'new' },
      {
        h: 3,
        type: 'superseded',
        fromVersion: 1,
        toVersion: 2,
        from: 'built',
        words: 'smaller',
        stopped: [],
        retriage: [],
        lane: 'spec',
      },
    ]);
    const changed = task('F1', { history });
    expect(planReplacedOf(changed)).toBe(1);
    expect(cameBackOf(changed)).toBe(1);
    expect(isWhole(changed)).toBe(true);
    expect(isWhole({ history: changed.history.slice(1) })).toBe(false);
  });
});
