import type { FencedPath, FerretId, KernelPorts } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  whichHarness,
  type Harness,
  type LaunchSpec,
  type Runner,
  type TailFileHarness,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import { acpDirectSwitch, acpHarnessReaders, acpTailFile, type AcpApi } from '@ferretry/plugin-acp/contract';
import {
  type ToolLoginCredential,
  toolLoginMissing,
  toolLoginSignedOut,
  toolLoginUnknown,
} from '@ferretry/plugin-logins/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { err, ok, seconds } from '@ferretry/std';
import { HarnessConfigSchema, KIRO_SESSION_ID, type HarnessConfig } from '../contract/index.ts';
import {
  isolatedCommand,
  isolatedProcessEnvironment,
  KIRO_ACCOUNT_DATA,
  KIRO_HOME_ENV,
  KIRO_SETTABLE_NAMES,
  type KiroSpends,
  SPENDS_KEY,
} from './lib/environment.ts';
import { KIRO_FACTS, kiroHomes } from './lib/home.ts';
import { installedProgram, installRelease } from './lib/install.ts';
import { KIRO_EFFORTS, KIRO_MODEL, kiroModels } from './lib/models.ts';
import { KIRO_VERSION } from './lib/release.ts';
import { kiroScreen, kiroStartFailure } from './lib/screen.ts';
import { hostDataHomeOf, KIRO_KEY_UNCHECKED, KIRO_NO_SIGN_IN, signInDataHomeOf } from './lib/sign-in.ts';
import { dropSignIn, linkSignIn } from './lib/sign-in-link.ts';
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

export const KIRO_NEEDS_REPO_GATE =
  'Kiro needs repository-files approval; leave Simple mode, enable the MCP plugin, and try again.';

/** How long a sign-in that ended well answers the setup's quick look by itself. */
const JUST_SIGNED_IN_MS = 10_000;

/** This computer's own Kiro sign-in, as the harness and the sign-in from the app ask about it. */
export interface KiroMachineSignIn {
  readonly signedInOnHost: () => Promise<boolean>;
  /** Kiro's own yes or no whatever ferrets spend now, asked once however many ask at a time; `unknown`: it could not say in time. */
  readonly lookAtSignIn: () => Promise<'yes' | 'no' | 'unknown'>;
  /** The same, asked NOW and never joined to a look that began earlier: what a sign-in that just ended needs. */
  readonly askSignedIn: () => Promise<'yes' | 'no' | 'unknown'>;
  /** A sign-in ended well: the setup's next quick look needs no Kiro for it (a slow computer is not in time). */
  readonly noteSignedIn: () => void;
  /** Kiro's own yes or no about an own account, by its id; never this computer's sign-in instead. */
  readonly askAccount: (account: string) => Promise<'yes' | 'no' | 'unknown'>;
  /** What Kiro said of it last, nothing run for this answer; never asked yet: it is asked now, for the next one who looks. */
  readonly accountSaid: (account: string) => 'yes' | 'no' | 'unknown' | undefined;
  /** The fixed names a `kiro-cli` that makes a sign-in runs with, this computer's or an own account's; its folders are made first. */
  readonly signInEnvironment: (account?: string) => Promise<Readonly<Record<string, string>>>;
  /** The account goes away: what was said of it is forgotten, and the folders it was asked and signed in from go too. */
  readonly forgetAccount: (account: string) => Promise<void>;
  /** The ferret ended: nothing in its folder leads to an own account any more. */
  readonly releaseHome: (ferret: FerretId, ended: () => Promise<boolean>) => Promise<void>;
}

/** Logins' door to an own account's sign-in, as Kiro is handed it. */
type OwnAccounts = (account: string) => Promise<ToolLoginCredential>;

export function kiroHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  acp: () => AcpApi | undefined,
  runtimes: () => RuntimesApi | undefined,
  install: typeof installRelease = installRelease,
  repoFilesAvailable: () => boolean = () => false,
  ownAccounts: OwnAccounts = async account => err(toolLoginMissing('Kiro', account)),
): Harness & TailFileHarness & KiroMachineSignIn {
  const homes = kiroHomes(kernel);
  const sessions = sessionStore(kernel);
  const readers = acpHarnessReaders(kernel, acp);
  /** Where the program is; nothing is run. */
  const locate = async (): Promise<string | undefined> => {
    const placed = HarnessConfigSchema.parse(config()).binary ?? (await installedProgram(kernel));
    if (placed !== undefined) return placed;
    const found = await whichHarness(kernel, 'kiro-cli');
    return found?.startsWith('/') === true ? found : undefined;
  };
  const probe = async () => {
    const binary = await locate();
    if (binary === undefined) return undefined;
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
  /** The host data folder of this machine's own sign-in, or `undefined` while the owner has not allowed ferrets to spend it. */
  const hostData = () => hostDataHomeOf(config(), kernel.paths.home());
  /**
   * What THIS launch spends, by what Ferrets handed it and never by a setting that another ferret moved: a sign-in file is an own account's;
   * no login at all is this machine's own sign-in; any other login is its key.
   */
  const spendsOf = (spec: LaunchSpec): KiroSpends => {
    if (spec.credential !== undefined) return { kind: 'own' };
    const data = spec.login === undefined ? hostData() : undefined;
    return data === undefined ? SPENDS_KEY : { kind: 'host', data };
  };
  /**
   * Whether kiro-cli itself says this machine is signed in, asked the way a ferret will run: the same private HOME and KIRO_HOME,
   * and the host's data folder. Only the exit code is read — `kiro-cli whoami` prints the account, and that is never looked at,
   * stored or logged. Any failure to ask (no program, a home that cannot be placed, a timeout) is "not signed in".
   */
  const signedInOnHost = async (): Promise<boolean> => {
    const data = hostData();
    return data !== undefined && (await askWhoami(data, 15, (await probe())?.binary)) === 'yes';
  };
  /** The private folders a `kiro-cli` that is no ferret's runs in, with the sign-in it is asked about. */
  const probeEnvironment = async (
    spends: KiroSpends,
    folder = 'probe',
  ): Promise<{ readonly cwd: FencedPath; readonly env: Readonly<Record<string, string>> }> => {
    const root = kernel.roots.root('agent-homes');
    const at = root.resolve(folder);
    if (!at.ok) throw new Error('The private Kiro folder could not be placed');
    await root.ensurePrivateDirectory(at.value);
    for (const name of Object.values(KIRO_HOME_ENV)) {
      const inside = root.resolve(`${folder}/${name}`);
      if (inside.ok) await root.makeDirectory(inside.value, { mode: 0o700 });
    }
    return { cwd: at.value, env: isolatedProcessEnvironment(at.value, spends) };
  };
  /**
   * The folders for one own account: its sign-in file is linked in anew, so what Kiro is asked about is this account and no other. A
   * sign-in has a folder beside the one for a look, so that a look never takes the link away under it.
   */
  const accountFolder = (account: string, use: 'look' | 'sign-in') => `account.${account}.${use}`;
  const accountEnvironment = async (account: string, use: 'look' | 'sign-in') => {
    const lent = await ownAccounts(account);
    if (!lent.ok) throw new LaunchRefusal(lent.error);
    const folder = accountFolder(account, use);
    const prepared = await probeEnvironment({ kind: 'own' }, folder);
    await linkSignIn(kernel, { folder: `${folder}/${KIRO_ACCOUNT_DATA}` }, lent.value);
    return prepared;
  };
  const askWhoami = async (
    data: string,
    limit: number,
    binary: string | undefined,
  ): Promise<'yes' | 'no' | 'unknown'> =>
    await whoami(async () => await probeEnvironment({ kind: 'host', data }), limit, binary);
  const whoami = async (
    place: () => ReturnType<typeof probeEnvironment>,
    limit: number,
    binary: string | undefined,
  ): Promise<'yes' | 'no' | 'unknown'> => {
    try {
      if (binary === undefined) return 'unknown';
      const asked = await kernel.spawn.run(binary, ['whoami'], {
        ...(await place()),
        sealed: true,
        timeout: seconds(limit),
        // Exit code only: `whoami` prints the signed-in account, so its streams are ignored at spawn and never enter this process.
        discardOutput: true,
      });
      // Measured on 3.11.1: 0 signed in, 1 not. Anything else (a signal, another code) is no answer.
      return asked.exitCode === 0 ? 'yes' : asked.exitCode === 1 ? 'no' : 'unknown';
    } catch {
      return 'unknown';
    }
  };
  let looking: Promise<'yes' | 'no' | 'unknown'> | undefined;
  // Its version is not asked first: that would start Kiro twice, and a page waits for this.
  const askSignedIn = async () =>
    await askWhoami(signInDataHomeOf(config(), kernel.paths.home()), 5, await locate().catch(() => undefined));
  const lookAtSignIn = (): Promise<'yes' | 'no' | 'unknown'> => {
    looking ??= askSignedIn().finally(() => {
      looking = undefined;
    });
    return looking;
  };
  let signedInUntil = 0;
  const noteSignedIn = (): void => {
    signedInUntil = kernel.clock.nowMs() + JUST_SIGNED_IN_MS;
  };
  const signInEnvironment = async (account?: string) =>
    (account === undefined
      ? await probeEnvironment({ kind: 'host', data: signInDataHomeOf(config(), kernel.paths.home()) })
      : await accountEnvironment(account, 'sign-in')
    ).env;
  /** One look at an account at a time: each makes the link of its folder anew. */
  const accountLooks = new Map<string, Promise<'yes' | 'no' | 'unknown'>>();
  /** The look that waits for the one that runs: everybody who asks meanwhile takes its answer, so many askers never queue up many Kiros. */
  const nextLooks = new Map<string, Promise<'yes' | 'no' | 'unknown'>>();
  /** One word for each account asked about; the accounts of a computer are a handful. */
  const accountAnswers = new Map<string, 'yes' | 'no' | 'unknown'>();
  const accountSaid = (account: string) => {
    if (!accountAnswers.has(account) && !accountLooks.has(account)) void askAccount(account);
    return accountAnswers.get(account);
  };
  const askAccount = async (account: string): Promise<'yes' | 'no' | 'unknown'> => {
    const waiting = nextLooks.get(account);
    if (waiting !== undefined) return await waiting;
    const running = accountLooks.get(account);
    if (running === undefined) return await lookAtAccount(account);
    const next = running
      .catch(() => undefined)
      .then(async () => {
        nextLooks.delete(account);
        return await lookAtAccount(account);
      });
    nextLooks.set(account, next);
    return await next;
  };
  const lookAtAccount = async (account: string): Promise<'yes' | 'no' | 'unknown'> => {
    const look = (async () =>
      await whoami(async () => await accountEnvironment(account, 'look'), 15, await locate().catch(() => undefined)))();
    accountLooks.set(account, look);
    try {
      const answer = await look;
      accountAnswers.set(account, answer);
      return answer;
    } finally {
      if (accountLooks.get(account) === look) accountLooks.delete(account);
    }
  };
  const forgetAccount = async (account: string): Promise<void> => {
    await (nextLooks.get(account) ?? accountLooks.get(account))?.catch(() => undefined);
    accountAnswers.delete(account);
    const root = kernel.roots.root('agent-homes');
    for (const use of ['look', 'sign-in'] as const) {
      const at = root.resolve(accountFolder(account, use));
      if (at.ok && (await root.lstat(at.value)) !== undefined) await root.remove(at.value);
    }
  };
  /**
   * The last word before Kiro runs. A start was already allowed by `start.decide`, but a sign-in can end in between: it is asked again, and a
   * launch that finds none is refused by the account's name; it never goes on with another one.
   */
  const assertSignedIn = async (spec: LaunchSpec, spends: KiroSpends, binary: string): Promise<void> => {
    if (spends.kind === 'host' && !(await signedInOnHost())) throw new LaunchRefusal(KIRO_NO_SIGN_IN);
    if (spends.kind === 'own') {
      const account = spec.login ?? '';
      const answer = await askAccount(account);
      if (answer !== 'yes')
        throw new LaunchRefusal((answer === 'no' ? toolLoginSignedOut : toolLoginUnknown)('Kiro', account));
    }
    if (
      spends.kind === 'key' &&
      (await dropSignIn(kernel, spec.ferret, async data => await askWhoami(data, 15, binary)).catch(() => {
        throw new LaunchRefusal(KIRO_KEY_UNCHECKED);
      }))
    )
      kernel.log.warn('a browser sign-in was taken out of the folder of a Kiro ferret that spends a key', {
        ferret: spec.ferret,
      });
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
    const spends = spendsOf(spec);
    await assertSignedIn(spec, spends, installed.binary);
    port.trust([installed.binary]);
    port.trustEnvironment(KIRO_SETTABLE_NAMES);
    await homes.prepareHome(spec, { acp: true });
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, ['acp'], spends),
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
    const spends = spendsOf(spec);
    await assertSignedIn(spec, spends, installed.binary);
    await homes.prepareHome(spec);
    // Kiro's TUI never reports its session id: note what THIS launch will be in before it starts, and make that the ferret's
    // binding only once the runner says it started (a start that fails leaves the history the ferret already had).
    const binding = await sessions.prepare(spec.ferret, spec.folder, resume);
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, installed.binary, args, spends),
      cwd: spec.folder,
      env,
      harness: 'kiro',
      screenReader: kiroScreen,
      execChain: ['env', 'kiro-cli'],
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    await sessions.commit(spec.ferret, binding);
    return ok({ running: running.value });
  };
  const onAcp = async (ferret: FerretId): Promise<boolean> => acp() !== undefined && !(await sessions.bound(ferret));
  const reader = async (ferret: FerretId) => ((await onAcp(ferret)) ? readers.transcript : sessions.transcript);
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
    // Of Logins it takes API keys, whatever else is allowed: with `signIn: host` the machine's own sign-in is one more choice at a runtime
    // (no login record), and an own account is another; the app makes both through `daemon/lib/sign-in-flow.ts`.
    accepts: ['api-key'],
    signedInOnHost,
    lookAtSignIn,
    askSignedIn,
    askAccount,
    accountSaid,
    forgetAccount,
    noteSignedIn,
    signInEnvironment,
    runtime: {
      // Kiro's own panel signs in (its `sign-in` panel in the `settings` slot), whichever of the two ferrets spend now.
      ownSignIn: true,
      signedIn: async () => (kernel.clock.nowMs() < signedInUntil ? 'yes' : await lookAtSignIn()),
      get binary() {
        return config().binary ?? 'kiro-cli';
      },
      // `signIn: host`: kiro-cli's own sign-in, once per machine, so a runtime of it names no login record; several runtimes may use it.
      get signIn() {
        return config().signIn === 'host' ? ('machine' as const) : undefined;
      },
      homeEnv: KIRO_HOME_ENV,
      detect: discover,
      // No package manager here, on purpose: the npm package named `kiro-cli` is an unrelated placeholder. Setup installs the
      // vendor's pinned release instead.
      installer: {
        command: `download Kiro ${KIRO_VERSION} from its official release (size and SHA-256 are checked first)`,
        run: async onBytes => await install(kernel, undefined, onBytes),
      },
      models: async () => kiroModels(),
    },
    discover,
    homeFor: homes.homeFor,
    releaseHome: homes.release,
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
    // The members below follow the route the ferret's record is on. A pane launch commits a binding to Kiro's own saved conversation
    // (`launch.json`), so a bound ferret reads `messages.jsonl` (no draft, no usage: the pane reports none). A ferret with no binding
    // is on the ACP runner (a pane launch always binds once it has started): its transcript is Ferretry's own `acp-v1` record and its
    // draft the runner's memory. With no ACP runner on this daemon every ferret reads as a pane ferret.
    replyDraft: async ferret => ((await onAcp(ferret)) ? acp()?.draft(ferret) : undefined),
    // The file the Tail's roster reads, by the ferret's own route and never both: the runner's record over ACP, the session's own
    // in a pane. NOT `transcriptStamp`: that would also hand today's live readout (turn watch, live activity,
    // transcript-changed) a file it does not read for Kiro.
    tailFile: async ferret => {
      if (await onAcp(ferret)) return await acpTailFile(acp(), ferret);
      const stamp = await sessions.stamp(ferret);
      return stamp === undefined ? undefined : { file: stamp.file };
    },
    transcript: {
      read: async (ferret, after, limit) => await (await reader(ferret)).read(ferret, after, limit),
      find: async (ferret, id) => await (await reader(ferret)).find(ferret, id),
      async *follow(ferret, signal) {
        yield* (await reader(ferret)).follow(ferret, signal);
      },
    },
    usage: {
      turns: async (ferret, since) => ((await onAcp(ferret)) ? await readers.usage.turns(ferret, since) : []),
    },
    // The model and effort of a running ACP ferret are Kiro's own `model` and `effortLevel` options (a pane ferret is restarted instead).
    directSwitch: acpDirectSwitch(acp, {
      to: ({ model, effort }) => ({
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effortLevel: effort }),
      }),
      from: confirmed => ({
        ...(confirmed.model === undefined ? {} : { model: confirmed.model }),
        ...(confirmed.effortLevel === undefined ? {} : { effort: confirmed.effortLevel }),
      }),
    }),
    conversations: { list: async () => [] },
  };
}
