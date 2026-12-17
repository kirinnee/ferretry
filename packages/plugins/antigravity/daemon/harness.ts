import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  whichHarness,
  installedPinnedProgram,
  installPinnedProgram,
  type Harness,
  type HarnessInstallSource,
  type LaunchSpec,
  type Runner,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import { acpHarnessReaders, type AcpApi } from '@ferretry/plugin-acp/contract';
import { err, ok, seconds } from '@ferretry/std';
import { ANTIGRAVITY_RELEASE_HOST, HarnessConfigSchema, type HarnessConfig } from '../contract/index.ts';
import { ANTIGRAVITY_HOME_ENV, ANTIGRAVITY_SETTABLE_NAMES, isolatedCommand } from './lib/environment.ts';
import { ANTIGRAVITY_FACTS, antigravityHomes } from './lib/home.ts';
import { antigravityModels, modelChoice } from './lib/models.ts';
import { ANTIGRAVITY_PROGRAM, ANTIGRAVITY_VERSION } from './lib/release.ts';

/** What agy answers to `--version` that this plugin can name: the first dotted number. */
const VERSION = /(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)/u;

export function antigravityHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  acp: () => AcpApi | undefined,
  install: typeof installPinnedProgram = installPinnedProgram,
): Harness {
  const homes = antigravityHomes(kernel);
  /** The version `binary --version` prints, or `undefined` when it is not a working agy (a missing path is "not installed", not a failure). */
  const versionOf = async (binary: string) => {
    const root = kernel.roots.root('agent-homes');
    const at = root.resolve('probe');
    if (!at.ok) return undefined;
    await root.ensurePrivateDirectory(at.value);
    // A configured path that no longer exists makes the spawn throw (ENOENT): that is "not installed", not a failure.
    const version = await kernel.spawn
      .run(binary, ['--version'], {
        env: { HOME: `${at.value}`, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
        cwd: at.value,
        sealed: true,
        timeout: seconds(5),
      })
      .catch(() => undefined);
    if (version === undefined) return undefined;
    const match = VERSION.exec(version.stdout);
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
    const pinned = await installedPinnedProgram(kernel, ANTIGRAVITY_PROGRAM);
    const managed = pinned === undefined ? undefined : await versionOf(pinned);
    if (managed?.version === ANTIGRAVITY_VERSION) return { ...managed, source: 'pinned' };
    const found = await whichHarness(kernel, 'agy');
    if (found === undefined || !found.startsWith('/')) return undefined;
    const onPath = await versionOf(found);
    return onPath === undefined ? undefined : { ...onPath, source: 'path' };
  };
  let discovered: Awaited<ReturnType<typeof probe>>;
  const discover = async () => {
    discovered = await probe();
    return discovered === undefined
      ? {
          found: false as const,
          reason: 'Install it yourself: antigravity.google/download · needs a Google sign-in',
        }
      : { found: true as const, ...discovered };
  };
  /**
   * agy runs as an ACP agent (`agy acp`, stdio) on the ACP runner: no pane, a real transcript, and a session id the runner
   * records, so a relaunch RESUMES the conversation (`session/resume`, which agy offers and which replays nothing). Its
   * permission prompts arrive as ACP requests: `skip` lets the runner take the one-time allow, `auto` holds them for a person.
   * The model and its effort are agy's own `model` and `thought_level` options, set once the session exists.
   */
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'antigravity') throw new LaunchRefusal('This launch is not for Antigravity');
    const port = acp();
    if (port === undefined) throw new LaunchRefusal('The ACP runner is not available for Antigravity');
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    discovered = installed;
    // The runner starts only programs and variables a harness named: these, exactly.
    port.trust([installed.binary]);
    port.trustEnvironment(ANTIGRAVITY_SETTABLE_NAMES);
    await homes.prepareHome(spec);
    const choice = spec.model === undefined ? undefined : modelChoice(spec.model, spec.effort);
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, ['acp']),
      cwd: spec.folder,
      env,
      harness: 'antigravity',
      acp: {
        // agy reads its MCP servers from the profile prepareHome writes (its ACP server declares no MCP transport of its own).
        mcpServers: [],
        resume: 'session/resume',
        permissions: config().permissionMode === 'skip' ? 'allow-once' : 'ask',
        ...(choice === undefined ? {} : { config: choice }),
      },
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    const harnessConversation = resume ?? (await port.session(spec.ferret));
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };
  return {
    key: 'antigravity',
    // No pane: the ferret runs on the ACP runner, reached through its record's `runner`.
    runner: 'acp',
    facts: ANTIGRAVITY_FACTS,
    stagesRelaunch: true,
    // No login kind: the sign-in is the machine's own (`runtime.signIn`), so nothing is accepted from Logins.
    accepts: [],
    runtime: {
      get binary() {
        return config().binary ?? 'agy';
      },
      signIn: 'machine',
      homeEnv: ANTIGRAVITY_HOME_ENV,
      detect: discover,
      // No package manager here, on purpose: setup downloads the pinned tarball and runs nothing from it. It never signs in:
      // agy's own sign-in is the person's press (`signIn: 'machine'`).
      installer: {
        command: `download Antigravity ${ANTIGRAVITY_VERSION} from ${ANTIGRAVITY_RELEASE_HOST} (size and SHA-256 are checked first; the vendor's install script never runs)`,
        run: async () => {
          // A program that does not report exactly the pinned version (a musl host, a wrong CPU) is checked as a CANDIDATE
          // and never promoted to the path discovery reads, so an earlier install survives and nothing wrong is found later.
          const done = await install(kernel, ANTIGRAVITY_PROGRAM, {
            accept: async candidate => (await versionOf(candidate))?.version === ANTIGRAVITY_VERSION,
            refusal: `The pinned Antigravity ${ANTIGRAVITY_VERSION} does not run on this machine.`,
          });
          return done.installed ? { installed: true } : done;
        },
      },
      models: async () => antigravityModels(),
    },
    discover,
    homeFor: homes.homeFor,
    prepareHome: homes.prepareHome,
    start: (spec, runner, env) => launch(spec, runner, env),
    resume: (spec, runner, env, conversation) => launch(spec, runner, env, conversation),
    async stop(ferret, handle, runner, how) {
      await runner.stop(handle, how, ferret);
    },
    async deliver(_ferret, _handle, message) {
      return {
        status: 'refused',
        id: message.id,
        reason: 'Antigravity messages are sent over its ACP session, not typed',
      };
    },
    // `session/cancel`, never a key: the contract's closed stop only has to exist, the ACP runner presses nothing.
    turnStop: { key: 'Escape', safeWhenIdle: true },
    // A message is a `session/prompt`: held in the runner's own queue while a turn runs.
    inject: async (ferret, text) => (await acp()?.send(ferret, text)) ?? 'unavailable',
    // The reply agy is writing now, straight from the ACP runner's memory (reply streaming).
    async replyDraft(ferret) {
      return acp()?.draft(ferret);
    },
    ...acpHarnessReaders(kernel, acp),
    // agy's own conversations live in each ferret's private home; none is the owner's own history to import.
    conversations: { list: async () => [] },
  };
}
