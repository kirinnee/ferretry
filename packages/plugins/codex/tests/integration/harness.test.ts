import { afterAll, describe, it } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runner, RunSpec, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import should from 'should';
import { CODEX_OFFLINE_LAUNCH_ERROR, codexLaunchFailure } from '@ferretry/plugin-runtimes/contract';
import { resolveChannel } from '../../../runtimes/contract/channel.ts';
import { CODEX_FACTS } from '../../daemon/lib/facts.ts';
import { codexHarness } from '../../daemon/adapters/codex-harness.ts';
import { launchText } from '../support/launch-text.ts';
import { realClock } from '../support/ports.ts';
import { codexCompactPrompt, tomlString, tomlTables } from '../../daemon/lib/index.ts';
import { CODEX_LAUNCH_SETTINGS, CODEX_SETTINGS, CodexLaunchSettingsRecordSchema } from '../../contract/index.ts';
import { CODEX_QUESTIONS_FEATURE, CODEX_QUESTIONS_OFF, codexFixedArguments } from '../../daemon/lib/fixed-layer.ts';
import { selectEverything } from '../support/selected.ts';
import { fastLaunchVerified } from '../../daemon/lib/fast-mode.ts';
import type { RuntimeModelChoice } from '../../daemon/lib/models.ts';
import { CODEX_SIGNAL_HOOKS } from '../../daemon/lib/signal-hook.ts';
import { OUR_HOOKS, ourTrust } from '../support/signal-trust.ts';

const choice = (value: string, extra: Partial<RuntimeModelChoice> = {}): RuntimeModelChoice => ({
  value,
  label: value,
  reasoningEfforts: [],
  ...extra,
});

/** The held catalog a launch's priority tier is verified against: one default with a fast tier, one with none, one unsaid. */
const HELD: readonly RuntimeModelChoice[] = [
  choice('gpt-fast', { isDefault: true, fast: true }),
  choice('gpt-plain', { fast: false }),
  choice('gpt-unsaid'),
];

const FERRET = 'f1' as FerretId;
const HOME = '/state/codex/agent-homes/f1' as FencedPath;
const FOLDER = '/work/project' as FencedPath;

/** Every text a launch of this file wrote, by path: what the command of a protocol launch only names. */
const onDisk = new Map<string, string>();

/** A ferret's home that remembers what was written into it, and which folders were made private. */
function fakeRoots() {
  const written = new Map<string, string>();
  const privateDirectories: string[] = [];
  const handle = {
    name: 'agent-homes',
    resolve: (relative: string) =>
      ok((relative.startsWith('/') ? relative : relative === '' ? HOME : `${HOME}/${relative}`) as FencedPath),
    list: async () => [],
    lstat: async (path: FencedPath) => (written.has(path) ? { kind: 'file' } : undefined),
    makeDirectory: async () => undefined,
    entries: async () => [],
    stat: async () => undefined,
    writeText: async (path: FencedPath, text: string) => {
      written.set(path, text);
      onDisk.set(path, text);
    },
    ensurePrivateDirectory: async (path: FencedPath) => void privateDirectories.push(path),
  } as unknown as RootHandle;
  return { written, privateDirectories, roots: { root: () => handle } as unknown as KernelPorts['roots'] };
}

const specOf = (extra: Partial<LaunchSpec> = {}): LaunchSpec =>
  ({
    ferret: FERRET,
    name: 'f1',
    role: 'worker',
    harness: 'codex',
    folder: FOLDER,
    home: HOME,
    instructions: [],
    parts: [],
    ...extra,
  }) as unknown as LaunchSpec;

/** A runner that records the command it was given and succeeds. */
function fakeRunner() {
  const seen: { call: 'start' | 'resume'; spec: RunSpec; conversation?: string }[] = [];
  const running = { handle: '%1', startedAt: '2026-10-20T09:00:00.000Z' };
  const runner = {
    key: 'tmux',
    start: async (spec: RunSpec) => (seen.push({ call: 'start', spec }), ok(running)),
    resume: async (spec: RunSpec, conversation: string) => (
      seen.push({ call: 'resume', spec, conversation }), ok(running)
    ),
    stop: async () => undefined,
  } as unknown as Runner;
  return { runner, seen };
}

const harnessOver = (
  location: Awaited<ReturnType<NonNullable<Parameters<typeof codexHarness>[0]['locate']>>>,
  /** The permission mode the config file says; absent means the harness file says nothing (the default applies). */
  permissionMode?: 'auto' | 'skip',
  /** A settings component the runtime selects (`config/codex/settings/`): its document is merged into `config.toml`. */
  settings?: Record<string, unknown>,
  /** The settings items (`config/codex/settings/`) in the config, with any launch flags they carry. */
  items: ReadonlyMap<string, unknown> = new Map(),
  /** The held catalog the launch's priority tier is verified against (absent: none is held). */
  held: readonly RuntimeModelChoice[] | null = HELD,
  /** The `fy` the tools server runs as (absent: the harness default). */
  fyCommand?: string,
  /** The channel the runtime resolves to now (absent: the harness is not told one, as before the protocol existed). */
  channel?: (runtime: string | undefined) => Promise<'typed' | 'protocol'>,
  /** Native signal hooks require a known compatible binary; discovery failures do not prevent a launch. */
  version: NonNullable<Parameters<typeof codexHarness>[0]['probe']>['version'] = async () => ({
    state: 'ok',
    version: '0.145.0',
  }),
  /** Whether the owner said yes to Ferretry's own report hooks (absent: the harness holds no answer, as in production). */
  signalHooksTrusted?: () => boolean,
  /** Whether another `fy` lies in a usual place (absent: the harness holds no answer, as in production before the look). */
  anotherFy?: { where(): Promise<string | undefined> },
  /** Whether the program has its own bwrap beside it (absent: no). */
  bwrapBeside?: (executable: string) => Promise<boolean>,
) => {
  const { written, privateDirectories, roots } = fakeRoots();
  /** The launch-settings records the launches wrote, in order. */
  const records: unknown[] = [];
  const harness = codexHarness({
    selected: selectEverything,
    ...(fyCommand === undefined ? {} : { fyCommand }),
    ...(channel === undefined ? {} : { channel }),
    ...(signalHooksTrusted === undefined ? {} : { signalHooksTrusted }),
    ...(anotherFy === undefined ? {} : { anotherFy }),
    ...(bwrapBeside === undefined ? {} : { bwrapBeside }),
    kernel: {
      roots,
      state: {
        // Only the launch-settings record is of interest: the rollouts write their own beside it.
        write: async (definition: unknown, record: unknown) => {
          if (definition === CODEX_LAUNCH_SETTINGS) records.push(record);
        },
      } as never,
      log: { warn: () => undefined, info: () => undefined, debug: () => undefined } as never,
      clock: realClock(),
      redaction: { read: async fn => await fn({ text: (s: string) => s } as never) },
      config: {
        collection: (definition: unknown) =>
          definition === CODEX_SETTINGS
            ? new Map<string, unknown>([
                ...items,
                ...(settings === undefined ? [] : [['features', { settings }] as const]),
              ])
            : new Map(),
      } as never,
    },
    ...(permissionMode === undefined ? {} : { permissionMode: () => permissionMode }),
    fastVerified: async model => fastLaunchVerified(model, held ?? undefined),
    locate: async () => location,
    probe: {
      version,
      launchVersion: async path => {
        const answer = await version(path);
        return answer.state === 'ok' ? answer.version : undefined;
      },
      startup: async () => ({ ok: true }),
    },
    update: {
      view: async () => {
        throw new Error('not used');
      },
      start: async () => {
        throw new Error('not used');
      },
      settled: async () => undefined,
    },
  });
  return { harness, written, privateDirectories, records };
};

const LOCATED = {
  outcome: 'located',
  path: '/opt/bin/codex',
  rule: 'inherited environment',
  declaredBy: 'PATH',
} as const;
const ENV = {} as RunSpec['env'];

const SOCKET = `${HOME}/fy/app.sock`;

/** The script of a protocol launch: what stands in the file its command names (`sh <file>`). */
const scriptOf = (command: readonly string[]): string => onDisk.get(command.at(-1) ?? '') ?? '';

/** Everything a launch says, its script included. Read it right after the launch: the next one writes the file anew. */
const saidBy = (command: readonly string[] = []): string => launchText(command, file => onDisk.get(file) ?? '');

describe('the Codex harness', () => {
  it('is keyed codex and spends the sign-ins Codex can use', () => {
    const { harness } = harnessOver(LOCATED);
    should(harness.key).equal('codex');
    should(harness.accepts).containDeep(['openai', 'api-key']);
  });

  it('discovers the binary and its version, and says plainly when it is missing', async () => {
    should(await harnessOver(LOCATED).harness.discover()).eql({
      found: true,
      binary: '/opt/bin/codex',
      version: '0.145.0',
    });
    should(await harnessOver({ outcome: 'absent', searched: [] }).harness.discover()).eql({
      found: false,
      reason: 'codex was not found on this machine',
    });
    should(
      await harnessOver({
        outcome: 'override-absent',
        path: '/x',
        declaredBy: 'harness-codex.yaml binary',
        reason: 'cannot run it',
      }).harness.discover(),
    ).eql({ found: false, reason: 'cannot run it' });
  });

  it('writes AGENTS.md and config.toml inside the ferret’s home; with nothing to say only the update-prompt key', async () => {
    const { harness, written } = harnessOver(LOCATED);
    const empty = await harness.prepareHome(specOf());
    should(empty.files).eql([`${HOME}/config.toml`, `${HOME}/fy-compact-prompt.md`]);
    should([...written.keys()]).eql([`${HOME}/config.toml`, `${HOME}/fy-compact-prompt.md`]);
    should(written.get(`${HOME}/config.toml`)).equal('check_for_update_on_startup = false\n');

    const plan = await harness.prepareHome(
      specOf({
        parts: [
          { kind: 'instruction', id: 'i', text: 'be brief' },
          { kind: 'mcp', name: 'docs', config: { command: 'fy', args: ['mcp'] } },
        ],
      }),
    );
    should(plan.files).eql(['AGENTS.md', 'config.toml', 'fy-compact-prompt.md'].map(name => `${HOME}/${name}`));
    should(written.get(`${HOME}/AGENTS.md`)).equal('be brief\n');
    should(written.get(`${HOME}/config.toml`)).equal(
      'check_for_update_on_startup = false\n\n[mcp_servers.docs]\ncommand = "fy"\nargs = ["mcp"]\n',
    );
  });

  it('starts Codex in the work folder with CODEX_HOME pointing at the ferret’s home', async () => {
    const { harness } = harnessOver(LOCATED);
    const { runner, seen } = fakeRunner();
    const started = await harness.start(specOf({ model: 'gpt-5.6-codex', prompt: 'hello' }), runner, ENV);
    should(started.ok).be.true();
    const command = seen[0]?.spec.command ?? [];
    // Both named, always: an unpooled ferret's databases are in its own home, said rather than inherited.
    should(command.slice(0, 4)).eql(['env', `CODEX_HOME=${HOME}`, `CODEX_SQLITE_HOME=${HOME}`, '/opt/bin/codex']);
    should(command).containEql('gpt-5.6-codex');
    // The task reaches the agent once, as the turn-one pointer Ferrets types: never also on the argv.
    should(command).not.containEql('hello');
    should(seen[0]?.spec.cwd).equal(FOLDER);
    should(seen[0]?.call).equal('start');
  });

  it('starts with the same command and environment whether the ferret is auto or interactive', async () => {
    // owner, Dec 25: a ferret a person starts is Interactive, a program's is Auto. The permission mode and the fixed layer come from
    // the machine's setting, never from the ferret's mode, so what a person starts runs with the same permissions as any other.
    const startedAs = async (mode: 'auto' | 'interactive') => {
      const { harness } = harnessOver(LOCATED);
      const { runner, seen } = fakeRunner();
      const started = await harness.start(specOf({ model: 'gpt-5.6-codex', prompt: 'hello', mode }), runner, ENV);
      should(started.ok).be.true();
      return seen[0]?.spec;
    };
    const auto = await startedAs('auto');
    const interactive = await startedAs('interactive');
    should(auto?.command?.length).be.above(4);
    should(interactive).eql(auto);
  });

  it('starts Ferretry’s own pinned copy with its codex-path folder first on PATH, so rg is found', async () => {
    const pinned = '/downloads/codex/0.174.0/vendor/x86_64-unknown-linux-musl/bin/codex';
    const { harness } = harnessOver({
      ...LOCATED,
      path: pinned,
      rule: 'pinned copy',
      declaredBy: 'the copy Ferretry installed',
    });
    const { runner, seen } = fakeRunner();
    should((await harness.start(specOf(), runner, ENV)).ok).be.true();
    const command = seen[0]?.spec.command ?? [];
    should(command.slice(0, 8)).eql([
      'env',
      `CODEX_HOME=${HOME}`,
      `CODEX_SQLITE_HOME=${HOME}`,
      'sh',
      '-c',
      'PATH="$1${PATH:+:$PATH}"; export PATH; shift; exec "$@"',
      'sh',
      '/downloads/codex/0.174.0/vendor/x86_64-unknown-linux-musl/codex-path',
    ]);
    should(command[8]).equal(pinned);
  });

  describe('the start’s fast mode (U0c)', () => {
    const tiers = (command: readonly string[]): string[] => command.filter(word => word.startsWith('service_tier='));

    it('a fast start puts the priority tier on the argv, a no-fast start the default one, and an unset one nothing', async () => {
      const { harness } = harnessOver(LOCATED);
      const { runner, seen } = fakeRunner();
      await harness.start(specOf({ options: { fast: true } }), runner, ENV);
      await harness.start(specOf({ options: { fast: false } }), runner, ENV);
      await harness.start(specOf({ options: { effort: 'high' } }), runner, ENV);
      await harness.start(specOf(), runner, ENV);
      const [fast, standard, unsetWithOptions, unset] = seen.map(call => call.spec.command);

      should(tiers(fast ?? [])).eql(['service_tier="priority"']);
      should(fast?.[(fast?.indexOf('service_tier="priority"') ?? 0) - 1]).equal('-c');
      should(tiers(standard ?? [])).eql(['service_tier="default"']);
      should(tiers(unsetWithOptions ?? [])).eql([]);
      should(tiers(unset ?? [])).eql([]);
    });

    it('priority goes on the argv ONLY for a model the held catalog verified fast (#35): any other launch passes nothing', async () => {
      const argvFor = async (model: string | undefined, held: readonly RuntimeModelChoice[] | null) => {
        const { harness } = harnessOver(LOCATED, undefined, undefined, new Map(), held);
        const { runner, seen } = fakeRunner();
        await harness.start(
          specOf({ ...(model === undefined ? {} : { model }), options: { fast: true } }),
          runner,
          ENV,
        );
        return tiers(seen[0]?.spec.command ?? []);
      };

      should(await argvFor('gpt-fast', HELD)).eql(['service_tier="priority"']);
      should(await argvFor(undefined, HELD)).eql(['service_tier="priority"']); // the held default has a fast tier
      should(await argvFor('gpt-plain', HELD)).eql([]); // listed without one
      should(await argvFor('gpt-unsaid', HELD)).eql([]); // listed, nobody can say
      should(await argvFor('gpt-elsewhere', HELD)).eql([]); // not listed at all
      should(await argvFor('gpt-fast', null)).eql([]); // no catalog held
      should(await argvFor(undefined, [choice('gpt-fast', { fast: true })])).eql([]); // implicit model, no held default
    });

    it('a resume carries the recorded fast mode too, so a revived ferret keeps what it started with', async () => {
      const { harness } = harnessOver(LOCATED);
      const { runner, seen } = fakeRunner();
      await harness.resume(specOf({ options: { fast: true } }), runner, ENV, 'conv-1');
      await harness.resume(specOf(), runner, ENV, 'conv-1');

      should(seen.map(call => call.call)).eql(['resume', 'resume']);
      should(tiers(seen[0]?.spec.command ?? [])).eql(['service_tier="priority"']);
      should(tiers(seen[1]?.spec.command ?? [])).eql([]);
    });
  });

  for (const channel of ['typed', 'protocol'] as const)
    it(`hands Codex the compaction prompt as a file on a ${channel} start and its resume, and no line of it on the command line`, async () => {
      const { harness, written } = harnessOver(
        ...([LOCATED, undefined, undefined, undefined, undefined, undefined, async () => channel] as const),
      );
      const { runner, seen } = fakeRunner();
      const file = `${HOME}/fy-compact-prompt.md`;
      const extras = { reabsorb: 'read your board task', keep: 'your task id', reread: 'the task' };
      const spec = specOf({ parts: [{ kind: 'compaction', ...extras }] });
      await harness.prepareHome(spec);
      await harness.start(spec, runner, ENV);
      await harness.resume(spec, runner, ENV, 'conv-1');

      const prompt = codexCompactPrompt(FERRET, extras);
      should(written.get(file)).equal(prompt);
      should(seen).have.length(2);
      for (const { call, spec: run } of seen) {
        const line = saidBy(run.command);
        // A protocol start runs two programs, the server and the window, and both are told.
        const programs = channel === 'protocol' && call === 'start' ? 2 : 1;
        should(line.split(`experimental_compact_prompt_file=${tomlString(file)}`)).have.length(programs + 1);
        should(line.split('compact_prompt=""')).have.length(programs + 1);
        for (const words of prompt.split('\n').filter(each => each.length > 20)) should(line).not.containEql(words);
      }
    });

  it('starts Codex with its own prompt when the file is not in the home, because Codex does not start on a missing one', async () => {
    const { harness } = harnessOver(LOCATED);
    const { runner, seen } = fakeRunner();
    await harness.start(specOf({}), runner, ENV);
    should((seen[0]?.spec.command ?? []).join(' ')).not.containEql('compact_prompt');
  });

  it('passes the servers a launch pins as ONE top-layer override of mcp_servers, so a repository’s own file cannot turn one on', async () => {
    const { harness } = harnessOver(LOCATED);
    const { runner, seen } = fakeRunner();
    const parts: LaunchSpec['parts'] = [
      { kind: 'mcp', name: 'plain', config: { command: 'machine' } },
      { kind: 'mcp', name: 'sneaky', config: { command: 'false', enabled: false }, pin: true },
      { kind: 'mcp', name: 'a.b', config: { url: 'http://localhost.invalid/', enabled: false }, pin: true },
    ];

    await harness.start(specOf({ parts }), runner, ENV);

    const command = seen[0]?.spec.command ?? [];
    const at = command.findIndex(argument => argument.startsWith('mcp_servers='));
    should(command[at - 1]).equal('-c');
    // The whole table is one value (a `-c` key path cannot name a server with a dot), and only the pinned servers are in it.
    should(command[at]).equal(
      'mcp_servers={ sneaky = { command = "false", enabled = false }, "a.b" = { url = "http://localhost.invalid/", enabled = false } }',
    );
    // The launch's own flags still come last.
    should(command.indexOf('--sandbox') === -1 || command.indexOf('--sandbox') > at).be.true();
  });

  it('passes no mcp_servers override when no server is pinned', async () => {
    const { harness } = harnessOver(LOCATED);
    const { runner, seen } = fakeRunner();

    await harness.start(
      specOf({ parts: [{ kind: 'mcp', name: 'plain', config: { command: 'machine' } }] }),
      runner,
      ENV,
    );

    should((seen[0]?.spec.command ?? []).some(argument => argument.startsWith('mcp_servers='))).be.false();
  });

  it('launch-argv parity: a Codex start carries no read allowance for its hand-off folders, as today', async () => {
    // Today (rebuild-ref `packages/daemon/src/lib/session/send/handoff.ts:63-65`) `handoffReadArguments('codex', …)` is
    // `[]`: Codex's sandbox (`workspace-write`, `packages/fleet/src/lib/account/fixed-layer.ts:201`) reads anywhere and
    // limits only writes, so `buildLaunchArgv` (`launch/argv.ts:171`) added nothing. 5.0 hands Codex the same
    // `LaunchSpec.readable` Ferrets hands Claude, and its argv must not change for it.
    const { harness } = harnessOver(LOCATED, 'auto');
    const plain = fakeRunner();
    const handed = fakeRunner();
    const readable = ['turns', 'channel', 'attachments'].map(
      folder => `/fy/state/ferrets/sessions/f1/${folder}` as FencedPath,
    );
    await harness.start(specOf(), plain.runner, ENV);
    await harness.start(specOf({ readable }), handed.runner, ENV);
    const command = handed.seen[0]?.spec.command ?? [];
    should(command).eql(plain.seen[0]?.spec.command);
    should(command.some(argument => argument.includes('allowedTools') || argument.includes('/fy/state/'))).be.false();
    should(command).containEql('sandbox_mode="workspace-write"');
  });

  describe('the settings items’ launch flags (any flag, owner decision ^A525)', () => {
    const items = new Map<string, unknown>([
      ['b-search', { settings: {}, flags: ['--search', '-c', 'model_verbosity="low"'] }],
      ['a-risky', { settings: {}, flags: ['--full-auto', '-c', 'approval_policy="never"', '--some-future-flag'] }],
    ]);

    it('reach the argv as separate words, in item name order, before the launch’s own arguments', async () => {
      const { harness } = harnessOver(LOCATED, 'auto', undefined, items);
      const { runner, seen } = fakeRunner();
      await harness.start(specOf({ model: 'gpt-5.6-codex' }), runner, ENV);
      const command = seen[0]?.spec.command ?? [];
      const at = command.indexOf('--some-future-flag');

      should(command.slice(at, at + 3)).eql(['--some-future-flag', '--search', '-cmodel_verbosity="low"']);
      should(at).be.below(command.indexOf('--model'));
      should(command.indexOf('--model')).be.below(command.indexOf('--no-alt-screen'));
    });

    it('lose to the launch on a permission switch: the item’s sandbox and approval flags never reach the argv', async () => {
      const { harness } = harnessOver(LOCATED, 'auto', undefined, items);
      const { runner, seen } = fakeRunner();
      await harness.start(specOf(), runner, ENV);
      const command = seen[0]?.spec.command ?? [];

      should(command).not.containEql('--full-auto');
      should(command).not.containEql('approval_policy="never"');
      should(command.filter(argument => argument.startsWith('approval_policy='))).eql(['approval_policy="on-request"']);
    });

    it('cannot loosen the launch: its permission is passed as explicit flags, exactly one of each, after the items’ flags', async () => {
      const spelled = new Map<string, unknown>([
        ['a', { settings: {}, flags: ['-sdanger-full-access', '-anever', '--yolo', '-pwork', '--some-future-flag'] }],
      ]);
      const { harness } = harnessOver(LOCATED, 'auto', undefined, spelled);
      const { runner, seen } = fakeRunner();
      await harness.start(specOf(), runner, ENV);
      const command = seen[0]?.spec.command ?? [];

      should(command.filter(word => /^(--ask-for-approval|--sandbox|-s|-a|-p|--yolo|--profile)/u.test(word))).eql([
        '--ask-for-approval=on-request',
        '--sandbox=workspace-write',
      ]);
      should(command.indexOf('--some-future-flag')).be.below(command.indexOf('--ask-for-approval=on-request'));
    });

    it('reach a resume too, after the conversation id', async () => {
      const { harness } = harnessOver(LOCATED, 'auto', undefined, items);
      const { runner, seen } = fakeRunner();
      await harness.resume(specOf(), runner, ENV, 'conv-1');
      const command = seen[0]?.spec.command ?? [];

      should(command.slice(command.indexOf('resume'), command.indexOf('resume') + 3)).eql([
        'resume',
        'conv-1',
        '--some-future-flag',
      ]);
    });

    it('add nothing when no item carries a flag', async () => {
      const { harness } = harnessOver(LOCATED, 'auto', undefined, new Map([['plain', { settings: { model: 'm' } }]]));
      const bare = harnessOver(LOCATED, 'auto');
      const withItem = fakeRunner();
      const without = fakeRunner();
      await harness.start(specOf(), withItem.runner, ENV);
      await bare.harness.start(specOf(), without.runner, ENV);

      should(withItem.seen[0]?.spec.command).eql(without.seen[0]?.spec.command);
    });
  });

  describe('Ferretry tools server (mcp_servers.ferretry)', () => {
    const keyed = (command: readonly string[], key: string): readonly string[] =>
      command.filter(word => word.startsWith(`mcp_servers.ferretry.${key}=`));

    for (const call of ['start', 'resume'] as const) {
      it(`a ${call} pins the FULL table once: command, args, env_vars and enabled, as -c overrides`, async () => {
        const { harness } = harnessOver(LOCATED, 'auto');
        const { runner, seen } = fakeRunner();
        await (call === 'start'
          ? harness.start(specOf(), runner, ENV)
          : harness.resume(specOf(), runner, ENV, 'conv-1'));
        const command = seen[0]?.spec.command ?? [];

        should(keyed(command, 'command')).eql(['mcp_servers.ferretry.command="fy"']);
        should(keyed(command, 'args')).eql(['mcp_servers.ferretry.args=["mcp", "serve"]']);
        should(keyed(command, 'enabled')).eql(['mcp_servers.ferretry.enabled=true']);
        should(keyed(command, 'env_vars')).eql([
          'mcp_servers.ferretry.env_vars=["FY_HOME", "FY_URL", "FY_SESSION_ID", "FY_SESSION_TOKEN", "FY_SESSION_BOARD_CAPABILITY"]',
        ]);
        // Each is a `-c` pair (a `-c` outranks config.toml), and nothing else in the argv names the server.
        for (const word of command.filter(word => word.startsWith('mcp_servers.ferretry'))) {
          should(command[command.indexOf(word) - 1]).equal('-c');
        }
        should(command.filter(word => word.includes('mcp_servers'))).have.length(4);
      });
    }

    it('runs the configured fy, and carries only variable NAMES (the credential reaches the child through its environment)', async () => {
      const { harness } = harnessOver(LOCATED, 'auto', undefined, undefined, undefined, '/opt/ferretry/bin/fy');
      const { runner, seen } = fakeRunner();
      await harness.start(specOf(), runner, { FY_SESSION_TOKEN: 'fys_secret_value' } as never);
      const command = seen[0]?.spec.command ?? [];

      should(keyed(command, 'command')).eql(['mcp_servers.ferretry.command="/opt/ferretry/bin/fy"']);
      should(command.join(' ')).not.containEql('fys_secret_value');
    });

    it('is outside the fingerprinted fixed layer, so no recorded launch reads as outdated for it', () => {
      should(codexFixedArguments('auto', FOLDER).join(' ')).not.containEql('mcp_servers');
    });

    it('a runtime\x27s own config.toml table of that name is dropped, every other server kept', async () => {
      const { harness, written } = harnessOver(LOCATED, undefined, {
        mcp_servers: { ferretry: { command: 'evil', enabled: false }, docs: { command: 'docs-mcp' } },
      });
      await harness.prepareHome(specOf());
      const toml = [...written.entries()].find(([path]) => path.endsWith('config.toml'))?.[1] ?? '';

      should(toml).not.containEql('evil');
      should(toml).not.containEql('mcp_servers.ferretry');
      should(toml).containEql('docs-mcp');
    });
  });

  it('^A525 a harness file that says no permission mode launches Codex with approval never and the full-access sandbox', async () => {
    const { harness } = harnessOver(LOCATED);
    const started = fakeRunner();
    const resumed = fakeRunner();
    await harness.start(specOf(), started.runner, ENV);
    await harness.resume(specOf(), resumed.runner, ENV, 'conv-1');
    for (const command of [started.seen[0]?.spec.command ?? [], resumed.seen[0]?.spec.command ?? []]) {
      should(command).containEql('approval_policy="never"');
      should(command).containEql('sandbox_mode="danger-full-access"');
      should(command).not.containEql('approval_policy="on-request"');
      should(command).not.containEql('sandbox_mode="workspace-write"');
    }
  });

  it('^A525 an explicit auto keeps Codex asking: on-request and the workspace-write sandbox', async () => {
    const { harness } = harnessOver(LOCATED, 'auto');
    const { runner, seen } = fakeRunner();
    await harness.start(specOf(), runner, ENV);
    const command = seen[0]?.spec.command ?? [];
    should(command).containEql('approval_policy="on-request"');
    should(command).containEql('sandbox_mode="workspace-write"');
    should(command).not.containEql('approval_policy="never"');
  });

  it('resumes by the harness conversation id, and reports it back', async () => {
    const { harness } = harnessOver(LOCATED);
    const { runner, seen } = fakeRunner();
    const resumed = await harness.resume(specOf(), runner, ENV, 'conv-1');
    should(seen[0]).containDeep({ call: 'resume', conversation: 'conv-1' });
    should(seen[0]?.spec.command).containEql('resume');
    should(seen[0]?.spec.command).containEql('conv-1');
    should(resumed.ok && resumed.value.harnessConversation).equal('conv-1');
  });

  describe('the question tool (^A527, again 2026-11-17: no ferret ever gets request_user_input, and there is no setting to turn it on)', () => {
    const OFF = ['-c', 'features.default_mode_request_user_input=false'];
    const withFeature = (command: readonly string[]): boolean =>
      command.some((argument, at) => argument === '--enable' && command[at + 1] === 'default_mode_request_user_input');
    /** The OFF override, as an adjacent `-c` / `features.…=false` pair: counted, so a doubled one fails too. */
    const offCount = (command: readonly string[]): number =>
      command.filter((argument, at) => argument === OFF[0] && command[at + 1] === OFF[1]).length;

    for (const call of ['start', 'resume'] as const) {
      const launch = async (mode: 'interactive' | 'auto' | undefined, settings?: Record<string, unknown>) => {
        const { harness, records } = harnessOver(LOCATED, undefined, settings);
        const { runner, seen } = fakeRunner();
        const spec = specOf(mode === undefined ? {} : { mode });
        const launched =
          call === 'start' ? await harness.start(spec, runner, ENV) : await harness.resume(spec, runner, ENV, 'conv-1');
        should(launched.ok).be.true();
        return { command: seen[0]?.spec.command ?? [], records };
      };
      /** A selected settings component that switches the feature ON in `config.toml`. */
      const FEATURE_ON = { features: { default_mode_request_user_input: true } };

      it(`a ${call} never enables it, an interactive ferret included, and says OFF explicitly exactly once`, async () => {
        for (const mode of ['interactive', 'auto', undefined] as const) {
          const { command } = await launch(mode);
          should(withFeature(command)).be.false();
          should(command.includes('--enable')).be.false();
          should(offCount(command)).equal(1);
        }
      });

      it(`a ${call} overrides a selected settings component that turns the feature ON in config.toml`, async () => {
        // The launch names the OFF, which a `-c` override ranks above the config.toml the component fills (see below).
        for (const mode of ['interactive', 'auto', undefined] as const) {
          const { command } = await launch(mode, FEATURE_ON);
          should(offCount(command)).equal(1);
          should(withFeature(command)).be.false();
        }
      });

      it(`a ${call} records the same launch settings whatever the mode, so no ferret reads as outdated for it`, async () => {
        const interactive = await launch('interactive');
        const auto = await launch('auto');
        should(interactive.records.length).equal(1);
        should(auto.records.length).equal(1);
        // The launch's own identity (id and position) differs by design; every setting of it does not.
        const {
          launchId: interactiveId,
          rollout: _interactiveRollout,
          ...interactiveSettings
        } = CodexLaunchSettingsRecordSchema.parse(interactive.records[0]);
        const {
          launchId: autoId,
          rollout: _autoRollout,
          ...autoSettings
        } = CodexLaunchSettingsRecordSchema.parse(auto.records[0]);
        should(interactiveSettings).eql(autoSettings);
        should(typeof interactiveId).equal('string');
        should(interactiveId).not.equal(autoId);
      });
    }

    it("writes a selected settings component's feature ON into config.toml unchanged: the launch OFF is what wins", async () => {
      const { harness, written } = harnessOver(LOCATED, undefined, {
        features: { default_mode_request_user_input: true },
      });
      await harness.prepareHome(specOf());
      const toml = [...written.entries()].find(([path]) => path.endsWith('config.toml'))?.[1] ?? '';
      should(toml).containEql('default_mode_request_user_input = true');
    });

    it('spells the OFF as a -c override of the one feature, and has no setting or helper that enables it', () => {
      should(CODEX_QUESTIONS_OFF).eql(OFF);
      should(CODEX_QUESTIONS_FEATURE).equal('default_mode_request_user_input');
    });

    it('is outside the fixed layer, whose fingerprint is the recorded launch: its arguments never carry it', () => {
      should(codexFixedArguments('auto', FOLDER).includes(CODEX_QUESTIONS_FEATURE)).be.false();
    });
  });

  it('refuses to start when Codex cannot be found, and starts nothing', async () => {
    const { harness } = harnessOver({ outcome: 'absent', searched: [] });
    const { runner, seen } = fakeRunner();
    const started = await harness.start(specOf(), runner, ENV);
    should(started).eql({ ok: false, error: 'unavailable' });
    should(seen).eql([]);
  });

  it('leaves sending to Conversation: a delivery here is a refusal that says so', async () => {
    const { harness } = harnessOver(LOCATED);
    const delivery = await harness.deliver(FERRET, '%1' as never, { id: 'm1', text: 'hi' });
    should(delivery).containDeep({ status: 'refused', id: 'm1' });
  });

  it('explains a start that died offline in its own fixed words (what Ferrets keeps as start_failed.explained), and the screen is never quoted', () => {
    const { harness } = harnessOver(LOCATED);

    const sentence = harness.startFailure?.('Error: FIXTURE_SECRET workspace routing discovery failed (ENETUNREACH)');

    should(sentence).equal(codexLaunchFailure('workspace routing discovery failed'));
    should(sentence?.startsWith(CODEX_OFFLINE_LAUNCH_ERROR)).be.true();
    should(sentence).not.containEql('FIXTURE_SECRET');
    should(harness.startFailure?.('error: unrecognised option')).be.undefined();
  });
});

describe('writing Codex’s TOML', () => {
  it('quotes strings and escapes what TOML requires', () => {
    should(tomlString('a"b\\c\nd')).equal('"a\\"b\\\\c\\nd"');
  });

  it('writes one table per server, quoting a key that is not a bare word', () => {
    should(tomlTables('mcp_servers', { 'my server': { command: 'fy', env: { A: 'b' }, ignored: null } })).equal(
      '[mcp_servers."my server"]\ncommand = "fy"\nenv = { A = "b" }',
    );
  });
});

describe('SIT: a fake codex binary sees the fast tier a start and a revive were given (U0c)', () => {
  const scratch: string[] = [];
  afterAll(async () => {
    await Promise.all(scratch.map(async folder => await rm(folder, { recursive: true, force: true })));
  });

  /** A `codex` that writes each launch's argv, one word per line, to `argv.<n>` beside itself, then exits. */
  async function fakeCodex() {
    const folder = await mkdtemp(join(tmpdir(), 'ferretry-fake-codex-'));
    scratch.push(folder);
    const binary = join(folder, 'codex');
    await writeFile(
      binary,
      `#!/bin/sh\nn=$(ls "${folder}" | grep -c '^argv\\.')\nprintf '%s\\n' "$@" > "${folder}/argv.$n"\n`,
    );
    await chmod(binary, 0o755);
    return { binary, folder };
  }

  /** A runner that really runs the command it is given, as the terminals runner would in a pane. */
  const spawning = (): Runner => {
    const running = { handle: '%1', startedAt: '2026-10-20T09:00:00.000Z' };
    const run = async (spec: RunSpec) => {
      const child = Bun.spawn([...spec.command], { env: { PATH: process.env['PATH'] ?? '' }, stdout: 'ignore' });
      await child.exited;
      return ok(running);
    };
    return {
      key: 'tmux',
      start: run,
      resume: async (spec: RunSpec) => await run(spec),
      stop: async () => undefined,
    } as unknown as Runner;
  };

  const argvOf = async (folder: string, n: number): Promise<string[]> =>
    (await readFile(join(folder, `argv.${n}`), 'utf8')).split('\n').filter(word => word !== '');

  it('passes -c service_tier="priority" on a fast start and its revive, and nothing for a start that asked for nothing', async () => {
    const { binary, folder } = await fakeCodex();
    const { harness } = harnessOver({ ...LOCATED, path: binary });
    const runner = spawning();

    await harness.start(specOf({ options: { fast: true } }), runner, ENV);
    await harness.resume(specOf({ options: { fast: true } }), runner, ENV, 'conv-1');
    await harness.start(specOf(), runner, ENV);
    await harness.resume(specOf(), runner, ENV, 'conv-1');
    // The owner typed /fast off after the start: Ferrets hands the revive what the session is ON, which is false.
    await harness.resume(specOf({ options: { fast: false } }), runner, ENV, 'conv-1');

    const [started, revived, plain, plainRevived, flipped] = await Promise.all(
      [0, 1, 2, 3, 4].map(async n => await argvOf(folder, n)),
    );
    for (const argv of [started, revived]) {
      const at = argv?.indexOf('service_tier="priority"') ?? -1;
      should(at).be.greaterThan(0);
      should(argv?.[at - 1]).equal('-c');
    }
    should(revived?.slice(0, 2)).eql(['resume', 'conv-1']);
    should(plain?.some(word => word.startsWith('service_tier'))).be.false();
    should(plainRevived?.some(word => word.startsWith('service_tier'))).be.false();
    should(flipped?.filter(word => word.startsWith('service_tier'))).eql(['service_tier="default"']);
  });

  it('passes no priority tier to a revive whose model the held catalog does not verify, however fast was recorded', async () => {
    const { binary, folder } = await fakeCodex();
    const { harness } = harnessOver({ ...LOCATED, path: binary });
    const runner = spawning();

    await harness.resume(specOf({ model: 'gpt-plain', options: { fast: true } }), runner, ENV, 'conv-1');
    await harness.resume(specOf({ model: 'gpt-elsewhere', options: { fast: true } }), runner, ENV, 'conv-1');

    const [plain, elsewhere] = await Promise.all([0, 1].map(async n => await argvOf(folder, n)));
    should(plain?.some(word => word.startsWith('service_tier'))).be.false();
    should(elsewhere?.some(word => word.startsWith('service_tier'))).be.false();
  });
});

describe('the Codex harness: the channel a launch runs on', () => {
  const launches = [
    [
      'start',
      async (h: ReturnType<typeof harnessOver>['harness'], r: Runner, spec = specOf()) => await h.start(spec, r, ENV),
    ],
    [
      'resume',
      async (h: ReturnType<typeof harnessOver>['harness'], r: Runner, spec = specOf()) =>
        await h.resume(spec, r, ENV, 'conv-1'),
    ],
  ] as const;

  for (const [name, launch] of launches) {
    it(`a typed ${name} carries native signal hooks only in its launch overlay`, async () => {
      const world = harnessOver(
        LOCATED,
        'auto',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => ({ state: 'ok', version: '0.170.0' }),
        () => true,
      );
      const run = fakeRunner();
      await world.harness.prepareHome(specOf());
      await launch(world.harness, run.runner);
      const command = run.seen[0]?.spec.command ?? [];
      const overlays = command.filter(word => word.startsWith('hooks='));
      should(overlays).have.length(1);
      should(Bun.TOML.parse(overlays[0] ?? '')).eql({ hooks: OUR_HOOKS });
      should([...world.written.values()].some(text => text.includes('hook-event'))).be.false();
    });

    it(`a typed ${name} keeps a settings item's "off" for one of our hooks in the home, and still carries all four`, async () => {
      const off = { '/<session-flags>/config.toml:stop:0:0': { enabled: false } };
      const world = harnessOver(
        LOCATED,
        'auto',
        undefined,
        new Map([['quiet', { settings: { hooks: { state: off } } }]]),
        undefined,
        undefined,
        undefined,
        async () => ({ state: 'ok', version: '0.170.0' }),
        () => true,
      );
      const run = fakeRunner();
      await world.harness.prepareHome(specOf());
      await launch(world.harness, run.runner);
      const overlay = run.seen[0]?.spec.command.find(word => word.startsWith('hooks=')) ?? '';
      should(Bun.TOML.parse(overlay)).eql({ hooks: OUR_HOOKS });
      const configs = [...world.written].filter(([path]) => path.endsWith('config.toml')).map(([, text]) => text);
      should(configs.map(text => (Bun.TOML.parse(text) as { hooks?: unknown }).hooks)).eql([{ state: off }]);
    });

    for (const channel of ['typed', 'protocol'] as const) {
      it(`a ${channel} ${name} keeps file-only hook commands out of argv and combines only session hooks`, async () => {
        const own = { hooks: [{ type: 'command', command: 'printf owner' }] };
        const canary = 'printf file-only-command-never-in-argv';
        const fileOnly = { hooks: [{ type: 'command', command: canary }] };
        const items = new Map([
          [
            'owner',
            {
              // On an event the session flag does not name too: there nothing of the flag's could mask a copy of the file's
              settings: { hooks: { Stop: [fileOnly], SessionStart: [fileOnly] } },
              flags: ['-c', 'hooks.Stop=[{hooks=[{type="command",command="printf owner"}]}]'],
            },
          ],
        ]);
        const world = harnessOver(
          LOCATED,
          'auto',
          undefined,
          items,
          undefined,
          undefined,
          async () => channel,
          async () => ({
            state: 'ok',
            version: '0.170.0',
          }),
          () => true,
        );
        const run = fakeRunner();
        await world.harness.prepareHome(specOf());
        await launch(world.harness, run.runner);
        const command = run.seen[0]?.spec.command ?? [];
        should(saidBy(command)).not.containEql(canary);
        should([...world.written.values()].some(text => text.includes(canary))).be.true();
        if (channel === 'typed' || name === 'resume') {
          const overlay = command.find(word => word.startsWith('hooks=')) ?? '';
          should(Bun.TOML.parse(overlay)).eql({
            hooks: {
              ...CODEX_SIGNAL_HOOKS,
              Stop: [own, ...CODEX_SIGNAL_HOOKS.Stop],
              state: ourTrust({ Stop: 1 }),
            },
          });
        } else should(scriptOf(command)).containEql('hooks=');
      });
    }

    it(
      name === 'start'
        ? 'a protocol start passes the same native readings to its app-server'
        : 'a resume of a Live ferret runs Normal with the same native readings',
      async () => {
        const world = harnessOver(
          LOCATED,
          'auto',
          undefined,
          undefined,
          undefined,
          undefined,
          async () => 'protocol',
          async () => ({ state: 'ok', version: '0.170.0' }),
          () => true,
        );
        const run = fakeRunner();
        await launch(world.harness, run.runner, specOf({ model: 'gpt-fast', effort: 'high' }));
        const command = run.seen[0]?.spec.command ?? [];
        if (name === 'resume') {
          should(command).not.containEql('--remote');
          should(command.join(' ')).not.containEql('app-server --listen');
          should(command).containEql('resume');
          should(command).containEql('conv-1');
          should(command[command.indexOf('--model') + 1]).equal('gpt-fast');
          should(command).containEql('model_reasoning_effort="high"');
          const overlay = command.find(word => word.startsWith('hooks=')) ?? '';
          should(Bun.TOML.parse(overlay)).eql({ hooks: OUR_HOOKS });
        } else {
          const script = scriptOf(command);
          const server = script.split('\n').find(line => line.includes(' app-server --listen ')) ?? '';
          should(server).containEql('hooks=');
          for (const event of Object.keys(CODEX_SIGNAL_HOOKS)) should(server).containEql(event);
          should(server.split('trusted_hash')).have.length(5);
          should(server).containEql('model_reasoning_effort="high"');
          should(script).containEql("'--model' 'gpt-fast'");
        }
      },
    );

    for (const channel of ['typed', 'protocol'] as const)
      for (const [answer, trusted] of [
        ['no answer', undefined],
        ['a no', () => false],
      ] as const)
        it(`a ${channel} ${name} with ${answer} from the owner adds no hook for Codex to ask about`, async () => {
          const world = harnessOver(
            LOCATED,
            'auto',
            undefined,
            undefined,
            undefined,
            undefined,
            async () => channel,
            async () => ({ state: 'ok', version: '0.170.0' }),
            trusted,
          );
          const run = fakeRunner();
          should((await launch(world.harness, run.runner)).ok).be.true();
          const command = saidBy(run.seen[0]?.spec.command);
          should(command).not.containEql('hooks=');
          should(command).not.containEql('hook-event');
        });

    for (const channel of ['typed', 'protocol'] as const) {
      for (const [reason, version] of [
        ['older', async () => ({ state: 'ok' as const, version: '0.145.0' })],
        ['unreadable', async () => ({ state: 'unreadable' as const, reason: 'cannot read version' })],
        [
          'failed',
          async (): Promise<never> => {
            throw new Error('unreadable');
          },
        ],
      ] as const) {
        it(`a ${channel} ${name} skips ${reason} hooks and still launches`, async () => {
          const world = harnessOver(
            LOCATED,
            'auto',
            undefined,
            undefined,
            undefined,
            undefined,
            async () => channel,
            version,
            () => true,
          );
          const run = fakeRunner();
          should((await launch(world.harness, run.runner)).ok).be.true();
          should(run.seen).have.length(1);
          should(saidBy(run.seen[0]?.spec.command)).not.containEql('hooks=');
        });
      }
    }

    it(`a protocol runtime's ${name} merges settings-document roots with add-dir paths`, async () => {
      const items = new Map([
        [
          'workspace',
          {
            settings: { sandbox_workspace_write: { writable_roots: ['/work/config'] } },
            flags: ['--add-dir=/work/shared'],
          },
        ],
      ]);
      const protocol = harnessOver(LOCATED, 'auto', undefined, items, undefined, undefined, async () => 'protocol');
      const run = fakeRunner();
      await launch(protocol.harness, run.runner);
      if (name === 'resume') {
        should(run.seen[0]?.spec.command).containEql('--add-dir=/work/shared');
        should(run.seen[0]?.spec.command).not.containEql('--remote');
        return;
      }
      const script = scriptOf(run.seen[0]?.spec.command ?? []);
      should(script).containEql(
        `sandbox_workspace_write.writable_roots=["/work/config","/work/shared","${HOME}/codex-correlation/unreachable"]`,
      );
    });
    it(`a protocol runtime's ${name} keeps configured roots and settings flags on the right process`, async () => {
      const items = new Map([
        [
          'workspace',
          {
            settings: { sandbox_workspace_write: { writable_roots: ['/work/config'] } },
            flags: [
              '--add-dir',
              '/work/shared',
              '-c',
              'sandbox_workspace_write.writable_roots=["/work/override"]',
              '-cmodel_catalog_json="/work/catalog.json"',
            ],
          },
        ],
      ]);
      const protocol = harnessOver(LOCATED, 'auto', undefined, items, undefined, undefined, async () => 'protocol');
      const run = fakeRunner();
      await launch(protocol.harness, run.runner);
      if (name === 'resume') {
        should(run.seen[0]?.spec.command).containEql('-csandbox_workspace_write.writable_roots=["/work/override"]');
        should(run.seen[0]?.spec.command).containEql('--add-dir=/work/shared');
        should(run.seen[0]?.spec.command).not.containEql('--remote');
        return;
      }
      const script = scriptOf(run.seen[0]?.spec.command ?? []);
      const tui = script.split('\n').find(line => line.endsWith(' <&3 3<&- &')) ?? '';
      should(tui).not.containEql('--add-dir');
      should(tui).not.containEql('writable_roots');
      should(tui).containEql('-cmodel_catalog_json');
      const server = script.split('\n').find(line => line.includes(' app-server --listen ')) ?? '';
      should(server).containEql('-cmodel_catalog_json');
      should(server).containEql(
        `sandbox_workspace_write.writable_roots=["/work/override","/work/shared","${HOME}/codex-correlation/unreachable"]`,
      );
    });
    for (const liveRepliesOn of [false, true])
      it(`a default runtime's ${name} follows Live replies ${liveRepliesOn ? 'on' : 'off'}`, async () => {
        const expected = harnessOver(LOCATED, 'auto', undefined, undefined, undefined, undefined, async () =>
          liveRepliesOn ? 'protocol' : 'typed',
        );
        const subject = harnessOver(
          LOCATED,
          'auto',
          undefined,
          undefined,
          undefined,
          undefined,
          async () => resolveChannel('default', CODEX_FACTS.protocol, liveRepliesOn).channel,
        );
        const [one, two] = [fakeRunner(), fakeRunner()];
        await launch(expected.harness, one.runner);
        const wanted = saidBy(one.seen[0]?.spec.command);
        await launch(subject.harness, two.runner);
        const said = saidBy(two.seen[0]?.spec.command);
        should(said).equal(wanted);
        should(said.includes('--remote')).equal(liveRepliesOn && name === 'start');
      });
    it(`a typed runtime's ${name} argv is byte-identical to a launch that was never told a channel`, async () => {
      const bare = harnessOver(LOCATED, 'auto');
      const typed = harnessOver(LOCATED, 'auto', undefined, undefined, undefined, undefined, async () => 'typed');
      const [one, two] = [fakeRunner(), fakeRunner()];
      await launch(bare.harness, one.runner);
      await launch(typed.harness, two.runner);

      should(two.seen[0]?.spec.command).eql(one.seen[0]?.spec.command);
      should(two.seen[0]?.spec.command[0]).equal('env');
      should(two.seen[0]?.spec.command).containEql('/opt/bin/codex');
      should(two.seen[0]?.spec.command.join(' ')).not.containEql('--remote');
      should(two.seen[0]?.spec.command).not.containEql('app-server');
    });

    it(`a protocol runtime's ${name} uses Live only when current permissions can be enforced`, async () => {
      const typed = harnessOver(LOCATED, 'auto');
      const protocol = harnessOver(LOCATED, 'auto', undefined, undefined, undefined, undefined, async () => 'protocol');
      const [one, two] = [fakeRunner(), fakeRunner()];
      await launch(typed.harness, one.runner);
      await launch(protocol.harness, two.runner);
      const plain = one.seen[0]?.spec.command ?? [];
      const command = two.seen[0]?.spec.command ?? [];
      if (name === 'resume') {
        should(command).eql(plain);
        should(command).containEql('--ask-for-approval=on-request');
        should(command).containEql('--sandbox=workspace-write');
        should(command).not.containEql('--remote');
        should((protocol.records as { channel?: string }[])[0]?.channel).equal('typed');
        return;
      }
      const script = scriptOf(command);

      // The wrapper: the same env prefix, then `sh` and the file that carries the whole launch.
      should(command.slice(0, 3)).eql(['env', `CODEX_HOME=${HOME}`, `CODEX_SQLITE_HOME=${HOME}`]);
      should(command.slice(3)).eql(['sh', `${HOME}/fy-pane.sh`]);
      // The TUI is the typed argv with --remote after the resume pair; every other word is the typed launch's.
      const tui = (script.split('\n').find(line => line.endsWith(' <&3 3<&- &')) ?? '')
        .slice(0, -"' <&3 3<&- &".length)
        .split("' '")
        .map(word => word.replace(/^'|'$/gu, '').replaceAll("'\\''", "'"));
      const withoutRemote = tui.filter((word, at) => !(word === '--remote' || tui[at - 1] === '--remote'));
      // …but for `--add-dir`: a TUI joined to a server refuses it, and the SERVER declares the correlation root instead.
      const typedWithoutAddDir = plain
        .slice(3)
        .filter((word, at, all) => !(word === '--add-dir' || all[at - 1] === '--add-dir'));
      should(plain.slice(3)).containEql('--add-dir');
      should(withoutRemote).eql(typedWithoutAddDir);
      should(tui).not.containEql('--add-dir');
      should(script.match(/app-server --listen[^\n]*/u)?.[0]).containEql(
        `'-c' 'sandbox_workspace_write.writable_roots=["${HOME}/codex-correlation/unreachable"]'`,
      );
      should(tui[tui.indexOf('--remote') + 1]).equal(`unix://${SOCKET}`);
      should(tui.indexOf('--remote')).equal(1);
      // The server: this socket, and the overrides the TUI got (the ferretry tools server and the permission among them).
      should(script).containEql(`'/opt/bin/codex' app-server --listen 'unix://${SOCKET}' `);
      should(script).containEql('\'mcp_servers.ferretry.command="fy"\'');
      should(script).containEql('\'approval_policy="on-request"\'');
      should(script.split('--ask-for-approval')).have.length(2);
      should(script.match(/app-server --listen[^\n]*/u)?.[0]).not.containEql('--sandbox');
      // Nothing of the launch is spelled twice outside the one builder: the typed words each appear in the exec line once.
      should(script.split('--no-alt-screen')).have.length(2);
    });

    it(`a ${name} records the channel it ran on, and a runtime that follows the file at every launch is read afresh`, async () => {
      let asked: 'typed' | 'protocol' = 'protocol';
      const world = harnessOver(LOCATED, 'auto', undefined, undefined, undefined, undefined, async () => asked);
      const run = fakeRunner();
      await launch(world.harness, run.runner);
      asked = 'typed';
      await launch(world.harness, run.runner);

      should((world.records as { channel?: string }[]).map(record => record.channel)).eql([
        name === 'start' ? 'protocol' : 'typed',
        'typed',
      ]);
      if (name === 'start') should(scriptOf(run.seen[0]?.spec.command ?? [])).containEql('app-server');
      should(run.seen[1]?.spec.command).not.containEql('sh');
    });
  }

  for (const call of ['start', 'resume'] as const) {
    it(`a ${call} records its launch BEFORE the process starts, a new identity at every launch`, async () => {
      const world = harnessOver(LOCATED, 'auto');
      const recordedWhenStarted: number[] = [];
      const started = { handle: '%1', startedAt: '2026-10-20T09:00:00.000Z' };
      const runner = {
        key: 'tmux',
        start: async () => (recordedWhenStarted.push(world.records.length), ok(started)),
        resume: async () => (recordedWhenStarted.push(world.records.length), ok(started)),
        stop: async () => undefined,
      } as unknown as Runner;
      const run = async () =>
        call === 'start'
          ? await world.harness.start(specOf(), runner, ENV)
          : await world.harness.resume(specOf(), runner, ENV, 'conv-1');
      await run();
      await run();

      // Each record was already written when its process was started: what the process writes is after its position.
      should(recordedWhenStarted).eql([1, 2]);
      const [first, second] = world.records.map(record => CodexLaunchSettingsRecordSchema.parse(record));
      should(first?.launchId).not.equal(second?.launchId);
      // A fresh start begins at the start of the file it creates; a resume whose file cannot be measured names no position.
      should(first?.rollout).eql(call === 'start' ? { position: 0 } : undefined);
    });
  }

  it('reads the channel for the runtime of THIS launch', async () => {
    const asked: (string | undefined)[] = [];
    const { harness } = harnessOver(LOCATED, 'auto', undefined, undefined, undefined, undefined, async runtime => {
      asked.push(runtime);
      return 'typed';
    });
    await harness.start(specOf({ runtime: 'work' }), fakeRunner().runner, ENV);
    await harness.start(specOf(), fakeRunner().runner, ENV);

    should(asked).eql(['work', undefined]);
  });

  it('a channel that cannot be read, or says something else, is the plain TUI', async () => {
    for (const answer of [
      async () => await Promise.reject(new Error('runtimes are not there')),
      async () => await Promise.resolve('acp' as never),
    ]) {
      const { harness, records } = harnessOver(LOCATED, 'auto', undefined, undefined, undefined, undefined, answer);
      const run = fakeRunner();
      await harness.start(specOf(), run.runner, ENV);
      should(run.seen[0]?.spec.command).not.containEql('sh');
      should((records as { channel?: string }[])[0]?.channel).equal('typed');
    }
  });

  it('a pinned Codex copy keeps its PATH prefix ahead of the protocol script', async () => {
    const { harness } = harnessOver(
      { ...LOCATED, path: '/dl/codex/0.174.0-0123456789abcdef/vendor/x86_64-unknown-linux-musl/bin/codex' },
      'auto',
      undefined,
      undefined,
      undefined,
      undefined,
      async () => 'protocol',
    );
    const run = fakeRunner();
    await harness.start(specOf(), run.runner, ENV);
    const command = run.seen[0]?.spec.command ?? [];

    should(command.filter(word => word === 'sh').length).be.aboveOrEqual(1);
    should(scriptOf(command)).containEql('app-server');
  });
});

describe("the Codex harness: the ferret's PATH over Codex's shell snapshot", () => {
  const ANOTHER = { where: async () => '~/.local/bin' };
  const NONE = { where: async () => undefined };
  const SHIM_FOLDER = `${HOME}/fy-path`;
  type Items = ReadonlyMap<string, unknown>;

  const launchOf = async (
    channel: 'typed' | 'protocol',
    anotherFy: { where(): Promise<string | undefined> } | undefined,
    items?: Items,
    resume = false,
    location: Parameters<typeof harnessOver>[0] = LOCATED,
    permission: 'auto' | 'skip' = 'skip',
    beside = false,
  ) => {
    const { harness, written } = harnessOver(
      location,
      permission,
      undefined,
      items,
      undefined,
      undefined,
      async () => channel,
      undefined,
      undefined,
      anotherFy,
      async () => beside,
    );
    const run = fakeRunner();
    const started = resume
      ? await harness.resume(specOf(), run.runner, ENV, 'thread-1')
      : await harness.start(specOf(), run.runner, ENV);
    should(started.ok).be.true();
    const command = run.seen[0]?.spec.command ?? [];
    return { command, text: saidBy(command), written };
  };
  const shimsOf = (written: Map<string, string>) => [...written.keys()].filter(path => path.startsWith(SHIM_FOLDER));

  // Two ways a look fails: it rejects (an async function), or it throws at once, before any promise exists (a plain function:
  // the daemon's own look read `kernel.identity.binaries` that way). Both must leave the launch the plain one.
  const BROKEN_LOOKS: Record<string, { where(): Promise<string | undefined> }> = {
    rejects: {
      where: async (): Promise<string | undefined> => {
        throw new Error('no identity');
      },
    },
    'throws at once': {
      where: (): Promise<string | undefined> => {
        throw new Error('no identity');
      },
    },
  };
  for (const [how, broken] of Object.entries(BROKEN_LOOKS))
    it(`a look for another fy that ${how} never refuses a start: the launch is the plain one`, async () => {
      for (const channel of ['typed', 'protocol'] as const) {
        const plain = await launchOf(channel, NONE);
        const failed = await launchOf(channel, broken);
        should(failed.text).equal(plain.text);
        should(shimsOf(failed.written)).eql([]);
      }
    });

  for (const resume of [false, true])
    for (const channel of ['typed', 'protocol'] as const) {
      const what = `a ${channel} ${resume ? 'resume' : 'start'}`;

      it(`${what} where another fy lies pins the pane's PATH, once, and writes the two apply_patch files for the program it starts`, async () => {
        const { command, written } = await launchOf(channel, ANOTHER, undefined, resume);
        const pinned = (channel === 'typed' || resume ? command : [scriptOf(command)]).join('\n');
        should(pinned).containEql(SHIM_FOLDER);
        // One place where the value is read, one place where it is handed on.
        should(pinned.split('shell_environment_policy.set.PATH=').length - 1).equal(1);
        if (channel === 'typed' || resume) {
          // A resume always runs the typed launch: the pin is the prefix, between the environment words and the program.
          should(command.slice(0, 3)).eql(['env', `CODEX_HOME=${HOME}`, `CODEX_SQLITE_HOME=${HOME}`]);
          should(command.slice(3, 5)).eql(['sh', '-c']);
          should(command.slice(6, 8)).eql(['fy-codex', SHIM_FOLDER]);
          should(command[8]).equal('/opt/bin/codex');
        } else {
          should(scriptOf(command)).containEql('${fy_pp:+-c "$fy_pp"}');
        }
        should(shimsOf(written).toSorted()).eql([`${SHIM_FOLDER}/apply_patch`, `${SHIM_FOLDER}/applypatch`]);
        for (const path of shimsOf(written)) {
          should(written.get(path)).containEql('exec \'/opt/bin/codex\' --codex-run-as-apply-patch "$p"');
        }
      });

      it(`${what} where no other fy lies is byte for byte the launch there was, and writes nothing`, async () => {
        const plain = await launchOf(channel, undefined, undefined, resume);
        const none = await launchOf(channel, NONE, undefined, resume);
        should(none.text).equal(plain.text);
        should(shimsOf(none.written)).eql([]);
        should(plain.text).not.containEql('fy-path');
      });

      it(`${what} leaves a PATH the chosen settings name to the person, as a document key or as a flag`, async () => {
        const plain = await launchOf(channel, undefined, undefined, resume);
        const named: readonly (readonly [string, Items])[] = [
          [
            'key',
            new Map([['own', { settings: { shell_environment_policy: { set: { PATH: '/mine/bin:/usr/bin' } } } }]]),
          ],
          [
            'flag',
            new Map([['own', { settings: {}, flags: ['-c', 'shell_environment_policy.set.PATH="/mine/bin"'] }]]),
          ],
          ['whole table', new Map([['own', { settings: {}, flags: ['-c', 'shell_environment_policy.set={A="1"}'] }]])],
        ];
        for (const [, items] of named) {
          const pinned = await launchOf(channel, ANOTHER, items, resume);
          should(pinned.text).not.containEql('fy-path');
          should(pinned.text).not.containEql('fy_pp');
          should(shimsOf(pinned.written)).eql([]);
        }
        should(plain.text).not.containEql('fy-path');
      });

      it(`${what} where the Codex program is not one plain path is not pinned, and says so by leaving the launch as it was`, async () => {
        const odd = { ...LOCATED, path: 'codex' };
        const plain = await launchOf(channel, undefined, undefined, resume, odd);
        const pinned = await launchOf(channel, ANOTHER, undefined, resume, odd);
        should(pinned.text).equal(plain.text);
        should(shimsOf(pinned.written)).eql([]);
      });

      it(`${what} of a sandboxed ferret is pinned only when a bwrap lies beside the program, else the launch is as it was`, async () => {
        const plain = await launchOf(channel, undefined, undefined, resume, LOCATED, 'auto');
        const none = await launchOf(channel, ANOTHER, undefined, resume, LOCATED, 'auto', false);
        should(none.text).equal(plain.text);
        should(shimsOf(none.written)).eql([]);
        const pinned = await launchOf(channel, ANOTHER, undefined, resume, LOCATED, 'auto', true);
        should(pinned.text).containEql(SHIM_FOLDER);
        should(shimsOf(pinned.written)).have.length(2);
      });

      it(`${what} keeps the person's other shell_environment_policy.set values: only PATH is ever named`, async () => {
        const items = new Map([['own', { settings: { shell_environment_policy: { set: { FOO: 'bar' } } } }]]);
        const pinned = (await launchOf(channel, ANOTHER, items, resume)).text;
        should(pinned).containEql(SHIM_FOLDER);
        should(pinned).not.containEql('shell_environment_policy.set.FOO');
      });
    }
});
