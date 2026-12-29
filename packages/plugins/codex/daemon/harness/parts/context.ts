/**
 * What every part of the Codex harness shares: the options it was built from and the few helpers more than one part
 * needs (the ferret's home, the settings now, the shared history pool). It holds no member of `Harness`: a member lives
 * in exactly one part, and `index.ts` composes the parts.
 */
import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import type {
  Harness,
  HarnessRuntimeSwitch,
  LaunchSpec,
  RunnerReplyPane,
  RuntimeSwitchPane,
} from '@ferretry/core-ferrets/contract';
import { LaunchRefusal, poolHomeHistory } from '@ferretry/core-ferrets/contract';
import type { SelectedComponents } from '@ferretry/plugin-runtimes/contract';
import { seconds } from '@ferretry/std';
import type { CodexCredentialLinks } from '../../lib/index.ts';
import {
  CODEX_HISTORY_ENTRIES,
  CODEX_HOOKS,
  CODEX_LAUNCH_SETTINGS,
  CODEX_POOL_SQLITE,
  CODEX_SETTINGS,
  type HarnessConfig,
  type HooksItem,
  type SettingsItem,
} from '../../../contract/index.ts';
import { dependsOnStore, itemsBeside } from '../../lib/one-pair.ts';
import { CodexRollouts } from '../../adapters/rollouts.ts';
import type { HarnessLocation, HarnessProbe, HarnessUpdateSubsystem } from '../../lib/update/index.ts';
import { type CodexLoginProvider, type LaunchStanding, unclearSentence } from '@ferretry/plugin-logins/contract';
import type { CodexProtocolThreads } from '../../../contract/protocol-route.ts';
import type { CodexEvent } from '../../lib/app-server/events.ts';
import type { CodexView } from '../../lib/app-server/view.ts';

export interface CodexHarnessOptions {
  /** Shared app-server connections; the global switch suppresses drafts without changing an explicit protocol launch. */
  readonly protocol?: {
    readonly threads: CodexProtocolThreads<CodexEvent, CodexView>;
    readonly liveReplies: () => boolean;
  };
  readonly kernel: Pick<KernelPorts, 'roots' | 'log' | 'clock' | 'redaction' | 'state'> &
    Partial<{
      readonly config: Pick<KernelPorts['config'], 'collection'>;
      /** Runs `codex queue` for `inject`; a composition without it hands nothing (every message is typed). */
      readonly spawn: Pick<KernelPorts['spawn'], 'run'>;
    }>;
  readonly permissionMode?: () => HarnessConfig['permissionMode'];
  /**
   * The ferrets whose CURRENT launch proves nothing: its record could not be committed (neither written nor cleared), or its
   * pane is being stopped (marked before the kill, because Ferrets publishes `stopped` only after it). Shared with the
   * daemon's `recordedLaunch`, which answers nothing for them until a later launch commits. Memory only: the storage that
   * failed cannot hold it. Absent: the harness keeps its own, which nothing reads.
   */
  readonly uncommitted?: Set<string>;
  /**
   * The settings components the launching runtime's profile selects (`selectedComponents`): only those items reach its
   * home, as v4's profile resolution gave `adaptProfile` only the resolved profile's. No runtime selects none.
   */
  readonly selected: (runtime: string | undefined) => Promise<SelectedComponents>;
  /** Whether the owner's own `~/.codex` history is offered to the conversation index (config `hostHistory`, default true). */
  readonly hostHistory?: () => boolean;
  /** The owner's own Codex home (`~/.codex`), which holds `sessions` and `session_index.jsonl`; the conversation index reads it in place. */
  readonly historyHome?: () => Promise<string | undefined>;
  readonly locate: () => Promise<HarnessLocation>;
  readonly probe: HarnessProbe;
  readonly update: HarnessUpdateSubsystem & { settled(): Promise<void> };
  /**
   * ONE masked capture of the ferret's pane for a pane draft (`docs/reply-streaming.md`), through Ferrets' harness seam so
   * the runner's own read guards apply; `undefined` when the ferret has no live pane to read. Absent: no draft is offered.
   */
  readonly replyPane?: (ferret: FerretId) => Promise<RunnerReplyPane | undefined>;
  /** Changing a running ferret's model, effort or fast mode (`Harness.runtimeSwitch`); absent: it cannot be switched live. */
  readonly runtimeSwitch?: (pane: RuntimeSwitchPane) => HarnessRuntimeSwitch;
  /**
   * Whether a launch on this model (absent: the default one) may carry the paid priority tier: the held catalog lists it
   * with a fast tier. Absent, nothing is verified and a launch never passes priority.
   */
  readonly fastVerified?: (model: string | undefined) => Promise<boolean>;
  /** The `fy` Ferretry's tools server runs as in every launch (default `fy`, found on the ferret's PATH). */
  readonly fyCommand?: string;
  /** Whether ANOTHER `fy` lies in a usual place besides the pane's own: only then a launch pins the pane's PATH over Codex's shell snapshot (`lib/pane-path.ts`). Absent or unsure: no. */
  readonly anotherFy?: { where(): Promise<string | undefined> };
  /** Whether the Codex program has its own bubblewrap beside it (`codex-resources/bwrap`): proved by a file look. Absent: no. */
  readonly bwrapBeside?: (executable: string) => Promise<boolean>;
  /**
   * The channel a launch on this runtime runs on, read FRESH at every start, resume and revive (`resolveChannel`, decision D1):
   * `protocol` runs an app-server in the pane with the TUI joined to it. Absent, or an answer that fails or is not one of the
   * two words: `typed`, today's launch, to the byte.
   */
  readonly channel?: (runtime: string | undefined) => Promise<'typed' | 'protocol'>;
  /**
   * The model provider and key a launch's LOGIN has of its own, read FRESH at every start, resume and revive from the template Logins
   * publishes (`LoginsApi.environmentTemplates`; `login` names it, else the runtime's own). `undefined`: none, a `withheld` template, or a
   * login that is not an environment login. A read that fails is the same as none and is said in the log, never refused. Absent: none.
   */
  readonly loginProvider?: (
    login: string | undefined,
    runtime: string | undefined,
  ) => Promise<CodexLoginProvider | undefined>;
  /**
   * Where the launch's login sends its key by itself, read fresh at every launch: what of the profile does not count beside it is left
   * out of the home and the command line (`lib/one-pair.ts`). Absent: nobody says, and nothing is left out.
   */
  readonly loginStanding?: (launch: {
    readonly login: string | undefined;
    readonly runtime: string | undefined;
  }) => Promise<LaunchStanding>;
  /** The ferret as Ferrets knows it, for the login it is on: what counts of the profile is compared on that one. No answer: nobody can compare. */
  readonly loginOf?: (ferret: FerretId) => Promise<{ readonly login?: string | undefined } | undefined>;
  /**
   * Whether the owner said yes to Ferretry's own report hooks (`lib/signal-hook.ts`), asked at every launch. Only a yes adds
   * them, together with the trust entry of exactly those four: Codex stops at "Hooks need review" on a hook nobody trusted,
   * before it takes the ferret's task, and hook trust is the owner's to give (docs/harness-dialogs.md). Absent: no yes is
   * held, and a launch carries none of them.
   */
  readonly signalHooksTrusted?: () => boolean;
}

export type CodexHarness = Harness & { readonly credentials: CodexCredentialLinks };

/** A ferret id is one plain name before it names a folder (the S45 grammar Claude Code's home uses too). */
export const PLAIN_FERRET = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** The helpers shared by the parts; built once per harness by `harnessContext`. */
export interface HarnessContext {
  readonly options: CodexHarnessOptions;
  readonly kernel: CodexHarnessOptions['kernel'];
  readonly locate: CodexHarnessOptions['locate'];
  readonly probe: CodexHarnessOptions['probe'];
  readonly update: CodexHarnessOptions['update'];
  /** The login each ferret's link was made from, as this daemon placed it (empty after a restart; a stop still clears). */
  readonly linked: Map<string, string | undefined>;
  readonly permissionModeNow: () => HarnessConfig['permissionMode'];
  /** The settings items (`config/codex/settings/`) the runtime's profile selects, now, without what does not count beside the login: what a home written now would merge. */
  readonly settingsNow: (runtime: string | undefined, login?: string) => Promise<ReadonlyMap<string, SettingsItem>>;
  /** Whether the owner's own `~/.codex` history may be read now: asked live, an unreadable setting counts as off. */
  readonly hostHistoryNow: () => boolean;
  /**
   * The hooks items (`config/codex/hooks/`) the runtime's profile selects, now, in the profile's layer order (the order
   * Runtimes merges their handlers into its `hooks.json`, so a reorder is a change): what it would render.
   */
  readonly hooksNow: (runtime: string | undefined) => Promise<readonly (readonly [string, HooksItem])[]>;
  readonly rollouts: CodexRollouts;
  /** The ferrets whose current launch proves nothing: its record could not be committed, or its pane is being stopped (`CodexHarnessOptions.uncommitted`). */
  readonly uncommitted: Set<string>;
  readonly say: (message: string) => void;
  readonly homeRoot: (ferret: FerretId) => RootHandle;
  readonly homeOf: (ferret: FerretId) => FencedPath;
  readonly ensureHome: (spec: LaunchSpec) => Promise<RootHandle>;
  readonly poolHistory: (ferret: FerretId) => Promise<string | undefined>;
  /**
   * The `CODEX_SQLITE_HOME` the ferret's running Codex was launched with: the choice its last launch RECORDED
   * (`CODEX_LAUNCH_SETTINGS`), read without changing anything. `undefined` when nothing is recorded (no launch record, a
   * record written before it held this, or one that cannot be read or placed): the caller then does not know it, and
   * says so.
   */
  readonly launchedSqliteHome: (ferret: FerretId) => Promise<string | undefined>;
}

/** One part of the harness: the members it owns, built from the shared context. */
export type HarnessPart<Members extends keyof CodexHarness> = (context: HarnessContext) => Pick<CodexHarness, Members>;

export function harnessContext(options: CodexHarnessOptions): HarnessContext {
  const { kernel, locate, probe, update } = options;
  const linked = new Map<string, string | undefined>();
  const permissionModeNow = (): HarnessConfig['permissionMode'] => options.permissionMode?.() ?? 'skip';
  const settingsNow = async (
    runtime: string | undefined,
    login?: string,
  ): Promise<ReadonlyMap<string, SettingsItem>> => {
    const all =
      (kernel.config?.collection(CODEX_SETTINGS as never) as ReadonlyMap<string, SettingsItem> | undefined) ??
      new Map();
    const { settings } = await options.selected(runtime);
    const chosen = new Map([...all].filter(([name]) => settings.has(name)));
    const standing = (await options.loginStanding?.({ login, runtime })) ?? { place: 'open' as const };
    if (standing.place === 'unclear' && dependsOnStore([...chosen.values()]))
      throw new LaunchRefusal(unclearSentence(standing.login));
    return itemsBeside(chosen, standing);
  };
  const hooksNow = async (runtime: string | undefined): Promise<readonly (readonly [string, HooksItem])[]> => {
    const all =
      (kernel.config?.collection(CODEX_HOOKS as never) as ReadonlyMap<string, HooksItem> | undefined) ?? new Map();
    const { hooks } = await options.selected(runtime);
    // The selected set keeps the profile's layer order; the collection's own order is not the order they merge in.
    return [...hooks].flatMap(name => {
      const item = all.get(name);
      return item === undefined ? [] : [[name, item] as const];
    });
  };
  const hostHistoryNow = (): boolean => {
    try {
      return options.hostHistory?.() ?? true;
    } catch {
      return false;
    }
  };
  const spawn = kernel.spawn;
  const realPath =
    spawn === undefined
      ? undefined
      : async (path: string): Promise<string | undefined> => {
          try {
            // `realpath` is one of the programs the manifest declares (`permissions.spawn`).
            const result = await spawn.run('realpath', [path], { timeout: seconds(10) });
            const resolved = result.exitCode === 0 ? result.stdout.trim() : '';
            return resolved === '' ? undefined : resolved;
          } catch {
            return undefined;
          }
        };
  const rollouts = new CodexRollouts(kernel, options.historyHome ?? (async () => undefined), hostHistoryNow, realPath);

  /**
   * The shared history pool for this ferret's home (docs/design/shared-history.md): each history entry becomes a link to
   * the plugin's one pool, an entry that was a real folder is moved in first, and the answer is the pool's `sqlite` folder
   * (Codex's database of conversations, `CODEX_SQLITE_HOME`) when `sessions` is pooled too. Never a reason to refuse a
   * launch when no leaf moved: the original history is used with one sentence. An interrupted merge refuses until retried.
   */
  /** Pooling is a convenience: saying so in the log can never fail a launch. */
  const say = (message: string): void => {
    try {
      kernel.log.warn(message);
    } catch {
      /* a composition without a log says nothing */
    }
  };
  const poolHistory = async (ferret: FerretId): Promise<string | undefined> => {
    const pooled = await poolHomeHistory({ roots: kernel.roots, ferret, entries: CODEX_HISTORY_ENTRIES });
    if (pooled.conflicts.length > 0)
      say(
        `Ferret ${ferret}: ${pooled.conflicts.length} file(s) it already had were kept in the pool's .conflicts folder because the shared pool already held a file of that name.`,
      );
    if (pooled.sentence !== undefined) say(pooled.sentence);
    // The database indexes the rollouts: shared only with the rollouts it indexes.
    if (!pooled.linked.includes('sessions')) return undefined;
    try {
      const pool = kernel.roots.historyPool();
      const sqlite = poolSqlite(pool);
      await pool.makeDirectory(sqlite, { mode: 0o700 });
      return sqlite;
    } catch {
      throw new LaunchRefusal(
        'The shared Codex history database could not be prepared, so this ferret was not started; start it again to retry.',
      );
    }
  };

  /** The ferret's own home handle: `state/codex/agent-homes/<ferret>` through this plugin's own root. */
  const homeRoot = (ferret: FerretId) => {
    if (!PLAIN_FERRET.test(ferret)) throw new Error('the ferret id must be one plain name');
    return kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
  };
  const homeOf = (ferret: FerretId): FencedPath => {
    const home = homeRoot(ferret).resolve('');
    if (!home.ok) throw new Error(`the ferret's Codex home could not be placed: ${home.error}`);
    return home.value;
  };
  /**
   * The ferret's home, made before anything is written through it or Codex is launched in it (as Claude Code does):
   * refused unless `spec.home` is exactly this plugin's home for the ferret, then created or narrowed to 0700 by the
   * kernel through the checked `agent-homes` folder, refused when a link or a file is at its name (S42).
   */
  const ensureHome = async (spec: LaunchSpec) => {
    const home = homeRoot(spec.ferret);
    if (homeOf(spec.ferret) !== spec.home) throw new Error("the launch home is not this ferret's Codex home");
    const homes = kernel.roots.root('agent-homes');
    const folder = homes.resolve(spec.ferret);
    if (!folder.ok) throw new Error(`the ferret's Codex home could not be placed: ${folder.error}`);
    await homes.ensurePrivateDirectory(folder.value);
    return home;
  };

  /**
   * A launch decides `CODEX_SQLITE_HOME` once and records it; every other program run against the ferret's Codex
   * (`codex queue`) must use the same databases, so it reads the decision here and never works it out again from the
   * home's links, which can disagree with what the launch did (a look at the home that failed mid-launch leaves the
   * ferret on its own database while a stale link says "pooled"). A queue written into a copy the TUI does not read is
   * never seen (16 Dec 2026, Codex 0.170.0: two messages "handed" and never delivered).
   */
  const launchedSqliteHome = async (ferret: FerretId): Promise<string | undefined> => {
    try {
      if (!PLAIN_FERRET.test(ferret)) return undefined;
      const recorded = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
      const chosen = recorded.ok ? recorded.value?.sqlite : undefined;
      if (chosen === undefined) return undefined;
      // The same two places the launch chose between: the pool's folder, or Codex's default, the ferret's own home.
      return chosen === 'own' ? homeOf(ferret) : poolSqlite(kernel.roots.historyPool());
    } catch {
      return undefined;
    }
  };

  return {
    options,
    kernel,
    locate,
    probe,
    update,
    linked,
    permissionModeNow,
    settingsNow,
    hooksNow,
    hostHistoryNow,
    rollouts,
    uncommitted: options.uncommitted ?? new Set<string>(),
    say,
    homeRoot,
    homeOf,
    ensureHome,
    poolHistory,
    launchedSqliteHome,
  };
}

/** The pool's SQLite folder (`CODEX_SQLITE_HOME`), or a throw when the pool cannot place it. */
function poolSqlite(pool: RootHandle): FencedPath {
  const sqlite = pool.resolve(CODEX_POOL_SQLITE);
  if (!sqlite.ok) throw new Error('the shared database path could not be placed');
  return sqlite.value;
}
