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

export function kiroHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  acp: () => AcpApi | undefined,
  install: typeof installRelease = installRelease,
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
   * `acp: true`: Kiro runs as `kiro-cli acp` over stdio on the ACP runner (no pane). The model and effort are its own `model` and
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
   * Kiro cannot be told a conversation id and its TUI never reports one, so a start records none; Ferrets then starts a NEW
   * conversation on a relaunch (README: Known gaps). A resume of an id somebody did record is `--resume-id <id>`.
   */
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'kiro') throw new LaunchRefusal('This launch is not for Kiro');
    const settings = config();
    if (settings.acp) return await launchAcp(spec, runner, env, resume);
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
    // A pane, unless the owner chose the ACP route (`acp: true`): then the ferret's record names the ACP runner.
    get runner() {
      return (config().acp ? 'acp' : undefined) as 'acp';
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
    prepareHome: spec => homes.prepareHome(spec, { acp: config().acp }),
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
    // `session/cancel` over ACP, never a key; a pane keeps naming no safe stop.
    get turnStop() {
      return (config().acp ? { key: 'Escape', safeWhenIdle: true } : undefined) as {
        key: 'Escape';
        safeWhenIdle: true;
      };
    },
    // The reply Kiro is writing now, from the ACP runner's memory; a pane has none (reply streaming).
    async replyDraft(ferret) {
      return config().acp ? acp()?.draft(ferret) : undefined;
    },
    // A message is a `session/prompt` over ACP; in a pane it is `unavailable`, so Conversation types it as always.
    inject: async (ferret, text) =>
      config().acp ? ((await acp()?.send(ferret, text)) ?? 'unavailable') : 'unavailable',
    // A pane's conversation store is a SQLite database that has not been captured, so nothing is read: empty answers, not guesses.
    // Over ACP the transcript is Ferretry's own `acp-v1` record of the session.
    transcript: {
      read: async (ferret, after, limit) => (config().acp ? await readers.transcript.read(ferret, after, limit) : []),
      follow: async function* (ferret, signal) {
        if (config().acp) yield* readers.transcript.follow(ferret, signal);
      },
      find: async (ferret, id) => (config().acp ? await readers.transcript.find(ferret, id) : undefined),
    },
    usage: { turns: async (ferret, since) => (config().acp ? await readers.usage.turns(ferret, since) : []) },
    conversations: { list: async () => [] },
  };
}
