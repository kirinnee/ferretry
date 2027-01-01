import { stripVTControlCharacters } from 'node:util';
import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  whichHarness,
  installedPinnedProgram,
  installPinnedProgram,
  type Harness,
  type HarnessInstallSource,
  type LaunchSpec,
  type RuntimeChannel,
  type AcpLaunch,
  type Runner,
  type RunSpec,
  type TailFileHarness,
} from '@ferretry/core-ferrets/contract';
import { acpDirectSwitch, acpHarnessReaders, acpTailFile, type AcpApi } from '@ferretry/plugin-acp/contract';
import { err, milliseconds, ok, seconds } from '@ferretry/std';
import { ANTIGRAVITY_RELEASE_HOST, HarnessConfigSchema, type HarnessConfig } from '../contract/index.ts';
import { ANTIGRAVITY_HOME_ENV, ANTIGRAVITY_SETTABLE_NAMES, isolatedCommand } from './lib/environment.ts';
import { antigravityProtocolFact, antigravityRunnerFor, HOST_LOGIN_LINKED } from './lib/channel.ts';
import { ANTIGRAVITY_FACTS, antigravityHomes } from './lib/home.ts';
import { antigravityModels, antigravityOptionNames, modelChoice, modelSlug } from './lib/models.ts';
import { ANTIGRAVITY_PROGRAM, ANTIGRAVITY_VERSION } from './lib/release.ts';
import { antigravityLoginEnded, antigravityScreen } from './lib/screen.ts';

/**
 * What `runnerFor` reads: the runtime's `channel` key and the machine's Live replies switch. Both are answers already held by
 * their owners (Runtimes' cached configuration, the Live replies hook), so the answer is quick; the harness still never waits on it past
 * {@link RUNNER_FOR_DEADLINE}.
 */
export interface AntigravityChannelSource {
  asked(runtime: string): Promise<RuntimeChannel | undefined>;
  liveOn(): boolean;
}

/** The longest `runnerFor` takes to answer: Ferrets holds the folder's launch lock while it asks (service.ts), so a slow source must not stall it. */
const RUNNER_FOR_DEADLINE = milliseconds(1_500);

/**
 * THE one sentence for "this Antigravity ferret is not signed in", whichever route it runs on: an ACP start is refused with it
 * (it never hangs waiting for a sign-in it has no terminal for), and a pane reports it through startFailure. It names the way in: the app, because Ferretry's own agy is on no PATH.
 */
export const ANTIGRAVITY_NOT_SIGNED_IN =
  'Antigravity is not signed in on this machine; press Sign in with Google in Settings › Logins, then start the ferret again.';

/**
 * What a ferret whose pane shows agy's own "not signed in" screen says: the person's sign-in on this computer is no longer good (a renewal
 * by another ferret may, or may not, have ended it: that is NOT KNOWN, README), and the ordinary sign-in button is the way back.
 */
export const ANTIGRAVITY_SIGNED_OUT = 'Antigravity is signed out on this computer. Sign in again.';

/** What agy answers to `--version` that this plugin can name: the first dotted number. */
const VERSION = /(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)/u;

export function antigravityHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  acp: () => AcpApi | undefined,
  install: typeof installPinnedProgram = installPinnedProgram,
  channel?: AntigravityChannelSource,
  /** Whether an ACP ferret can sign in through the host login link (`HOST_LOGIN_LINKED`); tests name it. */
  hostLoginLinked: boolean = HOST_LOGIN_LINKED,
  /**
   * The one true sign that this machine is signed in: agy's own `usage` command answered with a limit (it spends nothing and no file of
   * the person's home is opened). `yes` only then; every other answer is `unknown`, never `no` and never a guess of `yes`.
   */
  signedLook?: () => Promise<'yes' | 'unknown'>,
): Harness & TailFileHarness {
  const protocol = antigravityProtocolFact(hostLoginLinked);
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
   * A ferret created on the ACP runner (its record names `acp`; see `runnerFor`): agy runs as an ACP agent (`agy acp`, stdio) with no pane, a real transcript, and a
   * session id the runner records, so a relaunch RESUMES the conversation (`session/resume`, which agy offers and which replays
   * nothing). Its permission prompts arrive as ACP requests: `skip` lets the runner take the one-time allow, `auto` holds them for a
   * person. The model and its effort are agy's own `model` and `thought_level` options, set once the session exists. There is no pane
   * to sign in from, so a home with no agy token is refused in one sentence, before anything starts.
   */
  const launchAcp = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    const port = acp();
    if (port === undefined) throw new LaunchRefusal('The ACP runner is not available for Antigravity');
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    discovered = installed;
    // Ferrets prepared the home before calling start/resume; the credential capability is single-use.
    if (!(await homes.hasToken(spec.ferret))) throw new LaunchRefusal(ANTIGRAVITY_NOT_SIGNED_IN);
    // The runner starts only programs and variables a harness named: these, exactly.
    port.trust([installed.binary]);
    port.trustEnvironment(ANTIGRAVITY_SETTABLE_NAMES);
    const choice = spec.model === undefined ? undefined : modelChoice(spec.model, spec.effort);
    const acpLaunch: AcpLaunch = {
      // agy reads its MCP servers from the profile prepareHome writes (its ACP server declares no MCP transport of its own).
      mcpServers: [],
      resume: 'session/resume',
      permissions: config().permissionMode === 'skip' ? 'allow-once' : 'ask',
      // Said only after a try with the real agent (`agents-go-on.realworld.test.ts` holds the other makers' rows).
      runsOn: true,
      ...(choice === undefined ? {} : { config: choice }),
    };
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, ['acp']),
      cwd: spec.folder,
      env,
      harness: 'antigravity',
      acp: acpLaunch,
    };
    // A relaunch asks for `session/resume` first (agy offers it and it replays nothing), then `session/load` (which replays; the runner
    // drops the replay). agy answers both with an error for a session it no longer has (README: Known gaps): the relaunch then
    // starts a NEW conversation, as the pane route always did, and its new session id is the one recorded.
    const reopen = async (how: AcpLaunch['resume']) =>
      resume === undefined ? undefined : await runner.resume({ ...run, acp: { ...acpLaunch, resume: how } }, resume);
    const resumed = await reopen('session/resume');
    const loaded = resumed?.ok === false ? await reopen('session/load') : resumed;
    const reopened = loaded?.ok === true ? loaded : undefined;
    // agy may carry on a turn that was cut off by itself once the session is attached: cancel it (through the runner's own
    // stop, asked even when the agent looks idle, since the resumed turn may not have spoken yet), so the ferret starts idle.
    if (reopened !== undefined)
      await runner
        .stopTurn?.(reopened.value.handle, { key: 'Escape', whenIdle: true }, spec.ferret)
        .catch(() => undefined);
    const running = reopened ?? (await runner.start(run));
    if (!running.ok) return running;
    const harnessConversation = reopened === undefined ? await port.session(spec.ferret) : resume;
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };
  /**
   * The default: agy runs in a tmux pane. It cannot be told a conversation id and its pane never reports one, so a start records
   * none; Ferrets then starts a NEW conversation on every relaunch (README: Known gaps). A resume of an id somebody did record is
   * `--conversation <id>`.
   */
  const launchPane = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    const installed = await probe();
    if (installed === undefined) return err('unavailable' as const);
    discovered = installed;
    const args = [
      ...(config().permissionMode === 'skip' ? ['--dangerously-skip-permissions'] : []),
      ...(spec.model === undefined ? [] : ['--model', modelSlug(spec.model, spec.effort)]),
      ...(resume === undefined ? [] : ['--conversation', resume]),
    ];
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, args),
      cwd: spec.folder,
      env,
      harness: 'antigravity',
      screenReader: antigravityScreen,
      // The program's own file name: the pinned copy runs as `antigravity`, a PATH or configured one as whatever it is called.
      execChain: ['env', installed.binary.slice(installed.binary.lastIndexOf('/') + 1)],
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    return running.ok ? ok({ running: running.value }) : running;
  };
  /** Which route a launch takes is the ferret's own, never the live setting: the runner its record names (chosen once, at creation). */
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'antigravity') throw new LaunchRefusal('This launch is not for Antigravity');
    return runner.key === 'acp'
      ? await launchAcp(spec, runner, env, resume)
      : await launchPane(spec, runner, env, resume);
  };
  return {
    key: 'antigravity',
    // No static runner: a pane unless the runtime's `channel` resolves to the protocol (`runnerFor`, asked once at creation). Existing
    // ferrets keep the runner their record names, and every member below follows that, never the live setting.
    async runnerFor(runtime) {
      if (channel === undefined || runtime === undefined)
        return antigravityRunnerFor(undefined, protocol, channel?.liveOn() ?? true);
      const timer: { cancel?: () => void } = {};
      const late = new Promise<'late'>(resolve => {
        timer.cancel = kernel.clock.after(RUNNER_FOR_DEADLINE, () => resolve('late'));
      });
      try {
        const asked = await Promise.race([channel.asked(runtime), late]);
        // Core catches a failed read and stamps tmux with its fixed explanation; never silently guess a route.
        if (asked === 'late') throw new Error('The runtime channel could not be read in time');
        return antigravityRunnerFor(asked, protocol, channel.liveOn());
      } finally {
        timer.cancel?.();
      }
    },
    screenReader: antigravityScreen,
    startFailure: screen =>
      antigravityLoginEnded(stripVTControlCharacters(screen)) === undefined ? undefined : ANTIGRAVITY_SIGNED_OUT,
    facts: { ...ANTIGRAVITY_FACTS, protocol },
    stagesRelaunch: true,
    // No login kind: the sign-in is the machine's own (`runtime.signIn`), so nothing is accepted from Logins.
    accepts: [],
    runtime: {
      get binary() {
        return config().binary ?? 'agy';
      },
      signIn: 'machine',
      // No file of the person's own home is opened here (only Runtimes and Logins may: harnessFileGrant). The sign is agy's own `usage` command:
      // a limit it answers with means the machine is signed in. Without that answer the page cannot tell and says so.
      signedIn: async () => (signedLook === undefined ? 'unknown' : await signedLook()),
      homeEnv: ANTIGRAVITY_HOME_ENV,
      detect: discover,
      // No package manager here, on purpose: setup downloads the pinned tarball and runs nothing from it. It never signs in:
      // agy's own sign-in is the person's press (`signIn: 'machine'`).
      installer: {
        command: `download Antigravity ${ANTIGRAVITY_VERSION} from ${ANTIGRAVITY_RELEASE_HOST} (size and SHA-256 are checked first; the vendor's install script never runs)`,
        run: async onBytes => {
          // A program that does not report exactly the pinned version (a musl host, a wrong CPU) is checked as a CANDIDATE
          // and never promoted to the path discovery reads, so an earlier install survives and nothing wrong is found later.
          const done = await install(
            kernel,
            ANTIGRAVITY_PROGRAM,
            {
              accept: async candidate => (await versionOf(candidate))?.version === ANTIGRAVITY_VERSION,
              refusal: `The pinned Antigravity ${ANTIGRAVITY_VERSION} does not run on this machine.`,
            },
            onBytes,
          );
          return done.installed ? { installed: true } : done;
        },
      },
      models: async () => antigravityModels(),
    },
    asksFirst: () => config().permissionMode === 'auto',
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
        reason: 'Antigravity messages are typed into its pane by Ferrets; it has no documented send path of its own',
      };
    },
    // Named for EVERY ferret, never from the live setting: Ferrets reads it as a property, with no ferret to ask, so a setting-shaped
    // answer would give an ACP ferret no Stop once the setting is turned off. For an ACP ferret the runner turns the stop into
    // `session/cancel` (never a key); for a pane ferret it is Escape, pressed only while the pane shows work (`safeWhenIdle: false`),
    // where a pane agy had no Stop before (README: Known gaps).
    turnStop: { key: 'Escape', safeWhenIdle: false },
    // NO `inject`: Ferrets decides how a message is sent by whether the harness HAS one, so any `inject` would change every send to
    // a default pane ferret (it would be answered busy and queued, and a Retry at an idle pane refused). An ACP ferret needs none:
    // the ACP runner's own `deliver` and `queue` are `session/prompt`, held in its own queue while a turn runs.
    // The members below ask the ACP runner about THIS ferret: it answers only for a ferret it runs, so a pane ferret gets nothing
    // from them whatever the setting says (there is no draft and no transcript).
    // The reply agy is writing now, straight from the ACP runner's memory (reply streaming).
    async replyDraft(ferret) {
      return acp()?.draft(ferret);
    },
    // Over ACP the transcript is Ferretry's own `acp-v1` record of the session; a pane's conversation is not readable (empty answers, not guesses).
    // A pane ferret has no record file (and nothing else the Tail could read), so it has none here.
    tailFile: ferret => acpTailFile(acp(), ferret),
    // The model and its effort of a running ACP ferret are agy's own options (a pane ferret is restarted instead: no live agent here).
    directSwitch: acpDirectSwitch(acp, antigravityOptionNames),
    ...acpHarnessReaders(kernel, acp),
    // agy's own conversations live in each ferret's private home; none is the owner's own history to import.
    conversations: { list: async () => [] },
  };
}
