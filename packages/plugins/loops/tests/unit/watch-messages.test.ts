/**
 * NO COUNT SILENCES A WATCH, AND NO WATCH FLOODS ITS LEAD. The same finding is one message a day, whatever else the probe prints; what is new is a message, but
 * while the lead still works on the last one it is kept, and goes out as one.
 */
import { describe, expect, test } from 'bun:test';
import { quiet, spec, timerRig } from '../support/watch-rig.ts';

const HALF_MIN = 30_000;
type Rig = Awaited<ReturnType<typeof timerRig>>;

/** A watch every 30 seconds whose every check finds something else: another exit code. */
const everyCheckNew = async (): Promise<Rig> => {
  const r = await timerRig();
  await r.start('F1', spec({ everySec: 30, rules: [{ kind: 'exit-nonzero' }] }), true);
  let n = 0;
  r.script(() => {
    n += 1;
    return {
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { exitCode: 1 + (n % 250), text: String(n), fingerprint: String(n) }),
    };
  });
  return r;
};
const checks = async (r: Rig, count: number, after?: (at: number) => Promise<void>): Promise<void> => {
  for (let i = 0; i < count; i += 1) {
    await r.fire();
    await after?.(i);
    r.time.advance(HALF_MIN);
  }
};
const heard = async (r: Rig, id: string) => await r.store.heard('fy-lead', id, (await r.store.get('F1'))!);

describe('no count of messages silences a watch', () => {
  test('what is new is a message each time to a lead that is done with the last one, however many there were before and however often it says "heard"', async () => {
    const r = await everyCheckNew();
    await checks(r, 42, async i => {
      if (i % 10 === 0) await heard(r, `heard-${String(i)}`);
    });
    expect(r.woke).toHaveLength(42);
    // Nothing is kept back in the Log and nothing is owed.
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')).toEqual([{ n: 0 }]);
    const lines = await r.store.recent('F1', 20);
    expect(lines.every(line => line.outcome === 'wake' && !line.reason.includes('waits in the Log'))).toBe(true);
    expect(lines[0]?.reason).toEndWith('(told)');
  });

  test('the tenth message and the eleventh are alike: each says that a cure is heard at once and none says that the rest waits', async () => {
    const r = await everyCheckNew();
    await checks(r, 12);
    expect(r.woke).toHaveLength(12);
    for (const { message } of r.woke) {
      expect(message).toContain('fy watch heard F1');
      expect(message).not.toContain('for today');
      expect(message).not.toContain('in the Log');
    }
  });

  test('a new start on the same task takes nothing from the messages: the first finding of the new watch is a message', async () => {
    const r = await everyCheckNew();
    await checks(r, 12);
    const row = (await r.store.get('F1'))!;
    await r.store.finish('F1', row, 'stopped', row.stats);
    await r.start('F1', row.spec, true, 1);
    await checks(r, 3);
    expect(r.woke).toHaveLength(15);
  });

  test('a probe that fails is said twice as a failure and once as broken, then not at every check, whatever was said before', async () => {
    const r = await everyCheckNew();
    await checks(r, 10);
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: { at: r.time.clock.now(), status: 'error' } }));
    await checks(r, 20);
    // The first two failures are each a message (the probe is not yet broken); the third says it is broken; the other 17 checks say nothing.
    expect(r.woke).toHaveLength(13);
    expect(r.woke[10]?.message).toContain('probe failed');
    expect(r.woke[11]?.message).toContain('probe failed');
    expect(r.woke[12]?.message).toContain('broken');
    expect((await r.store.get('F1'))?.brokenReported).toBe(true);
    // Two days on and still failing: still not said again.
    r.time.advance(2 * 24 * 60 * 60 * 1000);
    await checks(r, 20);
    expect(r.woke).toHaveLength(13);
  });

  test('a lead that was away gets one message for what was one thing', async () => {
    const r = await everyCheckNew();
    let line = 0;
    r.script(() => {
      line += 1;
      const observation = quiet(r.time.clock, { exitCode: 1, text: String(line), fingerprint: String(line) });
      return { startedAtMs: r.time.clock.nowMs(), observation };
    });
    r.failWake();
    await checks(r, 30);
    r.restoreWake();
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock) }));
    await checks(r, 1);
    expect(r.woke).toHaveLength(1);
    expect(r.woke[0]?.message).toMatch(/\d+ earlier checks also found something/u);
    expect(r.woke[0]?.message).not.toContain('in the Log');
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')).toEqual([{ n: 0 }]);
  });

  test('a lead that was away for 30 hours hears a thing that goes on once a day again, not at every check', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 3600, rules: [{ kind: 'exit-nonzero' }] }), true);
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { exitCode: 1, text: 'down', fingerprint: 'down' }),
    }));
    const hours = async (count: number): Promise<number> => {
      for (let i = 0; i < count; i += 1) {
        await r.fire();
        r.time.advance(3_600_000);
      }
      return r.woke.length;
    };
    r.failWake();
    await hours(30);
    r.restoreWake();
    const back = await hours(2);
    expect(back).toBeGreaterThan(0);
    // What the lead missed went out as ONE message, and nothing is owed any more.
    expect(back).toBe(1);
    expect(r.woke[0]?.message).toMatch(/\d+ earlier checks also found something/u);
    expect(r.db.rows('SELECT count(*) AS n FROM unsent_wakes')).toEqual([{ n: 0 }]);
    expect(await hours(12)).toBe(back);
    expect(await hours(10)).toBe(back + 1);
  });

  test('a thing that goes on is one message a day, and what is only seen again uses none', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 30, rules: [{ kind: 'exit-nonzero' }] }), true);
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: quiet(r.time.clock, { exitCode: 1, text: 'down', fingerprint: 'down' }),
    }));
    await checks(r, 50);
    expect(r.woke).toHaveLength(1);
    // Heard: told again at once.
    await heard(r, 'heard-1');
    await checks(r, 5);
    expect(r.woke).toHaveLength(2);
  });
});

describe('a watch that finds something at every check, once a minute for an hour', () => {
  type Seen = { readonly exitCode?: number; readonly text: string } | 'error';
  /** The messages of the hour; `turn` is how many minutes the lead works on each. */
  const hour = async (rule: 'exit-nonzero' | 'changed', turn: number, each: (n: number) => Seen) => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60, rules: [{ kind: rule }] }), true);
    let n = 0;
    r.script(() => {
      n += 1;
      const seen = each(n);
      return {
        startedAtMs: r.time.clock.nowMs(),
        observation:
          seen === 'error'
            ? { at: r.time.clock.now(), status: 'error' }
            : quiet(r.time.clock, { exitCode: seen.exitCode ?? 0, text: seen.text, fingerprint: seen.text }),
      };
    });
    let doneAt = 0;
    let before = 0;
    r.setHearing(() => r.time.clock.nowMs() < doneAt);
    for (let i = 0; i < 60; i += 1) {
      await r.fire();
      if (r.woke.length > before) doneAt = r.time.clock.nowMs() + turn * 60_000;
      before = r.woke.length;
      r.time.advance(60_000);
    }
    return r;
  };

  test('the same failure is one message, also when each run prints another time', async () => {
    const same = await hour('exit-nonzero', 0, () => ({ exitCode: 1, text: '1 fail' }));
    expect(same.woke).toHaveLength(1);
    const timed = await hour('exit-nonzero', 0, n => ({
      exitCode: 1,
      text: `1 fail\nRan 8 tests in ${String(300 + n)}ms`,
    }));
    expect(timed.woke).toHaveLength(1);
    // Another exit code is another thing.
    const other = await hour('exit-nonzero', 0, n => ({ exitCode: n > 30 ? 2 : 1, text: 'fail' }));
    expect(other.woke).toHaveLength(2);
  });

  test('what comes while the lead works on the last message is kept and told as one, never at each check', async () => {
    const unsteady = await hour('exit-nonzero', 10, n => (n % 2 === 0 ? 'error' : { text: 'ok' }));
    const changed = await hour('changed', 10, n => ({ text: String(n) }));
    expect(unsteady.woke).toHaveLength(1);
    expect(changed.woke.length).toBeGreaterThan(3);
    expect(changed.woke.length).toBeLessThanOrEqual(6);
    expect(changed.woke[1]?.message).toMatch(/\d+ earlier checks also found something/u);
  });

  test('another exit code at each check while the lead works for half an hour: one message when it is done, with what else was found', async () => {
    const many = await hour('exit-nonzero', 30, n => ({ exitCode: n, text: String(n) }));
    expect(many.woke).toHaveLength(2);
    expect(many.woke[1]?.message).toMatch(/This one: exit code 3\d\. /u);
    expect(many.woke[1]?.message).toMatch(
      /at least 19 earlier checks also found something and could not be sent to you then\. Other findings among them: exit code \d+; exit code \d+; exit code \d+; 16 more\.$/u,
    );
  });

  test('a check that goes red and green in turn is one message an hour, and then it says how often it came back', async () => {
    for (const turn of [0, 2, 10]) {
      const r = await hour('exit-nonzero', turn, n => ({ exitCode: n % 2, text: String(n) }));
      expect(r.woke).toHaveLength(1);
      await r.fire();
      expect(r.woke).toHaveLength(2);
      expect(r.woke[1]?.message).toContain('It came back 30 times since you were last told of it.');
    }
  });

  test('two exit codes in turn are each told once, and not at every check', async () => {
    const quick = await hour('exit-nonzero', 0, n => ({ exitCode: 1 + (n % 2), text: String(n) }));
    expect(quick.woke).toHaveLength(2);
    // The second is kept while the lead works on the first, and comes when it is done.
    const busy = await hour('exit-nonzero', 10, n => ({ exitCode: 1 + (n % 2), text: String(n) }));
    expect(busy.woke).toHaveLength(2);
  });

  test('a lead that said "heard", also after a good check, hears at once that it came back; one that came back and stays is told after the hour', async () => {
    const r = await timerRig();
    await r.start('F1', spec({ everySec: 60, rules: [{ kind: 'exit-nonzero' }] }), true);
    let exitCode = 1;
    r.script(() => ({ startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, { exitCode }) }));
    const minutes = async (code: number, count: number): Promise<number> => {
      exitCode = code;
      for (let i = 0; i < count; i += 1) {
        await r.fire();
        r.time.advance(60_000);
      }
      return r.woke.length;
    };
    expect([await minutes(1, 2), await minutes(0, 2), await minutes(1, 2), await minutes(0, 1)]).toEqual([1, 1, 1, 1]);
    await heard(r, 'heard-green');
    expect(await minutes(1, 1)).toBe(2);
    expect(r.woke[1]?.message).not.toContain('came back');
    // Told at minute 7, away at 8, back from 9 on and still there: not silence until the next day.
    expect([await minutes(0, 1), await minutes(1, 57)]).toEqual([2, 2]);
    expect(await minutes(1, 3)).toBe(3);
    expect(r.woke[2]?.message).toContain('It came back once since you were last told of it.');
    expect(await minutes(1, 60)).toBe(3);
  });

  test('a probe that breaks, works and breaks again within the hour is told again when the hour is over and it is still broken', async () => {
    const r = await hour('exit-nonzero', 0, n => (n <= 4 || n >= 8 ? 'error' : { text: 'ok' }));
    const broken = () => r.woke.filter(({ message }) => message.includes('probe broken'));
    expect(broken()).toHaveLength(1);
    for (let i = 0; i < 10; i += 1) {
      await r.fire();
      r.time.advance(60_000);
    }
    expect(broken()).toHaveLength(2);
    expect(broken()[1]?.message).toContain('It came back once since you were last told of it.');
  });

  /** The messages of three hours, one check a minute, to a lead that is done with each at once. */
  const threeHours = async (
    watch: Parameters<typeof spec>[0],
    seen: (n: number) => Parameters<typeof quiet>[1],
    filters?: NonNullable<Parameters<typeof timerRig>[0]>['filters'],
  ) => {
    const r = await timerRig(filters === undefined ? {} : { filters });
    await r.start('F1', spec({ everySec: 60, ...watch }), true);
    let n = 0;
    r.script(() => {
      n += 1;
      return { startedAtMs: r.time.clock.nowMs(), observation: quiet(r.time.clock, seen(n)) };
    });
    for (let i = 0; i < 180; i += 1) {
      await r.fire();
      r.time.advance(60_000);
    }
    return r;
  };

  test('a check that cannot say is one message a day, one an hour when it comes and goes, and says what to do', async () => {
    const over = { rules: [{ kind: 'threshold' as const, op: 'above' as const, limit: 500 }] };
    const never = await threeHours(over, () => ({ text: 'no number' }));
    expect(never.woke).toHaveLength(1);
    expect(never.woke[0]?.message).toContain(
      'start the watch again with a rule that fits, or let the check print less.',
    );
    expect(never.woke[0]?.message).toContain('fy watch heard F1');
    const cut = await threeHours({ rules: [{ kind: 'contains', text: 'ERROR', ignoreCase: false }] }, () => ({
      text: 'long',
      truncated: true,
    }));
    expect(cut.woke).toHaveLength(1);
    const unsteady = await threeHours(over, n => (n % 2 === 0 ? { value: 1 } : { text: 'x' }));
    expect(unsteady.woke).toHaveLength(3);
    expect(unsteady.woke[1]?.message).toContain('It came back 30 times since you were last told of it.');
    // Heard: told again at once.
    await heard(never, 'heard-doubt');
    await never.fire();
    expect(never.woke).toHaveLength(2);
    // A limit that is passed is another thing than an answer without a number.
    never.script(() => ({
      startedAtMs: never.time.clock.nowMs(),
      observation: quiet(never.time.clock, { value: 600 }),
    }));
    never.time.advance(60_000);
    await never.fire();
    expect(never.woke).toHaveLength(3);
  });

  test('an API or a model that says "wake" at every check is one message an hour, with how often it said so', async () => {
    const api = await threeHours(
      { rules: [], decisionApi: true },
      () => ({ text: 'x' }),
      async () => ({
        api: { verdict: 'wake', confidence: 0.95 },
      }),
    );
    expect(api.woke).toHaveLength(3);
    expect(api.woke[0]?.message).not.toContain('since you were last told');
    expect(api.woke[1]?.message).toContain('It said so 59 times more since you were last told.');
    expect(api.woke[1]?.message).toContain('once an hour at most');
    const model = await threeHours(
      { rules: [], modelFilter: true },
      () => ({ text: 'x' }),
      async () => ({
        model: { verdict: 'wake', confidence: 0.95 },
      }),
    );
    expect(model.woke).toHaveLength(3);
    // The next hour's message, then "heard": the next one is told at once.
    await api.fire();
    expect(api.woke).toHaveLength(4);
    await heard(api, 'heard-api');
    api.time.advance(60_000);
    await api.fire();
    expect(api.woke).toHaveLength(5);
  });

  test('a lead that never ends its turn hears what was kept after an hour, as one message', async () => {
    const r = await hour('changed', 1_000, n => ({ text: String(n) }));
    expect(r.woke).toHaveLength(1);
    r.time.advance(5 * 60_000);
    await r.fire();
    expect(r.woke).toHaveLength(2);
    expect(r.woke[1]?.message).toMatch(/\d+ earlier checks also found something/u);
  });
});
