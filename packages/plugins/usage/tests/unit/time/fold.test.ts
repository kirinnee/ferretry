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

  test('a command Codex keeps running is ONE command from its first call to the poll that ended it', () => {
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
    expect(shape(state)).toEqual(['model 0-2', 'build 2-90', 'model 90-92']);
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
    expect(shape(finish(state, now, false)).at(-1)).toBe('none* 2-50');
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
