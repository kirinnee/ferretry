import { describe, expect, test } from 'bun:test';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { commandCostOf } from '../../../daemon/lib/context/command-cost.ts';
import { emptyFold, snapshotFold } from '../../../daemon/lib/context/fold-state.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { emptyTime, finishedTime, foldTime } from '../../../daemon/lib/time/fold.ts';
import { CATALOG } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';

/**
 * Time (a row beside the ferret) and Command cost (a run of a group) read the same events with two folds. For the same story a
 * command left running must have the same run time, and an end nobody recorded must be an unknown end in both.
 */
const both = (events: readonly ContextEvent[]) => {
  const time = emptyTime();
  foldTime(time, events);
  const closed = finishedTime(time, undefined, true).closedBeside;
  const context = emptyFold();
  foldEvents(context, events, CATALOG);
  const rows = commandCostOf(snapshotFold(context)).rows;
  return {
    time: closed.map(row => ({ ms: row.to - row.from, known: row.endKnown, failed: row.failed === true })),
    context: rows.map(row => ({ ms: row.totalMs, known: row.endUnknown === 0, failed: row.failed > 0 })),
  };
};
const started = (running: string, alsoRunning?: string[]): Scenario =>
  new Scenario()
    .person(0)
    .call(2, 'c1', 'exec', { command: 'build' })
    .result(3, 'c1', { running, ...(alsoRunning === undefined ? {} : { alsoRunning }) });
const poll = (s: Scenario, at: number, id: string, handle: string, result: object, extra: object = {}): Scenario =>
  s.call(at, id, 'write_stdin', { polls: handle, ...extra }).result(at + 1, id, result);

describe('the same story gives the same run time in Time and in Context', () => {
  const stories: [string, () => Scenario][] = [
    [
      'two sessions of one script: the run ends at the LAST, and failed if any failed',
      () =>
        poll(poll(started('s1', ['s2']), 10, 'p1', 's1', { ended: { failed: false } }), 20, 'p2', 's2', {
          ended: { failed: true },
        }),
    ],
    [
      'a poll that finds its command still running ends only itself',
      () => poll(poll(started('s1'), 10, 'p1', 's1', { running: 's1' }), 20, 'p2', 's1', { ended: { failed: false } }),
    ],
    [
      'a cell that became a session is the same command going on',
      () =>
        poll(poll(started('cell1'), 10, 'p1', 'cell1', { running: 'session7' }), 20, 'p2', 'session7', {
          ended: { failed: false },
        }),
    ],
    [
      'a poll that also starts a command: the polled one ended, the new one is a run of its own',
      () => {
        const base = poll(poll(started('s1'), 10, 'p1', 's1', { running: 's9' }), 20, 'p2', 's9', {
          ended: { failed: false },
        });
        const events = base.events.map(event =>
          event.kind === 'tool-call' && event.callId === 'p1'
            ? ({ ...event, starts: true, command: 'test' } as typeof event)
            : event,
        );
        return { events } as Scenario;
      },
    ],
    [
      'a call that polls two sessions judges each by itself',
      () =>
        started('s1', ['s2'])
          .call(10, 'p1', 'write_stdin', { polls: 's1', alsoPolls: ['s2'] })
          .result(11, 'p1', { running: 's2' }),
    ],
    ['a result cut short records no end', () => poll(started('s1'), 10, 'p1', 's1', { endUnrecorded: true })],
  ];
  for (const [name, story] of stories)
    test(name, () => {
      const { time, context } = both(story().events);
      const unknownAsZero = time.map(row => (row.known ? row : { ms: 0, known: false, failed: row.failed }));
      const byMs = (x: { ms: number }, y: { ms: number }) => x.ms - y.ms;
      expect([...context].sort(byMs)).toEqual([...unknownAsZero].sort(byMs));
    });
});

describe('Calls counts the same runs, and the same time, as Command cost', () => {
  const foreground = new Scenario()
    .person(0)
    .call(1, 'c1', 'exec', { command: 'test' })
    .result(31, 'c1')
    .call(40, 'c2', 'exec', { command: 'git' })
    .result(41, 'c2', { isError: true })
    .call(50, 'q', 'AskUserQuestion')
    .result(90, 'q');
  const stories: [string, () => Scenario][] = [
    ['calls that ended in the foreground, a failed one, and a question that is no run', () => foreground],
    [
      'a command left running and polled twice: one run, whatever its polls',
      () => poll(poll(started('s1'), 10, 'p1', 's1', { running: 's1' }), 20, 'p2', 's1', { ended: { failed: true } }),
    ],
    [
      'two sessions of one script are one run',
      () =>
        poll(poll(started('s1', ['s2']), 10, 'p1', 's1', { ended: { failed: false } }), 20, 'p2', 's2', {
          ended: { failed: false },
        }),
    ],
    ['a result cut short is a run with no end', () => poll(started('s1'), 10, 'p1', 's1', { endUnrecorded: true })],
    [
      'a poll that also starts a command and leaves nothing running is a run of its own, ending at its result',
      () => poll(started('s1'), 10, 'p1', 's1', { ended: { failed: false } }, { starts: true, command: 'test' }),
    ],
    [
      'a call that is cut short has no end, and a handle used again is a new command',
      () =>
        started('cell:1')
          .call(6, 'c2', 'exec', { command: 'test' })
          .result(7, 'c2', { running: 'cell:1' })
          .call(9, 'c3', 'exec', { command: 'git' })
          .result(10, 'c3', { endUnrecorded: true }),
    ],
    [
      "a script that polls a command that goes on and also runs another one that fails: ONE failure, the new run's",
      () => poll(started('s1'), 10, 'p1', 's1', { running: 's1', exitFailed: true }, { starts: true, command: 'test' }),
    ],
    [
      "a script whose polled command failed and whose own command ended: ONE failure, the polled one's",
      () =>
        poll(
          started('s1'),
          10,
          'p1',
          's1',
          { exitFailed: true, ended: { failed: true } },
          { starts: true, command: 'test' },
        ),
    ],
    [
      'a script that polls a wait and runs a test is a run of work, not of the wait it polled',
      () =>
        poll(
          new Scenario().person(0).call(2, 'c1', 'exec', { command: 'sleep' }).result(3, 'c1', { running: 's1' }),
          10,
          'p1',
          's1',
          { ended: { failed: false } },
          { starts: true, command: 'test' },
        ),
    ],
    [
      'a session that comes back in a call naming no poll is the same command, not a run',
      () => started('session:1').call(6, 'c2', 'exec', { command: 'git' }).result(7, 'c2', { running: 'session:1' }),
    ],
  ];
  for (const [name, story] of stories)
    test(name, () => {
      const time = emptyTime();
      foldTime(time, story().events);
      const { runs } = finishedTime(time, undefined, true);
      const mine = [...runs.tools.values()].reduce(
        (sum, tool) => ({
          runs: sum.runs + tool.calls,
          failed: sum.failed + tool.failed,
          ms: sum.ms + tool.sumMs,
          unknown: sum.unknown + tool.endUnknown,
        }),
        { runs: 0, failed: 0, ms: 0, unknown: 0 },
      );
      const context = emptyFold();
      foldEvents(context, story().events, CATALOG);
      // Calls leaves out the runs that only waited (a wait for CI, a sleep, waiting for a ferret): Time shows those
      const rows = commandCostOf(snapshotFold(context)).rows.filter(
        row => !['ci', 'sleep', 'ferret'].includes(row.group),
      );
      const theirs = rows.reduce(
        (sum, row) => ({
          runs: sum.runs + row.runs,
          failed: sum.failed + row.failed,
          ms: sum.ms + row.totalMs,
          unknown: sum.unknown + row.endUnknown,
        }),
        { runs: 0, failed: 0, ms: 0, unknown: 0 },
      );
      expect(mine).toEqual(theirs);
    });
});

describe('a command that ran in the background is ONE run of its whole length, as in Time', () => {
  test('from its call to the report that it ended, not the call that started it', () => {
    const events = new Scenario()
      .person(0)
      .call(1, 'b1', 'Bash', { command: 'build' })
      .result(2, 'b1', { background: 'task1' })
      .person(61, 'harness', { ended: { task: 'task1', failed: false } }).events;
    const time = emptyTime();
    foldTime(time, events);
    const { runs } = finishedTime(time, undefined, true);
    expect(runs.slow.map(run => [run.tool, run.group, run.ms])).toEqual([['Bash', 'build', 60_000]]);
    const context = emptyFold();
    foldEvents(context, events, CATALOG);
    expect(commandCostOf(snapshotFold(context)).rows.map(row => [row.group, row.runs, row.totalMs])).toEqual([
      ['build', 1, 60_000],
    ]);
  });
});

describe('a background command whose end was reported late is timed by what the report says', () => {
  test('a queued end written after a much later record still ends the run when it says so (3 s, not 596)', () => {
    const events = new Scenario()
      .person(0)
      .call(1, 'b1', 'Bash', { command: 'build' })
      .result(2, 'b1', { background: 'task1' })
      .person(596)
      .person(4, 'harness', { ended: { task: 'task1', failed: false, queued: true } }).events;
    const time = emptyTime();
    foldTime(time, events);
    const done = finishedTime(time, undefined, true);
    expect(done.runs.slow.map(run => run.ms)).toEqual([3_000]);
    // the bar Time draws is the same length: the page and the run agree
    expect(done.closedBeside.map(row => row.to - row.from)).toEqual([3_000]);
    const context = emptyFold();
    foldEvents(context, events, CATALOG);
    expect(commandCostOf(snapshotFold(context)).rows.map(row => [row.group, row.runs, row.totalMs])).toEqual([
      ['build', 1, 3_000],
    ]);
  });
});
