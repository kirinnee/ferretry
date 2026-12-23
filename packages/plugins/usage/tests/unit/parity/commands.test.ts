/** Parity rows V-0056, V-0211, V-0235 (docs/design/rebuild-parity.md, usage). */
import { describe, expect, test } from 'bun:test';
import { fileProblemInTerminal, replacedWaitingWords, savedBesideWaitingInTerminal } from '@ferretry/kernel/contract';
import type { CliHalf, PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli, { UNSUPPORTED_OUT, UNSUPPORTED_TRACE } from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';
import { minimalReport } from '../contract/performance-report-fixtures.ts';

interface Call {
  readonly route: string;
  readonly init?: {
    readonly params?: Record<string, string>;
    readonly query?: Record<string, string>;
    readonly body?: unknown;
  };
}

function run(answers: Record<string, unknown | ((call: Call) => unknown)>) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      const call = { route, ...(init === undefined ? {} : { init }) } as Call;
      calls.push(call);
      const answer = answers[route];
      const value = typeof answer === 'function' ? (answer as (call: Call) => unknown)(call) : answer;
      if (value instanceof Error) throw value;
      return value as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const half = cli.build?.({ manifest, client, io }) as CliHalf<typeof manifest>;
  const verb = (
    name: 'usage' | 'login budget' | 'daemon profile',
    args: string[],
    options: VerbInvocation['options'] = {},
  ) => half.verbs[name]({ args, options });
  return { calls, out, err, verb };
}

/** `GET /v1/logins` as the daemon answers it: the logins this machine has (`work` and `claude-a`). */
const LOGINS = { 'GET /v1/logins': { format: 1, machine: 'laptop', logins: [{ id: 'work' }, { id: 'claude-a' }] } };

describe('fy usage (was fy analytics)', () => {
  test('V-0056 the words after the verb are one insights query, read from the daemon', async () => {
    const t = run({ 'GET /v1/usage/insights': { kind: 'aggregate', results: [], scope: { indexed: 0, matched: 0 } } });

    await t.verb('usage', ['sum', 'by', '(model)'], { json: true });

    expect(t.calls).toEqual([{ route: 'GET /v1/usage/insights', init: { query: { q: 'sum by (model)' } } }]);
    expect(JSON.parse(t.out.join('')).kind).toBe('aggregate');
  });

  test('V-0056 no words reads the default query, with no q sent', async () => {
    const t = run({ 'GET /v1/usage/insights': { kind: 'aggregate', results: [], scope: { indexed: 0, matched: 0 } } });

    await t.verb('usage', [], { json: true });

    expect(t.calls).toEqual([{ route: 'GET /v1/usage/insights', init: {} }]);
  });
});

/** A login's budget as `GET /v1/usage/budgets` carries it (the version IN EFFECT). */
const STANDING = (login: string, daily: { trigger?: number; hard?: number }) => ({
  'GET /v1/usage/budgets': {
    // What is IN EFFECT (the file's version), with the etag it was read with: what fy builds the edit on.
    limits: { [login]: { daily } },
    timeZone: 'UTC',
    etag: 'etag-usage-1',
    budgets: [
      {
        login,
        budget: {
          timeZone: 'UTC',
          timeZoneSet: true,
          daily: {
            ...daily,
            spentUsd: 0,
            level: 'ok',
            startsAt: '2026-10-13T00:00:00.000Z',
            resetsAt: '2026-10-14T00:00:00.000Z',
          },
          level: 'ok',
          unpriced: 0,
          measured: true,
        },
      },
    ],
  },
});
const NO_STANDING = { 'GET /v1/usage/budgets': { budgets: [], limits: {}, etag: 'etag-usage-1' } };
/** What `PATCH /v1/usage/budget` answers: the version in effect afterwards, what waits, what was replaced. */
const ANSWER = (over: Record<string, unknown> = {}) => ({
  outcome: 'applied',
  etag: 'e2',
  budgets: {},
  waiting: [],
  replaced: [],
  problem: false,
  ...over,
});
const patchesOf = (t: { calls: Call[] }) =>
  t.calls.filter(call => call.route === 'PATCH /v1/usage/budget').map(call => call.init?.body);

describe('fy login budget (was fy credential budget)', () => {
  test('V-0211 with no level it shows the login’s budget IN EFFECT and its standing, and what waits in the file', async () => {
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'GET /v1/config/status': { pending: [{ path: 'usage.yaml', etag: 'e9', changes: ['a limit goes up'] }] },
    });

    expect(await t.verb('login budget', ['work'])).toBe(0);

    expect(t.out[0]).toContain('work:');
    expect(t.out[0]).toContain('60');
    // v4's line ends with where to see what it spent; what waits comes after, WHAT first and the command second.
    // `login ls` answers for every login; `login check` says "nothing to check" for one made from environment variables.
    expect(t.out[0]).toContain('What it spent: `fy login ls`.');
    expect(t.out[0]).not.toContain('login check');
    expect(t.out[0]).toContain('holds a change that is not in effect yet: “a limit goes up”');
    expect(t.calls.some(call => call.route === 'GET /v1/config/file')).toBe(false);
  });

  test('V-0211 / F6 a login this machine does not have is refused as v4 refused it, and nothing is read or written', async () => {
    const t = run({ ...LOGINS, ...NO_STANDING });

    expect(await t.verb('login budget', ['nope'])).toBe(1);
    expect(await t.verb('login budget', ['nope'], { 'daily-hard': '60' })).toBe(1);

    expect(t.err[0]).toBe('No login "nope" on this machine.\n');
    expect(t.out).toEqual([]);
    expect(t.calls.map(call => call.route)).toEqual(['GET /v1/logins', 'GET /v1/logins']);
  });

  test('V-0211 a level is sent as ONE login’s whole entry made from what is in effect, through the route, never a text', async () => {
    const t = run({
      ...LOGINS,
      ...STANDING('work', { trigger: 30, hard: 60 }),
      'PATCH /v1/usage/budget': ANSWER({ budgets: { work: { daily: { trigger: 30, hard: 80 } } } }),
    });

    expect(await t.verb('login budget', ['work'], { 'daily-hard': '80' })).toBe(0);

    expect(patchesOf(t)).toEqual([
      {
        login: 'work',
        budget: { daily: { trigger: 30, hard: 80 } },
        etag: 'etag-usage-1',
        from: { daily: { trigger: 30, hard: 60 } },
      },
    ]);
    expect(t.calls.some(call => call.route === 'PUT /v1/config/file' || call.route === 'GET /v1/config/file')).toBe(
      false,
    );
    expect(t.out[0]).toContain("work's budget is now daily: trigger $30.00, hard $80.00");
  });

  test('V-0211 --clear sends the login with no budget; --time-zone is its OWN second call, after the budget', async () => {
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': ANSWER({ timeZone: 'Asia/Tokyo' }),
    });
    expect(await t.verb('login budget', ['work'], { clear: true, 'time-zone': 'Asia/Tokyo' })).toBe(0);
    // The zone call carries the etag the budget call's ANSWER left (the file moved by that very save).
    expect(patchesOf(t)).toEqual([
      { login: 'work', budget: null, etag: 'etag-usage-1', from: { daily: { hard: 60 } } },
      // The zone the edit began with: the view names UTC.
      { timeZone: 'Asia/Tokyo', etag: 'e2', from: 'UTC' },
    ]);
    expect(t.out[0]).toContain('Budgets now count days in Asia/Tokyo.');
  });

  test('V-0211 --dry-run says what would change and calls nothing that writes', async () => {
    const dry = run({ ...LOGINS, ...NO_STANDING });
    expect(await dry.verb('login budget', ['work'], { 'daily-hard': '60', 'dry-run': true })).toBe(0);
    expect(dry.calls.map(call => call.route)).toEqual(['GET /v1/logins', 'GET /v1/usage/budgets']);
    expect(dry.out[0]).toContain('Would set');
    // The JSON of a dry run carries the same four names.
    const json = run({ ...LOGINS, ...NO_STANDING });
    await json.verb('login budget', ['work'], { 'daily-hard': '60', 'dry-run': true, json: true });
    expect(JSON.parse(json.out.join(''))).toMatchObject({
      outcome: 'dry-run',
      waiting: [],
      replaced: [],
      problem: false,
    });
  });

  test('V-0211 a raise is HELD: the line says it is NOT in effect, what it still is, WHAT waits before any command, and exits non-zero', async () => {
    const held = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': ANSWER({
        outcome: 'pending',
        budgets: { work: { daily: { hard: 60 } } },
        waiting: ['login "work"’s daily hard limit in dollars goes up from 60 to 90'],
      }),
    });
    expect(await held.verb('login budget', ['work'], { 'daily-hard': '90' })).toBe(1);
    const said = held.out[0] ?? '';
    expect(said).toContain("work's budget is NOT in effect yet: it is still daily: hard $60.00.");
    expect(said).toContain('goes up from 60 to 90');
    // WHAT waits comes before any confirm command, and no command with a file is named.
    expect(said.indexOf('goes up from 60 to 90')).toBeLessThan(said.indexOf('config confirm'));
    expect(said).not.toContain('config confirm usage.yaml');
    expect(said).not.toContain('tighter');
  });

  test('V-0211 a lowering is in effect while another login’s raise waits; what it REPLACED and a file problem are said; --json carries all four names in every case', async () => {
    const answer = ANSWER({
      budgets: { work: { daily: { hard: 40 } } },
      waiting: ['login "other"’s daily hard limit in dollars goes up from 6 to 60'],
      replaced: ['login "work"’s daily hard limit in dollars goes up from 60 to 600'],
      problem: true,
    });
    const t = run({ ...LOGINS, ...STANDING('work', { hard: 60 }), 'PATCH /v1/usage/budget': answer });
    // The budget IS in effect: a file with a problem elsewhere is said FIRST and does not fail the change (as in agent control).
    expect(await t.verb('login budget', ['work'], { 'daily-hard': '40' })).toBe(0);
    expect(t.out[0]?.startsWith(fileProblemInTerminal({ file: 'usage.yaml', binary: 'fy' }))).toBe(true);
    expect(t.out[0]).toContain("work's budget is now daily: hard $40.00.");
    // The shared words come from the kernel's functions, never copied here: a sentence there may change.
    expect(t.out[0]).toContain(
      savedBesideWaitingInTerminal({
        file: 'usage.yaml',
        binary: 'fy',
        sentences: ['login "other"’s daily hard limit in dollars goes up from 6 to 60'],
      }),
    );
    expect(t.out[0]).toContain(
      replacedWaitingWords(['login "work"’s daily hard limit in dollars goes up from 60 to 600']),
    );
    expect(t.out[0]).toContain(fileProblemInTerminal({ file: 'usage.yaml', binary: 'fy' }));

    const json = run({ ...LOGINS, ...STANDING('work', { hard: 60 }), 'PATCH /v1/usage/budget': answer });
    await json.verb('login budget', ['work'], { 'daily-hard': '40', json: true });
    expect(JSON.parse(json.out.join(''))).toMatchObject({
      login: 'work',
      outcome: 'applied',
      waiting: ['login "other"’s daily hard limit in dollars goes up from 6 to 60'],
      replaced: ['login "work"’s daily hard limit in dollars goes up from 60 to 600'],
      problem: true,
    });
  });

  test('V-0211 the REPEAT case (the same budget again) still sends the login and says "already", with the four names in --json', async () => {
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': ANSWER({ budgets: { work: { daily: { hard: 60 } } } }),
    });
    expect(await t.verb('login budget', ['work'], { 'daily-hard': '60' })).toBe(0);
    expect(patchesOf(t)).toEqual([
      { login: 'work', budget: { daily: { hard: 60 } }, etag: 'etag-usage-1', from: { daily: { hard: 60 } } },
    ]);
    expect(t.out[0]).toContain("work's budget is already daily: hard $60.00.");
    const json = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': ANSWER({ budgets: { work: { daily: { hard: 60 } } } }),
    });
    await json.verb('login budget', ['work'], { 'daily-hard': '60', json: true });
    expect(JSON.parse(json.out.join(''))).toMatchObject({
      outcome: 'applied',
      waiting: [],
      replaced: [],
      problem: false,
    });
  });

  test('V-0211 a call the daemon refuses: the last line says where the login STILL stands, the exit is non-zero, nothing hidden', async () => {
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': () =>
        new Error('usage.yaml changed since it was read; read it again and redo the change'),
    });
    expect(await t.verb('login budget', ['work'], { 'daily-hard': '40' })).toBe(1);
    const said = t.out[0] ?? '';
    expect(said).toContain("work's budget was NOT saved: usage.yaml changed since it was read");
    expect(said.trimEnd().split('\n').at(-1)).toBe("work's budget is STILL daily: hard $60.00.");
  });

  test('V-0211 a reason with control characters is made safe for one line before it is printed; the last line comes from where the login stands, not from what was asked', async () => {
    const hostile = 'unknown key "\u001b[2K\u202eevil\u0007"\nfake line';
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': () => new Error(hostile),
    });
    expect(await t.verb('login budget', ['work'], { 'daily-hard': '40' })).toBe(1);
    const said = t.out.join('');
    expect(said).not.toContain('\u001b');
    expect(said).not.toContain('\u202e');
    expect(said).not.toContain('\u0007');
    expect(said.split('\n').filter(line => line.startsWith('fake line'))).toEqual([]);
    expect(said.trimEnd().split('\n').at(-1)).toBe("work's budget is STILL daily: hard $60.00.");
  });

  test('V-0211 "already" and the zone line are said from the ANSWER: the asked-for zone is not claimed when the daemon says another', async () => {
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': ANSWER({ budgets: { work: { daily: { hard: 60 } } }, timeZone: 'UTC' }),
    });
    expect(await t.verb('login budget', ['work'], { 'daily-hard': '60', 'time-zone': 'Asia/Tokyo' })).toBe(0);
    expect(t.out[0]).toContain("work's budget is already daily: hard $60.00.");
    expect(t.out[0]).toContain('Budgets now count days in UTC.');
    expect(t.out[0]).not.toContain('Asia/Tokyo');
  });

  test('V-0211 the budget line is said from the ANSWER too: asked for what is in effect, the daemon says another is, and that is what is printed', async () => {
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': ANSWER({ budgets: { work: { daily: { hard: 50 } } } }),
    });
    expect(await t.verb('login budget', ['work'], { 'daily-hard': '60' })).toBe(0);
    expect(t.out[0]).toContain("work's budget is now daily: hard $50.00.");
    expect(t.out[0]).not.toContain('already');
  });

  test('V-0211 the zone call fails after the budget was saved: both halves are said', async () => {
    let calls = 0;
    const t = run({
      ...LOGINS,
      ...STANDING('work', { hard: 60 }),
      'PATCH /v1/usage/budget': () =>
        calls++ === 0 ? ANSWER({ budgets: { work: { daily: { hard: 40 } } } }) : new Error('the daemon is busy'),
    });
    expect(await t.verb('login budget', ['work'], { 'daily-hard': '40', 'time-zone': 'Asia/Tokyo' })).toBe(1);
    expect(t.out[0]).toContain("work's budget is now daily: hard $40.00.");
    expect(t.out[0]).toContain('The time zone was NOT saved: the daemon is busy');
  });

  test('V-0211 a missing login id, a bad level and a bad zone are refused before the daemon is asked to write', async () => {
    const noId = run({});
    expect(await noId.verb('login budget', [])).toBe(2);
    expect(noId.calls).toEqual([]);

    const bad = run({ ...NO_STANDING });
    expect(await bad.verb('login budget', ['work'], { 'daily-hard': 'lots' })).toBe(1);
    expect(await bad.verb('login budget', ['work'], { 'time-zone': 'Mars/Olympus' })).toBe(1);
    expect(bad.calls.some(call => call.route === 'PATCH /v1/usage/budget')).toBe(false);
  });
});

describe('fy daemon profile', () => {
  const finished = { 'POST /v1/diagnostics/profile': { state: 'finished', id: 'p1', report: minimalReport() } };

  test('V-0235 --seconds is a whole number from 5 to 300, checked before a window opens', async () => {
    const t = run(finished);
    expect(await t.verb('daemon profile', [], { seconds: '4' })).toBe(1);
    expect(await t.verb('daemon profile', [], { seconds: '301' })).toBe(1);
    expect(await t.verb('daemon profile', [], { seconds: '5.5' })).toBe(1);
    expect(t.calls).toEqual([]);
  });

  test('V-0235 a finished report is printed readably, or as the protocol document with --json', async () => {
    const readable = run(finished);
    expect(await readable.verb('daemon profile', [], { seconds: '5' })).toBe(0);
    expect(readable.calls[0]).toEqual({ route: 'POST /v1/diagnostics/profile', init: { body: { seconds: 5 } } });
    expect(readable.out.join('')).not.toBe('');

    const json = run(finished);
    await json.verb('daemon profile', [], { json: true });
    expect(JSON.parse(json.out.join('')).version).toBe(1);
  });

  test('V-0235 --out and --trace-syscalls are refused out loud, naming the CLI shell facility they need', async () => {
    const out = run(finished);
    expect(await out.verb('daemon profile', [], { out: 'report.json' })).toBe(2);
    expect(out.err).toEqual([UNSUPPORTED_OUT]);

    const trace = run(finished);
    expect(await trace.verb('daemon profile', [], { 'trace-syscalls': true })).toBe(2);
    expect(trace.err).toEqual([UNSUPPORTED_TRACE]);
    expect(out.calls.concat(trace.calls)).toEqual([]);
  });

  test.skip('V-0235 --out writes the full report to a file and --trace-syscalls adds the strace/fs_usage table — pending port: the CLI shell’s file-write and process-run facilities (CliContext carries only `client` and `io`)', () => {});
});
