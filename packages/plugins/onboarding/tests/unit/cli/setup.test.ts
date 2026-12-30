/**
 * `fy daemon setup` (V-0241): v4's questions in v4's order, driven over the routes Runtimes serves to the app, with a
 * fake daemon behind the plugin client and a scripted terminal. Nothing here reads a real home.
 */
import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo } from '@ferretry/kernel/manifest';
import type { SetupScan } from '@ferretry/plugin-runtimes/contract';
import cli from '../../../cli/index.ts';
import { renderHarnessScan, runDaemonSetup, type SetupDeps } from '../../../cli/lib/setup.ts';
import {
  availableAccounts,
  buildPatch,
  dollars,
  parseChoice,
  parseLimit,
  suggestModel,
} from '../../../cli/lib/warden-setup.ts';

const ROUTE = {
  machine: 'GET /v1/runtimes/machine',
  scan: 'GET /v1/runtimes/setup/scan',
  install: 'POST /v1/runtimes/machine/tools/install',
  propose: 'POST /v1/runtimes/proposals',
  apply: 'POST /v1/runtimes/proposals/:proposalId/apply',
} as const;

const CHANGE_ID = 'fy_fprop_AAAAAAAAAAAAAAAAAAAAAA';

const machine = (overrides: Record<string, unknown> = {}) => ({
  name: 'studio',
  format: 'none',
  setUp: false,
  defaultRuntime: null,
  agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false },
  browserPorts: 'random',
  browserFirewallFailure: 'warn',
  autoResume: true,
  lastAutoResume: null,
  tools: [],
  runtimeCount: 0,
  runningSessions: 0,
  authority: { mayApply: true, applyRefusal: 'granted' },
  ...overrides,
});

const harness = (key: 'claude-code' | 'codex' | 'kiro', installed: boolean, state = 'signed-in') => ({
  harness: key,
  installed,
  account: { state, ...(state === 'signed-in' ? { email: 'you@example.com' } : {}) },
  mcpServers: [],
  skills: [],
  secretKeys: [],
  missingCommands: [],
  problems: [],
});

const scan = (overrides: Partial<SetupScan> = {}): SetupScan =>
  ({
    machine: 'studio',
    format: 'none',
    tools: [
      { harness: 'claude-code', label: 'Claude Code', installed: true },
      { harness: 'codex', label: 'Codex', installed: true },
    ],
    harnesses: [harness('claude-code', true), harness('codex', true, 'not-signed-in')],
    runtimes: [
      { harness: 'claude-code', name: 'claude-default', profile: 'default' },
      { harness: 'codex', name: 'codex-default', profile: 'default' },
    ],
    updates: [],
    duplicates: [],
    notes: [],
    importing: { available: true },
    ...overrides,
  }) as SetupScan;

const view = (change: unknown) => ({
  id: CHANGE_ID,
  revision: 'r1',
  change,
  summary: 'Import claude-default',
  consequences: ['claude-default shares your terminal login'],
  expiresAt: '2026-11-16T00:10:00.000Z',
  state: 'pending',
  preview: {
    kind: 'apply',
    operations: [],
    documents: [],
    runtimes: [{ name: 'claude-default', harness: 'claude-code', launch: { available: true } }],
  },
});

const committed = {
  outcome: 'applied',
  apply: {
    outcome: 'committed',
    result: { accountCount: 1, operationCount: 3, manifestPath: '/fy/m.json', prunedWrappers: [], sharedHistory: [] },
  },
};

interface Call {
  readonly route: string;
  readonly body?: unknown;
  readonly params?: Record<string, string>;
}

/** The daemon, in memory: each route's answer (a list is played in order, the last repeating), and every call made. */
function daemon(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  const client: PluginClient = {
    async call<Answer>(route: string, init?: { params?: Record<string, string>; body?: unknown }): Promise<Answer> {
      calls.push({
        route,
        ...(init?.body === undefined ? {} : { body: init.body }),
        ...(init?.params === undefined ? {} : { params: init.params }),
      });
      const given = answers[route];
      const answer = route === ROUTE.propose ? view((init as { body: { change: unknown } }).body.change) : given;
      if (answer instanceof Error) throw answer;
      if (Array.isArray(answer) && route === ROUTE.scan) {
        const seen = calls.filter(call => call.route === ROUTE.scan).length;
        return answer[Math.min(seen, answer.length) - 1] as Answer;
      }
      return answer as Answer;
    },
    subscribe: () => () => {},
  };
  return { client, calls, routes: () => calls.map(call => call.route) };
}

/** A person at a terminal: each question gets the next scripted answer; every question asked is kept. */
function person(...answers: string[]) {
  const asked: string[] = [];
  const queue = [...answers];
  return {
    asked,
    prompt: {
      async ask(question: string) {
        asked.push(question);
        const next = queue.shift();
        if (next === undefined) throw new Error(`unexpected question: ${question}`);
        return next;
      },
    },
  };
}

function setup(client: PluginClient, prompt: SetupDeps['prompt']) {
  const report: string[] = [];
  const warn: string[] = [];
  const deps: SetupDeps = {
    client,
    prompt,
    bin: 'fy',
    out: { report: text => report.push(text), warn: text => warn.push(text) },
  };
  return { deps, report, warn };
}

const flags = { dryRun: false, json: false };

describe('daemon setup', () => {
  test('V-0241 refuses with nobody to ask, names `runtime link`, and calls nothing', async () => {
    const fake = daemon({});
    const { deps, warn } = setup(fake.client, undefined);
    expect(await runDaemonSetup(deps, flags)).toBe(1);
    expect(warn).toEqual([
      '`fy daemon setup` asks a few questions, so it needs a terminal. In a script, run `fy runtime link claude` or `fy runtime link codex` instead.',
    ]);
    expect(fake.calls).toEqual([]);
  });

  test('V-0241 asks one question at a time, then stages ONE setup.import with the chosen names and applies exactly it', async () => {
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan(), [ROUTE.apply]: committed });
    const you = person('', 'n', 'work');
    const { deps, report } = setup(fake.client, you.prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(you.asked).toEqual([
      'We found Claude Code on studio. Use your login and setup? [Y/n]',
      'We found Codex on studio. Use your login and setup? [Y/n]',
      'Name for the Claude Code runtime [claude-default]:',
    ]);
    const proposed = fake.calls.find(call => call.route === ROUTE.propose);
    expect(proposed?.body).toEqual({
      change: { kind: 'setup.import', include: ['claude-code'], names: { 'claude-code': 'work' } },
    });
    expect(fake.calls.find(call => call.route === ROUTE.apply)?.params).toEqual({ proposalId: CHANGE_ID });
    expect(report.join('\n')).toContain('Import claude-default');
    expect(report.join('\n')).toContain('Done.');
    expect(report.join('\n')).toContain('See what was set up with `fy runtime ls` and `fy login ls`.');
  });

  test('V-0241 says a login that is not signed in still needs `login signin`', async () => {
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan(), [ROUTE.apply]: committed });
    const { deps, report } = setup(fake.client, person('n', 'y', '').prompt);
    await runDaemonSetup(deps, flags);
    expect(report).toContain('Your Codex login is not signed in. You can still import it, and sign in afterwards.');
    expect(report.join('\n')).toContain(
      'Codex is not signed in yet: find its login with `fy login ls`, then run `fy login signin <login>` before you launch.',
    );
  });

  test.each([
    ['signed-in', undefined],
    ['unknown', 'Ferretry cannot tell yet whether Claude Code is signed in: `fy login ls` says it.'],
  ])('looks again after the import: a login it did not know before is %s now', async (state, line) => {
    const found = (now: string) =>
      scan({ harnesses: [{ ...harness('claude-code', true, now), account: { state: now } } as never] });
    const fake = daemon({
      [ROUTE.machine]: machine(),
      [ROUTE.scan]: [found('unknown'), found(state)],
      [ROUTE.apply]: committed,
    });
    const { deps, report } = setup(fake.client, person('y', '').prompt);
    await runDaemonSetup(deps, flags);

    // Before the import no login was there to ask, and nothing known is never said as "not signed in".
    expect(report.join('\n')).not.toContain('not signed in');
    if (line !== undefined) expect(report).toContain(line);
    expect(report.join('\n').includes('cannot tell yet')).toBe(line !== undefined);
  });

  test('V-0241 offers to install what is missing first, says the command, then scans again', async () => {
    const missing = scan({
      tools: [
        { harness: 'claude-code', label: 'Claude Code', installed: true },
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'runnable', command: 'npm i -g @openai/codex' },
        },
      ],
      harnesses: [harness('claude-code', true), harness('codex', false)],
    } as Partial<SetupScan>);
    const fake = daemon({
      [ROUTE.machine]: machine(),
      [ROUTE.scan]: [missing, scan()],
      [ROUTE.install]: { outcomes: [{ harness: 'codex', outcome: 'installed', command: 'npm i -g @openai/codex' }] },
      [ROUTE.apply]: committed,
    });
    const you = person('y', 'n', 'n');
    const { deps, report } = setup(fake.client, you.prompt);
    await runDaemonSetup(deps, flags);
    expect(you.asked[0]).toBe('Codex is not installed. Install now? [Y/n]');
    expect(report).toContain('Codex will be installed with: npm i -g @openai/codex');
    expect(report).toContain('Codex is installed.');
    expect(fake.calls.find(call => call.route === ROUTE.install)?.body).toEqual({
      harnesses: ['codex'],
      shown: [{ harness: 'codex', command: 'npm i -g @openai/codex' }],
    });
    expect(fake.routes().filter(route => route === ROUTE.scan)).toHaveLength(2);
  });

  test('a missing Kiro is named by the scan, its plan is shown BEFORE the question, and the request carries that plan', async () => {
    const kiroCommand = 'fy machine install kiro';
    const missing = scan({
      tools: [
        { harness: 'claude-code', label: 'Claude Code', installed: true },
        { harness: 'kiro', label: 'Kiro CLI', installed: false, install: { kind: 'runnable', command: kiroCommand } },
      ],
      harnesses: [harness('claude-code', true)],
    } as Partial<SetupScan>);
    const fake = daemon({
      [ROUTE.machine]: machine(),
      [ROUTE.scan]: [missing, scan()],
      [ROUTE.install]: { outcomes: [{ harness: 'kiro', outcome: 'installed', command: kiroCommand }] },
      [ROUTE.apply]: committed,
    });
    const timeline: string[] = [];
    const you = person('y', 'n', 'n');
    const { deps, report } = setup(fake.client, {
      ask: async question => {
        timeline.push(`ASK ${question}`);
        return await you.prompt.ask(question);
      },
    });
    const say = deps.out.report;
    deps.out.report = text => {
      say(text);
      timeline.push(text);
    };
    await runDaemonSetup(deps, flags);
    expect(timeline.slice(0, 2)).toEqual([
      `Kiro CLI will be installed with: ${kiroCommand}`,
      'ASK Kiro CLI is not installed. Install now? [Y/n]',
    ]);
    expect(fake.calls.find(call => call.route === ROUTE.install)?.body).toEqual({
      harnesses: ['kiro'],
      shown: [{ harness: 'kiro', command: kiroCommand }],
    });
    expect(report).toContain('Kiro CLI is installed.');
    expect([...timeline, ...report].some(line => line.includes('undefined'))).toBe(false);
  });

  describe('an opt-in tool (dsh) is never installed by default', () => {
    const dshCommand = 'about 1.3 GB on disk (the private Node comes on top): download Node, then npm ci dsh';
    const codexCommand = 'npm i -g @openai/codex';
    const dsh = {
      harness: 'dsh',
      label: 'dsh',
      installed: false,
      optIn: true,
      install: { kind: 'runnable', command: dshCommand },
    };
    const codex = {
      harness: 'codex',
      label: 'Codex',
      installed: false,
      install: { kind: 'runnable', command: codexCommand },
    };
    const without = (...tools: unknown[]) =>
      scan({
        tools: [{ harness: 'claude-code', label: 'Claude Code', installed: true }, ...tools],
        harnesses: [harness('claude-code', true)],
      } as Partial<SetupScan>);
    const timelineOf = (fake: ReturnType<typeof daemon>, answers: string[]) => {
      const timeline: string[] = [];
      const you = person(...answers);
      const { deps, report } = setup(fake.client, {
        ask: async question => {
          timeline.push(`ASK ${question}`);
          return await you.prompt.ask(question);
        },
      });
      const say = deps.out.report;
      deps.out.report = text => {
        say(text);
        timeline.push(text);
      };
      return { deps, report, timeline };
    };

    test('a blank answer installs the default group but leaves dsh out, which is offered on its own with its size first', async () => {
      const fake = daemon({
        [ROUTE.machine]: machine(),
        [ROUTE.scan]: [without(codex, dsh), scan()],
        [ROUTE.install]: { outcomes: [{ harness: 'codex', outcome: 'installed', command: codexCommand }] },
        [ROUTE.apply]: committed,
      });
      const { deps, timeline } = timelineOf(fake, ['', '', 'n', 'n']);
      await runDaemonSetup(deps, flags);
      expect(timeline.slice(0, 4)).toEqual([
        `Codex will be installed with: ${codexCommand}`,
        `dsh is optional and is only installed if you say yes below: ${dshCommand}`,
        'ASK Codex is not installed. Install now? [Y/n]',
        'ASK Install the optional dsh too? [y/N]',
      ]);
      expect(fake.calls.find(call => call.route === ROUTE.install)?.body).toEqual({
        harnesses: ['codex'],
        shown: [{ harness: 'codex', command: codexCommand }],
      });
    });

    test('with only dsh missing, a blank answer installs nothing and asks no default-group question', async () => {
      const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: without(dsh), [ROUTE.apply]: committed });
      const { deps, timeline } = timelineOf(fake, ['', 'n']);
      await runDaemonSetup(deps, flags);
      expect(timeline.filter(line => line.startsWith('ASK ')).slice(0, 1)).toEqual([
        'ASK Install the optional dsh too? [y/N]',
      ]);
      expect(fake.routes()).not.toContain(ROUTE.install);
    });

    test('an explicit yes installs dsh, and the request carries the command it was shown', async () => {
      const fake = daemon({
        [ROUTE.machine]: machine(),
        [ROUTE.scan]: [without(dsh), scan()],
        [ROUTE.install]: { outcomes: [{ harness: 'dsh', outcome: 'installed', command: dshCommand }] },
        [ROUTE.apply]: committed,
      });
      const { deps, report } = timelineOf(fake, ['y', 'n', 'n']);
      await runDaemonSetup(deps, flags);
      expect(fake.calls.find(call => call.route === ROUTE.install)?.body).toEqual({
        harnesses: ['dsh'],
        shown: [{ harness: 'dsh', command: dshCommand }],
      });
      expect(report).toContain('dsh is installed.');
    });
  });

  test('a manual-only tool is explained but never put in the request, so it cannot block the install that can run', async () => {
    const kiroCommand = 'fy machine install kiro';
    const missing = scan({
      tools: [
        { harness: 'kiro', label: 'Kiro CLI', installed: false, install: { kind: 'runnable', command: kiroCommand } },
        {
          harness: 'antigravity',
          label: 'Antigravity',
          installed: false,
          install: { kind: 'no-package-manager', reason: 'Ferretry has no install step for Antigravity.' },
        },
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'no-package-manager', reason: 'no npm', manualCommand: 'npm i -g @openai/codex' },
        },
      ],
      harnesses: [],
    } as Partial<SetupScan>);
    const fake = daemon({
      [ROUTE.machine]: machine(),
      [ROUTE.scan]: [missing, scan({ tools: [], harnesses: [] })],
      [ROUTE.install]: {
        outcomes: [
          {
            harness: 'kiro',
            outcome: 'failed',
            cause: 'no-package-manager',
            reason: 'no pinned release',
            manualCommand: 'install Kiro yourself',
          },
          { harness: 'gemini', outcome: 'already-installed' },
        ],
      },
    });
    const you = person('y');
    const { deps, report, warn } = setup(fake.client, you.prompt);
    await runDaemonSetup(deps, flags);
    expect(you.asked[0]).toBe('Kiro CLI is not installed. Install now? [Y/n]');
    expect(report.slice(0, 3)).toEqual([
      `Kiro CLI will be installed with: ${kiroCommand}`,
      'Antigravity cannot be installed from here: Ferretry has no install step for Antigravity.',
      'Codex cannot be installed from here: no npm\n  Run it yourself: npm i -g @openai/codex',
    ]);
    expect(fake.calls.find(call => call.route === ROUTE.install)?.body).toEqual({
      harnesses: ['kiro'],
      shown: [{ harness: 'kiro', command: kiroCommand }],
    });
    expect(warn[0]).toBe('Kiro CLI was not installed: no pinned release\n  Run it yourself: install Kiro yourself');
    expect(report).toContain('gemini is installed.');
  });

  test('when every missing tool is manual-only nothing is asked and no install is requested', async () => {
    const missing = scan({
      tools: [
        {
          harness: 'antigravity',
          label: 'Antigravity',
          installed: false,
          install: { kind: 'no-package-manager', reason: 'Ferretry has no install step for Antigravity.' },
        },
      ],
      harnesses: [],
    } as Partial<SetupScan>);
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: missing });
    const you = person('y');
    const { deps, report } = setup(fake.client, you.prompt);
    await runDaemonSetup(deps, flags);
    expect(report[0]).toBe('Antigravity cannot be installed from here: Ferretry has no install step for Antigravity.');
    expect(you.asked.some(question => question.includes('Install now'))).toBe(false);
    expect(fake.routes()).not.toContain(ROUTE.install);
    expect(fake.routes().filter(route => route === ROUTE.scan)).toHaveLength(1);
  });

  test('V-0241 stages and applies nothing when every tool is declined', async () => {
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan() });
    const { deps, report } = setup(fake.client, person('n', 'n').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(report.at(-1)).toBe(
      'Nothing was set up, so studio has no runtimes yet. Run `fy daemon setup` again when you are ready, or finish in the app.',
    );
    expect(fake.routes()).toEqual([ROUTE.machine, ROUTE.scan]);
  });

  test('V-0241 offers an update to a changed component, defaulting to no, and imports again on a machine that is set up', async () => {
    const again = scan({
      format: 'present',
      updates: [{ reference: 'instructions/main', sources: ['CLAUDE.md'] }],
    } as Partial<SetupScan>);
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: again, [ROUTE.apply]: committed });
    const you = person('n', 'n', '');
    const { deps } = setup(fake.client, you.prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(you.asked.at(-1)).toBe('instructions/main changed in CLAUDE.md since the last import. Update it? [y/N]');
    expect(fake.routes()).toEqual([ROUTE.machine, ROUTE.scan]);
  });

  test('V-0241 --dry-run stages the change, shows it, and applies nothing', async () => {
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan() });
    const { deps, report } = setup(fake.client, person('y', 'n', '').prompt);
    expect(await runDaemonSetup(deps, { dryRun: true, json: false })).toBe(0);
    expect(fake.routes()).toContain(ROUTE.propose);
    expect(fake.routes()).not.toContain(ROUTE.apply);
    expect(report.at(-1)).toBe('Dry run: nothing was changed.');
  });

  test('V-0241 --json prints the change and its outcome as JSON and nothing else on stdout', async () => {
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan(), [ROUTE.apply]: committed });
    const { deps, report } = setup(fake.client, person('y', 'n', '').prompt);
    expect(await runDaemonSetup(deps, { dryRun: false, json: true })).toBe(0);
    const printed = report.filter(line => line.startsWith('{'));
    expect(printed).toHaveLength(1);
    expect(JSON.parse(printed[0] as string)).toMatchObject({
      change: { id: CHANGE_ID },
      outcome: { outcome: 'applied' },
    });
  });

  test('V-0241 exits non-zero when the apply did not land', async () => {
    const rolledBack = {
      outcome: 'applied',
      apply: { outcome: 'rolled-back', failedOperation: 'Write config', reason: 'disk full' },
    };
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan(), [ROUTE.apply]: rolledBack });
    const { deps, warn } = setup(fake.client, person('y', 'n', '').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(1);
    expect(warn).toEqual(['Write config failed: disk full']);
  });

  test('V-0241 refuses in words, before it scans, when this caller may not change the machine', async () => {
    const fake = daemon({
      [ROUTE.machine]: machine({ authority: { mayApply: false, applyRefusal: 'step-up-required' } }),
    });
    const { deps, warn } = setup(fake.client, person().prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(1);
    expect(warn[0]).toContain('needs a passkey confirmation');
    expect(fake.routes()).toEqual([ROUTE.machine]);
  });

  test('V-0241 refuses with the daemon’s reason when the machine takes no import now', async () => {
    const fake = daemon({
      [ROUTE.machine]: machine(),
      [ROUTE.scan]: scan({
        importing: { available: false, reason: 'Account changes are switched off.' },
      } as Partial<SetupScan>),
    });
    const { deps, warn } = setup(fake.client, person().prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(1);
    expect(warn).toEqual(['Account changes are switched off.']);
  });

  test('V-0241 says an executed change in its own words and exits 0', async () => {
    const executed = { outcome: 'executed', executor: 'setup', summary: 'Imported claude-default.' };
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan(), [ROUTE.apply]: executed });
    const { deps, report, warn } = setup(fake.client, person('y', 'n', '').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(report).toContain('Imported claude-default.');
    expect(warn).toEqual([]);
  });

  test('V-0241 exits non-zero and says so when the change did not apply as a setup import', async () => {
    const other = { outcome: 'login-changed', result: 'applied' };
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan(), [ROUTE.apply]: other });
    const { deps, warn } = setup(fake.client, person('y', 'n', '').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(1);
    expect(warn).toEqual(['The change did not apply as a setup import.']);
  });

  test('V-0241 exits non-zero when it saved but the shared history could not be set up', async () => {
    const partial = {
      outcome: 'applied',
      apply: {
        outcome: 'committed-with-history-failure',
        failedHarness: 'claude-code',
        reason: 'permission denied',
        committed: {
          accountCount: 1,
          operationCount: 3,
          manifestPath: '/fy/m.json',
          manifest: { version: 1, generatedAt: '2026-11-16T00:00:00.000Z', accounts: [] },
          prunedWrappers: [],
          sharedHistory: [],
        },
      },
    };
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan(), [ROUTE.apply]: partial });
    const { deps, warn } = setup(fake.client, person('y', 'n', '').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(1);
    expect(warn).toEqual(['Saved, but the shared claude-code history could not be set up: permission denied']);
  });

  test('V-0241 says when a tool cannot be installed from here and asks nothing about it', async () => {
    const missing = scan({
      tools: [
        { harness: 'claude-code', label: 'Claude Code', installed: true },
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'no-package-manager', reason: 'No npm was found.', manualCommand: 'npm i -g @openai/codex' },
        },
      ],
      harnesses: [harness('claude-code', true), harness('codex', false)],
    } as Partial<SetupScan>);
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: missing });
    const you = person('n', 'n');
    const { deps, report } = setup(fake.client, you.prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(report).toContain(
      'Codex cannot be installed from here: No npm was found.\n  Run it yourself: npm i -g @openai/codex',
    );
    expect(you.asked.some(question => question.includes('Install now'))).toBe(false);
    expect(fake.routes()).not.toContain(ROUTE.install);
  });

  test('V-0241 reports each tool’s notes, and a duplicate only for a tool that is being imported', async () => {
    const noted = scan({
      notes: [{ harness: 'claude-code', text: 'CLAUDE.md and AGENTS.md say the same thing.' }],
      duplicates: [
        { harness: 'claude-code', existing: 'claude-main', suggested: 'claude-default' },
        { harness: 'codex', existing: 'codex-main', suggested: 'codex-default' },
      ],
    } as Partial<SetupScan>);
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: noted, [ROUTE.apply]: committed });
    const { deps, report } = setup(fake.client, person('y', 'n', '').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(report).toContain('Claude Code: CLAUDE.md and AGENTS.md say the same thing.');
    expect(report).toContain(
      'claude-main already uses that Claude Code login and profile, so no new runtime is added.',
    );
    expect(report.join('\n')).not.toContain('codex-main');
  });

  test('V-0241 changes nothing, and says so, when a machine that is set up declines everything', async () => {
    const again = scan({ format: 'present' } as Partial<SetupScan>);
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: again });
    const { deps, report } = setup(fake.client, person('n', 'n').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(report.at(-1)).toBe('Nothing was imported. Your runtimes are unchanged.');
    expect(fake.routes()).toEqual([ROUTE.machine, ROUTE.scan]);
  });

  test('V-0241 stages an accepted update even when no tool is imported again', async () => {
    const again = scan({
      format: 'present',
      updates: [{ reference: 'instructions/main', sources: ['CLAUDE.md', 'AGENTS.md'] }],
    } as Partial<SetupScan>);
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: again, [ROUTE.apply]: committed });
    const { deps } = setup(fake.client, person('n', 'n', 'y').prompt);
    expect(await runDaemonSetup(deps, flags)).toBe(0);
    expect(fake.calls.find(call => call.route === ROUTE.propose)?.body).toEqual({
      change: { kind: 'setup.import', include: [], acceptedUpdates: ['instructions/main'] },
    });
  });

  test('V-0241 rethrows what is not an Error instead of saying it as a sentence', async () => {
    const client: PluginClient = {
      call: async () => {
        throw 'not an error';
      },
      subscribe: () => () => {},
    };
    const { deps, warn } = setup(client, person().prompt);
    await expect(runDaemonSetup(deps, flags)).rejects.toBe('not an error');
    expect(warn).toEqual([]);
  });
});

describe('renderHarnessScan', () => {
  test('says what was found by name only, and where secret-looking settings went', () => {
    const text = renderHarnessScan({
      ...harness('claude-code', true),
      secretKeys: ['env.ANTHROPIC_API_KEY'],
      skills: ['review'],
    } as never);
    expect(text).toBe(
      [
        'Claude Code',
        '  Your login: signed in as you@example.com',
        '  MCP servers: none',
        '  Skills: review',
        '  Moved to the secret store, never copied as text: env.ANTHROPIC_API_KEY',
      ].join('\n'),
    );
  });

  test('names the instructions, the settings, what is missing and what went wrong, and why a login is not usable', () => {
    const text = renderHarnessScan({
      ...harness('codex', true, 'not-shareable'),
      account: { state: 'not-shareable', reason: 'It is kept in the keychain.' },
      instructions: { name: 'main', source: 'AGENTS.md', bytes: 120 },
      settings: { source: 'config.toml', count: 4, hooks: 1 },
      missingCommands: ['rg'],
      problems: ['config.toml line 3 could not be read'],
    } as never);
    expect(text).toBe(
      [
        'Codex',
        '  Your login: not shareable (It is kept in the keychain.)',
        '  Instructions: AGENTS.md',
        '  Settings: config.toml (4 setting(s), 1 hook(s))',
        '  MCP servers: none',
        '  Skills: none',
        '  Command not found on this machine: rg',
        '  Problem: config.toml line 3 could not be read',
      ].join('\n'),
    );
  });
});

describe('the cli half', () => {
  const terminal = (tty: boolean, ask?: (message: string) => Promise<string>) => {
    const err: string[] = [];
    const io: TerminalIo = {
      out: () => {},
      err: text => err.push(text),
      isTty: tty,
      ...(ask === undefined ? {} : { ask }),
    };
    return { io, err };
  };
  const verbs = (io: TerminalIo, client: PluginClient) => {
    const built = cli.build?.({ manifest: cli.manifest, client, io });
    if (built === undefined) throw new Error('the cli half has a build');
    return built.verbs;
  };

  test('declares `daemon setup` next to the three onboard verbs', () => {
    expect(Object.keys(verbs(terminal(false).io, daemon({}).client)).sort()).toEqual([
      'daemon setup',
      'onboard',
      'onboard mcp import',
      'onboard mcp scan',
      'onboard mcp signin',
      'onboard mcp status',
      'onboard mcp test',
      'onboard reset',
      'onboard status',
    ]);
  });

  test('refuses off a terminal even with --yes, and asks nothing', async () => {
    const fake = daemon({});
    const { io, err } = terminal(false);
    const code = await verbs(io, fake.client)['daemon setup']?.({ options: { yes: true } } as never);
    expect(code).toBe(1);
    expect(err.join('')).toContain('needs a terminal');
    expect(fake.calls).toEqual([]);
  });

  test('on a terminal that can ask, runs the questions through it', async () => {
    const fake = daemon({ [ROUTE.machine]: machine(), [ROUTE.scan]: scan() });
    const asked: string[] = [];
    const { io } = terminal(true, async message => {
      asked.push(message);
      return 'n';
    });
    expect(await verbs(io, fake.client)['daemon setup']?.({ options: {} } as never)).toBe(0);
    expect(asked[0]).toBe('We found Claude Code on studio. Use your login and setup? [Y/n]');
  });
});

/**
 * The Warden's block of `daemon setup`: asked after the runtimes are applied, the free answer the default, the Jev key typed
 * hidden and sent ONLY to the secret store, one PATCH of the changed keys, a held edit said as a result.
 */
describe('daemon setup › how the Warden helps', () => {
  const W = {
    file: 'GET /v1/config/file',
    config: 'GET /v1/warden/config',
    patch: 'PATCH /v1/warden/config',
    secrets: 'GET /v1/secrets',
    put: 'POST /v1/secrets',
    runtimes: 'GET /v1/runtimes',
    answer: 'PUT /v1/warden/setup-answer',
  } as const;
  const KEY_SENTINEL = 'KEY_SENTINEL_9f3';
  const KEY_QUESTION = 'Paste your Jev key (hidden), or press Enter to skip:';
  const KEPT_QUESTION = 'Paste a new Jev key (hidden), or press Enter to keep the one that is stored:';

  const wardenConfig = (
    over: {
      enabled?: boolean;
      layers?: { jev: boolean; llm: boolean };
      accounts?: { agent: string; model?: string }[];
      jevKey?: 'named' | 'not_named';
      held?: string[];
    } = {},
  ) => ({
    config: {
      enabled: over.enabled ?? true,
      layers: over.layers ?? { jev: false, llm: false },
      caps: { jevUsdPerDay: 0.5, investigationUsdPerDay: 2 },
      accounts: over.accounts ?? [],
    },
    accounts: [],
    warnings: [],
    jevKey: over.jevKey ?? 'not_named',
    ...(over.held === undefined ? {} : { held: over.held }),
  });

  const runtime = (wrapper: string, over: Record<string, unknown> = {}) => ({
    id: wrapper,
    name: wrapper,
    wrapper,
    harness: 'claude-code',
    credential: { id: 'main', store: 'ferretry' },
    profile: 'default',
    stack: {
      harness: 'claude-code',
      available: { available: true },
      applied: [],
      skipped: [],
      conflicts: [],
      partial: [],
    },
    modelSet: { source: 'harness-default' },
    sameAs: [],
    launch: { available: true },
    ...over,
  });
  const catalogOf = (...runtimes: unknown[]) => ({ format: 'present', runtimes });
  const models = (
    customIds: boolean,
    ...choices: { id: string; label: string; tier?: string; available?: boolean }[]
  ) => ({
    catalog: { id: 'c', label: 'Catalog', origin: 'built-in', customIds, docs: 'https://example.com/models' },
    choices: choices.map(choice => ({ efforts: [], available: true, ...choice })),
  });
  const FAST = { id: 'fast-id', label: 'Fast', tier: 'fast' };
  const MID = { id: 'mid-id', label: 'Mid', tier: 'balanced' };
  const BIG = { id: 'big-id', label: 'Big', tier: 'best' };

  interface RunOptions {
    /** What the person types after the three import answers: the Warden questions. */
    readonly answers: readonly string[];
    readonly secrets?: readonly string[];
    readonly hidden?: boolean;
    readonly routes?: Record<string, unknown>;
    readonly flags?: { dryRun: boolean; json: boolean };
  }

  /** A whole `daemon setup`: import Claude Code under its suggested name, then the Warden's questions. */
  async function run(options: RunOptions) {
    const fake = daemon({
      [ROUTE.machine]: machine(),
      [ROUTE.scan]: scan(),
      [ROUTE.apply]: committed,
      [W.file]: { exists: false },
      [W.config]: wardenConfig(),
      [W.runtimes]: catalogOf(runtime('claude-work', { name: 'work' })),
      [W.secrets]: { secrets: [] },
      [W.put]: { name: 'JEV_API_KEY' },
      [W.patch]: wardenConfig(),
      [W.answer]: { answer: 'saved' },
      ...options.routes,
    });
    const you = person('y', 'n', '', ...options.answers);
    const typed = [...(options.secrets ?? [])];
    const secretQuestions: string[] = [];
    const prompt: SetupDeps['prompt'] = {
      ask: you.prompt.ask,
      ...(options.hidden === false
        ? {}
        : {
            askSecret: async (question: string) => {
              secretQuestions.push(question);
              return typed.shift() ?? '';
            },
          }),
    };
    const { deps, report, warn } = setup(fake.client, prompt);
    const code = await runDaemonSetup(deps, options.flags ?? flags);
    const bodies = (route: string) => fake.calls.filter(call => call.route === route).map(call => call.body);
    return { fake, code, report, warn, asked: you.asked, secretQuestions, bodies };
  }

  test('rules only is the free default: Enter keeps it, no key is asked, and ONE patch writes the Warden on with both layers off', async () => {
    const result = await run({ answers: [''] });
    expect(result.code).toBe(0);
    expect(result.asked.at(-1)).toBe('Pick 1, 2 or 3 [1]:');
    expect(result.secretQuestions).toEqual([]);
    expect(result.bodies(W.put)).toEqual([]);
    expect(result.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
    const said = result.report.join('\n');
    expect(said).toContain('1) Rules only (free): sees that a ferret stands still.');
    expect(said).toContain('2) + Jev ($0.50 a day): tells a stuck ferret from a slow one.');
    expect(said).toContain(
      "the end of the ferret's screen and a short note from the Warden, every stored secret masked, sent to TypeSafe AI",
    );
    expect(said).toContain(
      '3) + LLM investigation ($2 a day, recommended): finds out why a ferret is stuck and gets it going',
    );
    expect(said).toContain('The Warden is set to rules only.');
  });

  test('Jev with a key: the key is asked hidden, goes only to the secret store, and the same patch names it', async () => {
    const result = await run({ answers: ['2'], secrets: [KEY_SENTINEL] });
    expect(result.code).toBe(0);
    expect(result.secretQuestions).toEqual([KEY_QUESTION]);
    expect(result.bodies(W.put)).toEqual([{ name: 'JEV_API_KEY', value: KEY_SENTINEL }]);
    expect(result.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: true, llm: false }, nameJevKey: true }]);
    expect(result.report.join('\n')).toContain('The Warden is set to rules and Jev.');
    // The key is stored before the patch names it.
    const order = result.fake.routes().filter(route => route === W.put || route === W.patch);
    expect(order).toEqual([W.put, W.patch]);
  });

  test('Jev with the key skipped: stays on rules, says so in one plain line, and stores nothing', async () => {
    const result = await run({ answers: ['2'], secrets: [''] });
    expect(result.code).toBe(0);
    expect(result.bodies(W.put)).toEqual([]);
    expect(result.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
    expect(result.report).toContain(
      'No Jev key, so the Warden stays on rules. Run `fy daemon setup` again to add one, or add it in the app.',
    );
    expect(result.report.join('\n')).toContain('The Warden is set to rules only.');
  });

  test('a terminal that cannot hide typing never asks for the key, says so, and stays on rules', async () => {
    const result = await run({ answers: ['2'], hidden: false });
    expect(result.code).toBe(0);
    expect(result.asked).not.toContain(KEY_QUESTION);
    expect(result.report).toContain(
      'This terminal cannot hide what you type, so the Jev key was not asked for. Add it in the app; until then the Warden stays on rules.',
    );
    expect(result.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
  });

  test('a key already in the store is used without asking again when the terminal cannot hide typing', async () => {
    const result = await run({
      answers: ['2'],
      hidden: false,
      routes: { [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] } },
    });
    expect(result.report.join('\n')).not.toContain('cannot hide');
    expect(result.bodies(W.put)).toEqual([]);
    expect(result.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: true, llm: false }, nameJevKey: true }]);
  });

  test('the LLM Warden: pick an account, take the suggested small model, set the daily limit, one patch', async () => {
    const result = await run({
      answers: ['3', '2', '', '5'],
      secrets: [KEY_SENTINEL],
      routes: {
        [W.runtimes]: catalogOf(
          runtime('claude-work', { name: 'work' }),
          runtime('codex-main', { name: 'main', harness: 'codex', models: models(false, BIG, FAST, MID) }),
        ),
      },
    });
    expect(result.code).toBe(0);
    const said = result.report.join('\n');
    expect(said).toContain('1) work (Claude Code)');
    expect(said).toContain('2) main (Codex)');
    expect(result.asked.slice(-4)).toEqual([
      'Pick 1, 2 or 3 [1]:',
      'Number [1]:',
      'Model [Fast] (Enter takes it, or type another id, or "none" for the account\'s own default):',
      'Daily limit for the LLM Warden, in dollars [$2]:',
    ]);
    expect(result.bodies(W.patch)).toEqual([
      {
        enabled: true,
        layers: { jev: true, llm: true },
        caps: { investigationUsdPerDay: 5 },
        accounts: [{ agent: 'codex-main', model: 'fast-id' }],
        nameJevKey: true,
      },
    ]);
  });

  test('an account with no model catalog gets no model, and the model is not asked', async () => {
    const result = await run({ answers: ['3', '', ''], secrets: [KEY_SENTINEL] });
    expect(result.asked.at(-1)).toBe('Daily limit for the LLM Warden, in dollars [$2]:');
    expect(result.asked.some(question => question.startsWith('Model'))).toBe(false);
    expect(result.report).toContain(
      "No small model is listed for work, so the Warden uses that account's own default.",
    );
    expect(result.bodies(W.patch)).toEqual([
      {
        enabled: true,
        layers: { jev: true, llm: true },
        accounts: [{ agent: 'claude-work' }],
        nameJevKey: true,
      },
    ]);
  });

  test('a typed model: "none" leaves it to the account, an unlisted one is refused unless the catalog takes any id', async () => {
    const closed = await run({
      answers: ['3', '', 'weird', 'none', ''],
      secrets: [KEY_SENTINEL],
      routes: { [W.runtimes]: catalogOf(runtime('claude-work', { name: 'work', models: models(false, FAST, MID) })) },
    });
    expect(closed.report).toContain('work does not offer that model.');
    expect((closed.bodies(W.patch)[0] as { accounts: unknown }).accounts).toEqual([{ agent: 'claude-work' }]);
    const open = await run({
      answers: ['3', '', 'MID', ''],
      secrets: [KEY_SENTINEL],
      routes: { [W.runtimes]: catalogOf(runtime('claude-work', { name: 'work', models: models(true, FAST, MID) })) },
    });
    expect((open.bodies(W.patch)[0] as { accounts: unknown }).accounts).toEqual([
      { agent: 'claude-work', model: 'mid-id' },
    ]);
    const custom = await run({
      answers: ['3', '', 'my-own', ''],
      secrets: [KEY_SENTINEL],
      routes: { [W.runtimes]: catalogOf(runtime('claude-work', { name: 'work', models: models(true, FAST) })) },
    });
    expect((custom.bodies(W.patch)[0] as { accounts: unknown }).accounts).toEqual([
      { agent: 'claude-work', model: 'my-own' },
    ]);
  });

  describe('the small model for an account', () => {
    const offered = (...choices: { id: string; label: string; tier?: string; available?: boolean }[]) =>
      ({ models: models(false, ...choices) }) as never;
    test.each([
      ['fast wins over balanced', offered(BIG, MID, FAST), 'fast-id'],
      ['balanced when there is no fast', offered(BIG, MID), 'mid-id'],
      ['an unavailable fast model is passed over', offered({ ...FAST, available: false }, MID), 'mid-id'],
      ['best alone is never suggested', offered(BIG), undefined],
      ['a model with no tier is never suggested', offered({ id: 'x', label: 'X' }), undefined],
      ['no catalog, no suggestion', {} as never, undefined],
    ])('%s', (_name, runtimeView, expected) => {
      expect(suggestModel(runtimeView)?.id).toBe(expected);
    });
  });

  test('a daily limit that is not a number is asked again (the dollar sign is allowed), and three misses keep the current limit', async () => {
    const result = await run({ answers: ['3', '', 'lots', '-1', '$4.5'], secrets: [KEY_SENTINEL] });
    expect(result.report.filter(line => line === 'Please answer a number above 0 and up to 100.')).toHaveLength(2);
    expect((result.bodies(W.patch)[0] as { caps: unknown }).caps).toEqual({ investigationUsdPerDay: 4.5 });
  });

  test('three misses on the daily limit keep the limit it has', async () => {
    const result = await run({ answers: ['3', '', 'a', 'b', 'c'], secrets: [KEY_SENTINEL] });
    expect(result.report).toContain('That was not understood, so the answer in the brackets is taken.');
    expect((result.bodies(W.patch)[0] as { caps?: unknown }).caps).toBeUndefined();
  });

  test('a question that is not understood three times takes the answer in its brackets', async () => {
    const result = await run({ answers: ['x', 'y', 'z'] });
    expect(result.report.filter(line => line === 'Please answer 1, 2 or 3.')).toHaveLength(3);
    expect(result.report).toContain('That was not understood, so the answer in the brackets is taken.');
    expect(result.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
  });

  test('with no account that can launch the LLM Warden is not offered, and 3 is refused', async () => {
    const result = await run({
      answers: ['3', ''],
      routes: {
        [W.runtimes]: catalogOf(runtime('claude-work', { launch: { available: false, reason: 'Sign in to launch' } })),
      },
    });
    expect(result.report.join('\n')).toContain('needs an account that is ready to launch, and none is');
    expect(result.report).toContain('Please answer 1 or 2.');
    expect(result.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
  });

  test('a held edit is said plainly as waiting for the owner, and the exit is 0', async () => {
    const result = await run({
      answers: ['3', '', '8'],
      secrets: [KEY_SENTINEL],
      routes: { [W.patch]: wardenConfig({ held: ['No new investigation starts after $8 in a day (was $2)'] }) },
    });
    expect(result.code).toBe(0);
    expect(result.warn).toEqual([]);
    const said = result.report.join('\n');
    expect(said).toContain(
      'Waiting for your OK on the machine:\n  • No new investigation starts after $8 in a day (was $2)\nUntil you confirm there, the Warden stays as it was.',
    );
    expect(said).not.toContain('The Warden is set to');
  });

  test('a refused patch is said in words with exit 1, and says when the key was already stored', async () => {
    const refusal = new Error('This device has not been given permission to change the Warden.');
    const plain = await run({ answers: [''], routes: { [W.patch]: refusal } });
    expect(plain.code).toBe(1);
    expect(plain.warn).toEqual([
      'The Warden settings were not changed: This device has not been given permission to change the Warden.',
    ]);
    const keyed = await run({ answers: ['2'], secrets: [KEY_SENTINEL], routes: { [W.patch]: refusal } });
    expect(keyed.code).toBe(1);
    expect(keyed.warn).toEqual([
      'Your Jev key is stored, but the Warden settings were not changed: This device has not been given permission to change the Warden.',
    ]);
  });

  test('a machine that already has warden.yaml is asked only "Change how the Warden helps?", and No (the default) leaves it alone', async () => {
    const result = await run({ answers: [''], routes: { [W.file]: { exists: true } } });
    expect(result.code).toBe(0);
    expect(result.asked.at(-1)).toBe('Change how the Warden helps? [y/N]');
    expect(result.fake.routes()).not.toContain(W.config);
    expect(result.fake.routes()).not.toContain(W.patch);
  });

  test("a person's answer is recorded by the machine: saved for a choice, skipped when the key was skipped, declined for a No on an existing file", async () => {
    expect((await run({ answers: [''] })).bodies(W.answer)).toEqual([{ answer: 'saved' }]);
    expect((await run({ answers: ['2', ''], secrets: [''] })).bodies(W.answer)).toEqual([{ answer: 'skipped' }]);
    const declined = await run({ answers: [''], routes: { [W.file]: { exists: true } } });
    expect(declined.bodies(W.answer)).toEqual([{ answer: 'declined' }]);
  });

  test('--dry-run records no answer, and a record that cannot be written never fails the setup', async () => {
    const dry = await run({ answers: [''], flags: { dryRun: true, json: false } });
    expect(dry.bodies(W.answer)).toEqual([]);
    const refused = await run({ answers: [''], routes: { [W.answer]: new Error('The record could not be written.') } });
    expect(refused.code).toBe(0);
    expect(refused.report.join('\n')).toContain('The Warden is set to rules only.');
  });

  test('a Yes on an existing file edits only the keys that differ, and names the key only while it is not named', async () => {
    const present = { [W.file]: { exists: true }, [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] } };
    const change = await run({
      answers: ['y', '2'],
      secrets: [''],
      routes: { ...present, [W.config]: wardenConfig({ jevKey: 'not_named' }) },
    });
    expect(change.secretQuestions).toEqual([KEPT_QUESTION]);
    expect(change.bodies(W.put)).toEqual([]);
    expect(change.bodies(W.patch)).toEqual([{ layers: { jev: true }, nameJevKey: true }]);
    const same = await run({
      answers: ['y', '2'],
      secrets: [''],
      routes: { ...present, [W.config]: wardenConfig({ layers: { jev: true, llm: false }, jevKey: 'named' }) },
    });
    expect(same.bodies(W.patch)).toEqual([]);
    expect(same.report).toContain('The Warden already works this way (rules and Jev). Nothing to change.');
    const off = await run({
      answers: ['y', '1'],
      routes: { ...present, [W.config]: wardenConfig({ enabled: false, layers: { jev: true, llm: true } }) },
    });
    expect(off.bodies(W.patch)).toEqual([{ enabled: true, layers: { jev: false, llm: false } }]);
  });

  test('a warden.yaml that cannot be read is never written over: nothing is asked, nothing is sent, and the word says so', async () => {
    const result = await run({
      answers: ['y'],
      secrets: [''],
      routes: {
        [W.file]: { exists: true },
        [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
        [W.config]: { ...wardenConfig({ jevKey: 'named' }), unreadable: true },
      },
    });
    expect(result.code).toBe(0);
    expect(result.bodies(W.patch)).toEqual([]);
    expect(result.asked).not.toContain('Pick 1, 2 or 3 [1]:');
    expect(result.report.join('\n')).toContain('warden.yaml cannot be read right now');
  });

  test('Enter all the way on a machine that already runs the LLM Warden changes nothing: the brackets are what stands', async () => {
    const result = await run({
      answers: ['y', '', '', '', ''],
      secrets: [''],
      routes: {
        [W.file]: { exists: true },
        [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
        [W.runtimes]: catalogOf(
          runtime('claude-work', { name: 'work' }),
          runtime('codex-main', {
            name: 'main',
            harness: 'codex',
            models: models(false, { id: 'm', label: 'M' }, FAST),
          }),
        ),
        [W.config]: wardenConfig({
          jevKey: 'named',
          layers: { jev: true, llm: true },
          accounts: [{ agent: 'codex-main', model: 'm' }],
        }),
      },
    });
    expect(result.asked).toContain('Pick 1, 2 or 3 [3]:');
    expect(result.asked).toContain('Number [2]:');
    expect(result.asked.some(question => question.startsWith('Model [M]'))).toBe(true);
    expect(result.bodies(W.patch)).toEqual([]);
    expect(result.report.join('\n')).toContain('Nothing to change.');
  });

  /** A machine that already runs the LLM Warden on the account "main" with its model "m": Enter keeps all, a typed model changes only the model. */
  const standingRoutes = (customIds: boolean) => ({
    [W.file]: { exists: true },
    [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
    [W.runtimes]: catalogOf(
      runtime('claude-work', { name: 'work' }),
      runtime('codex-main', {
        name: 'main',
        harness: 'codex',
        models: models(customIds, { id: 'm', label: 'M' }, FAST),
      }),
    ),
    [W.config]: wardenConfig({
      jevKey: 'named',
      layers: { jev: true, llm: true },
      accounts: [{ agent: 'codex-main', model: 'm' }],
    }),
  });
  const accountOf = (body: unknown) => (body as { accounts: { agent: string; model?: string }[] }).accounts[0];

  test('a standing account: "none" hands the model back to the account, and a model the catalog does not offer is refused and asked again', async () => {
    const result = await run({
      answers: ['y', '', '', 'weird', 'none', ''],
      secrets: [''],
      routes: standingRoutes(false),
    });
    expect(result.code).toBe(0);
    expect(result.report).toContain('main does not offer that model.');
    expect(accountOf(result.bodies(W.patch)[0])).toEqual({ agent: 'codex-main' });
  });

  test('a standing account: a model typed by its label is taken by its id, and a catalog that takes any id takes the typed one', async () => {
    const byLabel = await run({ answers: ['y', '', '', 'fast', ''], secrets: [''], routes: standingRoutes(false) });
    expect(accountOf(byLabel.bodies(W.patch)[0])).toEqual({ agent: 'codex-main', model: 'fast-id' });
    const anyId = await run({ answers: ['y', '', '', 'a-new-model', ''], secrets: [''], routes: standingRoutes(true) });
    expect(accountOf(anyId.bodies(W.patch)[0])).toEqual({ agent: 'codex-main', model: 'a-new-model' });
  });

  test('a secret store that cannot be listed reads as no key: the key is asked, and the setup goes on', async () => {
    const result = await run({
      answers: ['2'],
      secrets: [''],
      routes: { [W.secrets]: new Error('the store cannot be listed') },
    });
    expect(result.code).toBe(0);
    expect(result.secretQuestions).toEqual([KEY_QUESTION]);
    expect(result.bodies(W.put)).toEqual([]);
  });

  test('the default login question: a word that is neither yes nor no is asked again, and "n" chooses an account', async () => {
    const on = wardenConfig({ jevKey: 'named', layers: { jev: true, llm: true }, accounts: [] });
    const result = await run({
      answers: ['y', '', 'x', 'n', '', ''],
      secrets: [''],
      routes: {
        [W.file]: { exists: true },
        [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
        [W.config]: on,
      },
    });
    expect(result.code).toBe(0);
    expect(result.report).toContain('Please answer y or n.');
    expect(result.asked).toContain('Number [1]:');
  });

  test('LLM on with an EMPTY list is the machine’s default login: Enter all the way changes nothing, and with no runtime that can launch there is no raw error', async () => {
    const on = wardenConfig({ jevKey: 'named', layers: { jev: true, llm: true }, accounts: [] });
    const base = {
      [W.file]: { exists: true },
      [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
      [W.config]: on,
    };
    const withRuntime = await run({ answers: ['y', '', '', '', ''], secrets: [''], routes: base });
    expect(withRuntime.asked).toContain("The LLM Warden uses this machine's default login. Keep that? [Y/n]");
    expect(withRuntime.bodies(W.patch)).toEqual([]);
    const none = await run({
      answers: ['y', '', ''],
      secrets: [''],
      routes: { ...base, [W.runtimes]: catalogOf() },
    });
    expect(none.code).toBe(0);
    expect(none.warn.join('\n')).not.toContain('undefined');
    expect(none.report.join('\n')).toContain("uses this machine's default login");
    expect(none.bodies(W.patch)).toEqual([]);
  });

  test('an account the machine names that cannot launch now is kept as it is, never swapped for another', async () => {
    const result = await run({
      answers: ['y', '', ''],
      secrets: [''],
      routes: {
        [W.file]: { exists: true },
        [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
        [W.config]: wardenConfig({
          jevKey: 'named',
          layers: { jev: true, llm: true },
          accounts: [{ agent: 'codex-main', model: 'm' }],
        }),
      },
    });
    expect(result.report.join('\n')).toContain('The account codex-main cannot run now. It stays as it is');
    expect(result.bodies(W.patch)).toEqual([]);
  });

  test('switching the LLM Warden on keeps the accounts already named, behind the new one', async () => {
    const result = await run({
      answers: ['y', '3', '1', '2'],
      secrets: [''],
      routes: {
        [W.file]: { exists: true },
        [W.runtimes]: catalogOf(
          runtime('claude-work', { name: 'work' }),
          runtime('codex-main', { name: 'main', harness: 'codex' }),
        ),
        [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
        [W.config]: wardenConfig({ jevKey: 'named', accounts: [{ agent: 'codex-main', model: 'm' }] }),
      },
    });
    expect(result.bodies(W.patch)).toEqual([
      {
        layers: { jev: true, llm: true },
        accounts: [{ agent: 'claude-work' }, { agent: 'codex-main', model: 'm' }],
      },
    ]);
  });

  test('a machine whose Warden settings cannot be read is not asked, says so, and the setup still succeeds', async () => {
    const result = await run({ answers: [], routes: { [W.file]: new Error('no such route') } });
    expect(result.code).toBe(0);
    expect(result.report).toContain(
      "The Warden's settings could not be read, so it was not asked about. Run `fy daemon setup` again later.",
    );
    expect(result.fake.routes()).not.toContain(W.patch);
  });

  test('--dry-run asks the plain questions, asks no secret, stores nothing and writes nothing', async () => {
    const result = await run({ answers: ['2'], secrets: [KEY_SENTINEL], flags: { dryRun: true, json: false } });
    expect(result.code).toBe(0);
    expect(result.secretQuestions).toEqual([]);
    expect(result.fake.routes()).not.toContain(W.put);
    expect(result.fake.routes()).not.toContain(W.patch);
    expect(result.fake.routes()).not.toContain(ROUTE.apply);
    expect(result.report).toContain('A dry run does not ask for the Jev key.');
    expect(result.report).toContain('Dry run: the Warden would be set to rules and Jev. Nothing was changed.');
    expect(result.report.at(-1)).toBe('Dry run: nothing was changed.');
  });

  test('--json prints the Warden as one more JSON document, says the rest on the other stream, and never the key', async () => {
    const result = await run({
      answers: ['2'],
      secrets: [KEY_SENTINEL],
      flags: { dryRun: false, json: true },
    });
    const documents = result.report.filter(line => line.startsWith('{'));
    expect(documents).toHaveLength(2);
    expect(JSON.parse(documents[1] as string)).toEqual({
      warden: { choice: 'jev', dryRun: false, changed: true, jevKey: 'in the secret store', held: [] },
    });
    expect(result.warn.join('\n')).toContain('How should the Warden help?');
    expect(result.report.join('\n')).not.toContain('How should the Warden help?');
  });

  test('--json --dry-run prints what the Warden would be, writes nothing', async () => {
    const result = await run({ answers: ['2'], flags: { dryRun: true, json: true } });
    const documents = result.report.filter(line => line.startsWith('{'));
    expect(documents).toHaveLength(2);
    expect(JSON.parse(documents[1] as string)).toMatchObject({
      warden: { choice: 'jev', dryRun: true, changed: false },
    });
    expect(result.fake.routes()).not.toContain(W.patch);
  });

  test('--json says an unchanged Warden as a document too', async () => {
    const result = await run({
      answers: ['y', '2'],
      secrets: [''],
      flags: { dryRun: false, json: true },
      routes: {
        [W.file]: { exists: true },
        [W.secrets]: { secrets: [{ name: 'JEV_API_KEY' }] },
        [W.config]: wardenConfig({ layers: { jev: true, llm: false }, jevKey: 'named' }),
      },
    });
    const documents = result.report.filter(line => line.startsWith('{'));
    expect(JSON.parse(documents.at(-1) as string)).toMatchObject({ warden: { choice: 'jev', changed: false } });
  });

  test('THE KEY NEVER SHOWS: the typed value is in no output line, no question, no JSON, no thrown message and no call but the one secret write', async () => {
    for (const json of [false, true]) {
      const result = await run({ answers: ['2'], secrets: [KEY_SENTINEL], flags: { dryRun: false, json } });
      const everything = [...result.report, ...result.warn, ...result.asked, ...result.secretQuestions].join('\n');
      expect(everything).not.toContain(KEY_SENTINEL);
      const writes = result.fake.calls.filter(call => JSON.stringify(call).includes(KEY_SENTINEL));
      expect(writes.map(call => call.route)).toEqual([W.put]);
      expect(result.bodies(W.put)).toEqual([{ name: 'JEV_API_KEY', value: KEY_SENTINEL }]);
    }
    // A daemon sentence that repeats the value is scrubbed before it is said.
    const echoed = await run({
      answers: ['2'],
      secrets: [KEY_SENTINEL],
      routes: { [W.put]: new Error(`the store refused ${KEY_SENTINEL} as a name`) },
    });
    expect(echoed.code).toBe(1);
    expect(echoed.warn).toEqual(['The Warden settings were not changed: the store refused (hidden) as a name']);
    expect([...echoed.report, ...echoed.warn, ...echoed.asked].join('\n')).not.toContain(KEY_SENTINEL);
    expect(echoed.fake.routes()).not.toContain(W.patch);
  });

  test('an invalid answer on the key route (the store refuses) stops before the patch, with exit 1', async () => {
    const result = await run({ answers: ['2'], secrets: ['x'], routes: { [W.put]: new Error('That is not a key.') } });
    expect(result.code).toBe(1);
    expect(result.warn).toEqual(['The Warden settings were not changed: That is not a key.']);
  });

  describe('the helpers', () => {
    test('dollars says amounts the way the page does', () => {
      expect([dollars(0.5), dollars(2), dollars(4.5)]).toEqual(['$0.50', '$2', '$4.50']);
    });
    test('parseChoice: Enter is the free answer, 3 only when offered', () => {
      expect([parseChoice('', true), parseChoice(' 1 ', true), parseChoice('Rules', false)]).toEqual([
        'rules',
        'rules',
        'rules',
      ]);
      expect([parseChoice('2', false), parseChoice('jev', true)]).toEqual(['jev', 'jev']);
      expect([parseChoice('3', true), parseChoice('LLM', true)]).toEqual(['llm', 'llm']);
      expect([parseChoice('3', false), parseChoice('llm', false), parseChoice('4', true)]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    });
    test('parseLimit: Enter keeps, a number above 0 and up to 100 is taken', () => {
      expect([parseLimit('', 2), parseLimit('$3', 2), parseLimit('100', 2), parseLimit('0.25', 2)]).toEqual([
        2, 3, 100, 0.25,
      ]);
      expect([parseLimit('0', 2), parseLimit('100.5', 2), parseLimit('1e3', 2), parseLimit('two', 2)]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
    });
    test('availableAccounts leaves out an account that cannot launch or is switched off', () => {
      const views = [
        { name: 'a', launch: { available: true } },
        { name: 'b', launch: { available: false, reason: 'x' } },
        { name: 'c', launch: { available: true }, disabled: { by: 'runtime' } },
      ] as never[];
      expect(availableAccounts(views).map(view => (view as { name: string }).name)).toEqual(['a']);
    });
    test('buildPatch asks for nothing when the file already says it', () => {
      const current = {
        enabled: true,
        layers: { jev: true, llm: true },
        caps: { investigationUsdPerDay: 2 },
        accounts: [{ agent: 'claude-work' }],
      };
      expect(
        buildPatch({
          current,
          fileExists: true,
          choice: 'llm',
          account: { agent: 'claude-work' },
          limit: 2,
          nameKey: false,
        }),
      ).toEqual({});
    });
  });

  describe('the cli half', () => {
    test('hands the shell’s hidden prompt to the setup, and the key goes only to the secret store', async () => {
      const fake = daemon({
        [ROUTE.machine]: machine(),
        [ROUTE.scan]: scan(),
        [ROUTE.apply]: committed,
        [W.file]: { exists: false },
        [W.config]: wardenConfig(),
        [W.runtimes]: catalogOf(runtime('claude-work', { name: 'work' })),
        [W.secrets]: { secrets: [] },
        [W.put]: { name: 'JEV_API_KEY' },
        [W.patch]: wardenConfig(),
      });
      const queue = ['y', 'n', '', '2'];
      const out: string[] = [];
      const err: string[] = [];
      const io: TerminalIo = {
        out: text => out.push(text),
        err: text => err.push(text),
        isTty: true,
        ask: async () => queue.shift() ?? '',
      };
      const hidden: string[] = [];
      const built = cli.build?.({
        manifest: cli.manifest,
        client: fake.client,
        io,
        promptHidden: async question => {
          hidden.push(question);
          return KEY_SENTINEL;
        },
      });
      expect(await built?.verbs['daemon setup']?.({ options: {} } as never)).toBe(0);
      expect(hidden).toEqual([KEY_QUESTION]);
      expect(fake.calls.find(call => call.route === W.put)?.body).toEqual({
        name: 'JEV_API_KEY',
        value: KEY_SENTINEL,
      });
      expect([...out, ...err].join('')).not.toContain(KEY_SENTINEL);
    });

    test('a shell with no hidden prompt leaves the key unasked', async () => {
      const fake = daemon({
        [ROUTE.machine]: machine(),
        [ROUTE.scan]: scan(),
        [ROUTE.apply]: committed,
        [W.file]: { exists: false },
        [W.config]: wardenConfig(),
        [W.runtimes]: catalogOf(runtime('claude-work', { name: 'work' })),
        [W.secrets]: { secrets: [] },
        [W.patch]: wardenConfig(),
      });
      const queue = ['y', 'n', '', '2'];
      const out: string[] = [];
      const io: TerminalIo = {
        out: text => out.push(text),
        err: text => out.push(text),
        isTty: true,
        ask: async () => queue.shift() ?? '',
      };
      const built = cli.build?.({ manifest: cli.manifest, client: fake.client, io });
      expect(await built?.verbs['daemon setup']?.({ options: {} } as never)).toBe(0);
      expect(out.join('')).toContain('This terminal cannot hide what you type');
      expect(fake.routes()).not.toContain(W.put);
    });
  });
});
