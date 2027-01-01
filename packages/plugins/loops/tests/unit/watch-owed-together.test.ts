import { describe, expect, test } from 'bun:test';
import { quiet, spec, timerRig } from '../support/watch-rig.ts';

const MIN = 60_000;
type Rig = Awaited<ReturnType<typeof timerRig>>;

const finds = (r: Rig, text: string) =>
  r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { text }) }));
const owedCount = (r: Rig) => (r.db.rows('SELECT count(*) AS n FROM unsent_wakes')[0] as { n: number }).n;

/** The lead is away for `n` checks that each find the same thing: `n` wakes are owed. */
const awayFor = async (r: Rig, n: number, text = 'ERROR boom') => {
  finds(r, text);
  r.failWake();
  for (let i = 0; i < n; i += 1) {
    await r.fire();
    r.time.advance(MIN);
  }
  expect(owedCount(r)).toBe(n);
};

/** The lead is reachable again and the next check finds nothing: only what was owed can be sent. */
const back = async (r: Rig) => {
  r.restoreWake();
  r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { value: 100 }) }));
  await r.fire();
};

describe('a lead that was away is told once', () => {
  test('one owed wake is sent as it is, with no count', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 1);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).not.toContain('earlier');
    expect(owedCount(r)).toBe(0);
  });

  test('seven owed wakes of the same finding are one message: the newest, with the count', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 7);
    const newest = (
      r.db.rows('SELECT send_id AS id FROM unsent_wakes ORDER BY tick_at DESC LIMIT 1')[0] as { id: string }
    ).id;
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.sendId).toBe(newest);
    expect(r.woke[0]?.message).toContain('6 earlier checks also found something and could not be sent to you then.');
    expect(owedCount(r)).toBe(0);
    // and nothing is sent again
    r.time.advance(15_000);
    await r.fire();
    expect(r.woke).toHaveLength(1);
  });

  test('two owed wakes say "1 earlier check"', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 2);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('1 earlier check also found something and could not be sent to you then.');
  });

  test('a send that fails loses none of them', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 3);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    r.time.advance(15_000);
    await r.fire();
    expect(owedCount(r)).toBe(3);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(owedCount(r)).toBe(0);
  });

  test('a different finding in between comes in the same message, by its name', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    r.failWake();
    finds(r, 'ERROR boom');
    for (let i = 0; i < 2; i += 1) {
      await r.fire();
      r.time.advance(MIN);
    }
    // a probe that failed is another finding than a word that was found
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { status: 'error', exitCode: 1 }),
    }));
    await r.fire();
    r.time.advance(MIN);
    expect(owedCount(r)).toBe(3);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('This one: probe failed.');
    expect(r.woke[0]?.message).toEndWith(
      '2 earlier checks also found something and could not be sent to you then. Other findings among them: the text held a watched phrase.',
    );
    expect(owedCount(r)).toBe(0);
  });

  /** Two checks while the lead is away, then the lead is back: what it reads. `older` turns the first kept message into the words an earlier build kept. */
  const twoOwed = async (
    rules: readonly object[],
    checks: readonly [object, object],
    older: (message: string) => string = message => message,
  ): Promise<readonly string[]> => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60, rules }), true);
    r.failWake();
    for (const seen of checks) {
      r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, seen) }));
      await r.fire();
      r.time.advance(MIN);
    }
    const [first] = r.db.rows('SELECT tick_at AS tick, message FROM unsent_wakes ORDER BY tick_at LIMIT 1') as {
      tick: number;
      message: string;
    }[];
    if (first === undefined) throw new Error('nothing waits');
    expect(first.message).toContain(
      'While the checks find only this, you hear of it once a day; if it comes and goes, once an hour.',
    );
    r.db.exec('UPDATE unsent_wakes SET message = ? WHERE tick_at = ?', [older(first.message), first.tick]);
    expect(owedCount(r)).toBe(2);
    await back(r);
    expect(owedCount(r)).toBe(0);
    return r.woke.map(each => each.message);
  };
  const EXIT = { kind: 'exit-nonzero' };
  const PHRASE = { kind: 'contains', text: 'ERROR' };
  const ONE_EARLIER = '1 earlier check also found something and could not be sent to you then.';

  const named = (finding: string) => `could not be sent to you then. Other findings among them: ${finding}.`;

  test('two exit codes are two findings in one message, the same one twice is one', async () => {
    const two = await twoOwed([EXIT], [{ exitCode: 1 }, { exitCode: 2 }]);
    expect(two).toHaveLength(1);
    expect(two[0]).toContain('This one: exit code 2. ');
    expect(two[0]).toContain(named('exit code 1'));

    const same = await twoOwed([EXIT], [{ exitCode: 1 }, { exitCode: 1 }]);
    expect(same).toHaveLength(1);
    expect(same[0]).toContain(ONE_EARLIER);
    expect(same[0]).not.toContain('among them');
  });

  test('an exit code alone, a phrase alone and both together are three findings', async () => {
    const both = { exitCode: 1, text: 'ERROR boom' };
    for (const [before, name] of [
      [{ exitCode: 1 }, 'exit code 1'],
      [{ exitCode: 0, text: 'ERROR boom' }, 'the text held a watched phrase'],
    ] as const) {
      const told = await twoOwed([EXIT, PHRASE], [before, both]);
      expect(told).toHaveLength(1);
      expect(told[0]).toContain('This one: exit code 1 and the text held a watched phrase. ');
      expect(told[0]).toContain(named(name));
    }
  });

  test('a message an earlier build kept with the code said twice is the same finding; with two rules it is named and not lost', async () => {
    const alone = await twoOwed([EXIT], [{ exitCode: 1 }, { exitCode: 1 }], message =>
      message.replace('exit code 1.', 'exit code 1, exit code 1.'),
    );
    expect(alone).toHaveLength(1);
    expect(alone[0]).toContain(ONE_EARLIER);

    const both = { exitCode: 1, text: 'ERROR boom' };
    const ruled = await twoOwed([EXIT, PHRASE], [both, both], message =>
      message.replace('exit code 1 and the', 'exit code 1, exit code 1, the'),
    );
    expect(ruled).toHaveLength(1);
    expect(ruled[0]).toContain(named('exit code 1, the text held a watched phrase'));
  });

  test('a number past its limit is one finding, whatever it measured', async () => {
    const p99 = (value: number) => ({ value, label: 'p99', unit: 'ms' });
    const told = await twoOwed([{ kind: 'threshold', op: 'above', limit: 500 }], [p99(820), p99(831)]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('This one: p99 831 ms, over 500. ');
    expect(told[0]).toContain(ONE_EARLIER);
  });

  test('the marks come after the send and the newest comes last: a daemon that ends in between repeats at most one', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 4);
    const ticks = (r.db.rows('SELECT tick_at AS t FROM unsent_wakes ORDER BY tick_at') as { t: number }[]).map(
      row => row.t,
    );
    const marks: { tick: number; sentBefore: number }[] = [];
    const mark = r.store.sent.bind(r.store);
    r.store.sent = async (task: string, tickAt: number) => {
      marks.push({ tick: tickAt, sentBefore: r.woke.length });
      await mark(task, tickAt);
    };
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(marks.map(m => m.tick)).toEqual(ticks);
    expect(marks.every(m => m.sentBefore === 1)).toBe(true);
    expect(owedCount(r)).toBe(0);
  });

  test('the lead changed while wakes were owed: the present lead gets the one message', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 3);
    r.db.exec("UPDATE watches SET lead = 'new-lead' WHERE task = 'F1'");
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.lead).toBe('new-lead');
  });

  test('a number watch: 820, 831 and 815 over the limit are one message, with the newest value', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60, rules: [{ kind: 'threshold', op: 'above', limit: 500 }] }), true);
    r.failWake();
    for (const value of [820, 831, 815]) {
      r.script(() => ({
        startedAtMs: r.time.clock.nowMs(),
        observation: quiet(r.time.clock, { value, label: 'p99', unit: 'ms' }),
      }));
      await r.fire();
      r.time.advance(MIN);
    }
    expect(owedCount(r)).toBe(3);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('815');
    expect(r.woke[0]?.message).toContain('2 earlier checks also found something and could not be sent to you then.');
  });

  test('two different phrases are one message that claims only that something was found', async () => {
    const r = await timerRig();
    await r.start(
      'F1',
      spec({
        everySec: 60,
        rules: [
          { kind: 'contains', text: 'ERROR' },
          { kind: 'contains', text: 'OOM' },
        ],
      }),
      true,
    );
    r.failWake();
    finds(r, 'ERROR boom');
    await r.fire();
    r.time.advance(MIN);
    finds(r, 'OOM killed');
    await r.fire();
    r.time.advance(MIN);
    await back(r);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toContain('1 earlier check also found something and could not be sent to you then.');
    expect(r.woke[0]?.message).not.toContain('the same');
  });

  test('the task of the second watch is dropped while the first is being sent: nothing is sent for it', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await r.start('F2', spec({ everySec: 60 }), true);
    finds(r, 'ERROR boom');
    r.failWake();
    await r.fire();
    r.time.advance(MIN);
    expect(owedCount(r)).toBe(2);
    r.restoreWake();
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    const held = r.holdWake();
    const firing = r.fire();
    await held.inSend;
    r.endTask('F2', 'dropped');
    held.release();
    await firing;
    expect(r.woke.map(w => w.lead)).toHaveLength(1);
    expect(r.woke[0]?.sendId).toContain('F1');
    expect(owedCount(r)).toBe(0);
  });

  test('a watch that is stopped by a later wake of the same list sends nothing of what it owed', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60 }), true);
    await awayFor(r, 3);
    r.endTask('F1', 'dropped');
    await back(r);
    expect(r.woke).toEqual([]);
    expect(owedCount(r)).toBe(0);
  });
});
