import { describe, expect, test } from 'bun:test';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { emptyTime, finishedTime, foldTime, type TimeFold } from '../../../daemon/lib/time/fold.ts';
import { boundSpans, MAX_SPANS, type Span } from '../../../daemon/lib/time/spans.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';

const fold = (events: readonly ContextEvent[], pages = 1): TimeFold => {
  const state = emptyTime();
  const size = Math.max(1, Math.ceil(events.length / pages));
  for (let at = 0; at < events.length; at += size) foldTime(state, events.slice(at, at + size));
  return state;
};
const finish = (state: TimeFold, now?: number, working = true) => finishedTime(state, now, working);
const wallOf = (state: TimeFold): number => (state.clock ?? 0) - (state.startedAt ?? 0);
const shape = (state: TimeFold): string[] =>
  state.spans.map(
    span =>
      `${span.kind}${span.waiting ? '*' : ''} ${String((span.from - T0) / 1_000)}-${String((span.to - T0) / 1_000)}`,
  );
const totalMs = (state: TimeFold): number => Object.values(state.totals).reduce((sum, ms) => sum + ms, 0);

describe('where one ferret’s time goes, each millisecond once', () => {
  test('a call, then a model request in flight, then a gap a person ended', () => {
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .reply(2)
          .call(3, 'a', 'Bash', { command: 'test' })
          .result(10, 'a')
          .reply(12)
          .person(100).events,
      ),
    );
    expect(shape(state)).toEqual(['model 0-3', 'build 3-10', 'model 10-12', 'idle* 12-100']);
    expect(totalMs(state)).toBe(wallOf(state));
    expect(wallOf(state)).toBe(100_000);
  });

  test('thinking and a try that failed say nothing about time: the same spans, whenever they stand', () => {
    const { events } = new Scenario().person(0).reply(2).person(50, 'ferret');
    const other = (seconds: number): ContextEvent => ({
      kind: 'other',
      at: new Date(T0 + seconds * 1_000).toISOString(),
      offset: 1,
      length: 1,
    });
    const between = events.flatMap((event, index) => [event, other(index * 10 + 20)]);
    const plain = finish(fold(events));
    const mixed = finish(fold([other(-5), ...between, other(400)]));
    expect([shape(mixed), mixed.clock, mixed.totals]).toEqual([shape(plain), plain.clock, plain.totals]);
  });

  test('of several calls at once the first one started is the one, until it ends, then the next still running', () => {
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .call(3, 'a', 'Bash', { command: 'build' })
          .call(5, 'b', 'Bash', { command: 'sleep' })
          .result(10, 'a')
          .result(20, 'b')
          .reply(22).events,
      ),
    );
    expect(shape(state)).toEqual(['model 0-3', 'build 3-10', 'sleep* 10-20', 'model 20-22']);
  });

  test('a gap is named by what ended it: a ferret’s message, a person, a background command, an open question', () => {
    const ferret = finish(fold(new Scenario().person(0).reply(2).person(50, 'ferret').events));
    expect(shape(ferret).at(-1)).toBe('ferret* 2-50');
    const person = finish(fold(new Scenario().person(0).reply(2).person(50).events));
    expect(shape(person).at(-1)).toBe('idle* 2-50');
    const question = finish(
      fold(new Scenario().person(0).call(1, 'q', 'AskUserQuestion').result(300, 'q').reply(302).events),
    );
    expect(shape(question)).toEqual(['model 0-1', 'you* 1-300', 'model 300-302']);
  });

  test('a command left running beside the ferret: its end names the gap, and it is never counted twice', () => {
    const events = new Scenario()
      .person(0)
      .call(3, 'bg', 'Bash', { command: 'build' })
      .result(4, 'bg', { background: 'h1' })
      .reply(6)
      .person(90, 'harness', { ended: { task: 'h1', failed: true } })
      .reply(92).events;
    const state = finish(fold(events));
    expect(shape(state)).toEqual(['model 0-3', 'build 3-4', 'model 4-6', 'build* 6-90', 'model 90-92']);
    expect(state.closedBeside).toEqual([
      expect.objectContaining({ kind: 'build', endKnown: true, failed: true, from: T0 + 3_000, to: T0 + 90_000 }),
    ]);
    expect(totalMs(state)).toBe(wallOf(state));
    // The same command whose end nobody recorded ends at the last event and says so.
    const open = finish(fold(events.slice(0, 4)));
    expect(open.closedBeside).toEqual([expect.objectContaining({ endKnown: false, to: T0 + 6_000 })]);
    expect(open.besideTotal).toBe(1);
  });

  test('a command Codex keeps running is ONE row beside from its first call to the poll that ended it; its polls wait in its kind', () => {
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .call(2, 'c1', 'exec', { command: 'build' })
          .result(12, 'c1', { running: 'cell1' })
          .call(13, 'c2', 'wait', { polls: 'cell1' })
          .result(60, 'c2', { running: 'cell1' })
          .call(61, 'c3', 'wait', { polls: 'cell1' })
          .result(90, 'c3', { ended: { failed: false } })
          .reply(92).events,
      ),
    );
    expect(shape(state)).toEqual([
      'model 0-2',
      'build 2-12',
      'model 12-13',
      'build 13-60',
      'model 60-61',
      'build 61-90',
      'model 90-92',
    ]);
    expect(state.closedBeside).toEqual([
      expect.objectContaining({ from: T0 + 2_000, to: T0 + 90_000, endKnown: true }),
    ]);
  });

  test('a failed call is marked, and its record is where the chat opens', () => {
    const state = finish(fold(new Scenario().person(0).call(1, 'a', 'Bash').result(5, 'a', { isError: true }).events));
    expect(state.spans.find(span => span.kind === 'command')).toMatchObject({
      failed: true,
      tool: 'Bash',
      offset: 200,
    });
  });

  test('a search is an ordinary command that is not waited on', () => {
    const state = finish(
      fold(new Scenario().person(0).call(1, 'a', 'Bash', { command: 'search' }).result(5, 'a').events),
    );
    expect(state.spans.find(span => span.tool === 'Bash')).toMatchObject({
      kind: 'command',
      waiting: false,
      command: 'search',
    });
  });

  test('a live ferret runs to now only while it is really running; an ended one stops at its last event', () => {
    const state = fold(new Scenario().person(0).reply(2).events);
    const now = T0 + 50_000;
    expect(wallOf(finish(state, now, true))).toBe(50_000);
    expect(shape(finish(state, now, true)).at(-1)).toBe('model 0-50');
    expect(shape(finish(state, now, false)).at(-1)).toBe('idle* 2-50');
    expect(wallOf(finish(state, undefined))).toBe(2_000);
  });

  test('calls the ferret did not make itself (a fork’s carried conversation) are left out, and the timeline starts at its own first event', () => {
    const scenario = new Scenario().person(0).call(1, 'old', 'Bash').result(500, 'old').person(1_000).reply(1_005);
    const state = emptyTime();
    state.spendFromOffset = 400;
    foldTime(state, scenario.events);
    expect(state.startedAt).toBe(T0 + 1_000_000);
    expect(shape(finish(state))).toEqual(['model 1000-1005']);
    expect(wallOf(state)).toBe(5_000);
  });
});

describe('clocks that run out of order never make time run backwards', () => {
  const times = [0, 5, 3, 3, 3, 9, 1, 12, 12, 7, 20, 20, 19, 40];
  const scenario = (order: readonly number[]): ContextEvent[] => {
    const s = new Scenario();
    order.forEach((seconds, index) => {
      if (index % 4 === 0) s.person(seconds);
      else if (index % 4 === 1) s.call(seconds, `c${String(index)}`, 'Bash', { command: 'test' });
      else if (index % 4 === 2) s.result(seconds, `c${String(index - 1)}`);
      else s.reply(seconds);
    });
    return s.events;
  };

  test('shuffled and equal times: no span is negative, spans touch, and the totals are the whole', () => {
    let seed = 7;
    const random = (): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    for (let round = 0; round < 60; round += 1) {
      const order = [...times].sort(() => random() - 0.5);
      const state = finish(fold(scenario(order)));
      expect(state.spans.every(span => span.to > span.from)).toBe(true);
      for (const [index, span] of state.spans.slice(1).entries())
        expect(span.from).toBe((state.spans[index] as Span).to);
      expect(totalMs(state)).toBe(wallOf(state));
    }
  });

  test('every record at one instant is no time at all, and nothing is lost', () => {
    const state = finish(fold(scenario(times.map(() => 5))));
    expect(state.spans).toEqual([]);
    expect(wallOf(state)).toBe(0);
  });
});

describe('reading on', () => {
  const events = new Scenario()
    .person(0)
    .reply(2)
    .call(3, 'a', 'Bash', { command: 'build' })
    .result(4, 'a', { background: 'h' })
    .call(5, 'b', 'Bash', { command: 'sleep' })
    .result(65, 'b')
    .reply(66)
    .person(70, 'harness', { ended: { task: 'h', failed: false } })
    .reply(72)
    .call(73, 'c', 'AskUserQuestion')
    .result(500, 'c')
    .person(600, 'ferret').events;

  test('a read cut at any page boundary gives the answer one read gives', () => {
    const whole = JSON.stringify(finish(fold(events)));
    for (let pages = 2; pages <= events.length; pages += 1)
      expect(JSON.stringify(finish(fold(events, pages)))).toBe(whole);
  });

  test('carrying a copy to its end leaves the fold to be read on', () => {
    const state = fold(events.slice(0, 5));
    const before = JSON.stringify(state);
    finish(state, T0 + 999_000);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('a very long file is bounded', () => {
  test('past 6,000 spans the shortest neighbours of one kind are folded, and the totals stay exact', () => {
    const s = new Scenario().person(0);
    for (let n = 0; n < 9_000; n += 1) {
      s.call(1 + n * 2, `c${String(n)}`, 'Bash', { command: n % 2 === 0 ? 'test' : 'git' }).result(
        2 + n * 2,
        `c${String(n)}`,
      );
    }
    const state = fold(s.events, 30);
    expect(state.spans.length).toBeLessThanOrEqual(MAX_SPANS);
    expect(state.spans.some(span => span.folded !== undefined)).toBe(true);
    expect(totalMs(finish(state))).toBe(wallOf(state));
    // Alternating kinds leave nothing of one kind next to its own: the cut still holds.
    const bounded = boundSpans(
      Array.from(
        { length: 7_000 },
        (_, n) => ({ kind: n % 2 === 0 ? 'build' : 'command', waiting: false, from: n, to: n + 1 }) as Span,
      ),
    );
    expect(bounded.length).toBeLessThanOrEqual(MAX_SPANS);
    expect(bounded.at(-1)).toMatchObject({ from: 6_999, to: 7_000 });
    expect(bounded.reduce((sum, span) => sum + span.to - span.from, 0)).toBe(7_000);
  });
});

describe('turns are counted as Context counts them', () => {
  test('the same events give the same turn numbers', () => {
    const events = new Scenario()
      .person(0)
      .reply(2)
      .reply(3)
      .call(4, 'a', 'Bash')
      .result(5, 'a')
      .reply(6)
      .person(100)
      .reply(102).events;
    const context = emptyFold();
    foldEvents(context, events, CATALOG);
    const state = fold(events);
    expect(state.turn).toBe(context.totals.turns);
  });
});

describe('what a harness message, a call that never answered and a repeated end report do to the lane', () => {
  test('a harness message that ends nothing we know no longer turns the whole gap into model time', () => {
    const state = finish(fold(new Scenario().person(0).reply(2).person(3_600, 'harness').reply(3_605).events));
    expect(shape(state)).toEqual(['model 0-2', 'none* 2-3600', 'model 3600-3605']);
    // an end report of a task nobody started is the same: it ends nothing
    const unknown = finish(
      fold(
        new Scenario()
          .person(0)
          .reply(2)
          .person(3_600, 'harness', { ended: { task: 'zz', failed: false } })
          .reply(3_605).events,
      ),
    );
    expect(shape(unknown)).toEqual(['model 0-2', 'none* 2-3600', 'model 3600-3605']);
  });

  test('a line the harness wrote in the model’s name is no reply: the hours before it are not model time', () => {
    const scenario = new Scenario().person(0).call(1, 'a', 'Bash').result(2, 'a');
    scenario.events.push({
      kind: 'message',
      at: new Date(T0 + 12_000_000).toISOString(),
      offset: 900,
      length: 10,
      role: 'assistant',
      bytes: 10,
      harness: true,
    } as ContextEvent);
    const state = finish(fold(scenario.events));
    expect(shape(state)).toEqual(['model 0-1', 'command 1-2', 'none* 2-12000']);
  });

  test('with a call open a harness message changes nothing', () => {
    const state = finish(
      fold(new Scenario().person(0).call(1, 'a', 'Bash').person(5, 'harness').result(9, 'a').events),
    );
    expect(shape(state)).toEqual(['model 0-1', 'command 1-9']);
  });

  test('a call whose result never came ends at the last event before the next turn or person', () => {
    const state = finish(
      fold(new Scenario().person(0).call(2, 'a', 'Bash', { command: 'build' }).person(100).reply(4_005).events),
    );
    expect(shape(state)).toEqual(['model 0-2', 'idle* 2-100', 'model 100-4005']);
    expect(state.totals['build|0']).toBeUndefined();
  });

  test('a Codex command still running when the turn ends moves beside, its end not known', () => {
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .call(2, 'c1', 'exec', { command: 'build' })
          .result(12, 'c1', { running: 'cell1' })
          .person(500).events,
      ),
    );
    expect(shape(state)).toEqual(['model 0-2', 'build 2-12', 'idle* 12-500']);
    expect(state.closedBeside).toEqual([
      expect.objectContaining({ kind: 'build', from: T0 + 2_000, to: T0 + 12_000, endKnown: false }),
    ]);
    // a poll that finds it ended later still closes it, and says when
    const later = finish(
      fold(
        new Scenario()
          .person(0)
          .call(2, 'c1', 'exec', { command: 'build' })
          .result(12, 'c1', { running: 'cell1' })
          .person(500)
          .call(510, 'c2', 'wait', { polls: 'cell1' })
          .result(520, 'c2', { ended: { failed: false } }).events,
      ),
    );
    expect(later.closedBeside).toEqual([expect.objectContaining({ endKnown: true, to: T0 + 520_000 })]);
  });

  test('the same end reported twice (an attachment, then a message) counts once, at the first', () => {
    const end = { ended: { task: 'h', failed: false } };
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .call(3, 'a', 'Bash', { command: 'build' })
          .result(4, 'a', { background: 'h' })
          .reply(6)
          .person(90, 'harness', end)
          .reply(92)
          .person(95, 'harness', end)
          .reply(96).events,
      ),
    );
    expect(shape(state)).toEqual([
      'model 0-3',
      'build 3-4',
      'model 4-6',
      'build* 6-90',
      'model 90-92',
      'none* 92-95',
      'model 95-96',
    ]);
    expect(state.besideTotal).toBe(1);
  });

  test('an end queued while the harness was busy only closes the command beside: the model keeps its time and no turn opens', () => {
    const queued = { ended: { task: 'h', failed: true, queued: true as const } };
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .call(1, 'a', 'Bash', { command: 'build' })
          .result(2, 'a', { background: 'h' })
          .reply(5)
          .person(8, 'person', queued)
          .reply(12)
          .person(15, 'person', queued).events,
      ),
    );
    expect(shape(state)).toEqual(['model 0-1', 'build 1-2', 'model 2-12', 'none* 12-15']);
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: true, failed: true, to: T0 + 8_000 })]);
  });

  test('an end report while a call is open closes the command beside and leaves the main lane alone', () => {
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .call(1, 'bg', 'Bash', { command: 'build' })
          .result(2, 'bg', { background: 'h' })
          .call(3, 'b', 'Bash')
          .person(10, 'harness', { ended: { task: 'h', failed: false } })
          .result(20, 'b').events,
      ),
    );
    expect(shape(state)).toEqual(['model 0-1', 'build 1-2', 'model 2-3', 'command 3-20']);
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: true, to: T0 + 10_000 })]);
  });
});

describe('the main lane, over many made-up orders of events', () => {
  /** A small seeded generator, so a failure names its seed. */
  const generator = (seed: number) => {
    let state = seed;
    return (n: number): number => {
      state = (state * 48_271) % 2_147_483_647;
      return state % n;
    };
  };

  test('has no hole and no overlap, its kinds add to the wall, and no span crosses a turn start', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const pick = generator(seed);
      const s = new Scenario();
      const starts: number[] = [];
      let clock = 0;
      let open = 0;
      let bg = 0;
      for (let n = 0; n < 40; n += 1) {
        clock += pick(4) === 0 ? -pick(5) : pick(30);
        switch (pick(10)) {
          case 0:
            s.person(clock, pick(3) === 0 ? 'ferret' : 'person');
            starts.push(clock);
            break;
          case 1:
            s.reply(clock);
            break;
          case 2:
            open += 1;
            s.call(clock, `c${String(open)}`, pick(5) === 0 ? 'AskUserQuestion' : 'Bash', {
              command: ['build', 'ci', 'sleep', 'ferret', undefined][pick(5)],
            });
            break;
          case 3: {
            const id = `c${String(1 + pick(Math.max(1, open)))}`;
            const background = pick(3) === 0;
            if (background) bg += 1;
            s.result(clock, id, background ? { background: `h${String(bg)}` } : {});
            break;
          }
          case 4:
            s.person(
              clock,
              'harness',
              pick(2) === 0 ? { ended: { task: `h${String(1 + pick(Math.max(1, bg)))}`, failed: false } } : {},
            );
            break;
          case 5:
            s.events.push({
              kind: 'turn',
              state: 'started',
              at: new Date(T0 + clock * 1_000).toISOString(),
              offset: 1_000 + n,
              length: 1,
            });
            starts.push(clock);
            break;
          case 6:
            s.events.push({
              kind: 'turn',
              state: pick(2) === 0 ? 'completed' : 'aborted',
              at: new Date(T0 + clock * 1_000).toISOString(),
              offset: 2_000 + n,
              length: 1,
            });
            break;
          default:
            s.reply(clock);
        }
      }
      const state = finish(fold(s.events, 1 + pick(5)));
      const where = `seed ${String(seed)}`;
      expect(
        state.spans.every(span => span.to > span.from),
        where,
      ).toBe(true);
      for (const [index, span] of state.spans.slice(1).entries())
        expect(span.from, where).toBe((state.spans[index] as Span).to);
      expect(totalMs(state), where).toBe(wallOf(state));
      // a turn starts at the latest time seen so far, whatever its own stamp says
      let high = Number.NEGATIVE_INFINITY;
      const cut = new Set<number>();
      for (const event of s.events) {
        high = Math.max(high, Date.parse(event.at ?? '') - T0);
        if (
          (event.kind === 'turn' && event.state === 'started') ||
          (event.kind === 'message' && event.from !== 'harness' && event.from !== undefined)
        )
          cut.add(high);
      }
      for (const at of cut)
        expect(
          state.spans.some(span => span.from - T0 < at && at < span.to - T0),
          `${where}: a span crosses ${String(at)}`,
        ).toBe(false);
    }
  });
});

describe('what the fold keeps and what it ignores', () => {
  test('keeps the longest of more than 1,200 closed background commands, counting all of them', () => {
    const s = new Scenario().person(0);
    for (let n = 0; n < 1_210; n += 1)
      s.call(n, `c${String(n)}`, 'exec', { command: 'build' })
        .result(n, `c${String(n)}`, { running: `h${String(n)}` })
        .call(n, `p${String(n)}`, 'write_stdin', { polls: `h${String(n)}` })
        .result(n + (n % 7) + 1, `p${String(n)}`, { ended: { failed: false } });
    const state = fold(s.events);
    expect(state.besideTotal).toBe(1_210);
    expect(state.closedBeside.length).toBeLessThanOrEqual(1_200);
  });

  test('a request seen twice with the same running total opens one turn; a changed total is a new request', () => {
    const state = fold(
      new Scenario()
        .person(0)
        .reply(2, { sessionTotal: 100 })
        .reply(3, { sessionTotal: 100 })
        .reply(4, { sessionTotal: 200 }).events,
    );
    expect(state.sessionTotal).toBe(200);
  });

  test('a compaction opens a turn when none is open, and a settings record changes nothing', () => {
    const events = [
      { kind: 'compaction', at: new Date(T0 + 1_000).toISOString(), offset: 100, length: 10 },
      { kind: 'settings', at: new Date(T0 + 2_000).toISOString(), offset: 200, length: 10, settings: {} },
    ] as unknown as ContextEvent[];
    const state = fold(events);
    expect(state.turn).toBe(1);
    expect(state.spans).toHaveLength(0);
  });
});

describe('a Codex command left running goes beside, followed by all its handles', () => {
  /** A script that starts a build and hands it back, running under the given handles. */
  const started = (running: string, alsoRunning?: string[]): Scenario =>
    new Scenario()
      .person(0)
      .call(2, 'c1', 'exec', { command: 'build' })
      .result(3, 'c1', { running, ...(alsoRunning === undefined ? {} : { alsoRunning }) });
  const poll = (s: Scenario, at: number, id: string, handle: string, result: object, extra: object = {}): Scenario =>
    s.call(at, id, 'write_stdin', { polls: handle, ...extra }).result(at + 1, id, result);

  test('A and B. the call ends where it handed the command back; a poll waits in the kind of its command; model time stays model', () => {
    const state = finish(fold(poll(started('s1'), 10, 'p1', 's1', { ended: { failed: false } }).reply(20).events));
    expect(shape(state)).toEqual(['model 0-2', 'build 2-3', 'model 3-10', 'build 10-11', 'model 11-20']);
    expect(state.closedBeside).toEqual([
      expect.objectContaining({ kind: 'build', from: T0 + 2_000, to: T0 + 11_000, endKnown: true }),
    ]);
  });

  test('B. a poll of a command nobody started here is plain command time', () => {
    const state = finish(fold(poll(new Scenario().person(0), 10, 'p1', 'zz', { ended: { failed: false } }).events));
    expect(shape(state)).toEqual(['model 0-10', 'command 10-11']);
  });

  test('1. the row holds a set of handles and closes when its last one ended, once', () => {
    const first = poll(started('s1', ['s2']), 10, 'p1', 's1', { ended: { failed: false } });
    expect(finish(fold(first.events)).closedBeside).toEqual([
      expect.objectContaining({ endKnown: false, to: T0 + 11_000 }),
    ]);
    const state = finish(fold(poll(first, 20, 'p2', 's2', { ended: { failed: true } }).events));
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: true, failed: true, to: T0 + 21_000 })]);
    expect(state.besideTotal).toBe(1);
  });

  test('2a. a poll that finds its handle still running only ends itself', () => {
    const state = finish(
      fold(
        poll(poll(started('s1'), 10, 'p1', 's1', { running: 's1' }), 20, 'p2', 's1', { ended: { failed: false } })
          .events,
      ),
    );
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: true, to: T0 + 21_000 })]);
  });

  test('2b and E. an end not recorded is not guessed and not drawn to the end of the file: it ends at the last event that spoke of it', () => {
    const state = finish(fold(poll(started('s1'), 10, 'p1', 's1', { endUnrecorded: true }).person(500).events));
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: false, to: T0 + 11_000 })]);
  });

  test('2c. a command that moved (a cell became a session) goes on under its new handle', () => {
    const moved = poll(started('cell1'), 10, 'p1', 'cell1', { running: 'session7' });
    expect(finish(fold(moved.events)).closedBeside).toEqual([expect.objectContaining({ endKnown: false })]);
    const state = finish(fold(poll(moved, 20, 'p2', 'session7', { ended: { failed: false } }).events));
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: true, to: T0 + 21_000 })]);
    expect(state.besideTotal).toBe(1);
  });

  test('2d. a poll that also starts commands: the polled handle ended, the new ones are a run of the call’s own', () => {
    const state = finish(
      fold(
        poll(poll(started('s1'), 10, 'p1', 's1', { running: 's9' }, {}), 20, 'p2', 's9', {
          ended: { failed: false },
        }).events.map(event =>
          event.kind === 'tool-call' && event.callId === 'p1'
            ? ({ ...event, starts: true, command: 'test' } as typeof event)
            : event,
        ),
      ),
    );
    expect(state.closedBeside).toHaveLength(2);
    expect(state.closedBeside).toContainEqual(
      expect.objectContaining({ kind: 'build', endKnown: true, to: T0 + 11_000 }),
    );
    expect(state.closedBeside).toContainEqual(
      expect.objectContaining({ kind: 'build', from: T0 + 10_000, endKnown: true, to: T0 + 21_000 }),
    );
  });

  test('3 and D. a failed exit sticks to the row even while others still run', () => {
    const state = finish(
      fold(
        poll(poll(started('s1', ['s2']), 10, 'p1', 's1', { running: 's2', exitFailed: true }), 20, 'p2', 's2', {
          ended: { failed: false },
        }).events,
      ),
    );
    expect(state.closedBeside).toEqual([expect.objectContaining({ failed: true, endKnown: true })]);
  });

  test('alsoPolls. a poll naming several sessions judges each by the same rule, and waits in the kind of the first it knows', () => {
    const state = finish(
      fold(
        started('s1', ['s2'])
          .call(10, 'p1', 'write_stdin', { polls: 'zz', alsoPolls: ['s1', 's2'] })
          .result(11, 'p1', { ended: { failed: false } })
          .reply(20).events,
      ),
    );
    expect(shape(state)).toEqual(['model 0-2', 'build 2-3', 'model 3-10', 'build 10-11', 'model 11-20']);
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: true, to: T0 + 11_000 })]);
    expect(state.besideTotal).toBe(1);
  });

  test('alsoPolls. one result that keeps one of two polled sessions running ends only the other', () => {
    const state = finish(
      fold(
        started('s1', ['s2'])
          .call(10, 'p1', 'write_stdin', { polls: 's1', alsoPolls: ['s2'] })
          .result(11, 'p1', { running: 's2' }).events,
      ),
    );
    expect(state.closedBeside).toEqual([expect.objectContaining({ endKnown: false, to: T0 + 11_000 })]);
    expect(state.besideTotal).toBe(1);
  });

  test('a command with two sessions, neither ended, is ONE row at the end of the file', () => {
    const state = finish(fold(started('s1', ['s2']).reply(20).events));
    expect(state.closedBeside).toHaveLength(1);
    expect(state.besideTotal).toBe(1);
  });

  test('a failed command is one failure: its row, not also the poll that heard it and not also the call that handed it back', () => {
    const polled = finish(fold(poll(started('s1'), 10, 'p1', 's1', { ended: { failed: true } }).events));
    expect(polled.closedBeside).toEqual([expect.objectContaining({ failed: true })]);
    expect(polled.spans.filter(span => span.failed === true)).toHaveLength(0);
    const handedBack = finish(
      fold(
        started('s1').events.map(
          event => (event.kind === 'tool-result' ? { ...event, exitFailed: true } : event) as typeof event,
        ),
      ),
    );
    expect(handedBack.closedBeside).toEqual([expect.objectContaining({ failed: true })]);
    expect(handedBack.spans.filter(span => span.failed === true)).toHaveLength(0);
  });

  test('a live handle that comes back in the result of a call naming no poll is the same command: its row goes on, nothing is overwritten', () => {
    const base = started('session:1')
      .call(10, 'c2', 'exec', { command: 'git' })
      .result(12, 'c2', { running: 'session:1', alsoRunning: ['session:5'] });
    const state = finish(fold(base.events));
    // s1 stays the first call's build row (from 2 s, spoken of again at 12 s); only s5, which nobody held, is a row of the new call
    expect(state.closedBeside).toHaveLength(2);
    expect(state.closedBeside).toContainEqual(
      expect.objectContaining({ kind: 'build', from: T0 + 2_000, to: T0 + 12_000 }),
    );
    expect(state.closedBeside).toContainEqual(expect.objectContaining({ kind: 'command', from: T0 + 10_000 }));
    // the same command coming back FAILED marks the row it went on in
    const failed = new Scenario()
      .person(0)
      .call(2, 'c1', 'exec', { command: 'build' })
      .result(3, 'c1', { running: 'session:1' })
      .call(10, 'c2', 'exec', { command: 'git' })
      .result(12, 'c2', { running: 'session:1', exitFailed: true });
    expect(finish(fold(failed.events)).closedBeside.map(row => row.failed)).toEqual([true]);
    const ended = finish(fold(poll(base, 20, 'p1', 'session:1', { ended: { failed: false } }).events));
    expect(ended.closedBeside).toContainEqual(
      expect.objectContaining({ kind: 'build', endKnown: true, to: T0 + 21_000 }),
    );
  });

  test('every failure is marked exactly once: on its row beside when it was put there, else on the main span that heard it', () => {
    const marks = (events: ContextEvent[]): number => {
      const state = finish(fold(events));
      return (
        state.spans.filter(span => span.failed === true).length +
        state.closedBeside.filter(row => row.failed === true).length
      );
    };
    // a failed poll of a command we do not know: its own main span
    const unknown = finish(fold(poll(new Scenario().person(0), 10, 'p1', 'zz', { ended: { failed: true } }).events));
    expect(unknown.spans.filter(span => span.failed === true)).toHaveLength(1);
    // a failed result of a call naming no poll that carries a handle a row holds (a poll through a variable): that row
    const variable = finish(
      fold(
        started('s1').call(10, 'c2', 'exec', { command: 'git' }).result(12, 'c2', { running: 's1', exitFailed: true })
          .events,
      ),
    );
    expect(variable.spans.filter(span => span.failed === true)).toHaveLength(0);
    expect(variable.closedBeside.filter(row => row.failed === true)).toHaveLength(1);
    // a failed poll of a known command: the row, not also the poll
    expect(marks(poll(started('s1'), 10, 'p1', 's1', { ended: { failed: true } }).events)).toBe(1);
    // five failed commands and three failed polls of unknown ones are eight marks
    const s = new Scenario().person(0);
    for (let n = 0; n < 5; n += 1) {
      s.call(2 * n, `c${String(n)}`, 'exec', { command: 'build' }).result(2 * n, `c${String(n)}`, {
        running: `k${String(n)}`,
      });
      poll(s, 2 * n + 1, `p${String(n)}`, `k${String(n)}`, { ended: { failed: true } });
    }
    for (let n = 0; n < 3; n += 1) poll(s, 20 + n * 2, `u${String(n)}`, `zz${String(n)}`, { ended: { failed: true } });
    expect(marks(s.events)).toBe(8);
  });

  test('one poll names two commands, one failed and is gone, the other still runs: the failure is marked once, on the one that failed', () => {
    const state = finish(
      fold(
        new Scenario()
          .person(0)
          .call(1, 'c1', 'exec', { command: 'build' })
          .result(1, 'c1', { running: 's1' })
          .call(2, 'c2', 'exec', { command: 'ci' })
          .result(2, 'c2', { running: 's2' })
          .call(10, 'p1', 'write_stdin', { polls: 's1', alsoPolls: ['s2'] })
          .result(11, 'p1', { running: 's2', exitFailed: true }).events,
      ),
    );
    expect(state.closedBeside).toHaveLength(2);
    expect(state.closedBeside.find(row => row.kind === 'build')).toMatchObject({ failed: true, endKnown: true });
    expect(state.closedBeside.find(row => row.kind === 'ci')?.failed).toBeUndefined();
    expect(state.spans.filter(span => span.failed === true)).toHaveLength(0);
  });

  test('5. handles are bounded per row and overall; the oldest are dropped, their end not known', () => {
    const many = Array.from({ length: 40 }, (_, n) => `h${String(n)}`);
    const one = fold(started('h0', many.slice(1)).events);
    expect(Math.max(...[...one.openBeside.values()].map(row => row.handles?.length ?? 0))).toBeLessThanOrEqual(32);
    const scenario = new Scenario().person(0);
    for (let n = 0; n < 700; n += 1)
      scenario
        .call(1 + n, `c${String(n)}`, 'exec', { command: 'build' })
        .result(1 + n, `c${String(n)}`, { running: `x${String(n)}` });
    const state = fold(scenario.events);
    expect(state.openBeside.size).toBeLessThanOrEqual(512);
    expect(totalMs(finish(state))).toBe(wallOf(finish(state)));
  });
});

describe('handles that move, multiply and never end', () => {
  const generator = (seed: number) => {
    let state = seed;
    return (n: number): number => {
      state = (state * 48_271) % 2_147_483_647;
      return state % n;
    };
  };

  test('leave no hole, no overlap, no call open for ever, and sums that equal the wall', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const pick = generator(seed);
      const s = new Scenario().person(0);
      let clock = 0;
      const handle = (): string => `h${String(pick(7))}`;
      for (let n = 0; n < 40; n += 1) {
        clock += pick(20);
        switch (pick(8)) {
          case 0:
            s.person(clock);
            break;
          case 1:
            s.call(clock, `e${String(n)}`, 'exec', { command: ['build', 'ci', 'sleep', undefined][pick(4)] });
            s.result(clock + pick(3), `e${String(n)}`, {
              ...(pick(4) === 0 ? {} : { running: handle() }),
              ...(pick(3) === 0 ? { alsoRunning: [handle(), handle()] } : {}),
              ...(pick(5) === 0 ? { exitFailed: true } : {}),
            });
            break;
          case 2:
          case 3: {
            const polled = handle();
            s.call(clock, `p${String(n)}`, 'write_stdin', {
              polls: polled,
              ...(pick(4) === 0 ? { alsoPolls: [handle()] } : {}),
              ...(pick(3) === 0 ? { starts: true } : {}),
            });
            const outcome = pick(6);
            s.result(clock + pick(5), `p${String(n)}`, {
              ...(outcome === 0 ? { running: polled } : {}),
              ...(outcome === 1 ? { running: handle(), alsoRunning: [handle()] } : {}),
              ...(outcome === 2 ? { ended: { failed: pick(2) === 0 } } : {}),
              ...(outcome === 3 ? { endUnrecorded: true } : {}),
              ...(outcome === 4 ? { running: handle(), exitFailed: true } : {}),
            });
            break;
          }
          case 4:
            s.events.push({
              kind: 'turn',
              state: 'started',
              at: new Date(T0 + clock * 1_000).toISOString(),
              offset: 5_000 + n,
              length: 1,
            } as ContextEvent);
            break;
          default:
            s.reply(clock);
        }
      }
      const where = `seed ${String(seed)}`;
      const state = fold(s.events, 1 + pick(5));
      expect(state.openBeside.size, where).toBeLessThanOrEqual(512);
      const done = finish(state);
      for (const [index, span] of done.spans.slice(1).entries())
        expect(span.from, where).toBe((done.spans[index] as Span).to);
      expect(totalMs(done), where).toBe(wallOf(done));
      for (const row of done.closedBeside) expect(row.to, where).toBeGreaterThanOrEqual(row.from);
      const failedResults = s.events.filter(
        event =>
          event.kind === 'tool-result' && (event.isError || event.ended?.failed === true || event.exitFailed === true),
      ).length;
      const marked =
        done.spans.filter(span => span.failed === true).length +
        done.closedBeside.filter(row => row.failed === true).length;
      expect(marked, where).toBeLessThanOrEqual(failedResults);
      // the next person closes whatever never ended: nothing stays open for ever
      const after = fold([
        ...s.events,
        ...new Scenario().person(clock + 10_000).events.map(event => ({ ...event, offset: 90_000 })),
      ]);
      expect(after.calls, where).toHaveLength(0);
    }
  });
});

describe('names a transcript chose are names like any other', () => {
  test('a tool called constructor and handles called __proto__ and toString fold, and nothing leaks onto Object.prototype', () => {
    const base = new Scenario()
      .person(0)
      .call(1, 'c1', 'constructor', { command: 'test' })
      .result(5, 'c1')
      .call(6, 'c2', 'exec', { command: 'build' })
      .result(7, 'c2', { running: '__proto__', alsoRunning: ['toString'] });
    const ended = base
      .call(20, 'p1', 'write_stdin', { polls: '__proto__' })
      .result(30, 'p1', { ended: { failed: false } })
      .call(31, 'p2', 'write_stdin', { polls: 'toString' })
      .result(32, 'p2', { ended: { failed: false } });
    const state = finish(fold(ended.events));
    expect([...state.runs.tools.keys()].sort()).toEqual(['constructor', 'exec']);
    expect(state.runs.tools.get('constructor')).toMatchObject({ calls: 1, sumMs: 4_000 });
    expect(state.closedBeside.map(row => row.endKnown)).toEqual([true]);
    expect(state.openBeside.size).toBe(0);
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as Record<string, unknown>).toString).toBe(Object.prototype.toString);
  });
});

describe('a background command whose end report was queued', () => {
  test('is drawn as long as the report says (3 s), not as far as the record it was written beside (596 s); the main lane is the same', () => {
    const events = new Scenario()
      .person(0)
      .call(1, 'b1', 'Bash', { command: 'build' })
      .result(2, 'b1', { background: 'task1' })
      .person(596)
      // queued while the harness was busy: it carries the end's own time (4 s) and is written after a much later record
      .person(4, 'harness', { ended: { task: 'task1', failed: false, queued: true } }).events;
    const state = finish(fold(events));
    expect(state.closedBeside.map(row => [row.from - T0, row.to - T0, row.endKnown])).toEqual([[1_000, 4_000, true]]);
    expect(shape(state)).toEqual(['model 0-1', 'build 1-2', 'idle* 2-596']);
    expect(totalMs(state)).toBe(wallOf(state));
  });
});
