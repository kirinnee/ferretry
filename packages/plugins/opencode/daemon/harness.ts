import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  installedPinnedProgram,
  installPinnedProgram,
  LaunchRefusal,
  whichHarness,
  type Harness,
  type TailFileHarness,
  type HarnessInstallSource,
  type LaunchSpec,
  type Runner,
  type RunSpec,
  type RuntimeChannel,
  type HarnessRuntimeDescriptor,
} from '@ferretry/core-ferrets/contract';
import { acpHarnessReaders, acpTailFile, type AcpApi } from '@ferretry/plugin-acp/contract';
import { err, milliseconds, ok, seconds } from '@ferretry/std';
import { HarnessConfigSchema, type HarnessConfig, OPENCODE_SESSIONS, OPENCODE_TAIL_FORMAT } from '../contract/index.ts';
import {
  isolatedAcpCommand,
  isolatedCommand,
  isolatedEnvironment,
  OPENCODE_HOME_ENV,
  OPENCODE_SETTABLE_NAMES,
  providerOwnership,
} from './lib/environment.ts';
import { providerCatalog, type ProviderCatalog } from './lib/provider-catalog.ts';
import { opencodeRunnerFor } from './lib/channel.ts';
import { OPENCODE_FACTS, OPENCODE_PROTOCOL, opencodeHomes } from './lib/home.ts';
import { sessionStore } from './adapters/session-store.ts';
import { OPENCODE_PROGRAM, OPENCODE_VERSION } from './lib/release.ts';
import { opencodeScreen } from './lib/screen.ts';

/** What a launch on an Anthropic subscription credential is refused with; Ferrets answers it as written. */
const OPENCODE_SUBSCRIPTION_REFUSAL =
  'OpenCode refuses Anthropic subscription credentials; choose an API key or endpoint login';

/** The whole version token: `2.minor.patch`, then any `-prerelease` and `+build` (semver), so a build suffix is compared, never dropped. */
const VERSION =
  /^(?:opencode\s+)?v?(2\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?)\s*$/u;

/**
 * What `runnerFor` reads: the runtime's `channel` key and the machine's Live replies switch. Both are answers already held by their
 * owners (Runtimes' cached configuration, the Live replies hook), never a catalog build, so the answer is quick; the harness still never
 * waits on it past {@link RUNNER_FOR_DEADLINE}.
 */
export interface OpencodeChannelSource {
  asked(runtime: string): Promise<RuntimeChannel | undefined>;
  liveOn(): boolean;
}

/** The longest `runnerFor` takes to answer: Ferrets holds the folder's launch lock while it asks, so a slow read must not stall it. */
const RUNNER_FOR_DEADLINE = milliseconds(1_500);

/** An OpenCode session id, as the pane names it and as `opencode acp` reports the one it made. */
const SESSION = /^ses_[A-Za-z0-9_-]{1,160}$/u;

export function opencodeHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  models: HarnessRuntimeDescriptor['models'],
  install: typeof installPinnedProgram = installPinnedProgram,
  /** The ACP runner, when there is one. Without it every ferret is a pane, whatever its runtime says. */
  acpOf?: () => AcpApi | undefined,
  /** Where a runtime's `channel` is read. Without it every ferret is a pane. */
  channel?: OpencodeChannelSource,
  /** The provider key variables the model catalog knows (models.dev's `env` lists), so a launch can strip the ones its login does not give. */
  providers: ProviderCatalog = providerCatalog(async () => []),
): Harness & TailFileHarness {
  const acp = () => acpOf?.();
  /**
   * The catalog's provider variables for THIS launch: the one snapshot its own start decision took (spent here), never a read of the
   * shared catalog, so a decision of another ferret between the reservation and this launch cannot change what the launch strips.
   */
  const knownProviders = (spec: LaunchSpec): readonly string[] => providers.launchSnapshot(spec.ferret);
  const homes = opencodeHomes(kernel);
  const acpReaders = acpHarnessReaders(kernel, acp);
  /** The ferrets this process started on the ACP runner (a ferret the runner holds records for is one too, so a restart forgets nothing). */
  const onAcp = new Set<string>();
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
  /**
   * A ferret created on the ACP runner (its record names `acp`; see `runnerFor`): OpenCode runs as `opencode acp` over stdio with no
   * pane, through the same wrapper, private home and child environment as the pane. Its model, instructions and MCP servers come from the
   * opencode.json `prepareHome` writes, so the launch block carries none; `session/resume` restores a recorded session without replaying it.
   * `skip` takes the one-time allow for each permission request, `auto` holds each for a person. The conversation recorded is the ACP
   * session id, which is the OpenCode session id.
   */
  const launchAcp = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    const port = acp();
    if (port === undefined) throw new LaunchRefusal('The ACP runner is not available for OpenCode');
    if (resume !== undefined && !SESSION.test(resume))
      throw new LaunchRefusal('The OpenCode session to resume is not a valid session ID');
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    if (!installed.binary.startsWith('/'))
      throw new LaunchRefusal('OpenCode needs an absolute program path to run over ACP');
    discovered = installed;
    port.trust([installed.binary]);
    port.trustEnvironment(OPENCODE_SETTABLE_NAMES);
    await homes.prepareHome(spec);
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedAcpCommand(spec.home, installed.binary, env.names, knownProviders(spec)),
      cwd: spec.folder,
      env,
      harness: 'opencode',
      acp: {
        mcpServers: [],
        resume: 'session/resume',
        permissions: config().permissionMode === 'skip' ? 'allow-once' : 'ask',
        // Tried with the pinned program (Runtimes' agents-go-on.realworld.test.ts): it goes on while Ferretry restarts.
        runsOn: true,
      },
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    onAcp.add(spec.ferret);
    const harnessConversation = resume ?? (await port.session(spec.ferret));
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'opencode') throw new LaunchRefusal('This launch is not for OpenCode');
    if (spec.credential !== undefined)
      throw new LaunchRefusal('OpenCode refuses subscription sign-ins; use an API key or endpoint');
    // Which route a launch takes is the ferret's own: the runner its record names (chosen once, at creation), never the live setting.
    if (runner.key === 'acp') return await launchAcp(spec, runner, env, resume);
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
    if (!SESSION.test(session)) throw new LaunchRefusal('OpenCode could not name a private session');
    const args = ['--session', session, ...(config().permissionMode === 'skip' ? ['--auto'] : [])];
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, args, env.names, knownProviders(spec)),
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
  /** Whether this ferret's conversation is the ACP runner's (`acp-v1` records) rather than the pane's session export. */
  const runsOnAcp = async (ferret: string): Promise<boolean> =>
    onAcp.has(ferret) || ((await acp()?.records(ferret, 1)) ?? []).length > 0;
  const transcriptOf = async (ferret: string) =>
    (await runsOnAcp(ferret)) ? acpReaders.transcript : sessions.transcript;
  return {
    key: 'opencode',
    // A pane, unless the runtime's channel resolved to the protocol: then a NEW ferret's record names the ACP runner (asked once, at
    // creation). Existing ferrets keep the runner their record names, and every member below follows that, never the runtime again.
    // There is no static `runner`: a pane is the answer whenever this has none.
    async runnerFor(runtime) {
      if (runtime === undefined || channel === undefined || acp() === undefined) return undefined;
      const timer: { cancel?: () => void } = {};
      const late = new Promise<'late'>(resolve => {
        timer.cancel = kernel.clock.after(RUNNER_FOR_DEADLINE, () => resolve('late'));
      });
      try {
        // The runtime's own `channel` key, resolved by `resolveChannel` against this harness's `facts.protocol` (see `opencodeRunnerFor`):
        // never Runtimes' full catalog build, which is far too heavy for Ferrets' start path. A runtime the list does not name has no answer.
        const asked = await Promise.race([channel.asked(runtime), late]);
        // Ferrets catches a failed or late read and stamps a pane with its own fixed explanation: never a silent guess.
        if (asked === 'late') throw new Error('The runtime channel could not be read in time');
        return opencodeRunnerFor(asked, OPENCODE_PROTOCOL, channel.liveOn());
      } finally {
        timer.cancel?.();
      }
    },
    screenReader: opencodeScreen,
    // What the Tail reads: over ACP the runner's record file (with the settle it asks when the ferret leaves it), else the database a
    // pane ferret's session lives in, read read-only by the Tail host; one with no proved session names nothing. NOT
    // `transcriptStamp`: today's live readout would then read a file it has no reader for.
    tailFile: async ferret => {
      try {
        if (await runsOnAcp(ferret)) return await acpTailFile(acp(), ferret);
        const bound = await kernel.state.read(OPENCODE_SESSIONS, ferret);
        if (!bound.ok || bound.value === undefined) return undefined;
        return {
          file: `${await homes.homeFor(ferret)}/${OPENCODE_HOME_ENV.OPENCODE_DB}`,
          format: OPENCODE_TAIL_FORMAT,
          session: bound.value.session,
        };
      } catch {
        return undefined;
      }
    },
    facts: OPENCODE_FACTS,
    // Both of OpenCode's launch rules: prepare a replacement before releasing the live pane, and refuse an Anthropic subscription.
    stagesRelaunch: true,
    subscriptionRefusal: OPENCODE_SUBSCRIPTION_REFUSAL,
    // OpenCode's provider keys and its own selectors are the LOGIN's alone: no launch part, plugin or shell may add, redirect or outrank one.
    // The same policy the launch strips by (`providerOwnership`): reserved by the last catalog read, and by shape whatever it said.
    loginOwnedEnv: name => providerOwnership(providers.names()).owns(name),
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
        run: async onBytes => {
          // A program that does not report exactly the pinned version (a musl host, a wrong CPU) is checked as a CANDIDATE
          // and never promoted to the path discovery reads, so an earlier install survives and nothing wrong is found later.
          const done = await install(
            kernel,
            OPENCODE_PROGRAM,
            {
              accept: async candidate => (await versionOf(candidate))?.version === OPENCODE_VERSION,
              refusal: `The pinned OpenCode ${OPENCODE_VERSION} does not run on this machine.`,
            },
            onBytes,
          );
          return done.installed ? { installed: true } : done;
        },
      },
      models,
    },
    asksFirst: () => config().permissionMode === 'auto',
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
    // The reply being written exists only over ACP: the runner answers for a ferret it runs, so a pane ferret gets nothing.
    async replyDraft(ferret) {
      return acp()?.draft(ferret);
    },
    // Transcript and usage follow the route the ferret runs on: the runner's own record over ACP, the session export in a pane.
    transcript: {
      read: async (ferret, after, limit) => (await transcriptOf(ferret)).read(ferret, after, limit),
      find: async (ferret, id) => (await transcriptOf(ferret)).find(ferret, id),
      async *follow(ferret, signal) {
        yield* (await transcriptOf(ferret)).follow(ferret, signal);
      },
    },
    usage: {
      turns: async (ferret, since) =>
        (await runsOnAcp(ferret)) ? acpReaders.usage.turns(ferret, since) : sessions.usage.turns(ferret, since),
    },
    conversations: sessions.conversations,
  };
}
