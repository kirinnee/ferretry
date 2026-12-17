import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  installedPinnedProgram,
  installPinnedProgram,
  LaunchRefusal,
  whichHarness,
  type Harness,
  type HarnessInstallSource,
  type LaunchSpec,
  type Runner,
  type RunSpec,
  type HarnessRuntimeDescriptor,
} from '@ferretry/core-ferrets/contract';
import { err, ok, seconds } from '@ferretry/std';
import { HarnessConfigSchema, type HarnessConfig } from '../contract/index.ts';
import { isolatedCommand, isolatedEnvironment, isLoginOwned, OPENCODE_HOME_ENV } from './lib/environment.ts';
import { OPENCODE_FACTS, opencodeHomes } from './lib/home.ts';
import { sessionStore } from './adapters/session-store.ts';
import { OPENCODE_PROGRAM, OPENCODE_VERSION } from './lib/release.ts';
import { opencodeScreen } from './lib/screen.ts';

/** What a launch on an Anthropic subscription credential is refused with; Ferrets answers it as written. */
const OPENCODE_SUBSCRIPTION_REFUSAL =
  'OpenCode refuses Anthropic subscription credentials; choose an API key or endpoint login';

/** The whole version token: `2.minor.patch`, then any `-prerelease` and `+build` (semver), so a build suffix is compared, never dropped. */
const VERSION =
  /^(?:opencode\s+)?v?(2\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?)\s*$/u;

export function opencodeHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  models: HarnessRuntimeDescriptor['models'],
  install: typeof installPinnedProgram = installPinnedProgram,
  /** The provider key variables the model catalog knows (models.dev's `env` lists), so a launch can strip the ones its login does not give. */
  providerEnvironment: () => Promise<readonly string[]> = async () => [],
): Harness {
  const homes = opencodeHomes(kernel);
  /** The version `binary --version` prints, or `undefined` when it is not a working OpenCode V2. */
  const versionOf = async (binary: string) => {
    const root = kernel.roots.root('agent-homes');
    const at = root.resolve('probe');
    if (!at.ok) return undefined;
    await root.ensurePrivateDirectory(at.value);
    // A program that cannot start (a missing path, the wrong CPU or libc) is "not installed", not a failure.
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
    const pinned = await installedPinnedProgram(kernel, OPENCODE_PROGRAM);
    const managed = pinned === undefined ? undefined : await versionOf(pinned);
    if (managed?.version === OPENCODE_VERSION) return { ...managed, source: 'pinned' };
    const found = await whichHarness(kernel, 'opencode');
    if (found === undefined || !found.startsWith('/')) return undefined;
    const onPath = await versionOf(found);
    return onPath === undefined ? undefined : { ...onPath, source: 'path' };
  };
  let discovered: Awaited<ReturnType<typeof probe>>;
  const locate = async () => {
    discovered ??= await probe();
    return discovered?.binary;
  };
  const sessions = sessionStore(kernel, homes.homeFor, locate);
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'opencode') throw new LaunchRefusal('This launch is not for OpenCode');
    if (spec.credential !== undefined)
      throw new LaunchRefusal('OpenCode refuses subscription sign-ins; use an API key or endpoint');
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    discovered = installed;
    await homes.prepareHome(spec);
    if (resume !== undefined) {
      // Root --session creates a missing ID: only an export proves a resume is real.
      try {
        await sessions.snapshot(spec.ferret, resume);
      } catch {
        throw new LaunchRefusal('The OpenCode session to resume is not present in this ferret’s private home');
      }
    }
    const session = resume ?? `ses_${kernel.ids.mint('opencode')}`;
    if (!/^ses_[A-Za-z0-9_-]{1,160}$/u.test(session))
      throw new LaunchRefusal('OpenCode could not name a private session');
    const args = ['--session', session, ...(config().permissionMode === 'skip' ? ['--auto'] : [])];
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, args, env.names, await providerEnvironment()),
      cwd: spec.folder,
      env,
      harness: 'opencode',
      screenReader: opencodeScreen,
      execChain: ['env', 'opencode'],
    };
    await sessions.bind(spec.ferret, session);
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, session);
    return running.ok ? ok({ running: running.value, harnessConversation: session }) : running;
  };
  const discover = async () => {
    discovered = await probe();
    return discovered === undefined
      ? { found: false as const, reason: 'Install OpenCode V2 (@opencode/cli); V1 is not supported' }
      : { found: true as const, ...discovered };
  };
  return {
    key: 'opencode',
    screenReader: opencodeScreen,
    facts: OPENCODE_FACTS,
    // Both of OpenCode's launch rules: prepare a replacement before releasing the live pane, and refuse an Anthropic subscription.
    stagesRelaunch: true,
    subscriptionRefusal: OPENCODE_SUBSCRIPTION_REFUSAL,
    // OpenCode's provider keys and its own selectors are the LOGIN's alone: no launch part, plugin or shell may add, redirect or outrank one.
    loginOwnedEnv: isLoginOwned,
    accepts: ['api-key', 'proxy', 'endpoint'],
    runtime: {
      get binary() {
        return config().binary ?? 'opencode';
      },
      homeEnv: OPENCODE_HOME_ENV,
      detect: discover,
      // No package manager here, on purpose: setup downloads the pinned release's program and runs nothing from the package.
      installer: {
        command: `download OpenCode ${OPENCODE_VERSION} from registry.npmjs.org (size and SHA-256 are checked first; npm and Node never run)`,
        run: async () => {
          // A program that does not report exactly the pinned version (a musl host, a wrong CPU) is checked as a CANDIDATE
          // and never promoted to the path discovery reads, so an earlier install survives and nothing wrong is found later.
          const done = await install(kernel, OPENCODE_PROGRAM, {
            accept: async candidate => (await versionOf(candidate))?.version === OPENCODE_VERSION,
            refusal: `The pinned OpenCode ${OPENCODE_VERSION} does not run on this machine.`,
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
        await sessions.snapshot(spec.ferret, session);
        return true;
      } catch {
        return undefined;
      }
    },
    async stop(ferret, handle, runner, how) {
      try {
        await runner.stop(handle, how, ferret);
      } finally {
        sessions.forget(ferret);
      }
    },
    async deliver(_ferret, _handle, message) {
      return {
        status: 'refused',
        id: message.id,
        reason: 'OpenCode messages are sent through Conversation, which owns the send path',
      };
    },
    transcript: sessions.transcript,
    usage: sessions.usage,
    conversations: sessions.conversations,
  };
}
