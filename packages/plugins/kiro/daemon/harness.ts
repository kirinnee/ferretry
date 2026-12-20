import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  whichHarness,
  type Harness,
  type LaunchSpec,
  type Runner,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import { acpHarnessReaders, type AcpApi } from '@ferretry/plugin-acp/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { err, ok, seconds } from '@ferretry/std';
import { HarnessConfigSchema, KIRO_SESSION_ID, type HarnessConfig } from '../contract/index.ts';
import { isolatedCommand, KIRO_HOME_ENV, KIRO_SETTABLE_NAMES } from './lib/environment.ts';
import { KIRO_FACTS, kiroHomes } from './lib/home.ts';
import { installedProgram, installRelease } from './lib/install.ts';
import { KIRO_EFFORTS, KIRO_MODEL, kiroModels } from './lib/models.ts';
import { KIRO_VERSION } from './lib/release.ts';
import { kiroScreen, kiroStartFailure } from './lib/screen.ts';

/** `kiro-cli --version` prints `kiro-cli 3.8.1` (measured). The program name is required: the npm squatter prints nothing like it. */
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

export const KIRO_NEEDS_REPO_GATE =
  'Kiro needs repository-files approval; leave Simple mode, enable the MCP plugin, and try again.';

export function kiroHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  acp: () => AcpApi | undefined,
  runtimes: () => RuntimesApi | undefined,
  install: typeof installRelease = installRelease,
  repoFilesAvailable: () => boolean = () => false,
): Harness {
  const homes = kiroHomes(kernel);
  const readers = acpHarnessReaders(kernel, acp);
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
  /**
   * The ACP route (the runtime's channel is `protocol`): Kiro runs as `kiro-cli acp` over stdio on the ACP runner (no pane). The model and effort are its own `model` and
   * `effortLevel` config options, set once the session exists; permissions are ACP requests (`skip` takes the one-time allow,
   * `auto` holds each for a person); a relaunch restores the recorded session with `session/load` (the runner drops the replay).
   * Only ever run against fixtures: no Kiro is installed where this was built.
   */
  const launchAcp = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    const port = acp();
    if (port === undefined) throw new LaunchRefusal('The ACP runner is not available for Kiro');
    if (spec.effort !== undefined && !(KIRO_EFFORTS as readonly string[]).includes(spec.effort))
      throw new LaunchRefusal('Kiro takes the effort levels low, medium, high, xhigh or max');
    if (spec.model !== undefined && !KIRO_MODEL.test(spec.model))
      throw new LaunchRefusal('Choose a Kiro model by its plain id');
    if (resume !== undefined && !KIRO_SESSION_ID.test(resume))
      throw new LaunchRefusal('The Kiro session to resume is not a valid session ID');
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    port.trust([installed.binary]);
    port.trustEnvironment(KIRO_SETTABLE_NAMES);
    await homes.prepareHome(spec, { acp: true });
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, ['acp']),
      cwd: spec.folder,
      env,
      harness: 'kiro',
      acp: {
        // Kiro reads its MCP servers from the profile prepareHome writes.
        mcpServers: [],
        resume: 'session/load',
        permissions: config().permissionMode === 'skip' ? 'allow-once' : 'ask',
        ...(spec.model === undefined && spec.effort === undefined
          ? {}
          : {
              config: {
                ...(spec.model === undefined ? {} : { model: spec.model }),
                ...(spec.effort === undefined ? {} : { effortLevel: spec.effort }),
              },
            }),
      },
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    const harnessConversation = resume ?? (await port.session(spec.ferret));
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };
  /**
   * Which route a launch takes is the ferret's own, never the live setting: the runner its record names (chosen once, at creation).
   * Kiro cannot be told a conversation id and its TUI never reports one, so a pane start records none; Ferrets then starts a NEW
   * conversation on a relaunch (README: Known gaps). A resume of an id somebody did record is `--resume-id <id>`.
   */
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (!repoFilesAvailable()) throw new LaunchRefusal(KIRO_NEEDS_REPO_GATE);
    if (spec.harness !== 'kiro') throw new LaunchRefusal('This launch is not for Kiro');
    const settings = config();
    if (runner.key === 'acp') return await launchAcp(spec, runner, env, resume);
    const args = kiroArguments({
      permissionMode: settings.permissionMode,
      trustWorkspace: settings.trustWorkspace,
      ...(spec.model === undefined ? {} : { model: spec.model }),
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      ...(resume === undefined ? {} : { resume }),
    });
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    await homes.prepareHome(spec);
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, args),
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
    // A pane, unless the runtime's channel resolved to the protocol: then a NEW ferret's record names the ACP runner (asked once, at
    // creation). Existing ferrets keep the runner their record names, and every member below follows that, never the runtime again.
    // There is no static `runner`: a pane is the answer whenever this has none.
    async runnerFor(runtime) {
      if (runtime === undefined || acp() === undefined) return undefined;
      // Runtimes' own answer (`resolveChannel` over the runtime's `channel`, this harness's `facts.protocol` and the Live replies
      // switch), never a second copy of that table here. A runtime the list does not name has no answer, so it is a pane.
      const view = (await runtimes()?.catalog())?.find(candidate => candidate.name === runtime);
      // ACP cannot express an untrusted workspace. Only an explicit protocol request may override the pane default.
      if (config().trustWorkspace !== true && view?.channel?.asked !== 'protocol') return undefined;
      return view?.channel?.resolved === 'protocol' ? 'acp' : undefined;
    },
    screenReader: kiroScreen,
    facts: KIRO_FACTS,
    stagesRelaunch: true,
    // A Kiro API key is the one sign-in a ferret gets (a Kiro API-key login); Kiro's own browser sign-in is never driven.
    accepts: ['api-key'],
    runtime: {
      get binary() {
        return config().binary ?? 'kiro-cli';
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
    // A launch writes the home again for its own route (`launchAcp` asks for the ACP engine setting), so this one is the pane's.
    prepareHome: spec => homes.prepareHome(spec),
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
    // Named for EVERY ferret, never from the live setting: Ferrets reads it as a property, with no ferret to ask, so a setting-shaped
    // answer would give an ACP ferret no Stop once the setting is turned off. For an ACP ferret the runner turns the stop into
    // `session/cancel` (never a key); for a pane ferret it is Escape, pressed only while the pane shows work (`safeWhenIdle: false`),
    // where a pane Kiro had no Stop before (README: Known gaps).
    turnStop: { key: 'Escape', safeWhenIdle: false },
    // NO `inject`: Ferrets decides how a message is sent by whether the harness HAS one, so any `inject` would change every send to
    // a default pane ferret. An ACP ferret needs none: the ACP runner's own `deliver` and `queue` are `session/prompt`.
    // The members below ask the ACP runner about THIS ferret: it answers only for a ferret it runs, so a pane ferret gets nothing
    // from them whatever the setting says (there is no draft, and its conversation store is a SQLite database that has not been
    // captured: empty answers, not guesses). Over ACP the transcript is Ferretry's own `acp-v1` record.
    async replyDraft(ferret) {
      return acp()?.draft(ferret);
    },
    ...readers,
    conversations: { list: async () => [] },
  };
}
