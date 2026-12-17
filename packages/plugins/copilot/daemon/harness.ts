import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  installedPinnedProgram,
  installPinnedProgram,
  LaunchRefusal,
  whichHarness,
  type Harness,
  type HarnessInstallSource,
  type HarnessRuntimeDescriptor,
  type LaunchSpec,
  type Runner,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import { ok, seconds } from '@ferretry/std';
import { COPILOT_SESSION_ID, type HarnessConfig, HarnessConfigSchema } from '../contract/index.ts';
import { isolatedCommand, isolatedEnvironment, isProviderVariable, COPILOT_HOME_ENV } from './lib/environment.ts';
import { COPILOT_MODEL_ID } from '@ferretry/plugin-logins/contract';
import { COPILOT_FACTS, copilotHomes } from './lib/home.ts';
import { COPILOT_EFFORTS } from './lib/models.ts';
import { COPILOT_PROGRAM, COPILOT_VERSION } from './lib/release.ts';
import { copilotScreen, copilotStartFailure } from './lib/screen.ts';
import { sessionStore } from './adapters/session-store.ts';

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
): Harness {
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
    const session = resume ?? newSession();
    if (!COPILOT_SESSION_ID.test(session)) throw new LaunchRefusal('GitHub Copilot could not name a private session');
    const args = [
      resume === undefined ? `--session-id=${session}` : `--resume=${session}`,
      '--no-auto-update',
      // GitHub's documented child-env filter: shell tools and MCP servers must not inherit the login token or a provider key.
      '--secret-env-vars=COPILOT_GITHUB_TOKEN,COPILOT_PROVIDER_API_KEY',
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
    screenReader: copilotScreen,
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
    transcript: sessions.transcript,
    usage: sessions.usage,
    conversations: sessions.conversations,
  };
}
