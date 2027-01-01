/**
 * THE QUOTA CLOCK alone, over made-up logins and a stand-in door: which login is asked, when, and how long a maker that said
 * "too often" is left alone. The clock is fake; each `minute()` is one pass of the refresher.
 */
import { describe, expect, it } from 'bun:test';
import type { ClockRead } from '../../../daemon/lib/credentials/credential-status.ts';
import { QUOTA_ROUND_MS, QuotaClock } from '../../../daemon/lib/health/quota-clock.ts';

const NOW = 1_786_000_000_000;
const MIN = 60_000;

function world(ages: Readonly<Record<string, number | undefined>>) {
  const clock = { now: NOW };
  const readAt = new Map(Object.entries(ages).map(([id, age]) => [id, age === undefined ? undefined : NOW - age]));
  const ids = { now: Object.keys(ages) };
  const answers = new Map<string, ClockRead>();
  /** Logins whose read, or whose last time, cannot be had. */
  const broken = new Set<string>();
  const asked: string[] = [];
  const again: string[] = [];
  const quota = new QuotaClock(
    {
      logins: async () => ids.now,
      readAt: async id => {
        if (broken.has(`${id}'s time`)) throw new Error('no time');
        return readAt.get(id);
      },
      read: async id => {
        const answer = answers.get(id) ?? { kind: 'asked' };
        if (broken.has(id)) {
          asked.push(id);
          throw new Error('no read');
        }
        if (answer.kind === 'asked' || answer.kind === 'too-often') asked.push(id);
        if (answer.kind === 'asked') readAt.set(id, clock.now);
        return answer;
      },
      readAgain: id => void again.push(id),
    },
    { nowMs: () => clock.now },
  );
  const pass = async (signal = new AbortController().signal) => {
    asked.length = 0;
    await quota.pass(signal);
    return [...asked];
  };
  const minute = async () => {
    clock.now += MIN;
    return await pass();
  };
  /** Passes until `id` is asked again, in minutes. */
  const minutesUntilAsked = async (id: string) => {
    for (let gone = 1; gone <= 2_000; gone += 1) if ((await minute()).includes(id)) return gone;
    throw new Error(`never asked: ${id}`);
  };
  return { clock, readAt, ids, answers, broken, again, pass, minute, minutesUntilAsked };
}

describe('the quota clock', () => {
  it('reads a resting login again after 15 minutes, not at 14, and again 15 minutes after that', async () => {
    const w = world({ ada: 0 });
    expect(await w.minutesUntilAsked('ada')).toBe(15);
    expect(await w.minutesUntilAsked('ada')).toBe(15);
  });

  it('asks a login nobody ever read first, then the oldest number, one in a minute', async () => {
    const w = world({ fresh: MIN, old: 3 * QUOTA_ROUND_MS, older: 9 * QUOTA_ROUND_MS, never: undefined });
    expect([await w.pass(), await w.minute(), await w.minute(), await w.minute()]).toEqual([
      ['never'],
      ['older'],
      ['old'],
      [],
    ]);
  });

  it('with more logins than minutes in the round takes as many in a pass as keep every number inside about 15 minutes', async () => {
    const w = world(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`l${String(i)}`, undefined])));
    const perPass: number[] = [];
    for (let i = 0; i < 15; i += 1) perPass.push((await w.minute()).length);
    expect(Math.max(...perPass)).toBe(3);
    expect(perPass.reduce((sum, count) => sum + count, 0)).toBe(40);
  });

  it('leaves a login alone that a ferret at work keeps fresh', async () => {
    const w = world({ busy: 0 });
    for (let i = 0; i < 60; i += 1) {
      w.readAt.set('busy', w.clock.now);
      expect(await w.minute()).toEqual([]);
    }
  });

  it('a maker that says "too often" and no time is left alone 15, then 30, then 60 minutes, and starts over once it answers', async () => {
    const w = world({ ada: undefined });
    w.answers.set('ada', { kind: 'too-often' });
    expect(await w.pass()).toEqual(['ada']);
    expect([
      await w.minutesUntilAsked('ada'),
      await w.minutesUntilAsked('ada'),
      await w.minutesUntilAsked('ada'),
      await w.minutesUntilAsked('ada'),
    ]).toEqual([15, 30, 60, 60]);
    w.answers.delete('ada');
    expect(await w.minutesUntilAsked('ada')).toBe(60);
    w.answers.set('ada', { kind: 'too-often' });
    expect(await w.minutesUntilAsked('ada')).toBe(15);
    expect(await w.minutesUntilAsked('ada')).toBe(15);
  });

  it('a maker that names a short time keeps nobody else waiting: the others are read on time, and it is asked after 15, 30 and 60 minutes', async () => {
    for (const seconds of [0, 5, 59, 420]) {
      const w = world({ ada: undefined, bo: undefined, cy: undefined });
      w.answers.set('ada', { kind: 'too-often', retryAfterMs: seconds * 1_000 });
      const at: Record<string, number[]> = { ada: [], bo: [], cy: [] };
      for (let minute = 0; minute < 120; minute += 1)
        for (const id of minute === 0 ? await w.pass() : await w.minute()) at[id]?.push(minute);
      expect(at['ada']).toEqual([0, 15, 45, 105]);
      for (const id of ['bo', 'cy']) {
        expect(at[id]).toHaveLength(8);
        const gaps = (at[id] ?? []).slice(1).map((minute, index) => minute - (at[id]?.[index] ?? 0));
        expect(Math.max(...gaps)).toBeLessThanOrEqual(17);
      }
    }
  });

  it('waits as long as the maker says when that is longer, never longer than a day, and asks nobody else in that pass', async () => {
    const w = world({ ada: undefined, bo: QUOTA_ROUND_MS });
    w.answers.set('ada', { kind: 'too-often', retryAfterMs: 40 * MIN });
    expect(await w.pass()).toEqual(['ada']);
    expect(await w.minute()).toEqual(['bo']);
    expect(await w.minutesUntilAsked('ada')).toBe(39);
    w.answers.set('ada', { kind: 'too-often', retryAfterMs: 90 * 24 * 60 * MIN });
    await w.minutesUntilAsked('ada');
    expect(await w.minutesUntilAsked('ada')).toBe(24 * 60);
  });

  it('a read that failed is not tried again every minute', async () => {
    const w = world({ ada: undefined });
    expect(await w.pass()).toEqual(['ada']);
    w.readAt.set('ada', undefined);
    expect(await w.minutesUntilAsked('ada')).toBe(15);
  });

  it('a login that cannot be read never keeps the others waiting, and is tried again a round later', async () => {
    const w = world({ bad: undefined, worse: undefined, bo: 2 * QUOTA_ROUND_MS, cy: QUOTA_ROUND_MS });
    w.broken.add('bad').add("worse's time");
    expect([await w.pass(), await w.minute(), await w.minute(), await w.minute()]).toEqual([
      ['bad'],
      ['worse'],
      ['bo'],
      ['cy'],
    ]);
    expect(await w.minutesUntilAsked('bad')).toBe(12);
  });

  it('a login whose key has run out takes nobody’s turn, and the pages are told once when a ferret brought its number', async () => {
    const w = world({ rests: 9 * QUOTA_ROUND_MS, bo: 2 * QUOTA_ROUND_MS });
    w.answers.set('rests', { kind: 'run-out' });
    expect(await w.pass()).toEqual(['bo']);
    expect(w.again).toEqual([]);
    await w.minute();
    w.readAt.set('rests', w.clock.now);
    await w.minute();
    await w.minute();
    expect(w.again).toEqual(['rests']);
  });

  it('tells them too when the clock itself reads a login whose key was renewed', async () => {
    const w = world({ rests: 9 * QUOTA_ROUND_MS });
    w.answers.set('rests', { kind: 'run-out' });
    await w.pass();
    w.answers.delete('rests');
    expect(await w.minute()).toEqual(['rests']);
    expect(w.again).toEqual(['rests']);
  });

  it('a login asked a moment ago by somebody else is passed over and tried in the next minute', async () => {
    const w = world({ ada: undefined });
    w.answers.set('ada', { kind: 'not-asked' });
    expect(await w.pass()).toEqual([]);
    w.answers.delete('ada');
    expect(await w.minute()).toEqual(['ada']);
    expect(w.again).toEqual([]);
  });

  it('forgets a removed login: the same name added again is asked at once, and nobody is told of the old one', async () => {
    const w = world({ ada: undefined, rests: undefined });
    w.answers.set('ada', { kind: 'too-often' });
    w.answers.set('rests', { kind: 'run-out' });
    await w.pass();
    await w.minute();
    w.ids.now = [];
    await w.minute();
    w.ids.now = ['ada', 'rests'];
    w.answers.clear();
    w.readAt.set('rests', w.clock.now);
    expect(await w.minute()).toEqual(['ada']);
    expect(w.again).toEqual([]);
  });

  it('a clock set back holds no login, and an ended pass asks nobody', async () => {
    const w = world({ ada: 0 });
    w.clock.now -= 5 * 60 * MIN;
    expect(await w.pass(AbortSignal.abort())).toEqual([]);
    expect(await w.pass()).toEqual(['ada']);
    w.clock.now -= 60 * MIN;
    expect(await w.pass()).toEqual(['ada']);
  });
});
