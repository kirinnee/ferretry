import { describe, expect, test } from 'bun:test';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { emptyStats, type WatchSpec } from '../../contract/index.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import { endFacts, endLine, endMessage, toldToBoard } from '../../daemon/lib/watch/window-end.ts';
import { WindowEndStore } from '../../daemon/lib/watch/window-end-store.ts';
import { type BoardTold, BOARD_WAIT_MS, type WindowBoard, WindowEnds } from '../../daemon/lib/watch/window-ends.ts';
import { windowBoard } from '../../daemon/lib/watch/window-board.ts';
import { spec, T0, timerRig } from '../support/watch-rig.ts';

const MIN = 60_000;
const at = (ms: number) => instantFromEpochMs(ms);
const until = (ms: number): WatchSpec => spec({ window: { until: new Date(ms).toISOString() } });

describe('endFacts: Part D read at the moment a watch ends', () => {
  const window = until(T0 + 100 * MIN);
  const stats = (checks: number, wakes = 0) => ({ ...emptyStats(at(T0)), checks, wakes });

  test('79 of 100 expected checks does not prove, and 80 of 100 does', () => {
    expect(endFacts(window, at(T0 + 100 * MIN), stats(79))).toEqual({
      state: 'passed-quiet',
      canProve: false,
      checks: 79,
      wakes: 0,
      expected: 100,
    });
    expect(endFacts(window, at(T0 + 100 * MIN), stats(80))?.canProve).toBe(true);
  });

  test('a wake in the window never proves, however many checks ran', () => {
    const facts = endFacts(window, at(T0 + 100 * MIN), stats(100, 1));
    expect(facts).toMatchObject({ state: 'passed-with-wakes', canProve: false, wakes: 1 });
  });

  test('a watch stopped before its window ended never proves, a stop after it only tidies up', () => {
    const early = { ...stats(100), stoppedAt: at(T0 + 50 * MIN) };
    const late = { ...stats(100), stoppedAt: at(T0 + 101 * MIN) };
    expect(endFacts(window, at(T0 + 50 * MIN), early)).toMatchObject({ state: 'stopped', canProve: false });
    expect(endFacts(window, at(T0 + 101 * MIN), late)).toMatchObject({ state: 'passed-quiet', canProve: true });
  });

  test('a window that has not passed has not ended', () => {
    expect(endFacts(window, at(T0 + 99 * MIN), stats(99))).toBeUndefined();
  });

  test('the board is told the four facts and nothing else (its schema is strict)', () => {
    const facts = endFacts(window, at(T0 + 100 * MIN), stats(100, 2))!;
    expect(Object.keys(toldToBoard(facts)).sort()).toEqual(['canProve', 'checks', 'expected', 'state']);
  });
});

describe('what the lead is told', () => {
  const quiet = { state: 'passed-quiet', canProve: true, checks: 80, wakes: 0, expected: 100 } as const;

  test('each ending has its own sentence, with the counts and the board words', () => {
    expect(endLine(quiet, '&F1 is proven.')).toBe(
      'the window passed quiet (80 of 100 expected checks). &F1 is proven.',
    );
    expect(endLine({ ...quiet, state: 'passed-with-wakes', wakes: 1 }, 'x')).toContain('after 1 wake (80 of 100');
    expect(endLine({ ...quiet, state: 'passed-with-wakes', wakes: 3 }, 'x')).toContain('after 3 wakes');
    expect(endLine({ ...quiet, state: 'stopped', checks: 1 }, 'x')).toBe('the watch was stopped after 1 check. x');
    expect(endMessage('F2', quiet, 'ok')).toStartWith('Watch F2: the window passed quiet');
  });
});

/** A window the timer ends: three ticks of a one-minute cadence. */
const endedRig = async (options: { window?: WatchSpec } = {}) => {
  const r = await timerRig();
  await r.start('F2', options.window ?? until(T0 + 3 * MIN), true);
  for (let step = 0; step < 3; step += 1) {
    await r.fire();
    r.time.advance(MIN);
  }
  return r;
};

const endRows = (r: Awaited<ReturnType<typeof timerRig>>) =>
  r.db.rows<Record<string, unknown>>('SELECT * FROM window_ends ORDER BY task');

describe('the timer ends a window and keeps how it ended', () => {
  test('a watch with a window ends when the window passes, and the row holds the facts the board will be told', async () => {
    const r = await endedRig();
    await r.fire();
    expect((await r.store.get('F2'))?.state).toBe('ended');
    expect(endRows(r)).toEqual([
      expect.objectContaining({
        task: 'F2',
        generation: 1,
        lead: 'fy-lead',
        state: 'passed-quiet',
        can_prove: 1,
        checks: 3,
        expected: 3,
        notify: 1,
        board_reason: null,
      }),
    ]);
  });

  test('a window that still has time left, with no tick left to run, is not ended yet', async () => {
    const r = await timerRig();
    await r.start('F2', until(T0 + 150_000), true);
    for (let step = 0; step < 3; step += 1) {
      await r.fire();
      r.time.advance(MIN);
    }
    // The grid is out of ticks (0, 60, 120 ran; 180 is past the window) but the window runs to 150 s.
    expect(r.time.clock.nowMs()).toBe(T0 + 180_000);
    r.time.set(T0 + 140_000);
    await r.fire();
    expect((await r.store.get('F2'))?.state).toBe('active');
    expect(endRows(r)).toEqual([]);
    r.time.set(T0 + 150_000);
    await r.fire();
    expect((await r.store.get('F2'))?.state).toBe('ended');
    expect(endRows(r)).toHaveLength(1);
  });

  test('a lead who is gone stops the watch, tells the board and messages nobody', async () => {
    const r = await timerRig({ leadExists: false });
    await r.start('F2', until(T0 + 3 * MIN), true);
    await r.fire();
    expect((await r.store.get('F2'))?.state).toBe('stopped');
    expect(endRows(r)).toEqual([expect.objectContaining({ state: 'stopped', can_prove: 0, notify: 0 })]);
  });

  test('a forever watch that loses its lead is stopped and tells the board it was stopped', async () => {
    const r = await timerRig({ leadExists: false });
    await r.start('F2', spec(), true);
    await r.fire();
    expect(endRows(r)).toEqual([expect.objectContaining({ state: 'stopped', notify: 0 })]);
  });

  test('a restarted watch clears the end its earlier run left', async () => {
    const r = await endedRig();
    await r.fire();
    expect(endRows(r)).toHaveLength(1);
    await r.start('F2', until(T0 + 60 * MIN), true, 1);
    expect(endRows(r)).toEqual([]);
  });
});

describe('stopping a watch', () => {
  const serviceOver = async () => {
    const r = await timerRig();
    const service = new WatchService({
      store: r.store,
      clock: r.time.clock,
      github: undefined,
      resolveFerret: async () => ({ kind: 'ferret', id: 'fy-lead' as never }),
      folderOf: r.folderOf,
      leadMode: async () => 'ask' as const,
      taskIsOwnedBy: async () => true,
      abort: () => undefined,
      started: () => undefined,
    });
    return { ...r, service };
  };

  test('the owner stopping a watch tells the board and the lead; it proves nothing', async () => {
    const r = await serviceOver();
    await r.start('F2', until(T0 + 100 * MIN), true);
    r.time.advance(5 * MIN);
    await r.service.stop({ kind: 'owner' }, 'F2');
    expect(endRows(r)).toEqual([expect.objectContaining({ state: 'stopped', can_prove: 0, notify: 1 })]);
  });

  test('the lead stopping its own watch is not told what it just did', async () => {
    const r = await serviceOver();
    await r.start('F2', until(T0 + 100 * MIN), true);
    await r.service.stop({ kind: 'ferret', ferret: 'fy-lead' } as never, 'F2');
    expect(endRows(r)).toEqual([expect.objectContaining({ state: 'stopped', notify: 0 })]);
  });

  test('stopping twice keeps the one end', async () => {
    const r = await serviceOver();
    await r.start('F2', until(T0 + 100 * MIN), true);
    await r.service.stop({ kind: 'owner' }, 'F2');
    await r.service.stop({ kind: 'owner' }, 'F2');
    expect(endRows(r)).toHaveLength(1);
  });
});

/** The delivery over the rig's own database, with a board and a lead the test controls. */
const deliveryRig = async (
  board: WindowBoard,
  taskEnd?: () => Promise<'dropped' | 'done' | 'superseded' | undefined>,
) => {
  const r = await endedRig();
  await r.fire();
  const sent: { lead: string; sendId: string; message: string }[] = [];
  let leadReachable = true;
  const warnings: string[] = [];
  const ends = new WindowEnds({
    store: new WindowEndStore(r.db),
    board,
    wake: {
      send: async (lead, sendId, message) => {
        if (!leadReachable) return false;
        sent.push({ lead, sendId, message });
        return true;
      },
    },
    clock: r.time.clock,
    ...(taskEnd === undefined ? {} : { taskEnd }),
    warn: what => warnings.push(what),
  });
  return {
    ...r,
    ends,
    sent,
    warnings,
    leadUnreachable: () => (leadReachable = false),
    leadBack: () => (leadReachable = true),
  };
};

const proven: BoardTold = {
  kind: 'told',
  answer: { watch: 'kept', proof: 'none', reason: 'It proves &F1 (next: fy task stage F1 done).' },
};

describe('WindowEnds: a task that ended since', () => {
  for (const [how, messages] of [
    ['dropped', 0],
    ['superseded', 0],
    ['done', 1],
  ] as const)
    test(`a task ${how} since the window ended: ${messages} message to the lead, and the row is gone`, async () => {
      const r = await deliveryRig({ tell: async () => proven }, async () => how);
      await r.ends.deliver();
      expect(r.sent).toHaveLength(messages);
      expect(endRows(r)).toEqual([]);
    });
});

describe('WindowEnds: the board, then the lead', () => {
  test('the board gets exactly the facts, the lead gets one message with the board words, then the row is gone', async () => {
    const told: unknown[] = [];
    const r = await deliveryRig({
      tell: async (task, end) => {
        told.push([task, end]);
        return proven;
      },
    });

    await r.ends.deliver();

    expect(told).toEqual([['F2', { state: 'passed-quiet', canProve: true, checks: 3, expected: 3 }]]);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toMatchObject({ lead: 'fy-lead', sendId: 'watch-end:F2:1' });
    expect(r.sent[0]?.message).toBe(
      'Watch F2: the window passed quiet (3 of 3 expected checks). It proves &F1 (next: fy task stage F1 done).',
    );
    expect(endRows(r)).toEqual([]);
    await r.ends.deliver();
    expect(r.sent).toHaveLength(1);
  });

  test('a lead who cannot be reached is told again later, and the board is not asked a second time', async () => {
    let asked = 0;
    const r = await deliveryRig({
      tell: async () => {
        asked += 1;
        return proven;
      },
    });
    r.leadUnreachable();

    await r.ends.deliver();
    expect(r.sent).toEqual([]);
    expect(endRows(r)).toEqual([
      expect.objectContaining({ board_reason: 'It proves &F1 (next: fy task stage F1 done).' }),
    ]);

    r.leadBack();
    await r.ends.deliver();
    expect(asked).toBe(1);
    expect(r.sent).toHaveLength(1);
    expect(endRows(r)).toEqual([]);
  });

  test('a board that is off is asked again each fire, and the lead is told only once it answered', async () => {
    let up = false;
    const r = await deliveryRig({
      tell: async () => {
        if (!up) throw new Error('the Board is not running');
        return proven;
      },
    });

    await r.ends.deliver();
    await r.ends.deliver();
    expect(r.sent).toEqual([]);
    expect(r.warnings).toHaveLength(2);

    up = true;
    await r.ends.deliver();
    expect(r.sent).toHaveLength(1);
    expect(endRows(r)).toEqual([]);
  });

  test('a board still out of reach after the wait is given up on, and the lead is told the proof was not made', async () => {
    const r = await deliveryRig({
      tell: async () => {
        throw new Error('down');
      },
    });
    await r.ends.deliver();
    expect(r.sent).toEqual([]);

    r.time.advance(BOARD_WAIT_MS + MIN);
    await r.ends.deliver();

    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.message).toContain('The board cannot say what it proves');
    expect(r.sent[0]?.message).toContain('could not be reached for an hour');
  });

  test('a board that refuses, or has no window verb, is reported to the lead in words, never as a proof', async () => {
    const refused = await deliveryRig({ tell: async () => ({ kind: 'refused', reason: 'Old project is archived' }) });
    await refused.ends.deliver();
    expect(refused.sent[0]?.message).toContain('The board cannot say what it proves: Old project is archived.');

    const unsupported = await deliveryRig({ tell: async () => ({ kind: 'unsupported' }) });
    await unsupported.ends.deliver();
    expect(unsupported.sent[0]?.message).toContain('does not say here what it proves');
  });

  test('an end nobody is to be told of still tells the board, then goes', async () => {
    const r = await timerRig({ leadExists: false });
    await r.start('F2', until(T0 + 3 * MIN), true);
    await r.fire();
    const sent: string[] = [];
    let asked = 0;
    const ends = new WindowEnds({
      store: new WindowEndStore(r.db),
      board: {
        tell: async () => {
          asked += 1;
          return proven;
        },
      },
      wake: {
        send: async (_lead, _id, message) => {
          sent.push(message);
          return true;
        },
      },
      clock: r.time.clock,
      warn: () => undefined,
    });

    await ends.deliver();

    expect(asked).toBe(1);
    expect(sent).toEqual([]);
    expect(endRows(r)).toEqual([]);
  });

  test('a send that throws is said and tried again, never losing the end or stopping the others', async () => {
    const r = await timerRig();
    await r.start('F2', until(T0 + 3 * MIN), true);
    await r.start('F3', until(T0 + 3 * MIN), true);
    for (let step = 0; step < 4; step += 1) {
      await r.fire();
      r.time.advance(MIN);
    }
    let breaks = true;
    const sent: string[] = [];
    const warnings: string[] = [];
    const ends = new WindowEnds({
      store: new WindowEndStore(r.db),
      board: { tell: async () => proven },
      wake: {
        send: async (_lead, _id, message) => {
          if (breaks) {
            breaks = false;
            throw new Error('the conversation is unreachable');
          }
          sent.push(message);
          return true;
        },
      },
      clock: r.time.clock,
      warn: what => warnings.push(what),
    });

    await ends.deliver();

    expect(warnings).toEqual(['a watch end could not be delivered']);
    expect(sent).toHaveLength(1);
    await ends.deliver();
    expect(sent).toHaveLength(2);
    expect(endRows(r)).toEqual([]);
  });

  test('an end older than a day is no longer offered', async () => {
    const r = await deliveryRig({ tell: async () => proven });
    r.leadUnreachable();
    await r.ends.deliver();
    r.leadBack();
    r.time.advance(25 * 60 * MIN);
    await r.ends.deliver();
    expect(r.sent).toEqual([]);
  });
});

describe('windowBoard: the adapter over the Board port', () => {
  const answered = { watch: 'kept', proof: 'none', reason: 'x' } as const;
  const end = { state: 'stopped', canProve: false, checks: 1, expected: 2 } as const;

  test('it asks the board and carries back its answer or its refusal', async () => {
    const calls: unknown[] = [];
    const ok = {
      work: { windowEnded: async (...args: unknown[]) => (calls.push(args), { ok: true, value: answered }) },
    };
    const no = { work: { windowEnded: async () => ({ ok: false, error: { code: 'refused', message: 'no' } }) } };

    expect(await windowBoard(() => ok as unknown as BoardApi).tell('F2', end)).toEqual({
      kind: 'told',
      answer: answered,
    });
    expect(calls).toEqual([['F2', end]]);
    expect(await windowBoard(() => no as unknown as BoardApi).tell('F2', end)).toEqual({
      kind: 'refused',
      reason: 'no',
    });
  });

  test('a board with no window verb is unsupported; a board that is not running throws, so the end waits', async () => {
    expect(await windowBoard(() => ({}) as BoardApi).tell('F2', end)).toEqual({ kind: 'unsupported' });
    await expect(windowBoard(() => undefined).tell('F2', end)).rejects.toThrow('the Board is not running');
  });
});
