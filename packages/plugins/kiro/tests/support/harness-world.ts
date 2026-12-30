/**
 * THE KIRO HARNESS WORLD, shared by the unit file (`tests/unit/harness.test.ts`) and the integration file of the same name:
 * the plugin's real daemon half registered behind the Harnesses hook, over the test host's ports.
 *
 * The world runs NO program. Its spawn stand-in answers what the harness asks (`uname`, `printenv`, `kiro-cli whoami`, and the
 * `--version` of each Kiro fake) from fixed text, and throws the way the real spawn port does for a program that is not there;
 * `discover` therefore proves the harness's parsing, never what a binary on this machine prints. A case that must really RUN
 * something (the built command against the strict fake `kiro-cli`) belongs in the integration tier.
 */
import { dirname } from 'node:path';
import {
  type ChildHandle,
  definePort,
  type KernelPorts,
  type Redaction,
  type RootsPort,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import {
  Harnesses,
  StartDecide,
  type Harness,
  type LaunchSpec,
  type RunSpec,
  type StartDecideInput,
} from '@ferretry/core-ferrets/contract';
import { FakeRunner, sampleLaunchSpec, emptyChildEnvironment } from '@ferretry/core-ferrets/contract/testing';
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import { fakeMcp } from '@ferretry/plugin-mcp/contract/testing';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import daemon from '../../daemon/index.ts';

/** The ACP session of the fake runner: a start over ACP records it as the conversation. */
export const SESSION = 'kiro-session-0001';
const at = (second: number) => `2026-12-17T09:00:${String(second).padStart(2, '0')}.000Z`;
const RECORDS: readonly AcpRecord[] = [
  { v: 1, at: at(1), kind: 'user', text: 'say ok' },
  { v: 1, at: at(2), kind: 'assistant', text: 'ok' },
  { v: 1, at: at(3), kind: 'usage', inputTokens: 5, outputTokens: 2 },
];

/** `runs: false` is an ACP runner that does not run the ferret asked about (a pane ferret): it answers as it does for any stranger. */
function fakeAcp(options: { session?: string | undefined; runs?: boolean } = {}) {
  const trusted: string[] = [];
  const environment: string[] = [];
  const sent: { ferret: string; text: string }[] = [];
  const api: AcpApi = {
    trust: names => void trusted.push(...names),
    trustEnvironment: names => void environment.push(...names),
    async send(ferret, text) {
      if (options.runs === false) return 'unavailable';
      sent.push({ ferret, text });
      return 'handed';
    },
    async session() {
      return 'session' in options ? options.session : SESSION;
    },
    async records(_ferret, limit) {
      return options.runs === false ? [] : RECORDS.slice(-limit);
    },
    draft: () => (options.runs === false ? undefined : { id: 'f1:1', text: 'wri' }),
    written: async () => undefined,
    recordFile: async ferret =>
      options.runs === false ? undefined : `/state/acp/transcripts/${ferret}.0123456789abcdef.jsonl`,
  };
  return { api, trusted, environment, sent };
}

/** The strict fake `kiro-cli`: the program a launch of this world names. The integration file runs it for real. */
export const FAKE_KIRO = new URL('../sit/bin/kiro-cli', import.meta.url).pathname;
/** The one value the fake `kiro-cli` accepts as signed in: synthetic, never a real key, and no real call is ever made. */
export const CANARY = 'kiro-SYNTHETIC-vault-canary-0001';

/** The port the owner plugin provides: the registered harness, the start decision and the kernel, for a test to ask. */
export const Probe = definePort<{
  harness(): Harness;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string }>;
  kernel(): KernelPorts;
}>('harness-probe');
/** The plugin that owns the Harnesses and StartDecide hooks, so the Kiro half can register behind them. */
export const harnessOwner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }] },
  }),
  {
    build(ctx) {
      return {
        provides: {
          probe: {
            harness() {
              const harness = ctx.hooks.providers(Harnesses).get('kiro');
              if (harness === undefined) throw new Error('Kiro is not registered');
              return harness;
            },
            decide: input => ctx.hooks.decide(StartDecide, input),
            kernel: () => ctx.kernel,
          },
        },
      };
    },
  },
);

/** The Runtimes half as Kiro reads it: the published list, each runtime carrying the channel Runtimes resolved for it. */
function fakeRuntimes(options: {
  channels?: Record<string, 'typed' | 'protocol'>;
  catalogFails?: boolean;
  asked?: 'default' | 'typed' | 'protocol';
  spending?: readonly string[];
}) {
  if (options.channels === undefined && options.catalogFails !== true && options.spending === undefined)
    return undefined;
  return {
    list: async () => (options.spending ?? []).map(login => ({ harness: 'kiro', login })),
    catalog: async () => {
      if (options.catalogFails === true) throw new Error('the catalog is not readable');
      return Object.entries(options.channels ?? {}).map(([name, resolved]) => ({
        name,
        harness: 'kiro',
        channel: { asked: options.asked ?? 'protocol', resolved, replies: { control: 'line', line: 'x' } },
      }));
    },
  } as unknown as RuntimesApi;
}

/** `binary: null` searches: the program is on PATH, or ONLY in `~/.local/bin` (`local`, never on the daemon PATH), or `nowhere`. */
export const LOCAL_KIRO = '/home/owner/.local/bin/kiro-cli';
/** What each Kiro fake answers `--version`, the line the program on disk prints. */
const KIRO_VERSION = 'kiro-cli 3.8.1\n';
/** What a placeholder that is not Kiro answers `--version` (`/bin/echo` prints the coreutils banner): no `kiro-cli` line. */
const PLACEHOLDER_VERSION = '(GNU coreutils) 9.11\n';

export async function fixture(
  options: {
    binary?: string | null;
    refusal?: string;
    local?: boolean;
    nowhere?: boolean;
    redaction?: Redaction;
    signIn?: 'host';
    hostDataHome?: string;
    /** A function is asked at every `whoami`: a sign-in may come in between. */
    whoami?:
      | 'signed-in'
      | 'signed-out'
      | 'throws'
      | ((data: string) => 'signed-in' | 'signed-out' | 'throws' | 'no-answer');
    /** A file that still says the old `acp: true` line: it is dropped on read, never obeyed. */
    staleAcpLine?: boolean;
    /** What the runtimes catalog says each runtime's channel resolved to; `undefined` is no Runtimes half at all. */
    channels?: Record<string, 'typed' | 'protocol'>;
    /** The logins the Kiro runtimes of this machine spend (`kiro`: its own sign-in). */
    spending?: readonly string[];
    /** The runtimes catalog read fails. */
    catalogFails?: boolean;
    asked?: 'default' | 'typed' | 'protocol';
    trustWorkspace?: boolean;
    /** The runner the ferret's record names: `acp` for a ferret created on the ACP route, else a pane (`tmux`). Independent of the runtime's channel. */
    route?: 'acp' | 'tmux';
    /** Whether the ACP runner runs this ferret at all (a pane ferret is not one of its). */
    acpRuns?: boolean;
    noAcp?: boolean;
    noMcp?: boolean;
    session?: string | undefined;
    permissionMode?: 'auto' | 'skip';
    /** Logins' half of the own accounts, and the kernel's REAL roots in place of the flat world's (its links are real links), or a change of the flat ones. */
    logins?: Partial<LoginsApi>;
    /** What a ferret's own record says of it now; left out, no Ferrets is there to ask. */
    stateOf?: (ferret: string) => string | undefined;
    roots?: RootsPort | ((flat: RootsPort) => RootsPort);
    /** Another system than Linux. */
    platform?: string;
    /** Answers the one long-lived child of the sign-in (`script`). */
    start?: (program: string, args: readonly string[], options: unknown) => ChildHandle;
    /** What Gate's judge says of a loosening write; `hold` is a caller who may not. */
    judge?: 'apply' | 'hold';
  } = {},
) {
  const acp = fakeAcp({
    ...('session' in options ? { session: options.session } : {}),
    ...(options.acpRuns === undefined ? {} : { runs: options.acpRuns }),
  });
  const clock = fixedClock('2026-12-02T08:00:00Z');
  const calls: { program: string; args: readonly string[]; env: unknown; discardOutput: boolean }[] = [];
  // The half is captured as it is built, so a test can call what it contributes through a hook (`mcp.harness-trust`).
  const taken: {
    half?: {
      hooks?: Record<string, unknown>;
      subscribers?: Record<string, (event: object) => Promise<void>>;
      routes?: Record<string, RouteHandler>;
      beforeListen?: () => Promise<void>;
    };
  } = {};
  const capturing = {
    ...daemon,
    build: (ctx: never) => {
      const { kernel, ...rest } = ctx as { kernel: KernelPorts };
      const roots = typeof options.roots === 'function' ? options.roots(kernel.roots) : options.roots;
      const given = roots === undefined ? ctx : { ...rest, kernel: { ...kernel, roots } };
      const half = (daemon.build as (ctx: never) => unknown)(given as never);
      taken.half = half as never;
      return half;
    },
  } as typeof daemon;
  const host = await testHost({
    plugins: [harnessOwner, capturing],
    clock,
    selfCounters: { platform: options.platform ?? 'linux', io: async () => '', stat: async () => '' },
    ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
    ...(options.start === undefined ? {} : { start: options.start }),
    ...(options.judge === undefined
      ? {}
      : {
          gate: Object.assign(new StandInAdmission(() => ownerStanding()), {
            judgeConfigWrite: () => options.judge ?? 'hold',
          }),
        }),
    uses: {
      logins: { get: async (id: string) => ({ id }), launchRefusal: async () => options.refusal, ...options.logins },
      acp: options.noAcp === true ? undefined : acp.api,
      runtimes: fakeRuntimes(options),
      ferrets:
        options.stateOf === undefined
          ? undefined
          : { get: async (ferret: string) => ({ state: options.stateOf?.(ferret) }) },
      mcp: options.noMcp ? undefined : fakeMcp(),
    },
    ...(options.binary === null && options.local !== true && options.nowhere !== true
      ? { executables: [FAKE_KIRO], searchPath: dirname(FAKE_KIRO) }
      : {}),
    ...(options.local === true ? { executables: [LOCAL_KIRO] } : {}),
    config: {
      'harness-kiro.yaml': {
        ...(options.binary === null ? {} : { binary: options.binary ?? FAKE_KIRO }),
        ...(options.signIn === undefined ? {} : { signIn: options.signIn }),
        ...(options.hostDataHome === undefined ? {} : { hostDataHome: options.hostDataHome }),
        ...(options.staleAcpLine === true ? { acp: true } : {}),
        ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
        ...(options.trustWorkspace === undefined ? {} : { trustWorkspace: options.trustWorkspace }),
      },
    },
    spawn(program, args, spawnOptions) {
      calls.push({ program, args, env: spawnOptions?.env, discardOutput: spawnOptions?.discardOutput === true });
      // The machine facts the install-folder search reads, fixed so the test does not depend on this machine.
      if (program === 'uname') return { exitCode: 0, signal: null, stdout: 'Linux\n', stderr: '' };
      if (args[0] === 'whoami') {
        const said =
          typeof options.whoami === 'function'
            ? options.whoami(String((spawnOptions?.env as Record<string, string> | undefined)?.XDG_DATA_HOME))
            : options.whoami;
        if (said === 'throws') throw new Error('spawn kiro-cli ENOENT');
        if (said === 'no-answer') return { exitCode: null, signal: 'SIGTERM', stdout: '', stderr: '' };
        // What the real `kiro-cli whoami` prints names the account; nothing here may ever read it.
        return said === 'signed-out'
          ? { exitCode: 1, signal: null, stdout: '', stderr: 'Not logged in' }
          : { exitCode: 0, signal: null, stdout: 'Logged in as someone@example.com', stderr: '' };
      }
      if (program === 'printenv') return { exitCode: 1, signal: null, stdout: '', stderr: '' };
      if (program === LOCAL_KIRO) return { exitCode: 0, signal: null, stdout: KIRO_VERSION, stderr: '' };
      // The strict fake's own version line: discovery parses THIS, and never runs the program on disk.
      if (program === FAKE_KIRO && args[0] === '--version')
        return { exitCode: 0, signal: null, stdout: KIRO_VERSION, stderr: '' };
      // A configured program that is not Kiro (`binary: /bin/echo`): another line, so the harness must not take it for Kiro.
      if (program === '/bin/echo') return { exitCode: 0, signal: null, stdout: PLACEHOLDER_VERSION, stderr: '' };
      // The real spawn port throws when the program does not exist; so does this stand-in (the test world keeps no disk).
      throw new Error(`spawn ${program} ENOENT`);
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const { login: _none, ...base } = sampleLaunchSpec('kiro');
  const spec: LaunchSpec = { ...base, home: await harness.homeFor(sampleLaunchSpec().ferret), model: 'auto' };
  const runner = new FakeRunner();
  // A ferret's launch follows the runner its record names, so a test names it here, apart from the live `acp` setting.
  if (options.route === 'acp') Object.defineProperty(runner, 'key', { value: 'acp' });
  /** What Kiro answers MCP's `mcp.harness-trust` hook, read live. */
  const trustSources = () => {
    type Source = { id: string; item: { trustsWorkspace(harness: string): boolean } };
    const answer = taken.half?.hooks?.['mcp.harness-trust'] as (() => Source[]) | undefined;
    return answer === undefined ? [] : answer();
  };
  /** One route of the half as the dispatcher calls it after admission, by the caller `who`. */
  const route = async (key: string, who: object, body?: unknown) => {
    const handler = taken.half?.routes?.[key];
    if (handler === undefined) throw new Error(`no route ${key}`);
    const answer = await handler({
      request: { text: async () => JSON.stringify(body ?? {}) },
      params: new Map(),
      ...who,
    } as never);
    return { status: answer.status, body: JSON.parse(String(answer.body)) as Record<string, unknown> };
  };
  return { host, probe, harness, spec, calls, clock, acp, runner, trustSources, route, half: () => taken.half };
}

/** Starts or resumes the world's spec through the harness, and hands back the RunSpec the runner was given. */
export async function launched(f: Awaited<ReturnType<typeof fixture>>, how: 'start' | 'resume', conversation = 'c-1') {
  let run: RunSpec | undefined;
  const wrap = (method: 'start' | 'resume') => {
    const original = f.runner[method].bind(f.runner) as (spec: RunSpec, ...rest: string[]) => Promise<never>;
    f.runner[method] = (async (spec: RunSpec, ...rest: string[]) => {
      run = spec;
      return original(spec, ...rest);
    }) as never;
  };
  wrap('start');
  wrap('resume');
  const answer =
    how === 'start'
      ? await f.harness.start(f.spec, f.runner, emptyChildEnvironment())
      : await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), conversation);
  if (!answer.ok || run === undefined) throw new Error('launch did not run');
  return { answer, run };
}
