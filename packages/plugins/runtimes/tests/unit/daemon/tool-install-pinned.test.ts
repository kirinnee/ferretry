/**
 * The pinned fallback of the tool installer: a harness whose plugin gives `kit.installer` is installed from Ferretry's own pinned
 * copy when no package manager can do it (none on the machine, a read-only nix npm, or a manager that needs admin rights), and the
 * person is never told to run `sudo` while that copy exists. A harness with no `installer` keeps every earlier answer.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import type { RuntimesHarnessKit } from '../../../contract/harness-kit.ts';
import type { ExecutableResolverPort, HarnessLocation } from '../../../daemon/lib/service/foreign.ts';
import type { HarnessKind } from '../../../daemon/lib/manifest.ts';
import { ToolInstallService, type ToolInstallOutcome } from '../../../daemon/lib/service/tool-install.ts';

const OWNER: CallerGovernance = { governed: false, decide: () => ({ allowed: true, refusal: 'granted' as const }) };
const PINNED_SENTENCE =
  'download Claude Code 9.9.9 from registry.npmjs.org (about 430 MB; size and SHA-256 are checked first)';
const NPM_INSTALL = {
  npm: '@anthropic-ai/claude-code',
  cask: 'claude-code',
  nixpkgs: 'claude-code',
  label: 'Claude Code',
};

type Run = Parameters<ConstructorParameters<typeof ToolInstallService>[0]['run']>[0];
type RunResult = Awaited<ReturnType<ConstructorParameters<typeof ToolInstallService>[0]['run']>>;
type Kit = Pick<RuntimesHarnessKit, 'install' | 'installer'>;

interface World {
  readonly platform?: string;
  readonly onPath?: Readonly<Record<string, string>>;
  readonly result?: RunResult;
  /** What the pinned installer answers; its copy is found afterwards only when it says installed. */
  readonly pinned?: { readonly installed: boolean; readonly reason?: string } | 'none';
  /** Whether the managers' own run puts the tool on the machine. */
  readonly managerInstalls?: boolean;
  /** The command the plugin says a person can run by hand for its exact pinned version. */
  readonly manual?: string;
}

function world(options: World = {}) {
  const runs: Run[] = [];
  const pinnedRuns: number[] = [];
  const progress: string[] = [];
  let found = false;
  const pinned = options.pinned ?? { installed: true };
  const kit: Kit = {
    install: NPM_INSTALL,
    ...(pinned === 'none'
      ? {}
      : {
          installer: {
            command: PINNED_SENTENCE,
            ...(options.manual === undefined ? {} : { manualCommand: options.manual }),
            run: async () => {
              pinnedRuns.push(1);
              if (pinned.installed) found = true;
              return pinned;
            },
            installed: async () => (found ? '/pinned/claude' : undefined),
          },
        }),
  };
  const executables: ExecutableResolverPort = {
    resolve: name => options.onPath?.[name],
    runnable: () => false,
  };
  const locate = (harness: HarnessKind): HarnessLocation =>
    found
      ? { kind: harness, outcome: 'located', path: '/pinned/claude' }
      : { kind: harness, outcome: 'absent', searched: [] };
  const service = new ToolInstallService({
    kits: () => new Map<HarnessKind, Kit>([['claude', kit]]),
    platform: options.platform ?? 'linux',
    executables,
    locate,
    environment: { PATH: '/usr/bin' },
    run: async run => {
      runs.push(run);
      if (options.managerInstalls === true) found = true;
      return options.result ?? { kind: 'exited', code: 0, tail: [] };
    },
  });
  const install = (onProgress: (step: { stage: string }) => void = step => progress.push(step.stage)) =>
    service.install({ harnesses: ['claude'] }, OWNER, onProgress as never);
  return { service, runs, pinnedRuns, progress, install };
}

const EACCES: RunResult = {
  kind: 'exited',
  code: 243,
  tail: ['npm error code EACCES', 'npm error path /nix/store/x-nodejs/lib/node_modules'],
};

const one = (outcomes: readonly ToolInstallOutcome[]) => outcomes[0] as ToolInstallOutcome;

describe('the pinned plan', () => {
  it('is offered, runnable and pinned, when this machine has no package manager', () => {
    const { service } = world();
    should(service.plans(['claude'])).deepEqual([
      {
        harness: 'claude',
        installed: false,
        plan: { harness: 'claude', kind: 'runnable', pinned: true, command: PINNED_SENTENCE },
      },
    ]);
  });

  it('comes second: a manager that is there is still planned first', () => {
    const { service } = world({ onPath: { npm: '/usr/bin/npm' } });
    const [preview] = service.plans(['claude']);
    should(preview).have.propertyByPath('plan', 'manager').equal('npm');
    should(preview).not.have.propertyByPath('plan', 'pinned');
  });

  it('replaces an npm that lives in nix, which is read-only, and says why in the sentence the person reads', () => {
    const { service } = world({ onPath: { npm: '/nix/store/abc-nodejs-24/bin/npm' } });
    const [preview] = service.plans(['claude']);
    should(preview).have.propertyByPath('plan', 'pinned').equal(true);
    should(preview).have.propertyByPath('plan', 'command').equal(PINNED_SENTENCE);
  });

  it('with no pinned copy, names the nix npm as read-only and never offers sudo', () => {
    const { service } = world({ onPath: { npm: '/nix/store/abc-nodejs-24/bin/npm' }, pinned: 'none' });
    const [preview] = service.plans(['claude']);
    const plan = (preview as { plan: { kind: string; reason?: string; manualCommand?: string } }).plan;
    should(plan.kind).equal('no-package-manager');
    should(plan.reason).match(/read-only \(nix\)/u);
    should(plan.manualCommand).equal(
      'NIXPKGS_ALLOW_UNFREE=1 nix --extra-experimental-features "nix-command flakes" profile install --impure "nixpkgs#claude-code"',
    );
    should(`${plan.reason} ${plan.manualCommand}`).not.match(/sudo/u);
  });
});

describe('installing from the pinned copy', () => {
  it('runs the pinned installer, and no manager, when there is none, then finds the copy', async () => {
    const { runs, pinnedRuns, progress, install } = world();
    const outcome = one(await install());
    should(runs).have.length(0);
    should(pinnedRuns).have.length(1);
    should(outcome).deepEqual({
      harness: 'claude',
      outcome: 'installed',
      command: PINNED_SENTENCE,
      path: '/pinned/claude',
      output: [],
    });
    should(progress).deepEqual(['waiting', 'running', 'finished']);
  });

  it('falls back to the pinned copy when the manager says EACCES, and never says sudo', async () => {
    const { runs, pinnedRuns, install } = world({ onPath: { npm: '/usr/bin/npm' }, result: EACCES });
    const outcome = one(await install());
    should(runs).have.length(1);
    should(pinnedRuns).have.length(1);
    should(outcome.outcome).equal('installed');
    should(outcome).have.property('command', PINNED_SENTENCE);
  });

  it('when the pinned copy fails too, says so and still never says sudo', async () => {
    const { install } = world({
      onPath: { npm: '/usr/bin/npm' },
      result: EACCES,
      pinned: { installed: false, reason: 'the download did not match its SHA-256' },
    });
    const outcome = one(await install());
    if (outcome.outcome !== 'failed') throw new Error(`expected a failure, got ${JSON.stringify(outcome)}`);
    should(outcome.reason).match(/did not match its SHA-256/u);
    should(`${outcome.reason} ${outcome.manualCommand}`).not.match(/sudo/u);
  });

  it('hands over the plugin’s own runnable command when the pinned install fails with no package manager', async () => {
    const manual = 'npm install -g @anthropic-ai/claude-code@9.9.9';
    const { install } = world({ pinned: { installed: false, reason: 'the registry could not be reached' }, manual });
    const outcome = one(await install());
    if (outcome.outcome !== 'failed') throw new Error(`expected a failure, got ${JSON.stringify(outcome)}`);
    should(outcome.manualCommand).equal(manual);
  });

  it('uses it after a manager that could not write too, and never says sudo', async () => {
    const manual = 'npm install -g @anthropic-ai/claude-code@9.9.9';
    const { install } = world({
      onPath: { npm: '/usr/bin/npm' },
      result: EACCES,
      pinned: { installed: false, reason: 'the registry could not be reached' },
      manual,
    });
    const outcome = one(await install());
    if (outcome.outcome !== 'failed') throw new Error(`expected a failure, got ${JSON.stringify(outcome)}`);
    should(outcome.manualCommand).equal(manual);
  });

  it('keeps the sudo hand-over when the harness has no pinned copy', async () => {
    const { install } = world({ onPath: { npm: '/usr/bin/npm' }, result: EACCES, pinned: 'none' });
    const outcome = one(await install());
    if (outcome.outcome !== 'failed') throw new Error(`expected a failure, got ${JSON.stringify(outcome)}`);
    should(outcome.cause).equal('needs-admin');
    should(outcome.manualCommand).equal('sudo npm install -g @anthropic-ai/claude-code');
  });

  it('does not fall back for a failure that is not about admin rights', async () => {
    const { pinnedRuns, install } = world({
      onPath: { npm: '/usr/bin/npm' },
      result: { kind: 'exited', code: 1, tail: ['npm error network timeout'] },
    });
    const outcome = one(await install());
    should(outcome).have.property('cause', 'failed');
    should(pinnedRuns).have.length(0);
  });

  it('is not-found-after-install when the pinned run says installed and the daemon still cannot find it', async () => {
    const { service } = world();
    const kit: Kit = {
      install: NPM_INSTALL,
      installer: { command: PINNED_SENTENCE, run: async () => ({ installed: true }), installed: async () => undefined },
    };
    const lost = new ToolInstallService({
      kits: () => new Map<HarnessKind, Kit>([['claude', kit]]),
      platform: 'linux',
      executables: { resolve: () => undefined, runnable: () => false },
      locate: harness => ({ kind: harness, outcome: 'absent', searched: [] }),
      environment: {},
      run: async () => ({ kind: 'exited', code: 0, tail: [] }),
    });
    should(service).be.ok();
    const outcome = one(await lost.install({ harnesses: ['claude'] }, OWNER));
    should(outcome).have.property('cause', 'not-found-after-install');
  });

  it('answers a pinned installer that throws as a failure with its message, never as a crash', async () => {
    const kit: Kit = {
      install: NPM_INSTALL,
      installer: {
        command: PINNED_SENTENCE,
        run: async () => {
          throw new Error('the download folder is not writable');
        },
        installed: async () => undefined,
      },
    };
    const service = new ToolInstallService({
      kits: () => new Map<HarnessKind, Kit>([['claude', kit]]),
      platform: 'linux',
      executables: { resolve: () => undefined, runnable: () => false },
      locate: harness => ({ kind: harness, outcome: 'absent', searched: [] }),
      environment: {},
      run: async () => ({ kind: 'exited', code: 0, tail: [] }),
    });
    const outcome = one(await service.install({ harnesses: ['claude'] }, OWNER));
    if (outcome.outcome !== 'failed') throw new Error(`expected a failure, got ${JSON.stringify(outcome)}`);
    should(outcome.cause).equal('failed');
    should(outcome.reason).match(/the download folder is not writable/u);
  });

  it('accepts the pinned sentence as the command the person was shown', async () => {
    const { service } = world();
    const [outcome] = await service.install(
      { harnesses: ['claude'], shown: [{ harness: 'claude', command: PINNED_SENTENCE }] },
      OWNER,
    );
    should(outcome).have.property('outcome', 'installed');
  });
});
