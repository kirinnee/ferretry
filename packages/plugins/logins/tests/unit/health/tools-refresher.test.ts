/**
 * The refresher's tools group (W1-20 part B) on a fake clock, fake installs and fake time-left outputs: the skip rules, a strictly
 * parsed time left (ok, garbage, a refusal, a timeout), the estimate from the last sign-in, "renewal needs you" at 80 % / 10
 * minutes, one run per tool per minute and one at a time, the order after the agent logins, and nothing of an answer in any
 * log. Nothing here starts a program, opens a secret or touches a disk.
 *
 * The tools come from the renewal source Tools fills (`LoginsToolRenewals`): the fake contributor below answers in the contract's
 * plain data, and the stand-in for Tools' own run turns a time-left run's output into seconds exactly as the real one does, so the
 * old fixtures (what a command printed, a refusal, a signal, a cut stream) keep their meaning.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { Log } from '@ferretry/kernel/contract';
import { HookEngine } from '@ferretry/kernel/host';
import { definePlugin } from '@ferretry/kernel/manifest';
import { fixedClock } from '@ferretry/kernel/testing';
import { AskAhead } from '../../../daemon/lib/health/ask-ahead.ts';
import {
  LoginsToolRenewals,
  MAX_SECONDS_LEFT,
  parseSecondsLeft,
  type ToolRenewalList,
  type ToolRenewalSource,
  type ToolTimeLeftAnswer,
} from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { type HealthLogin, LoginHealth, type LoginHealthPorts } from '../../../daemon/lib/health/health.ts';
import { RefreshLeases } from '../../../daemon/lib/health/refresh-leases.ts';
import { toolDueAt, toolSkip, expiresAtOf } from '../../../daemon/lib/health/tool-renewal.ts';
import {
  TIME_LEFT_MIN_GAP_MS,
  TIME_LEFT_RUN_MS,
  TOOLS_BUDGET_MS,
  ToolRenewals,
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
    const facts = { expiry: { every: '12h', everyMs: 12 * HOUR }, signedInAt: START_MS } as const;
    should(expiresAtOf(facts, 600, START_MS + HOUR)).equal(START_MS + HOUR + 600 * SEC);
    should(expiresAtOf(facts, undefined, START_MS + HOUR)).equal(START_MS + 12 * HOUR);
    should(expiresAtOf({ expiry: { every: '12h', everyMs: 12 * HOUR } }, undefined, START_MS)).be.undefined();
    // a rule whose length the source could not tell is not estimated from
    should(expiresAtOf({ expiry: { every: 'soon' }, signedInAt: START_MS }, undefined, START_MS)).be.undefined();
    should(expiresAtOf({ expiry: 'never', signedInAt: START_MS }, undefined, START_MS)).be.undefined();
  });

  it('due at 80 % of the life or 10 minutes before the end, whichever is first', () => {
    const end = START_MS + 12 * HOUR;
    // 12 h life: 80 % is 9 h 36 min in; the 10-minute lead would be at 11 h 50 min
    should(toolDueAt({ expiry: { every: '12h', everyMs: 12 * HOUR } }, end)).equal(START_MS + 9 * HOUR + 36 * MIN);
    // 30 min life: the lead (minute 20) comes before 80 % (minute 24)
    should(toolDueAt({ expiry: { every: '30m', everyMs: 30 * MIN } }, START_MS + 30 * MIN)).equal(START_MS + 20 * MIN);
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
  readonly packageRevision?: string;
}

const lifeOf = (every: string): number =>
  Number(every.slice(0, -1)) * ({ m: MIN, h: HOUR, d: 24 * HOUR }[every.slice(-1) as 'm' | 'h' | 'd'] as number);

const answerOf = (installs: readonly Install[]): ToolRenewalList => ({
  installs: installs.map(install => {
    const expiry = install.expiry ?? { every: '12h' };
    return {
      project: install.project ?? 'p1',
      tool: install.tool,
      install: install.install ?? 'work',
      label: `${install.tool} · ${install.install ?? 'work'}`,
      signIn: install.signIn ?? 'ok',
      ...(install.signedInAt === undefined ? {} : { signedInAt: install.signedInAt }),
      expiry: expiry === 'never' ? 'never' : { every: expiry.every, everyMs: lifeOf(expiry.every) },
      ...(install.timeLeft === undefined ? {} : { timeLeft: [...install.timeLeft] }),
      ...(install.packageRevision === undefined ? {} : { packageRevision: install.packageRevision }),
      selfMaintaining: install.selfMaintaining ?? false,
    };
  }),
});

/** What Tools' own run came to (the real one is `toolRenewalSource`): the shape `runCommand` answers, kept so the fixtures read as before. */
type ToolCommandResult =
  | {
      readonly ran: true;
      readonly exitCode: number | null;
      readonly signal: string | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly truncated: boolean;
    }
  | { readonly ran: false; readonly refused: string };

/** The same strict reading Tools gives the output: only a clean, whole run's digits become seconds; nothing else leaves. */
const readRun = (result: ToolCommandResult): ToolTimeLeftAnswer => {
  const seconds =
    result.ran && result.exitCode === 0 && !result.truncated ? parseSecondsLeft(result.stdout) : undefined;
  return seconds === undefined ? {} : { secondsLeft: seconds };
};

/** One time-left run as the fake saw it. */
interface Run {
  readonly project: string;
  readonly tool: string;
  readonly install: string;
  readonly argv: readonly string[];
  readonly timeoutMs: number;
  readonly deadlineMs: number;
  readonly packageRevision?: string;
  readonly expiry: unknown;
  readonly selfMaintaining: boolean;
}

type Answer = string | ToolCommandResult | Error | 'hang';

function build(installs: readonly Install[]) {
  const clock = fixedClock(START);
  const runs: Run[] = [];
  const warns: string[] = [];
  const answers = new Map<string, Answer>();
  let listed: ToolRenewalList | Error | 'hang' = answerOf(installs);
  const open: Array<(result: ToolCommandResult) => void> = [];
  const runner: ToolRenewalSource = {
    list: async () => {
      if (listed === 'hang') return await new Promise<ToolRenewalList>(() => undefined);
      if (listed instanceof Error) throw listed;
      return listed;
    },
    timeLeft: async ({ install, timeoutMs, deadlineMs }) => {
      runs.push({
        project: install.project,
        tool: install.tool,
        install: install.install,
        argv: install.timeLeft ?? [],
        timeoutMs,
        deadlineMs,
        ...(install.packageRevision === undefined ? {} : { packageRevision: install.packageRevision }),
        expiry: install.expiry,
        selfMaintaining: install.selfMaintaining,
      });
      const answer = answers.get(install.tool) ?? String(6 * 3600);
      if (answer === 'hang')
        return await new Promise<ToolTimeLeftAnswer>(resolve => open.push(result => resolve(readRun(result))));
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'string')
        return readRun({ ran: true, exitCode: 0, signal: null, stdout: answer, stderr: '', truncated: false });
      return readRun(answer);
    },
  };
  let held: ToolRenewalSource | undefined = runner;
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
    list: (next: ToolRenewalList | Error | 'hang') => {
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

describe('countdown readings feeding renewal Requests', () => {
  it('keeps one live Request across consecutive countdown probes straddling a rounded-minute boundary', async () => {
    const h = build([{ tool: 'aws', timeLeft: ['aws-time-left'] }]);
    await h.clock.advance(29_800);
    let raised = 0;
    let delivered = 0;
    const ask = new AskAhead({
      daemonId: 'machine',
      asks: () => ({
        pending: async () => [],
        raiseRequest: async () => {
          raised += 1;
          return { id: 'A1' as never, etag: 'e', joined: false, covered: false };
        },
        endRequest: async () => ({ ended: true }),
        requestPush: async () => ({ push: true }),
      }),
      push: async () => {
        delivered += 1;
      },
      agent: async () => [],
      labelOf: async () => undefined,
      tools: () => h.group.askItems(),
      flows: () => undefined,
      clock: h.clock,
      warn: () => undefined,
    });
    h.answers.set('aws', '540');
    await h.pass();
    await ask.pass(new AbortController().signal);
    await h.clock.advance(MIN + 400);
    h.answers.set('aws', '480');
    await h.pass();
    await ask.pass(new AbortController().signal);
    should(h.runs).have.length(2);
    should(raised).equal(1);
    should(delivered).equal(1);
  });
});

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
  it('uses each project’s selected revision even when the global package never expires', async () => {
    const revision = 'a'.repeat(64);
    const h = build([
      { tool: 'aws', project: 'p1', expiry: 'never', timeLeft: ['new-time-left'] },
      { tool: 'aws', project: 'p2', expiry: { every: '12h' }, timeLeft: ['old-time-left'], packageRevision: revision },
    ]);
    h.answers.set('aws', '0');
    await h.pass();
    should(h.state('p1/aws/work')?.skip).equal('never_expires');
    should(h.state('p2/aws/work')?.state).equal('needs_you');
    should(h.runs).have.length(1);
    should(h.runs[0]).containDeep({
      project: 'p2',
      argv: ['old-time-left'],
      packageRevision: revision,
      expiry: { every: '12h', everyMs: 12 * HOUR },
      selfMaintaining: false,
    });
  });

  it('keeps different selected commands and self-maintenance rules separate for the same tool', async () => {
    const h = build([
      { tool: 'aws', project: 'p1', timeLeft: ['v1-time-left'] },
      { tool: 'aws', project: 'p2', timeLeft: ['v2-time-left'], selfMaintaining: true },
      { tool: 'aws', project: 'p3', timeLeft: ['v3-time-left'] },
    ]);
    await h.pass();
    should(h.runs.map(run => [run.project, run.argv])).eql([
      ['p1', ['v1-time-left']],
      ['p3', ['v3-time-left']],
    ]);
    should(h.state('p2/aws/work')?.skip).equal('self_maintaining');
  });

  it('a changed selected revision cannot reuse the old revision’s cached reading', async () => {
    const h = build([{ tool: 'aws', packageRevision: 'a'.repeat(64), timeLeft: ['old-time-left'] }]);
    await h.pass();
    h.answers.set('aws', '0');
    h.list(answerOf([{ tool: 'aws', packageRevision: 'b'.repeat(64), timeLeft: ['new-time-left'] }]));
    await h.pass();
    should(h.runs.map(run => run.argv)).eql([['old-time-left'], ['new-time-left']]);
    should(h.state()?.state).equal('needs_you');
  });

  it('a reading still in flight for an earlier revision cannot become the new revision’s answer', async () => {
    const h = build([{ tool: 'aws', packageRevision: 'a'.repeat(64), timeLeft: ['old-time-left'] }]);
    h.answers.set('aws', 'hang');
    const first = h.pass();
    await tick();
    h.list(answerOf([{ tool: 'aws', packageRevision: 'b'.repeat(64), timeLeft: ['new-time-left'] }]));
    const second = h.pass();
    await tick();
    for (const release of h.open)
      release({ ran: true, exitCode: 0, signal: null, stdout: '21600', stderr: '', truncated: false });
    await Promise.all([first, second]);
    should(h.runs).have.length(1);
    should(h.state()?.state).equal('unknown');
  });

  it('asks for ONE install’s time left, with its own timeout and the instant it must end by', async () => {
    const h = build([{ tool: 'aws', install: 'work', project: 'p9', timeLeft: ['aws-time-left', '--seconds'] }]);
    await h.pass();
    should(h.runs).eql([
      {
        project: 'p9',
        tool: 'aws',
        install: 'work',
        argv: ['aws-time-left', '--seconds'],
        timeoutMs: TIME_LEFT_RUN_MS,
        deadlineMs: START_MS + TIME_LEFT_RUN_MS,
        expiry: { every: '12h', everyMs: 12 * HOUR },
        selfMaintaining: false,
      },
    ]);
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
  it('bounds the whole pending read, frees the worker lane and keeps that install single-flight until it settles', async () => {
    const h = build([
      { tool: 'aws', timeLeft: ['t'] },
      { tool: 'gcp', signedInAt: START_MS },
    ]);
    h.answers.set('aws', 'hang');
    let finished = false;
    const first = h.pass().then(() => {
      finished = true;
    });
    await tick();
    await h.clock.advance(TIME_LEFT_RUN_MS);
    await tick();
    should(finished).be.true();
    await first;
    should(h.state()?.state).equal('unknown');
    should(h.state('p1/gcp/work')?.state).equal('ok');
    // The runner may still be blocked in package IO, Vault, masking or its child. Never start a second call for it.
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    let nextFinished = false;
    const next = h.pass().then(() => {
      nextFinished = true;
    });
    await tick();
    should(h.runs).have.length(1);
    await h.clock.advance(TIME_LEFT_RUN_MS);
    await tick();
    should(nextFinished).be.true();
    await next;
    for (const release of h.open.splice(0))
      release({ ran: true, exitCode: 0, signal: null, stdout: '21600', stderr: '', truncated: false });
    await tick();
    should(h.state()?.state).equal('unknown');
    h.answers.set('aws', '0');
    await h.clock.advance(TIME_LEFT_MIN_GAP_MS);
    await h.pass();
    should(h.runs).have.length(2);
    should(h.state()?.state).equal('needs_you');
  });

  it('a read started near the pass deadline gets only the remaining time, and its late answer is ignored', async () => {
    const h = build(['a1', 'a2', 'a3'].map(tool => ({ tool, timeLeft: ['t'] })));
    for (const tool of ['a1', 'a2', 'a3']) h.answers.set(tool, 'hang');
    let finished = false;
    const pass = h.pass().then(() => {
      finished = true;
    });
    await tick();
    for (let read = 0; read < 2; read += 1) {
      await h.clock.advance(19 * SEC);
      h.open.shift()?.({ ran: true, exitCode: 0, signal: null, stdout: '21600', stderr: '', truncated: false });
      await tick();
    }
    should(h.runs).have.length(3);
    should(h.runs[2]?.timeoutMs).equal(2 * SEC);
    should(h.runs[2]?.deadlineMs).equal(START_MS + TOOLS_BUDGET_MS);
    await h.clock.advance(2 * SEC);
    await tick();
    should(finished).be.true();
    await pass;
    should(h.clock.nowMs()).equal(START_MS + TOOLS_BUDGET_MS);
    should(h.state('p1/a3/work')?.state).equal('unknown');
    for (const release of h.open)
      release({ ran: true, exitCode: 0, signal: null, stdout: '21600', stderr: '', truncated: false });
    await tick();
    should(h.state('p1/a3/work')?.state).equal('unknown');
    await h.pass();
    should(h.runs).have.length(3);
    should(h.state('p1/a3/work')?.state).equal('unknown');
  });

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
        timeLeft: async () =>
          readRun({ ran: true, exitCode: 1, signal: null, stdout: '', stderr: '', truncated: false }),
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
      find: async () => undefined,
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
        timeLeft: async () => {
          order.push('time-left');
          return { secondsLeft: 3600 };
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

/** A health service with the tools group after one agent login, and the order things happened in. */
function healthWith(source: () => ToolRenewalSource | undefined) {
  const order: string[] = [];
  const warns: string[] = [];
  const clock = fixedClock(START);
  const ports: LoginHealthPorts = {
    logins: async () => [{ id: 'cx', harness: 'claude' } satisfies HealthLogin],
    read: async () => {
      order.push('read');
      return undefined;
    },
    liveFerrets: async () => 0,
    find: async () => undefined,
    refresh: async () => 'advanced',
    store: { load: async () => ({}), save: async () => undefined },
    changed: () => undefined,
    warn: message => {
      warns.push(message);
    },
  };
  const group = new ToolRenewals({ tools: source, clock, warn: message => void warns.push(message) });
  const health = new LoginHealth(ports, { clock, leases: new RefreshLeases(clock), groups: [group] });
  return { order, warns, clock, group, pass: async () => await health.pass(new AbortController().signal) };
}

describe('what the renewal source hands over is checked at this boundary', () => {
  const good = (): ToolRenewalList => answerOf([{ tool: 'aws', timeLeft: ['t'] }]);
  const withExtra = (extra: Record<string, unknown>) => {
    const list = good();
    return { installs: [{ ...list.installs[0], ...extra }] };
  };
  const source = (list: () => unknown, timeLeft: () => unknown = () => ({ secondsLeft: 3600 })): ToolRenewalSource => ({
    list: async () => await list(),
    timeLeft: async () => await timeLeft(),
  });
  const walk = async (held: ToolRenewalSource | undefined) => {
    const warns: string[] = [];
    const group = new ToolRenewals({ tools: () => held, clock: fixedClock(START), warn: m => void warns.push(m) });
    await group.pass(new AbortController().signal);
    return { group, warns };
  };

  it('nothing in the slot: nothing to renew, nothing said', async () => {
    const { group, warns } = await walk(undefined);
    should(group.snapshot()).eql([]);
    should(warns).eql([]);
  });

  it('a list that carries anything beside the named facts is refused whole, by the contributor’s name and never its content', async () => {
    const leak = 'sk-ant-THE-TOKEN-VALUE';
    for (const extra of [{ accessToken: leak }, { env: { TOKEN: leak } }, { label: `aws ${leak}\n` }]) {
      const warns: string[] = [];
      const group = new ToolRenewals({
        tools: () => source(() => withExtra(extra)),
        clock: fixedClock(START),
        warn: (m, fields) => void warns.push(`${m} ${JSON.stringify(fields ?? {})}`),
      });
      await group.pass(new AbortController().signal);
      should(group.snapshot()).eql([]);
      should(warns).have.length(1);
      should(warns[0]).containEql('"source":"tools"');
      should(warns.join('\n')).not.containEql(leak);
    }
  });

  it('a time-left argument may be anything Tools accepts (a newline, a tab): that tool is read, and so is the one beside it', async () => {
    const list = answerOf([
      { tool: 'aws', timeLeft: ['jq', '-r', '.exp - now\n| floor', 'x.json'] },
      { tool: 'gcp', timeLeft: ['gcp', 'a\tb'] },
      { tool: 'ghx', timeLeft: ['ghx-time-left'] },
    ]);
    const { group, warns } = await walk(
      source(
        () => list,
        () => ({ secondsLeft: 6 * 3600 }),
      ),
    );
    should(group.snapshot().map(status => [status.label, status.state])).eql([
      ['aws · work', 'ok'],
      ['gcp · work', 'ok'],
      ['ghx · work', 'ok'],
    ]);
    should(warns).eql([]);
  });

  it('a list of the wrong kind, or too long, checks nothing', async () => {
    for (const bad of [null, 'tools', [], { installs: 'aws' }, { installs: [{}] }]) {
      const { group, warns } = await walk(source(() => bad));
      should(group.snapshot()).eql([]);
      should(warns).have.length(1);
    }
  });

  it('a time left that is not a plain number of seconds is unknown, never fine, and nothing of it is said', async () => {
    const leak = 'THE-ANSWER-VALUE';
    for (const bad of [
      { secondsLeft: -1 },
      { secondsLeft: 1.5 },
      { secondsLeft: MAX_SECONDS_LEFT + 1 },
      { secondsLeft: '3600' },
      { secondsLeft: 3600, stdout: leak },
      { output: leak },
      leak,
      null,
    ]) {
      const { group, warns } = await walk(source(good, () => bad));
      should(group.snapshot().map(status => status.state)).eql(['unknown']);
      should(warns.join('\n')).not.containEql(leak);
    }
  });

  it('a source that throws where it is called, not in a promise, is contained like one that rejects', async () => {
    const sync: ToolRenewalSource = {
      list: () => {
        throw new Error('fell over');
      },
      timeLeft: () => {
        throw new Error('fell over');
      },
    };
    const { group, warns } = await walk(sync);
    should(group.snapshot()).eql([]);
    should(warns.some(m => m.includes('did not answer in time'))).be.true();
    const half: ToolRenewalSource = { ...sync, list: async () => good() };
    const next = await walk(half);
    should(next.group.snapshot().map(status => status.state)).eql(['unknown']);
  });
});

describe('a contributor in trouble never stops the agent logins', () => {
  it('one whose list throws: the login is still read, this pass and the next', async () => {
    const h = healthWith(() => ({
      list: async () => {
        throw new Error('Tools fell over');
      },
      timeLeft: async () => ({}),
    }));
    await h.pass();
    await h.clock.advance(MIN);
    await h.pass();
    should(h.order).eql(['read', 'read']);
    should(h.warns.filter(m => m.includes('did not answer in time'))).have.length(2);
  });

  it('one whose list never answers: the login is read first, the group gives up at its deadline, the next pass goes on', async () => {
    const h = healthWith(() => ({
      list: async () => await new Promise<never>(() => undefined),
      timeLeft: async () => ({}),
    }));
    const first = h.pass();
    await tick();
    should(h.order).eql(['read']);
    await h.clock.advance(6 * SEC);
    await first;
    await h.clock.advance(MIN);
    const second = h.pass();
    await tick();
    await h.clock.advance(6 * SEC);
    await second;
    should(h.order).eql(['read', 'read']);
  });

  it('one whose time-left run never answers: the login is read first and the pass ends at the run’s deadline', async () => {
    const h = healthWith(() => ({
      list: async () => answerOf([{ tool: 'aws', timeLeft: ['t'] }]),
      timeLeft: async () => await new Promise<never>(() => undefined),
    }));
    let done = false;
    const pass = h.pass().then(() => {
      done = true;
    });
    await tick();
    should(h.order).eql(['read']);
    await h.clock.advance(TIME_LEFT_RUN_MS);
    await tick();
    should(done).be.true();
    await pass;
    should(h.group.snapshot().map(status => status.state)).eql(['unknown']);
  });
});

describe('only Tools may fill the renewal slot', () => {
  const silent: Log = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    child: () => silent,
  };
  const never = () => ({ promise: new Promise<'timeout'>(() => undefined), cancel: () => undefined });
  const taker = (id: string, key = 'tools') =>
    definePlugin({
      id,
      title: id,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: LoginsToolRenewals, key: key as 'tools' }] },
    });

  it('names one key and one taker', () => {
    should(LoginsToolRenewals.name).equal('logins.tool-renewals');
    should(LoginsToolRenewals.takers).eql(['tools']);
    should(LoginsToolRenewals.key.safeParse('tools').success).be.true();
    should(LoginsToolRenewals.key.safeParse('agenda').success).be.false();
  });

  it('the kernel’s own rule refuses every other plugin by name, so none can pose as Tools', () => {
    for (const id of ['agenda', 'usage', 'runtimes', 'registry']) {
      const { refusals } = HookEngine.plan([manifest, taker(id)], silent, never);
      should(refusals).have.length(1);
      should(refusals[0]?.sentence).containEql(`${id} may not take`);
      should(refusals[0]?.sentence).containEql('only tools may');
    }
  });

  it('refuses a key the hook does not define, even from Tools', () => {
    const { refusals } = HookEngine.plan([manifest, taker('tools', 'agenda')], silent, never);
    should(refusals).have.length(1);
    should(refusals[0]?.sentence).containEql('which the hook does not define');
  });

  const accepts = (value: unknown) => LoginsToolRenewals.value?.safeParse(value);

  it('accepts only an object that can list and answer a time left', () => {
    const ok = { list: async () => ({}), timeLeft: async () => ({}) };
    should(accepts(ok)?.success).be.true();
    for (const bad of [
      null,
      'tools',
      {},
      { list: async () => ({}) },
      { timeLeft: async () => ({}) },
      { list: 1, timeLeft: 2 },
    ])
      should(accepts(bad)?.success).be.false();
  });

  it('lets Tools take it', () => {
    should(HookEngine.plan([manifest, taker('tools')], silent, never).refusals).eql([]);
  });

  it('Logins itself holds no port to Tools', () => {
    should(Object.keys(manifest.uses ?? {})).not.containEql('tools');
    should(Object.keys(manifest.needs ?? {})).not.containEql('tools');
  });
});

describe('askItems: what asking ahead reads', () => {
  it('lists the tools that are ok or need you (with their end), not unknown or skipped ones', async () => {
    const h = build([
      { tool: 'aws', timeLeft: ['t'] },
      { tool: 'gcp', timeLeft: ['t'] },
      { tool: 'ghx', expiry: 'never' },
      { tool: 'unk', timeLeft: ['t'] },
    ]);
    h.answers.set('gcp', String(60));
    h.answers.set('unk', 'garbage');
    await h.pass();
    should(h.group.askItems()).eql([
      { group: 'tool', key: 'tool:p1/aws/work', label: 'aws · work', expiresAt: START_MS + 6 * HOUR },
      { group: 'tool', key: 'tool:p1/gcp/work', label: 'gcp · work', expiresAt: START_MS + 60 * SEC },
    ]);
  });
});
