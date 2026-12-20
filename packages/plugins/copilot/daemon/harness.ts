import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  installedPinnedProgram,
  installPinnedProgram,
  LaunchRefusal,
  whichHarness,
  type Harness,
  type TailFileHarness,
  type HarnessInstallSource,
  type HarnessRuntimeDescriptor,
  type LaunchSpec,
  type Runner,
  type RunSpec,
  type RuntimeChannel,
} from '@ferretry/core-ferrets/contract';
import type { AcpApi } from '@ferretry/plugin-acp/contract';
import { ok, seconds } from '@ferretry/std';
import { COPILOT_SESSION_ID, type HarnessConfig, HarnessConfigSchema } from '../contract/index.ts';
import {
  isolatedCommand,
  isolatedEnvironment,
  isProviderVariable,
  COPILOT_HOME_ENV,
  COPILOT_SECRET_ENV_FLAG,
} from './lib/environment.ts';
import { COPILOT_MODEL_ID } from '@ferretry/plugin-logins/contract';
import { COPILOT_FACTS, copilotHomes } from './lib/home.ts';
import { COPILOT_EFFORTS } from './lib/models.ts';
import { COPILOT_PROGRAM, COPILOT_VERSION } from './lib/release.ts';
import { copilotScreen, copilotStartFailure } from './lib/screen.ts';
import { acpArguments, COPILOT_ACP_NAMES, copilotRunnerFor } from './lib/acp.ts';
import { routedReaders } from './adapters/routed-readers.ts';
import { sessionStore } from './adapters/session-store.ts';

/**
 * What `runnerFor` reads: the runtime file's `channel` key (Runtimes' cached configuration: no catalog, discovery or login read) and
 * the machine's Live replies switch, the same two inputs the Replies control resolves with.
 */
export interface CopilotChannelSource {
  asked(runtime: string): Promise<RuntimeChannel | undefined>;
  liveOn(): boolean;
}

/** What a launch on an Anthropic subscription credential is refused with; Ferrets answers it as written. */
const COPILOT_SUBSCRIPTION_REFUSAL =
  'GitHub Copilot refuses Anthropic subscription credentials; choose a GitHub Copilot token login';

/** One sentence for a missing CLI, whether a person asks which runtimes exist or launches directly. */
const COPILOT_MISSING = 'Install the GitHub Copilot CLI (@github/copilot)';

/** The whole version token: `major.minor.patch`, then any `-prerelease` and `+build` (semver), so a build suffix is compared, never dropped. */
const VERSION =
  /^(?:GitHub Copilot CLI\s+)?v?(\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?)(?![\w+-])/u;

export function copilotHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  models: HarnessRuntimeDescriptor['models'],
  newSession: () => string = () => crypto.randomUUID(),
  install: typeof installPinnedProgram = installPinnedProgram,
  /** The ACP runner, when this daemon has one: `runnerFor` names `acp` only while it is there. */
  acp: () => AcpApi | undefined,
  /** The runtime's `channel` and Live replies; `runnerFor` resolves them against this harness's protocol fact. */
  channel: CopilotChannelSource,
): Harness & TailFileHarness {
  const homes = copilotHomes(kernel);
  /** The version `binary --version` prints, or `undefined` when it is not a working Copilot CLI. */
  const versionOf = async (binary: string) => {
    const root = kernel.roots.root('agent-homes');
    const at = root.resolve('probe');
    if (!at.ok) return undefined;
    await root.ensurePrivateDirectory(at.value);
    const version = await kernel.spawn
      .run(binary, ['--version'], {
        env: isolatedEnvironment(at.value),
        cwd: at.value,
        sealed: true,
        timeout: seconds(5),
      })
      .catch(() => undefined);
    if (version === undefined) return undefined;
    const match = VERSION.exec(version.stdout.trim());
    return version.exitCode === 0 && match?.[1] !== undefined ? { binary, version: match[1] } : undefined;
  };
  /**
   * The program a launch would use, and whose copy it is: the configured `binary` (named, so nothing else is searched), else the
   * one Ferretry installed (which must report EXACTLY the pinned version, or it is passed over), else the one on PATH.
   */
  const probe = async (): Promise<
    (NonNullable<Awaited<ReturnType<typeof versionOf>>> & { source: HarnessInstallSource }) | undefined
  > => {
    const configured = HarnessConfigSchema.parse(config());
    if (configured.binary !== undefined) {
      const found = await versionOf(configured.binary);
      return found === undefined ? undefined : { ...found, source: 'configured' };
    }
    const pinned = await installedPinnedProgram(kernel, COPILOT_PROGRAM);
    const managed = pinned === undefined ? undefined : await versionOf(pinned);
    if (managed?.version === COPILOT_VERSION) return { ...managed, source: 'pinned' };
    const found = await whichHarness(kernel, 'copilot');
    if (found === undefined || !found.startsWith('/')) return undefined;
    const onPath = await versionOf(found);
    return onPath === undefined ? undefined : { ...onPath, source: 'path' };
  };
  let discovered: Awaited<ReturnType<typeof probe>>;
  const sessions = sessionStore(kernel);
  const readers = routedReaders(kernel, sessions, acp);
  /**
   * `copilot --acp`: stdio on the ACP runner, no pane. The same wrapper, home and environment as the pane (`isolatedCommand`,
   * the `env` the launch was handed), the same safety flags, and the model and effort as flags. Permissions are ACP requests
   * (skip mode passes `--yolo` and takes the one-time allow; auto holds each for a person); a relaunch restores the session with
   * `session/load` (the runner drops the replay). Its MCP servers come from the `mcp-config.json` `prepareHome` wrote.
   */
  const launchAcp = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], binary: string, resume?: string) => {
    const port = acp();
    if (port === undefined) throw new LaunchRefusal('The ACP runner is not available for GitHub Copilot');
    port.trust([binary]);
    port.trustEnvironment(COPILOT_ACP_NAMES);
    const skip = config().permissionMode === 'skip';
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(
        spec.home,
        binary,
        acpArguments({
          permissionMode: config().permissionMode,
          ...(spec.model === undefined ? {} : { model: spec.model }),
          ...(spec.effort === undefined ? {} : { effort: spec.effort }),
        }),
        env.names,
      ),
      cwd: spec.folder,
      env,
      harness: 'copilot',
      acp: { mcpServers: [], resume: 'session/load', permissions: skip ? 'allow-once' : 'ask' },
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    const harnessConversation = resume ?? (await port.session(spec.ferret));
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'copilot') throw new LaunchRefusal('This launch is not for GitHub Copilot');
    if (spec.credential !== undefined)
      throw new LaunchRefusal(
        'GitHub Copilot refuses subscription sign-ins; use a GitHub token or your own provider key',
      );
    if (spec.effort !== undefined && !(COPILOT_EFFORTS as readonly string[]).includes(spec.effort))
      throw new LaunchRefusal('GitHub Copilot takes the effort levels low, medium, high, xhigh or max');
    if (spec.model !== undefined && !COPILOT_MODEL_ID.test(spec.model))
      throw new LaunchRefusal('Choose a GitHub Copilot model by its plain id');
    const installed = await probe();
    if (installed === undefined) throw new LaunchRefusal(COPILOT_MISSING);
    discovered = installed;
    await homes.prepareHome(spec);
    if (resume !== undefined && !COPILOT_SESSION_ID.test(resume))
      throw new LaunchRefusal('The GitHub Copilot session to resume is not a valid session ID');
    // A ferret created on the ACP route is launched as `copilot --acp` with no pane; its session is the one the protocol makes.
    if (runner.key === 'acp') return await launchAcp(spec, runner, env, installed.binary, resume);
    const session = resume ?? newSession();
    if (!COPILOT_SESSION_ID.test(session)) throw new LaunchRefusal('GitHub Copilot could not name a private session');
    const args = [
      resume === undefined ? `--session-id=${session}` : `--resume=${session}`,
      '--no-auto-update',
      '--disable-builtin-mcps',
      // GitHub's documented child-env filter: shell tools and MCP servers must not inherit the login token or a provider key.
      COPILOT_SECRET_ENV_FLAG,
      '--no-ask-user',
      ...(config().permissionMode === 'skip' ? ['--yolo'] : []),
      ...(spec.model === undefined ? [] : ['--model', spec.model]),
      ...(spec.effort === undefined ? [] : ['--effort', spec.effort]),
    ];
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, args, env.names),
      cwd: spec.folder,
      env,
      harness: 'copilot',
      screenReader: copilotScreen,
      execChain: ['env', 'copilot'],
    };
    await sessions.bind(spec.ferret, session);
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, session);
    return running.ok ? ok({ running: running.value, harnessConversation: session }) : running;
  };
  const discover = async () => {
    discovered = await probe();
    return discovered === undefined
      ? { found: false as const, reason: COPILOT_MISSING }
      : { found: true as const, ...discovered };
  };
  return {
    key: 'copilot',
    // The runner of a NEW ferret on a runtime: the ACP runner when the runtime's channel resolves to `protocol` (only an explicit
    // `protocol`: Copilot's `default` is the pane), else none said (the pane). Decided once, at creation; every later launch
    // follows the ferret's record, never this answer. A failed read throws, and Ferrets stamps `tmux` with its fixed explanation.
    async runnerFor(runtime) {
      if (runtime === undefined || acp() === undefined) return undefined;
      return copilotRunnerFor(await channel.asked(runtime), channel.liveOn());
    },
    screenReader: copilotScreen,
    // The file the Tail's roster reads for a pane ferret; an ACP ferret has no bound session and names none. NOT `transcriptStamp`:
    // that would also hand today's live readout (turn watch, live activity, transcript-changed) a file it does not read for Copilot.
    tailFile: async ferret => {
      const stamp = await sessions.stamp(ferret);
      return stamp === undefined ? undefined : { file: stamp.file };
    },
    facts: COPILOT_FACTS,
    // Prepare a replacement before releasing the live pane, and refuse an Anthropic subscription.
    stagesRelaunch: true,
    subscriptionRefusal: COPILOT_SUBSCRIPTION_REFUSAL,
    // Copilot's provider variables are the LOGIN's alone: no launch part, plugin or shell may add, redirect or outrank one.
    loginOwnedEnv: isProviderVariable,
    accepts: ['api-key'],
    runtime: {
      get binary() {
        return config().binary ?? 'copilot';
      },
      homeEnv: COPILOT_HOME_ENV,
      detect: discover,
      // No package manager here, on purpose: setup downloads the pinned release's program and runs nothing from the package.
      installer: {
        command: `download GitHub Copilot CLI ${COPILOT_VERSION} from registry.npmjs.org (size and SHA-256 are checked first; npm and Node never run)`,
        run: async () => {
          // A program that does not report exactly the pinned version (a musl host, a wrong CPU) is checked as a CANDIDATE
          // and never promoted to the path discovery reads, so an earlier install survives and nothing wrong is found later.
          const done = await install(kernel, COPILOT_PROGRAM, {
            accept: async candidate => (await versionOf(candidate))?.version === COPILOT_VERSION,
            refusal: `The pinned GitHub Copilot CLI ${COPILOT_VERSION} does not run on this machine.`,
          });
          return done.installed ? { installed: true } : done;
        },
      },
      models,
    },
    discover,
    homeFor: homes.homeFor,
    prepareHome: homes.prepareHome,
    start: (spec, runner, env) => launch(spec, runner, env),
    resume: (spec, runner, env, session) => launch(spec, runner, env, session),
    async hasConversation(spec, session) {
      try {
        return (await sessions.events(spec.ferret, session)) !== undefined;
      } catch {
        return undefined;
      }
    },
    startFailure: copilotStartFailure,
    async stop(ferret, handle, runner, how) {
      await runner.stop(handle, how, ferret);
    },
    async deliver(_ferret, _handle, message) {
      return {
        status: 'refused',
        id: message.id,
        reason: 'GitHub Copilot messages are sent through Conversation, which owns the send path',
      };
    },
    // A pane ferret keeps the readers it always had; an ACP ferret's come from the runner (see `routedReaders`).
    ...readers,
    conversations: sessions.conversations,
  };
}
