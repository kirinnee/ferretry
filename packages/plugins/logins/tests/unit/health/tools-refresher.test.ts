/**
 * The refresher's tools group (W1-20 part B) on a fake clock, fake installs and fake time-left outputs: the skip rules, a strictly
 * parsed time left (ok, garbage, a refusal, a timeout), the estimate from the last sign-in, "renewal needs you" at 80 % / 10
 * minutes, one run per tool per minute and one at a time, the order after the agent logins, and nothing of an answer in any
 * log. Nothing here starts a program, opens a secret or touches a disk.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import type { ToolCommand, ToolCommandResult, ToolListAnswer } from '@ferretry/plugin-tools/contract';
import { type HealthLogin, LoginHealth, type LoginHealthPorts } from '../../../daemon/lib/health/health.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';
import {
  MAX_SECONDS_LEFT,
  parseSecondsLeft,
  toolDueAt,
  toolSkip,
  expiresAtOf,
} from '../../../daemon/lib/health/tool-renewal.ts';
import {
  TIME_LEFT_MIN_GAP_MS,
  TIME_LEFT_RUN_MS,
  TOOLS_BUDGET_MS,
  ToolRenewals,
  type ToolsRunner,
} from '../../../daemon/lib/health/tools.ts';

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const START = '2026-12-21T20:00:00.000Z';
const START_MS = Date.parse(START);
const SECRET_OUTPUT = 'AKIA-THE-ANSWER-VALUE';

describe('parseSecondsLeft: strict', () => {
  it('reads one run of digits, with one trailing newline allowed', () => {
    should(parseSecondsLeft('3600')).equal(3600);
    should(parseSecondsLeft('3600\n')).equal(3600);
    should(parseSecondsLeft('3600\r\n')).equal(3600);
    should(parseSecondsLeft('0')).equal(0);
  });

  it('reads anything else as nothing', () => {
    for (const text of [
      '',
      '\n',
      ' 3600',
      '3600 ',
      '3600\n\n',
      '-5',
      '+5',
      '1.5',
      '1e3',
      '0x10',
      'soon',
      '3600 seconds',
      '12\n34',
      '1234567890',
    ])
      should(parseSecondsLeft(text)).be.undefined();
  });

  it('refuses more than ten years', () => {
    should(parseSecondsLeft(String(MAX_SECONDS_LEFT))).equal(MAX_SECONDS_LEFT);
    should(parseSecondsLeft(String(MAX_SECONDS_LEFT + 1))).be.undefined();
  });
});

describe('the pure rule', () => {
  it('skips a sign-in that is not ok, then a self-maintaining tool, then one that never expires, in that order', () => {
    const every = { every: '12h' } as const;
    should(toolSkip({ signIn: 'needed', selfMaintaining: true, expiry: 'never' })).equal('sign_in');
    should(toolSkip({ signIn: 'skipped', selfMaintaining: false, expiry: every })).equal('sign_in');
    should(toolSkip({ signIn: 'ok', selfMaintaining: true, expiry: 'never' })).equal('self_maintaining');
    should(toolSkip({ signIn: 'ok', selfMaintaining: false, expiry: 'never' })).equal('never_expires');
    should(toolSkip({ signIn: 'ok', selfMaintaining: false, expiry: every })).be.undefined();
  });

  it('a read time left wins; without one the end is the last sign-in plus `every`; neither is unknown', () => {
    const facts = { expiry: { every: '12h' }, signedInAt: START_MS } as const;
    should(expiresAtOf(facts, 600, START_MS + HOUR)).equal(START_MS + HOUR + 600 * SEC);
    should(expiresAtOf(facts, undefined, START_MS + HOUR)).equal(START_MS + 12 * HOUR);
    should(expiresAtOf({ expiry: { every: '12h' } }, undefined, START_MS)).be.undefined();
    should(expiresAtOf({ expiry: 'never', signedInAt: START_MS }, undefined, START_MS)).be.undefined();
  });

  it('due at 80 % of the life or 10 minutes before the end, whichever is first', () => {
    const end = START_MS + 12 * HOUR;
    // 12 h life: 80 % is 9 h 36 min in; the 10-minute lead would be at 11 h 50 min
    should(toolDueAt({ expiry: { every: '12h' } }, end)).equal(START_MS + 9 * HOUR + 36 * MIN);
    // 30 min life: the lead (minute 20) comes before 80 % (minute 24)
    should(toolDueAt({ expiry: { every: '30m' } }, START_MS + 30 * MIN)).equal(START_MS + 20 * MIN);
  });
});

interface Install {
  readonly tool: string;
  readonly install?: string;
  readonly project?: string;
  readonly signIn?: 'needed' | 'ok' | 'skipped';
  readonly signedInAt?: number;
  readonly expiry?: 'never' | { readonly every: string };
  readonly selfMaintaining?: boolean;
  readonly timeLeft?: readonly string[];
  /** The Registry revision this install selected (a 64-hex package hash); the global summary may say otherwise. */
  readonly revision?: string;
  /** What the GLOBAL package summary says, when it differs from what this install's selected revision says. */
  readonly global?: {
    readonly expiry?: 'never' | { readonly every: string };
    readonly timeLeft?: readonly string[];
    readonly selfMaintaining?: boolean;
  };
}

const answerOf = (installs: readonly Install[]): ToolListAnswer => ({
  packages: [...new Set(installs.map(install => install.tool))].map(name => {
    const first = installs.find(install => install.tool === name) as Install;
    return {
      name,
      flake: { ref: `github:example/${name}`, lock: `sha256-${'A'.repeat(43)}=` },
      setup: { kind: 'token' as const },
      secrets: [],
      expiry: first.global?.expiry ?? first.expiry ?? { every: '12h' },
      ...((first.global?.timeLeft ?? first.timeLeft) === undefined
        ? {}
        : { timeLeft: { command: [...((first.global?.timeLeft ?? first.timeLeft) as readonly string[])] } }),
      selfMaintaining: first.global?.selfMaintaining ?? first.selfMaintaining ?? false,
      skillFiles: 1,
      installs: installs.filter(install => install.tool === name).length,
      pending: false,
    };
  }),
  installs: installs.map(install => ({
    project: { id: install.project ?? 'p1', name: 'proj' },
    tool: install.tool,
    install: install.install ?? 'work',
    label: `${install.tool} · ${install.install ?? 'work'}`,
    default: true,
    signIn: install.signIn ?? 'ok',
    addedAt: START as never,
    ...(install.signedInAt === undefined ? {} : { signedInAt: new Date(install.signedInAt).toISOString() as never }),
    setup: 'token' as const,
    expiry: install.expiry ?? { every: '12h' },
    selfMaintaining: install.selfMaintaining ?? false,
    ...(install.timeLeft === undefined ? {} : { timeLeft: { command: [...install.timeLeft] } }),
    ...(install.revision === undefined ? {} : { packageRevision: install.revision }),
    secrets: [],
  })),
});

type Answer = string | ToolCommandResult | Error | 'hang';

function build(installs: readonly Install[]) {
  const clock = fixedClock(START);
  const runs: ToolCommand[] = [];
  const warns: string[] = [];
  const answers = new Map<string, Answer>();
  let listed: ToolListAnswer | Error | 'hang' = answerOf(installs);
  const open: Array<(result: ToolCommandResult) => void> = [];
  const runner: ToolsRunner = {
    list: async () => {
      if (listed === 'hang') return await new Promise<ToolListAnswer>(() => undefined);
      if (listed instanceof Error) throw listed;
      return listed;
    },
    runCommand: async command => {
      runs.push(command);
      const answer = answers.get(command.tool) ?? String(6 * 3600);
      if (answer === 'hang') return await new Promise<ToolCommandResult>(resolve => open.push(resolve));
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'string')
        return { ran: true, exitCode: 0, signal: null, stdout: answer, stderr: '', truncated: false };
      return answer;
    },
  };
  let held: ToolsRunner | undefined = runner;
  const group = new ToolRenewals({
    tools: () => held,
    clock,
    warn: (message, fields) => {
      warns.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
  });
  const live = new AbortController();
  return {
    clock,
    group,
    runs,
    warns,
    answers,
    open,
    pass: async () => await group.pass(live.signal),
    abort: () => live.abort(),
    list: (next: ToolListAnswer | Error | 'hang') => {
      listed = next;
    },
    away: () => {
      held = undefined;
    },
    state: (key = 'p1/aws/work') => group.snapshot().find(status => status.key === key),
  };
}

const tick = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
};

describe('the walk: skip rules', () => {
  it('walks past a sign-in that is not ok, a self-maintaining tool and a tool that never expires: no run, a closed word', async () => {
    const h = build([
      { tool: 'aws', signIn: 'needed', timeLeft: ['aws-time-left'] },
      { tool: 'argo', selfMaintaining: true, timeLeft: ['argo-time-left'] },
      { tool: 'ghx', expiry: 'never', timeLeft: ['ghx-time-left'] },
      { tool: 'skp', signIn: 'skipped', timeLeft: ['skp-time-left'] },
    ]);
    await h.pass();
    should(h.runs).eql([]);
    should(h.group.snapshot().map(s => [s.label, s.state, s.skip])).eql([
      ['argo · work', 'skipped', 'self_maintaining'],
      ['aws · work', 'skipped', 'sign_in'],
      ['ghx · work', 'skipped', 'never_expires'],
      ['skp · work', 'skipped', 'sign_in'],
    ]);
  });

  it('a tool with no time-left command and no sign-in time has no entry to go by: unknown, not renewed, nothing run', async () => {
    const h = build([{ tool: 'aws' }]);
    await h.pass();
    should(h.runs).eql([]);
    should(h.state()?.state).equal('unknown');
  });

  it('a machine without Tools has nothing to renew and says nothing', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['aws-time-left'] }]);
    h.away();
    await h.pass();
    should(h.group.snapshot()).eql([]);
    should(h.warns).eql([]);
  });
});

describe('a time-left command, through the Registry’s shared runner', () => {
  it('runs argv only, for ONE install, quiet, with a timeout and no ferret', async () => {
    const h = build([{ tool: 'aws', install: 'work', project: 'p9', timeLeft: ['aws-time-left', '--seconds'] }]);
    await h.pass();
    should(h.runs).eql([
      {
        project: 'p9',
        tool: 'aws',
        install: 'work',
        argv: ['aws-time-left', '--seconds'],
        timeoutMs: TIME_LEFT_RUN_MS,
        quiet: true,
      },
    ]);
    should(Object.hasOwn(h.runs[0] as object, 'ferret')).be.false();
  });

  it('plenty left: ok, with the end and the due time from the reading', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', String(6 * 3600));
    await h.pass();
    const status = h.state('p1/aws/work');
    should(status?.state).equal('ok');
    should(status?.expiresAt).equal(START_MS + 6 * HOUR);
    // 12 h life, 6 h left: 80 % of the life was at 9 h 36 min after (end − 12 h) = 3 h 36 min from now
    should(status?.dueAt).equal(START_MS + 6 * HOUR - 12 * HOUR + 9 * HOUR + 36 * MIN);
  });

  it('past 80 % of the life: needs you', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', String(2 * 3600));
    await h.pass();
    should(h.state()?.state).equal('needs_you');
  });

  it('inside the last 10 minutes of a short life: needs you (the lead comes first)', async () => {
    const h = build([{ tool: 'aws', expiry: { every: '30m' }, timeLeft: ['t'] }]);
    h.answers.set('aws', String(9 * 60));
    await h.pass();
    should(h.state()?.state).equal('needs_you');
    h.answers.set('aws', String(11 * 60));
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    await h.pass();
    should(h.state()?.state).equal('ok');
    h.answers.set('aws', String(10 * 60));
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    await h.pass();
    // exactly 10 minutes left: due at the lead
    should(h.state()?.state).equal('needs_you');
  });

  it('lapsed already (0 seconds): needs you', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', '0');
    await h.pass();
    should(h.state()?.state).equal('needs_you');
  });

  const unreadable: ReadonlyArray<readonly [string, Answer]> = [
    ['garbage', 'your session is fine'],
    ['two lines', '100\n200'],
    ['a float', '12.5'],
    ['empty', ''],
    ['a non-zero exit', { ran: true, exitCode: 2, signal: null, stdout: '3600', stderr: '', truncated: false }],
    [
      'a signal (the time ran out)',
      { ran: true, exitCode: null, signal: 'SIGKILL', stdout: '', stderr: '', truncated: false },
    ],
    ['a cut stream', { ran: true, exitCode: 0, signal: null, stdout: '3600', stderr: '', truncated: true }],
    ['a refusal', { ran: false, refused: 'aws · work waits for sign-in' }],
    ['a thrown run', new Error('the runner fell over')],
  ];
  for (const [name, answer] of unreadable) {
    it(`${name}: unknown, never fine`, async () => {
      const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
      h.answers.set('aws', answer);
      await h.pass();
      should(h.state()?.state).equal('unknown');
      should(h.state()?.expiresAt).be.undefined();
    });
  }

  it('a tool that was fine and then cannot be read is unknown at once, and said once by its name', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    await h.pass();
    should(h.state()?.state).equal('ok');
    h.answers.set('aws', 'garbage');
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    await h.pass();
    should(h.state()?.state).equal('unknown');
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    await h.pass();
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    await h.pass();
    should(h.warns.filter(warn => warn.includes('time left could not be read'))).have.length(1);
    should(h.warns[0]).containEql('aws · work');
  });

  it('what a command printed is in no warning', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', {
      ran: true,
      exitCode: 0,
      signal: null,
      stdout: SECRET_OUTPUT,
      stderr: SECRET_OUTPUT,
      truncated: false,
    });
    await h.pass();
    h.answers.set('aws', new Error(SECRET_OUTPUT));
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    await h.pass();
    should(h.warns.join('\n')).not.containEql(SECRET_OUTPUT);
    should(JSON.stringify(h.group.snapshot())).not.containEql(SECRET_OUTPUT);
  });
});

describe('an estimate from the last sign-in (no time-left command)', () => {
  it('not yet at 80 % of 12 h: ok, with the end at sign-in + 12 h', async () => {
    const h = build([{ tool: 'aws', signedInAt: START_MS - HOUR }]);
    await h.pass();
    should(h.runs).eql([]);
    should(h.state()?.state).equal('ok');
    should(h.state()?.expiresAt).equal(START_MS - HOUR + 12 * HOUR);
  });

  it('past 80 %: needs you; and a fresh sign-in puts it back to ok', async () => {
    const h = build([{ tool: 'aws', signedInAt: START_MS - 10 * HOUR }]);
    await h.pass();
    should(h.state()?.state).equal('needs_you');
    h.list(answerOf([{ tool: 'aws', signedInAt: START_MS }]));
    await h.pass();
    should(h.state()?.state).equal('ok');
  });
});

describe('rate limit and single flight', () => {
  it('one run per tool per minute: passes inside the minute use the kept reading, and the end stays right', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', String(4 * 3600));
    await h.pass();
    await h.clock.advance(30 * SEC);
    await h.pass();
    should(h.runs).have.length(1);
    await h.clock.advance(30 * SEC);
    await h.pass();
    should(h.runs).have.length(2);
    // the end is absolute: a kept reading never drifts with the clock
    should(h.state()?.expiresAt).equal(START_MS + MIN + 4 * HOUR);
  });

  it('a failed run is kept for the minute too: a broken command is not retried inside it', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', 'garbage');
    await h.pass();
    await h.pass();
    await h.pass();
    should(h.runs).have.length(1);
  });

  it('two installs of one tool each have their own run and their own minute', async () => {
    const h = build([
      { tool: 'aws', install: 'work', timeLeft: ['t'] },
      { tool: 'aws', install: 'home', timeLeft: ['t'] },
    ]);
    await h.pass();
    should(h.runs.map(run => run.install).toSorted()).eql(['home', 'work']);
  });

  it('a run that is still going is joined, never doubled', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', 'hang');
    const first = h.pass();
    await tick();
    const second = h.pass();
    await tick();
    should(h.runs).have.length(1);
    for (const release of h.open)
      release({ ran: true, exitCode: 0, signal: null, stdout: '21600', stderr: '', truncated: false });
    await Promise.all([first, second]);
    should(h.runs).have.length(1);
    should(h.state()?.state).equal('ok');
  });
});

describe('a pass that cannot finish', () => {
  it('no list in time: nothing is checked, and it is said', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.list('hang');
    const pass = h.pass();
    await tick();
    await h.clock.advance(6 * SEC);
    await pass;
    should(h.runs).eql([]);
    should(h.warns.some(warn => warn.includes('did not answer in time'))).be.true();
  });

  it('a list that throws reads like no list', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.list(new Error('Tools fell over'));
    await h.pass();
    should(h.runs).eql([]);
    should(h.warns.some(warn => warn.includes('did not answer in time'))).be.true();
  });

  it('an aborted pass starts no further run', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.abort();
    await h.pass();
    should(h.runs).eql([]);
  });

  it('the budget ends the pass and the next one goes on from where it stopped', async () => {
    const names = ['a1', 'a2', 'a3'];
    const h = build(names.map(tool => ({ tool, timeLeft: ['t'] })));
    // every run takes the whole budget on the fake clock
    h.answers.set('a1', 'hang');
    const first = h.pass();
    await tick();
    await h.clock.advance(TOOLS_BUDGET_MS);
    for (const release of h.open.splice(0))
      release({ ran: true, exitCode: 0, signal: null, stdout: '21600', stderr: '', truncated: false });
    await first;
    should(h.runs.map(run => run.tool)).eql(['a1']);
    h.answers.set('a1', '3600');
    await h.pass();
    should(h.runs.map(run => run.tool)).eql(['a1', 'a2', 'a3']);
  });

  it('a tool that is removed is forgotten, and a new install of the same name starts clean', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    await h.pass();
    h.list(answerOf([]));
    await h.pass();
    should(h.group.snapshot()).eql([]);
    h.list(answerOf([{ tool: 'aws', timeLeft: ['t'] }]));
    await h.pass();
    should(h.runs).have.length(2);
  });

  it('a package the list does not carry is not walked', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    const answer = answerOf([{ tool: 'aws', timeLeft: ['t'] }]);
    h.list({ ...answer, packages: [] });
    await h.pass();
    should(h.runs).eql([]);
    should(h.group.snapshot()).eql([]);
  });
});

describe('a walk that throws', () => {
  it('is unknown (never fine), said by the tool’s name, and the next tool is still walked', async () => {
    const clock = fixedClock(START);
    const warns: string[] = [];
    let said = 0;
    const group = new ToolRenewals({
      tools: () => ({
        list: async () =>
          answerOf([
            { tool: 'aws', timeLeft: ['t'] },
            { tool: 'gcp', signedInAt: START_MS },
          ]),
        // not readable: the group then warns, and the first warning throws (a port that fell over)
        runCommand: async () => ({ ran: true, exitCode: 1, signal: null, stdout: '', stderr: '', truncated: false }),
      }),
      clock,
      warn: message => {
        said += 1;
        warns.push(message);
        if (said === 1) throw new Error('the log fell over');
      },
    });
    await group.pass(new AbortController().signal);
    should(group.snapshot().map(status => [status.label, status.state])).eql([
      ['aws · work', 'unknown'],
      ['gcp · work', 'ok'],
    ]);
    should(warns.some(message => message.includes('could not be checked'))).be.true();
  });
});

describe('the order: after the agent logins, in the same pass', () => {
  it('runs after an agent login was read, and its trouble stops nothing', async () => {
    const order: string[] = [];
    const clock = fixedClock(START);
    const ports: LoginHealthPorts = {
      logins: async () => {
        order.push('logins');
        return [{ id: 'cx', harness: 'claude' } satisfies HealthLogin];
      },
      read: async () => {
        order.push('read');
        return undefined;
      },
      liveFerrets: async () => 0,
      refresh: async () => 'advanced',
      store: { load: async () => ({}), save: async () => undefined },
      changed: () => undefined,
      warn: () => undefined,
    };
    const group = new ToolRenewals({
      tools: () => ({
        list: async () => {
          order.push('tools');
          return answerOf([{ tool: 'aws', timeLeft: ['t'] }]);
        },
        runCommand: async () => {
          order.push('time-left');
          return { ran: true, exitCode: 0, signal: null, stdout: '3600', stderr: '', truncated: false };
        },
      }),
      clock,
      warn: () => undefined,
    });
    const health = new LoginHealth(ports, { clock, leases: new RefreshLeases(clock), groups: [group] });
    await health.pass(new AbortController().signal);
    should(order).eql(['logins', 'read', 'tools', 'time-left']);
  });
});

const REV_OLD = 'a'.repeat(64);
const REV_NEW = 'b'.repeat(64);

describe('each install is read by ITS selected Registry revision', () => {
  it('the global package says it never expires, but an installed revision does: that install is still marked needs_you', async () => {
    const h = build([
      {
        tool: 'aws',
        revision: REV_OLD,
        expiry: { every: '12h' },
        timeLeft: ['aws-old-time-left'],
        global: { expiry: 'never' },
      },
    ]);
    h.answers.set('aws', String(2 * 3600));
    await h.pass();
    should(h.state()?.state).equal('needs_you');
    should(h.state()?.skip).be.undefined();
  });

  it('the global package is self-maintaining, but the installed revision is not: it is still watched', async () => {
    const h = build([
      { tool: 'aws', revision: REV_OLD, timeLeft: ['t'], selfMaintaining: false, global: { selfMaintaining: true } },
    ]);
    h.answers.set('aws', String(2 * 3600));
    await h.pass();
    should(h.state()?.state).equal('needs_you');
  });

  it('the argv comes from the same revision as the expiry, and the run is bound to that revision', async () => {
    const h = build([
      {
        tool: 'aws',
        revision: REV_OLD,
        timeLeft: ['aws-old-time-left'],
        global: { timeLeft: ['aws-new-time-left'] },
      },
    ]);
    await h.pass();
    should(h.runs).have.length(1);
    should(h.runs[0]?.argv).eql(['aws-old-time-left']);
    should(h.runs[0]).have.property('expect').eql({ packageRevision: REV_OLD });
  });

  it('an install on the stored package binds its run to "no selected revision"', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    await h.pass();
    should(h.runs[0]).have.property('expect').eql({});
  });

  it('two projects on different revisions of one tool each run their own command and get their own verdict', async () => {
    const h = build([
      { tool: 'aws', project: 'p1', revision: REV_OLD, expiry: { every: '12h' }, timeLeft: ['old-cmd'] },
      { tool: 'aws', project: 'p2', revision: REV_NEW, expiry: 'never', timeLeft: undefined },
    ]);
    h.answers.set('aws', String(2 * 3600));
    await h.pass();
    should(h.runs.map(run => [run.project, run.argv, run.expect])).eql([
      ['p1', ['old-cmd'], { packageRevision: REV_OLD }],
    ]);
    should(h.state('p1/aws/work')?.state).equal('needs_you');
    should(h.state('p2/aws/work')?.state).equal('skipped');
    should(h.state('p2/aws/work')?.skip).equal('never_expires');
  });
});

describe('the WHOLE reading is bounded by the pass’s remaining time', () => {
  it('a read that never answers is cut at the deadline: unknown, said by name, and the pass ends', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', 'hang');
    let done = false;
    const pass = h.pass().then(() => {
      done = true;
    });
    await tick();
    await h.clock.advance(TOOLS_BUDGET_MS - 1);
    await tick();
    should(done).be.false();
    await h.clock.advance(1);
    await pass;
    should(done).be.true();
    should(h.state()?.state).equal('unknown');
    should(h.warns.some(warn => warn.includes('aws · work'))).be.true();
  });

  it('a read that starts late gets only what is left of the budget', async () => {
    const h = build([
      { tool: 'a1', timeLeft: ['t'] },
      { tool: 'a2', timeLeft: ['t'] },
    ]);
    h.answers.set('a1', 'hang');
    h.answers.set('a2', 'hang');
    const first = h.pass();
    await tick();
    await h.clock.advance(TOOLS_BUDGET_MS);
    await first;
    // the budget is spent: a2 was never started this pass
    should(h.runs.map(run => run.tool)).eql(['a1']);
  });

  it('the worker lane is free after a cut: the next pass checks the next tool while the cut read is still pending', async () => {
    const h = build([
      { tool: 'a1', timeLeft: ['t'] },
      { tool: 'a2', timeLeft: ['t'] },
    ]);
    h.answers.set('a1', 'hang');
    const first = h.pass();
    await tick();
    await h.clock.advance(TOOLS_BUDGET_MS);
    await first;
    h.answers.set('a2', '21600');
    await h.pass();
    should(h.runs.map(run => run.tool)).eql(['a1', 'a2']);
    should(h.state('p1/a2/work')?.state).equal('ok');
    should(h.state('p1/a1/work')?.state).equal('unknown');
  });

  it('at most one read per install is in flight: a cut read is not doubled by the next pass, and its late answer is kept', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['t'] }]);
    h.answers.set('aws', 'hang');
    const first = h.pass();
    await tick();
    await h.clock.advance(TOOLS_BUDGET_MS);
    await first;
    const second = h.pass();
    await tick();
    should(h.runs).have.length(1);
    await h.clock.advance(TOOLS_BUDGET_MS);
    await second;
    should(h.runs).have.length(1);
    should(h.state()?.state).equal('unknown');
    for (const release of h.open.splice(0))
      release({ ran: true, exitCode: 0, signal: null, stdout: '21600', stderr: '', truncated: false });
    await tick();
    await h.pass();
    should(h.runs).have.length(1);
    should(h.state()?.state).equal('ok');
  });
});
