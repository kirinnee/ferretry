import { describe, expect, test } from 'bun:test';
import { JobRunner } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import {
  credentialTimeOf,
  parseSecondsLeft,
  readingOf,
  TIME_LEFT_CONCURRENCY,
  TIME_LEFT_PASS_MS,
  TIME_LEFT_TIMEOUT_MS,
  type TimeLeft,
  TimeLeftSchema,
  timeLeftOf,
  type ToolCommand,
  type ToolCommandResult,
} from '../../contract/index.ts';
import { timeLeftJob } from '../../daemon/lib/time-left.ts';
import { addRequest, ID_A, manifest, NOW, world } from './support.ts';

const T0 = Date.parse(NOW);
const HOUR = 3_600_000;
/** A token-looking string built at run time: no secret-looking literal sits in this file. */
const TOKEN = `tok-${'z'.repeat(14)}`;
/** The instant a reading of `seconds` taken at the start ends. */
const readingEnds = (seconds: number): Instant => new Date(T0 + seconds * 1000).toISOString() as Instant;

const ran = (stdout: string, exitCode: number | null = 0): ToolCommandResult => ({
  ran: true,
  exitCode,
  signal: null,
  stdout,
  stderr: '',
  truncated: false,
});

describe('parseSecondsLeft', () => {
  test.each([
    ['3600', 3600],
    ['0', 0],
    ['  42\n', 42],
    ['007', 7],
    ['999999999', 999_999_999],
  ])('%j is %i seconds', (text, seconds) => expect(parseSecondsLeft(text)).toBe(seconds));

  test.each([
    [''],
    ['   '],
    ['-5'],
    ['+5'],
    ['1.5'],
    ['1e3'],
    ['12 seconds'],
    ['1000000000'],
    ['0x10'],
    [TOKEN],
    ['12\n13'],
  ])('%j is not a count of seconds', text => expect(parseSecondsLeft(text)).toBeUndefined());
});

describe('timeLeftOf', () => {
  const base = {
    expiry: { every: '12h' } as const,
    script: false,
    selfMaintaining: false,
    hasSignIn: true,
    signIn: 'ok' as const,
    signedInAt: NOW,
  };

  test('with no script the sign-in date plus the rule is the end', () => {
    expect(timeLeftOf(base, T0 + 2 * HOUR)).toEqual({
      kind: 'left',
      via: 'rule',
      secondsLeft: 10 * 3600,
      endsAt: new Date(T0 + 12 * HOUR).toISOString() as Instant,
    });
  });

  test('a rule that has run out says zero seconds, never a negative', () => {
    expect(timeLeftOf(base, T0 + 13 * HOUR)).toMatchObject({ kind: 'left', secondsLeft: 0 });
  });

  test('a rule of never, a sign-in not dated yet and a sign-in that waits have nothing to count', () => {
    expect(timeLeftOf({ ...base, expiry: 'never' }, T0)).toEqual({ kind: 'never' });
    expect(timeLeftOf({ ...base, signedInAt: undefined }, T0)).toEqual({ kind: 'unknown' });
    expect(timeLeftOf({ ...base, signIn: 'needed' }, T0)).toEqual({ kind: 'unknown' });
    expect(timeLeftOf({ ...base, signIn: 'needed', script: true, reading: readingOf(60, T0) }, T0)).toEqual({
      kind: 'unknown',
    });
  });

  test('the rule counts only from a real sign-in: a setup of none and a self-maintaining tool have none, at any hour', () => {
    for (const hours of [1, 13, 40]) {
      expect(timeLeftOf({ ...base, hasSignIn: false }, T0 + hours * HOUR)).toEqual({ kind: 'unknown' });
      expect(timeLeftOf({ ...base, selfMaintaining: true }, T0 + hours * HOUR)).toEqual({ kind: 'unknown' });
    }
    // A rule that never expires still says so, whoever signed in.
    expect(timeLeftOf({ ...base, hasSignIn: false, expiry: 'never' }, T0)).toEqual({ kind: 'never' });
  });

  test('a failed check keeps the last good reading for its remaining time and says the last check failed', () => {
    const script = { ...base, script: true };
    const kept = {
      kind: 'unreadable',
      at: new Date(T0 + 60_000).toISOString() as Instant,
      endsAt: readingEnds(600),
    } as const;
    expect(timeLeftOf({ ...script, reading: kept }, T0 + 120_000)).toEqual({
      kind: 'left',
      via: 'script',
      secondsLeft: 480,
      endsAt: readingEnds(600),
      unreadableSince: kept.at,
    });
    expect(TimeLeftSchema.safeParse(timeLeftOf({ ...script, reading: kept }, T0 + 120_000)).success).toBe(true);
    // Past its end the kept reading counts zero, never a negative.
    expect(timeLeftOf({ ...script, reading: kept }, T0 + HOUR)).toMatchObject({
      secondsLeft: 0,
      unreadableSince: kept.at,
    });
  });

  test('a script is the truth: its reading counts down, and no reading yet is unknown', () => {
    const script = { ...base, script: true };
    expect(timeLeftOf(script, T0)).toEqual({ kind: 'unknown' });
    expect(timeLeftOf({ ...script, reading: readingOf(600, T0) }, T0 + 60_000)).toMatchObject({
      kind: 'left',
      via: 'script',
      secondsLeft: 540,
    });
    // A script wins over a rule that says never.
    expect(timeLeftOf({ ...script, expiry: 'never', reading: readingOf(5, T0) }, T0)).toMatchObject({ via: 'script' });
    expect(timeLeftOf({ ...script, reading: { kind: 'unreadable', at: NOW } }, T0)).toEqual({
      kind: 'unreadable',
      at: NOW,
    });
  });

  test('every answer is one the wire accepts', () => {
    for (const left of [
      timeLeftOf(base, T0),
      timeLeftOf({ ...base, expiry: 'never' }, T0),
      timeLeftOf({ ...base, script: true }, T0),
    ])
      expect(TimeLeftSchema.safeParse(left).success).toBe(true);
  });
});

describe('credentialTimeOf', () => {
  const left = (secondsLeft: number): TimeLeft => ({
    kind: 'left',
    via: 'script',
    secondsLeft,
    endsAt: new Date(T0 + secondsLeft * 1000).toISOString() as Instant,
  });

  test('an install with a time left is listed with the instant it ends', () => {
    expect(credentialTimeOf('p/aws/work', 'aws · work', false, left(3600))).toEqual({
      id: 'p/aws/work',
      name: 'aws · work',
      expiresAt: new Date(T0 + HOUR).toISOString(),
      renewable: false,
    });
  });

  test('a self-maintaining tool on time is only watched; once it ran out it did not renew, and that reaches the list', () => {
    expect(credentialTimeOf('p/argo/a', 'argo · a', true, left(60))?.renewable).toBe(true);
    expect(credentialTimeOf('p/argo/a', 'argo · a', true, left(0))?.renewable).toBe(false);
  });

  test.each<TimeLeft>([{ kind: 'never' }, { kind: 'unknown' }])('%j has no time to name', left =>
    expect(credentialTimeOf('p/aws/work', 'aws · work', false, left)).toBeUndefined(),
  );

  test('a check that failed is listed as could not read time left, self-maintaining or not: with the last good instant when there is one', () => {
    expect(credentialTimeOf('p/aws/work', 'aws · work', true, { kind: 'unreadable', at: NOW })).toEqual({
      id: 'p/aws/work',
      name: 'aws · work',
      renewable: false,
      unreadable: true,
    });
    expect(
      credentialTimeOf('p/argo/a', 'argo · a', true, {
        kind: 'left',
        via: 'script',
        secondsLeft: 3600,
        endsAt: new Date(T0 + HOUR).toISOString() as Instant,
        unreadableSince: NOW,
      }),
    ).toEqual({
      id: 'p/argo/a',
      name: 'argo · a',
      expiresAt: new Date(T0 + HOUR).toISOString(),
      renewable: false,
      unreadable: true,
    });
  });
});

describe('the runner', () => {
  const signedIn = { skipSignIn: undefined };
  /** An install whose package has nothing to sign in to starts `ok`, without a synthetic sign-in date. */
  const add = async (w: ReturnType<typeof world>, over: Parameters<typeof manifest>[0] = {}, as = 'work') =>
    await w.service.add(
      addRequest({
        as,
        ...signedIn,
        package: {
          manifest: manifest({ setup: { kind: 'none' }, ...over }),
          skill: [{ path: 'SKILL.md', content: '# x\n' }],
        },
      }),
    );
  const rows = async (w: ReturnType<typeof world>) => await w.service.signInRows();

  test('every install with a script runs it once through the shared path: its own install, quiet, a short timeout, argv only', async () => {
    const w = world();
    await add(w);
    await add(w, {}, 'home');
    const asked: ToolCommand[] = [];
    w.script.run = async command => {
      asked.push(command);
      return ran('7200\n');
    };
    await w.watch.check();
    expect(asked).toEqual([
      {
        project: ID_A,
        tool: 'aws',
        install: 'home',
        argv: ['aws-time-left'],
        timeoutMs: TIME_LEFT_TIMEOUT_MS,
        quiet: true,
      },
      {
        project: ID_A,
        tool: 'aws',
        install: 'work',
        argv: ['aws-time-left'],
        timeoutMs: TIME_LEFT_TIMEOUT_MS,
        quiet: true,
      },
    ]);
    expect(TIME_LEFT_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
    expect((await rows(w)).map(row => row.timeLeft)).toEqual([
      { kind: 'left', via: 'script', secondsLeft: 7200, endsAt: new Date(T0 + 7200_000).toISOString() as Instant },
      { kind: 'left', via: 'script', secondsLeft: 7200, endsAt: new Date(T0 + 7200_000).toISOString() as Instant },
    ]);
  });

  /** A package with a real sign-in whose person has signed in at `NOW`: nothing on this base writes that, so a test does. */
  const signedInAtNow = (w: ReturnType<typeof world>) => {
    const record = w.installs.all().get(ID_A)?.tools['aws']?.installs['work'];
    if (record === undefined) throw new Error('no install');
    record.signIn = 'ok';
    record.signedInAt = NOW;
  };

  test('before its first run an install with a script says unknown, and one with no script is counted from its rule and never runs anything', async () => {
    const w = world();
    await add(w, { timeLeft: undefined, setup: { kind: 'token' } });
    signedInAtNow(w);
    let calls = 0;
    w.script.run = async () => {
      calls += 1;
      return ran('1');
    };
    expect((await rows(w))[0]?.timeLeft).toMatchObject({ kind: 'left', via: 'rule', secondsLeft: 12 * 3600 });
    await w.watch.check();
    expect(calls).toBe(0);
    const w2 = world();
    await add(w2);
    expect((await rows(w2))[0]?.timeLeft).toEqual({ kind: 'unknown' });
  });

  test.each([
    ['a token', () => Promise.resolve(ran(TOKEN))],
    ['a sentence', () => Promise.resolve(ran('about two hours'))],
    ['a negative number', () => Promise.resolve(ran('-1'))],
    ['a number from a failed run', () => Promise.resolve(ran('300', 1))],
    ['a number from a run a signal ended', () => Promise.resolve(ran('300', null))],
    ['nothing', () => Promise.resolve(ran(''))],
    ['a refusal', () => Promise.resolve<ToolCommandResult>({ ran: false, refused: `aws · work needs ${TOKEN}` })],
    [
      'a throw',
      () => {
        throw new Error(TOKEN);
      },
    ],
  ])('%s is "could not read time left": recorded as that, and the text is nowhere', async (_name, answer) => {
    const w = world();
    await add(w);
    w.script.run = answer;
    await w.watch.check();
    const [row] = await rows(w);
    expect(row?.timeLeft).toEqual({ kind: 'unreadable', at: NOW });
    expect(JSON.stringify(await rows(w))).not.toContain(TOKEN);
    expect(JSON.stringify(await w.watch.credentialTimes())).not.toContain(TOKEN);
    expect(TimeLeftSchema.safeParse(row?.timeLeft).success).toBe(true);
  });

  test('a failure is named once, by tool and install only, until it changes', async () => {
    const w = world();
    await add(w);
    w.script.run = async () => ran(TOKEN);
    await w.watch.check();
    await w.watch.check();
    expect(w.logs).toEqual(['Tools: could not read time left of aws · work']);
    w.script.run = async () => ran('5');
    await w.watch.check();
    expect(w.logs).toEqual([
      'Tools: could not read time left of aws · work',
      'Tools: can read time left of aws · work again',
    ]);
    w.script.run = async () => ran(TOKEN);
    await w.watch.check();
    expect(w.logs).toHaveLength(3);
    expect(w.logs.join()).not.toContain(TOKEN);
  });

  test('a good reading after a bad one replaces it, and a sign-in that waits is not run at all', async () => {
    const w = world();
    await add(w);
    await w.service.add(
      addRequest({
        as: 'later',
        package: {
          manifest: manifest({ name: 'aws-later', setup: { kind: 'token' } }),
          skill: [{ path: 'SKILL.md', content: '# x\n' }],
        },
      }),
    );
    const asked: string[] = [];
    let answer = ran('x');
    w.script.run = async command => {
      asked.push(command.install ?? '');
      return answer;
    };
    await w.watch.check();
    expect((await rows(w)).find(row => row.name === 'aws · work')?.timeLeft.kind).toBe('unreadable');
    answer = ran('90');
    await w.watch.check();
    expect((await rows(w)).find(row => row.name === 'aws · work')?.timeLeft).toMatchObject({ secondsLeft: 90 });
    expect((await rows(w)).find(row => row.name === 'aws-later · later')?.timeLeft).toEqual({ kind: 'unknown' });
    expect(asked).not.toContain('later');
  });

  test('an install that is removed leaves nothing behind', async () => {
    const w = world();
    await add(w);
    w.script.run = async () => ran('50');
    await w.watch.check();
    await w.service.remove('aws', 'work', 'ferretry');
    await w.watch.check();
    await add(w);
    expect((await rows(w))[0]?.timeLeft).toEqual({ kind: 'unknown' });
  });

  test('the evening list reads an install that ends tonight, a self-maintaining one only once it failed, and one whose check cannot be read', async () => {
    const w = world();
    await add(w, {}, 'plain');
    await add(w, { name: 'argo', selfMaintaining: true, flake: manifest().flake }, 'ci');
    await add(w, { name: 'never', expiry: 'never', timeLeft: undefined }, 'forever');
    await add(w, { name: 'broken' }, 'broken');
    w.script.run = async command => {
      if (command.tool === 'broken') return ran(TOKEN);
      return ran(command.tool === 'argo' ? '0' : '1800');
    };
    await w.watch.check();
    expect(await w.watch.credentialTimes()).toEqual([
      { id: `${ID_A}/argo/ci`, name: 'argo · ci', expiresAt: NOW, renewable: false },
      {
        id: `${ID_A}/aws/plain`,
        name: 'aws · plain',
        expiresAt: new Date(T0 + 1_800_000).toISOString(),
        renewable: false,
      },
      // A check that cannot be read reaches the list with no time to name.
      { id: `${ID_A}/broken/broken`, name: 'broken · broken', renewable: false, unreadable: true },
    ]);
  });
});

describe('the runner, round two', () => {
  const add = async (w: ReturnType<typeof world>, as = 'work', over: Parameters<typeof manifest>[0] = {}) =>
    await w.service.add(
      addRequest({
        as,
        package: {
          manifest: manifest({ setup: { kind: 'none' }, ...over }),
          skill: [{ path: 'SKILL.md', content: '# x\n' }],
        },
      }),
    );
  const rows = async (w: ReturnType<typeof world>) => await w.service.signInRows();
  const tick = async () => {
    for (let n = 0; n < 20; n += 1) await Promise.resolve();
  };

  test('eligible first checks are pending until a completed reading, including while building', async () => {
    const w = world();
    await add(w);
    await add(w, 'waiting', { name: 'waiting', setup: { kind: 'token' } });
    await add(w, 'plain', { name: 'plain', timeLeft: undefined });
    const expected = [{ id: `${ID_A}/aws/work`, name: 'aws · work', renewable: false, pending: true as const }];
    expect(await w.watch.credentialTimes()).toEqual(expected);
    w.script.run = async () => ({ ran: false, transient: true, refused: 'building' });
    await w.watch.check();
    expect(await w.watch.credentialTimes()).toEqual(expected);
    w.script.run = async () => ran('bad');
    await w.watch.check();
    expect(await w.watch.credentialTimes()).toEqual([
      { id: `${ID_A}/aws/work`, name: 'aws · work', renewable: false, unreadable: true },
    ]);
  });

  test('every run names the package its command was chosen from, so a replaced package never runs against another install’s secrets', async () => {
    const w = world();
    await add(w);
    const named: unknown[] = [];
    w.script.run = async (_command, expected, expectedInstall) => {
      named.push({ expected, expectedInstall });
      return ran('60');
    };
    await w.watch.check();
    expect(named).toEqual([
      {
        expected: manifest({ setup: { kind: 'none' } }),
        expectedInstall: {
          install: 'work',
          revision: undefined,
          record: structuredClone(w.installs.all().get(ID_A)!.tools.aws!.installs.work!),
        },
      },
    ]);
  });

  test('a result is dropped when the install was replaced while its script ran: the new install starts with none', async () => {
    const w = world();
    await add(w);
    w.script.run = async () => {
      await w.service.remove('aws', 'work', 'ferretry');
      await add(w, 'work', { timeLeft: { command: ['other-time-left'] } });
      return ran('600');
    };
    await w.watch.check();
    expect((await rows(w))[0]?.timeLeft).toEqual({ kind: 'unknown' });
  });

  test('the count is taken when the script answered: a slow read is not subtracted twice', async () => {
    const w = world();
    await add(w);
    w.script.run = async () => {
      w.clock.ms += 8_000;
      return ran('600');
    };
    await w.watch.check();
    expect((await rows(w))[0]?.timeLeft).toMatchObject({
      secondsLeft: 600,
      endsAt: new Date(T0 + 8_000 + 600_000).toISOString(),
    });
  });

  test('a failed check keeps the last good reading for its remaining time and puts the install on tonight’s list, self-maintaining or not', async () => {
    const w = world();
    await add(w, 'work');
    await add(w, 'ci', { name: 'argo', selfMaintaining: true });
    w.script.run = async () => ran('600');
    await w.watch.check();
    w.clock.ms += 60_000;
    w.script.run = async () => ran(TOKEN);
    await w.watch.check();
    const [argo, aws] = await rows(w);
    for (const row of [argo, aws])
      expect(row?.timeLeft).toMatchObject({
        kind: 'left',
        via: 'script',
        secondsLeft: 540 - 0,
        unreadableSince: new Date(T0 + 60_000).toISOString(),
      });
    expect((await w.watch.credentialTimes()).map(time => [time.name, time.renewable, time.unreadable])).toEqual([
      ['argo · ci', false, true],
      ['aws · work', false, true],
    ]);
    // The last good reading is kept through more failures, and a good one clears the mark.
    await w.watch.check();
    expect((await rows(w))[0]?.timeLeft).toMatchObject({ endsAt: new Date(T0 + 600_000).toISOString() });
    w.script.run = async () => ran('900');
    await w.watch.check();
    expect((await rows(w))[0]?.timeLeft).not.toHaveProperty('unreadableSince');
    expect((await w.watch.credentialTimes()).map(time => [time.name, time.renewable, time.unreadable])).toEqual([
      ['argo · ci', true, undefined],
      ['aws · work', false, undefined],
    ]);
  });

  test('a run held off for a moment (still building at boot) leaves the previous reading, or none, and is not a failure', async () => {
    const w = world();
    await add(w);
    const building: ToolCommandResult = { ran: false, refused: 'aws · work is still building', transient: true };
    w.script.run = async () => building;
    await w.watch.check();
    expect((await rows(w))[0]?.timeLeft).toEqual({ kind: 'unknown' });
    w.script.run = async () => ran('600');
    await w.watch.check();
    w.script.run = async () => building;
    await w.watch.check();
    expect((await rows(w))[0]?.timeLeft).toMatchObject({ kind: 'left', secondsLeft: 600 });
    expect((await rows(w))[0]?.timeLeft).not.toHaveProperty('unreadableSince');
    expect(w.logs).toEqual([]);
    // A refusal that is not a pause (a missing secret) is a failure.
    w.script.run = async () => ({ ran: false, refused: 'aws · work needs the secret X' });
    await w.watch.check();
    expect((await rows(w))[0]?.timeLeft).toMatchObject({ unreadableSince: NOW });
  });

  test('installs are read a few at a time: slow scripts hold their own places, never the whole pass', async () => {
    const w = world();
    for (let n = 1; n <= 7; n += 1) await add(w, `i${String(n)}`);
    const release = Promise.withResolvers<void>();
    let live = 0;
    let most = 0;
    const started: string[] = [];
    w.script.run = async command => {
      live += 1;
      most = Math.max(most, live);
      started.push(command.install ?? '');
      await release.promise;
      live -= 1;
      return ran('600');
    };
    const pass = w.watch.check();
    await tick();
    expect(started).toHaveLength(TIME_LEFT_CONCURRENCY);
    release.resolve();
    await pass;
    expect(most).toBe(TIME_LEFT_CONCURRENCY);
    expect(started).toHaveLength(7);
  });

  test('a pass starts no script past its budget, and the installs it left out are read first next time', async () => {
    const w = world();
    for (let n = 1; n <= 9; n += 1) await add(w, `i${String(n)}`);
    let ranNow: string[] = [];
    w.script.run = async command => {
      ranNow.push(command.install ?? '');
      w.clock.ms += TIME_LEFT_PASS_MS / 2;
      return ran('600');
    };
    await w.watch.check();
    expect(ranNow.length).toBeLessThan(9);
    expect(ranNow.length).toBeGreaterThanOrEqual(2);
    const first = ranNow;
    ranNow = [];
    await w.watch.check();
    expect(first).not.toContain(ranNow[0]);
  });

  test('an aborted signal starts nothing, and a script already running is told to stop with the pass', async () => {
    const w = world();
    await add(w, 'a');
    await add(w, 'b');
    const early = new AbortController();
    early.abort();
    let calls = 0;
    w.script.run = async () => {
      calls += 1;
      return ran('600');
    };
    await w.watch.check(early.signal);
    expect(calls).toBe(0);
    const stopping = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    w.script.run = async command => {
      signals.push(command.signal);
      stopping.abort();
      return ran('600');
    };
    await w.watch.check(stopping.signal);
    expect(signals.length).toBeLessThanOrEqual(TIME_LEFT_CONCURRENCY);
    expect(signals.every(signal => signal === stopping.signal)).toBe(true);
    // The pass that was told to stop records nothing.
    expect((await rows(w)).map(row => row.timeLeft.kind)).toEqual(['unknown', 'unknown']);
  });
});

describe('the minute job', () => {
  test('the kernel scheduler runs the check at start and then once a minute on its clock, and stops with it', async () => {
    const clock = fixedClock(NOW);
    const checks: number[] = [];
    const log = { trace() {}, debug() {}, info() {}, warn() {}, error() {} } as never;
    const jobs = new JobRunner(clock, log);
    jobs.portFor('tools').add(timeLeftJob({ check: async () => void checks.push(clock.nowMs()) }));
    jobs.start();
    await clock.advance(0);
    expect(checks).toEqual([T0]);
    await clock.advance(59_000);
    expect(checks).toHaveLength(1);
    await clock.advance(1_000);
    await clock.advance(60_000);
    expect(checks).toEqual([T0, T0 + 60_000, T0 + 120_000]);
    await jobs.stop();
    await clock.advance(120_000);
    expect(checks).toHaveLength(3);
  });
});
