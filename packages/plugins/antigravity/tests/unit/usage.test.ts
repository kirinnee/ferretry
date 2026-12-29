/**
 * WHAT IS LEFT ON THE MACHINE'S ANTIGRAVITY SIGN-IN: `agy usage --json` read by group and window (the sample is a made-up copy of a real
 * answer: two groups, each with a weekly and a 5-hour bucket; the group nobody used has no `reset_time`), the one run of the program,
 * the reader that keeps an answer a minute, and the route.
 */
import { describe, expect, test } from 'bun:test';
import { AntigravityUsageReader, parseAntigravityUsage } from '../../daemon/lib/usage.ts';
import { runAgyUsage } from '../../daemon/lib/usage-child.ts';
import { antigravityUsageRoutes } from '../../daemon/lib/usage-routes.ts';
import manifest from '../../manifest.ts';

const SAMPLE = await Bun.file(new URL('../fixtures/agy-usage.made-up.json', import.meta.url)).text();

const answer = (groups: unknown): string => JSON.stringify({ command: { name: 'usage', data: { groups } } });

describe('reading agy usage', () => {
  test('both groups, each with its two windows, by their own words; the reset time is missing where nothing was used', () => {
    const usage = parseAntigravityUsage(SAMPLE);
    expect(usage.state).toBe('read');
    if (usage.state !== 'read') return;
    expect(usage.groups.map(group => group.name)).toEqual(['Gemini Models', 'Claude and GPT models']);
    const [gemini, other] = usage.groups;
    expect(gemini?.windows.map(item => [item.window, item.left])).toEqual([
      ['weekly', 0.42],
      ['5h', 0.42],
    ]);
    expect(gemini?.windows[0]?.resetAt).toBe(Date.parse('2027-01-02T03:04:05Z'));
    expect(other?.windows.map(item => item.window)).toEqual(['weekly', '5h']);
    for (const item of other?.windows ?? []) expect('resetAt' in item).toBe(false);
  });

  test('a window this build does not know stays, by its own name; the id stands in for a missing window word', () => {
    const usage = parseAntigravityUsage(
      answer([
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'g-month', name: 'Monthly Limit Remaining', window: 'monthly', remaining_fraction: 0.5 },
            { id: 'g-extra', remaining_fraction: 0.1, reset_time: 'not a time' },
          ],
        },
      ]),
    );
    expect(usage).toEqual({
      state: 'read',
      groups: [
        {
          name: 'Gemini Models',
          windows: [
            { window: 'monthly', name: 'Monthly Limit Remaining', left: 0.5 },
            { window: 'g-extra', name: 'g-extra', left: 0.1 },
          ],
        },
      ],
    });
  });

  test('a number outside 0 to 1 is held inside it; a bucket with no number or no name is left out, never a zero', () => {
    const usage = parseAntigravityUsage(
      answer([
        {
          name: 'G',
          buckets: [
            { window: 'weekly', remaining_fraction: 1.0000001 },
            { window: '5h', remaining_fraction: -0.2 },
            { window: 'monthly' },
            { remaining_fraction: 0.3 },
            'not a bucket',
          ],
        },
        { name: 'Empty group', buckets: [{ window: 'weekly' }] },
      ]),
    );
    expect(usage).toEqual({
      state: 'read',
      groups: [
        {
          name: 'G',
          windows: [
            { window: 'weekly', name: 'weekly', left: 1 },
            { window: '5h', name: '5h', left: 0 },
          ],
        },
      ],
    });
  });

  test('an answer that cannot be read says so in one sentence, never an empty list', () => {
    for (const text of [
      '',
      'not json',
      '{}',
      answer([]),
      answer([{ name: 'G', buckets: [] }]),
      '{"command":{"data":{"groups":3}}}',
    ])
      expect(parseAntigravityUsage(text)).toEqual({
        state: 'unavailable',
        reason: 'Antigravity answered, but not in a form this version of Ferretry can read.',
      });
  });
});

describe('the reader', () => {
  const reader = (
    overrides: { program?: () => Promise<{ binary: string } | undefined>; text?: () => string | undefined } = {},
  ) => {
    const log = { runs: 0, now: 1_000 };
    return {
      log,
      reader: new AntigravityUsageReader({
        program: overrides.program ?? (async () => ({ binary: '/pinned/antigravity' })),
        run: async () => {
          log.runs += 1;
          await Promise.resolve();
          return overrides.text === undefined ? SAMPLE : overrides.text();
        },
        nowMs: () => log.now,
      }),
    };
  };

  test('says Antigravity is not installed when there is no program, and runs nothing', async () => {
    const r = reader({ program: async () => undefined });
    expect(await r.reader.read()).toEqual({
      state: 'unavailable',
      reason: 'Antigravity is not installed on this computer.',
    });
    expect(r.log.runs).toBe(0);
  });

  test('a run that did not finish is "did not answer"; the failure is kept ten seconds, not a minute', async () => {
    const r = reader({ text: () => undefined });
    const first = await r.reader.read();
    expect(first.state).toBe('unavailable');
    await r.reader.read();
    expect(r.log.runs).toBe(1);
    r.log.now += 10_001;
    await r.reader.read();
    expect(r.log.runs).toBe(2);
  });

  test('two reads at once ask agy once; a good answer is kept a minute, then read again', async () => {
    const r = reader();
    const [one, two] = await Promise.all([r.reader.read(), r.reader.read()]);
    expect(one).toBe(two);
    expect(one.state).toBe('read');
    expect(r.log.runs).toBe(1);
    r.log.now += 59_000;
    await r.reader.read();
    expect(r.log.runs).toBe(1);
    r.log.now += 2_000;
    await r.reader.read();
    expect(r.log.runs).toBe(2);
  });
});

describe('the run of agy usage', () => {
  const kernelOf = (
    answer: { stdout?: string; exitCode?: number | null; refuse?: boolean },
    record: { program?: string; args?: readonly string[]; options?: unknown } = {},
  ) =>
    ({
      spawn: {
        run: async (program: string, args: readonly string[], options: unknown) => {
          Object.assign(record, { program, args, options });
          if (answer.refuse === true) throw new Error('over the cap, or the time ran out');
          return {
            exitCode: answer.exitCode === undefined ? 0 : answer.exitCode,
            signal: null,
            stdout: answer.stdout ?? '',
            stderr: 'noise',
          };
        },
      },
    }) as never;

  test('runs the program with usage --json, the machine sign-in home, a sealed environment, a time limit and a byte cap, and returns what it printed', async () => {
    const record: { program?: string; args?: readonly string[]; options?: Record<string, unknown> } = {};
    const text = await runAgyUsage(kernelOf({ stdout: '{"a":1}' }, record), '/state/home')('/pinned/antigravity');
    expect(text).toBe('{"a":1}');
    expect(record.program).toBe('/pinned/antigravity');
    expect(record.args).toEqual(['usage', '--json']);
    expect(record.options).toMatchObject({
      sealed: true,
      maxBytes: 256 * 1024,
      env: { HOME: '/state/home', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    });
    expect(record.options?.timeout).toBeDefined();
  });

  test('a program that fails, is ended by a signal, or runs over the cap or the time (the run refuses) gives nothing', async () => {
    expect(await runAgyUsage(kernelOf({ stdout: 'x', exitCode: 1 }), '/h')('/p')).toBeUndefined();
    expect(await runAgyUsage(kernelOf({ stdout: 'x', exitCode: null }), '/h')('/p')).toBeUndefined();
    expect(await runAgyUsage(kernelOf({ refuse: true }), '/h')('/p')).toBeUndefined();
  });
});

describe('the usage route', () => {
  test('answers the reader’s answer, checked against its contract, and is declared like the other reads (person, configure, never stored)', async () => {
    const table = antigravityUsageRoutes({
      read: async () => ({ state: 'unavailable', reason: 'Antigravity did not answer.' }),
      held: () => ({}),
      left: async () => ({}),
    });
    const response = await table['GET /v1/antigravity/usage']({ request: { query: new Map() } } as never);
    expect(JSON.parse(response.body)).toEqual({ state: 'unavailable', reason: 'Antigravity did not answer.' });
    const declared = JSON.stringify(
      (manifest.actions?.routes ?? []).find(route => JSON.stringify(route).includes('/usage')),
    );
    expect(declared).toContain('configure');
    expect(declared).toContain('"noStore":true');
  });
});
