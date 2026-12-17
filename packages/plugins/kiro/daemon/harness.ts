import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  whichHarness,
  type Harness,
  type LaunchSpec,
  type Runner,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import { err, ok, seconds } from '@ferretry/std';
import { HarnessConfigSchema, KIRO_SESSION_ID, type HarnessConfig } from '../contract/index.ts';
import { isolatedCommand, isolatedProcessEnvironment, KIRO_HOME_ENV } from './lib/environment.ts';
import { KIRO_FACTS, kiroHomes } from './lib/home.ts';
import { installedProgram, installRelease } from './lib/install.ts';
import { KIRO_EFFORTS, KIRO_MODEL, kiroModels } from './lib/models.ts';
import { KIRO_VERSION } from './lib/release.ts';
import { kiroScreen, kiroStartFailure } from './lib/screen.ts';
import { hostDataHomeOf, KIRO_HOST_SIGNED_OUT } from './lib/sign-in.ts';
import { sessionStore } from './adapters/session-store.ts';

/** `kiro-cli --version` prints `kiro-cli 3.11.1` (measured). The program name is required: the npm squatter prints nothing like it. */
const VERSION = /^kiro-cli\s+v?(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)\b/u;

const KIRO_MISSING =
  'Install the Kiro CLI (kiro-cli) from its official release, or let Ferretry install the pinned one';

/**
 * The argv of a Kiro launch. Two lines hold everything that matters for safety: Kiro's cloud sandbox runs "without approval
 * prompts", so `--cloud` and `--repo` are never produced and are refused again after the list is built; and a trust flag
 * is only ever one of the two mapped from the permission mode.
 */
export function kiroArguments(options: {
  readonly permissionMode: HarnessConfig['permissionMode'];
  readonly trustWorkspace?: boolean;
  readonly model?: string;
  readonly effort?: string;
  readonly resume?: string;
}): readonly string[] {
  if (options.effort !== undefined && !(KIRO_EFFORTS as readonly string[]).includes(options.effort))
    throw new LaunchRefusal('Kiro takes the effort levels low, medium, high, xhigh or max');
  if (options.model !== undefined && !KIRO_MODEL.test(options.model))
    throw new LaunchRefusal('Choose a Kiro model by its plain id');
  if (options.resume !== undefined && !KIRO_SESSION_ID.test(options.resume))
    throw new LaunchRefusal('The Kiro session to resume is not a valid session ID');
  const args = [
    'chat',
    // Trusting a folder lets its own hooks and MCP servers run before any tool is approved, so it is the owner's own switch,
    // not a consequence of the permission mode. Without it Kiro asks, and the pane says so.
    ...(options.trustWorkspace === true ? ['--trust-workspace'] : []),
    ...(options.permissionMode === 'skip' ? ['--trust-all-tools'] : []),
    ...(options.resume === undefined ? [] : ['--resume-id', options.resume]),
    ...(options.model === undefined ? [] : ['--model', options.model]),
    ...(options.effort === undefined ? [] : ['--effort', options.effort]),
  ];
  return refuseCloud(args);
}

/** Kiro's cloud sandbox runs "without approval prompts": no argv that names it is ever handed back. */
export function refuseCloud(args: readonly string[]): readonly string[] {
  if (args.some(arg => /^--(?:cloud|repo)(?:=|$)/u.test(arg)))
    throw new LaunchRefusal('Kiro cloud sessions run without approvals and are never used');
  return args;
}

export function kiroHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  install: typeof installRelease = installRelease,
): Harness & { readonly signedInOnHost: () => Promise<boolean> } {
  const homes = kiroHomes(kernel);
  const sessions = sessionStore(kernel);
  const probe = async () => {
    const configured = HarnessConfigSchema.parse(config());
    let binary = configured.binary ?? (await installedProgram(kernel));
    if (binary === undefined) {
      const found = await whichHarness(kernel, 'kiro-cli');
      if (found === undefined || !found.startsWith('/')) return undefined;
      binary = found;
    }
    const root = kernel.roots.root('agent-homes');
    const at = root.resolve('probe');
    if (!at.ok) return undefined;
    await root.ensurePrivateDirectory(at.value);
    // A configured path that no longer exists makes the spawn throw (ENOENT): that is "not installed", not a failure.
    const version = await kernel.spawn
      .run(binary, ['--version'], {
        env: { HOME: at.value, KIRO_DISABLE_TELEMETRY: '1', KIRO_NO_AUTO_UPDATE: '1' },
        cwd: at.value,
        sealed: true,
        timeout: seconds(5),
      })
      .catch(() => undefined);
    if (version === undefined) return undefined;
    const match = VERSION.exec(version.stdout.trim());
    return version.exitCode === 0 && match?.[1] !== undefined ? { binary, version: match[1] } : undefined;
  };
  const discover = async () => {
    const found = await probe();
    return found === undefined ? { found: false as const, reason: KIRO_MISSING } : { found: true as const, ...found };
  };
  /** The host data folder the ferret's environment is pointed at, or `undefined` for an API-key ferret. */
  const hostData = () => hostDataHomeOf(config(), kernel.paths.home());
  /**
   * Whether kiro-cli itself says this machine is signed in, asked the way a ferret will run: the same private HOME and KIRO_HOME,
   * and the host's data folder. Only the exit code is read — `kiro-cli whoami` prints the account, and that is never looked at,
   * stored or logged. Any failure to ask (no program, a home that cannot be placed, a timeout) is "not signed in".
   */
  const signedInOnHost = async (): Promise<boolean> => {
    const data = hostData();
    const installed = data === undefined ? undefined : await probe();
    if (data === undefined || installed === undefined) return false;
    try {
      const root = kernel.roots.root('agent-homes');
      const at = root.resolve('probe');
      if (!at.ok) return false;
      await root.ensurePrivateDirectory(at.value);
      const env = isolatedProcessEnvironment(at.value, data);
      for (const folder of Object.values(KIRO_HOME_ENV)) {
        const inside = root.resolve(`probe/${folder}`);
        if (inside.ok) await root.makeDirectory(inside.value, { mode: 0o700 });
      }
      const asked = await kernel.spawn.run(installed.binary, ['whoami'], {
        env,
        cwd: at.value,
        sealed: true,
        timeout: seconds(15),
        // Exit code only: `whoami` prints the signed-in account, so its streams are ignored at spawn and never enter this process.
        discardOutput: true,
      });
      return asked.exitCode === 0;
    } catch {
      return false;
    }
  };
  /**
   * Kiro cannot be told a conversation id and its TUI never reports one, so a start records none; Ferrets then starts a NEW
   * conversation on a relaunch (README: Known gaps). A resume of an id somebody did record is `--resume-id <id>`.
   */
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'kiro') throw new LaunchRefusal('This launch is not for Kiro');
    const settings = config();
    const args = kiroArguments({
      permissionMode: settings.permissionMode,
      trustWorkspace: settings.trustWorkspace,
      ...(spec.model === undefined ? {} : { model: spec.model }),
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      ...(resume === undefined ? {} : { resume }),
    });
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    // A start was already allowed by `start.decide`, but a sign-in can end in between: ask again, never launch to print the screen.
    if (hostData() !== undefined && !(await signedInOnHost())) throw new LaunchRefusal(KIRO_HOST_SIGNED_OUT);
    await homes.prepareHome(spec);
    // Kiro's TUI never reports its session id: bind the transcript to what THIS launch will be in before it starts.
    await sessions.bind(spec.ferret, resume);
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, args, hostData()),
      cwd: spec.folder,
      env,
      harness: 'kiro',
      screenReader: kiroScreen,
      execChain: ['env', 'kiro-cli'],
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    return running.ok ? ok({ running: running.value }) : running;
  };
  return {
    key: 'kiro',
    screenReader: kiroScreen,
    facts: KIRO_FACTS,
    stagesRelaunch: true,
    // A Kiro API-key login by default; with `signIn: host` the machine's own sign-in (no login record, so nothing is accepted from
    // Logins). Kiro's own browser sign-in is never driven from here either way.
    get accepts() {
      return config().signIn === 'host' ? [] : (['api-key'] as const);
    },
    signedInOnHost,
    runtime: {
      get binary() {
        return config().binary ?? 'kiro-cli';
      },
      // `signIn: host`: kiro-cli's own sign-in, once per machine, so a runtime of it names no login record and at most one exists.
      get signIn() {
        return config().signIn === 'host' ? ('machine' as const) : undefined;
      },
      homeEnv: KIRO_HOME_ENV,
      detect: discover,
      // No package manager here, on purpose: the npm package named `kiro-cli` is an unrelated placeholder. Setup installs the
      // vendor's pinned release instead.
      installer: {
        command: `download Kiro ${KIRO_VERSION} from its official release (size and SHA-256 are checked first)`,
        run: async () => await install(kernel),
      },
      models: async () => kiroModels(),
    },
    discover,
    homeFor: homes.homeFor,
    prepareHome: homes.prepareHome,
    start: (spec, runner, env) => launch(spec, runner, env),
    resume: (spec, runner, env, conversation) => launch(spec, runner, env, conversation),
    startFailure: kiroStartFailure,
    async stop(ferret, handle, runner, how) {
      await runner.stop(handle, how, ferret);
    },
    async deliver(_ferret, _handle, message) {
      return {
        status: 'refused',
        id: message.id,
        reason: 'Kiro messages are sent through Conversation, which owns the send path',
      };
    },
    // Kiro's own saved conversation in the ferret's private KIRO_HOME (`messages.jsonl`): the reply a pane ferret gave.
    transcript: sessions.transcript,
    usage: { turns: async () => [] },
    conversations: { list: async () => [] },
  };
}
