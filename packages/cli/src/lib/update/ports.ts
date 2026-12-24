import type { DaemonUpdateView, InstallFacts, LatestRelease } from '@ferretry/plugin-updates/contract';
import type { InstalledDaemonBinary } from './machine.ts';
import type { CommandOutcome } from './machine.ts';
import type { UpdateObserver } from './activity.ts';

/**
 * The facts `classifyInstallMethod` reads, gathered from this host for one daemon executable.
 *
 * Total: a fact that cannot be read (no `nix`, no `dpkg`) is simply absent, never a failure, because
 * the only thing riding on it is which sentence a person is shown.
 */
export interface IInstallFactsPort {
  facts(daemon: InstalledDaemonBinary): Promise<InstallFacts>;
}

/** The latest published release, or why it could not be learned. */
export type LatestReleaseAnswer =
  | { readonly kind: 'found'; readonly release: LatestRelease }
  | { readonly kind: 'failed'; readonly reason: string };

/** Asking the release source what the latest version is. Never throws. */
export interface ILatestReleasePort {
  /**
   * The latest release. A pre-release `current` (a test build) is answered from the release list in its own major,
   * pre-releases included, because `releases/latest` never names one and would name v4; any other `current` (or none)
   * reads the stable `releases/latest`.
   */
  latest(current?: string): Promise<LatestReleaseAnswer>;
  /** The newest stable tag, which a source-built install gets before the release is published. */
  newestTag(): Promise<LatestReleaseAnswer>;
}

/** A source version learned from local package metadata; unreadable metadata refuses. */
export type PackageVersion = { readonly version: string } | { readonly failure: string };

/** The refreshed source and its immutable revision, judged together before installing. */
export interface LockedNixTarget {
  readonly source: string;
  readonly reference: string;
  readonly profile?: { readonly attribute: string; readonly priority: number };
  readonly version: string;
  /** Set when the element follows a branch: which one, the revision judged, and the revision the element holds now. */
  readonly branch?: {
    readonly kind: 'github' | 'git';
    readonly base: string;
    readonly ref: string;
    readonly revision: string;
    readonly held: string;
    /** The profile link the entry was found in, given as `--profile` to every profile call of this update. */
    readonly link: string;
    /** The store paths the launched daemon leads through (see `NixBranchFollow.launched`), for the check before the move. */
    readonly launched: readonly string[];
  };
}

/** The profile generation an update remembered and the one its own step made, in ONE profile (its link). */
export interface NixGeneration {
  readonly link: string;
  readonly before: number;
  readonly after: number;
}

/** What moving a branch-following element came to; `generation` is set when a new generation made it. */
export interface NixBranchMove extends CommandOutcome {
  readonly generation?: NixGeneration;
}

/** A Nix profile element that follows a branch of this repository, as its own source and lock say. */
export interface NixBranchFollow {
  /** How the element's source names the repository: `github:<owner>/<repo>/<ref>` or `git+https://…?ref=<ref>`. */
  readonly kind: 'github' | 'git';
  /** The repository part of that source, without the branch. */
  readonly base: string;
  /** The element's own source, exactly as installed: kept as it is by every update. */
  readonly source: string;
  readonly ref: string;
  /** The revision the element holds now. */
  readonly held: string;
  readonly profile: { readonly attribute: string; readonly priority: number };
  /** The profile link that holds this element AND owns the daemon's store path: found once, together with the entry. */
  readonly link: string;
  /**
   * Every store path the launched daemon path leads through: its final resolved file AND the symlink hops, because an
   * element that holds a symbolic-link join (`ferretry-v5`) holds it under its OUTER path, which the running program
   * (`fyd-v5`) is not under. The entry that owns the daemon is told by these, as `fy daemon status` tells it.
   */
  readonly launched: readonly string[];
}

/**
 * The package managers a self-update drives, one method per command it ever runs.
 *
 * A method per command rather than "run this argv" so the set of things an update can do to a host
 * is written down here and nowhere else — a port that took any argv would let the next change run
 * anything without this interface saying so.
 */
export interface IPackageManagerPort {
  /** Bring the tap clone up to date, tapping it first when it is missing. */
  brewRefresh(tap: string, url: string, observer?: UpdateObserver): Promise<CommandOutcome>;
  brewCaskVersion(cask: string): Promise<PackageVersion>;
  nixResolve(flake: string, element?: string): Promise<LockedNixTarget | { readonly failure: string }>;
  /**
   * What a profile element follows: `undefined` when it follows no branch (a bare source, a revision pin, a tag, a
   * fork: those keep the rules they had), or why the element cannot be judged. An element that cannot be read is a
   * refusal, never a fall through to the release list. The profile is the one whose entry `element` holds one of the
   * `launched` store paths (the chain the launched daemon path leads through): an unrelated profile with an entry of the
   * same name is never touched.
   */
  nixFollowed(
    flake: string,
    element: string,
    launched: readonly string[],
  ): Promise<NixBranchFollow | { readonly failure: string } | undefined>;
  /**
   * The newest commit of the followed branch, from `git ls-remote --heads`: that is how a branch is told from a tag
   * (a tag, or a name that is not a branch there, is refused as the pin it is).
   */
  nixBranchHead(follow: NixBranchFollow): Promise<{ readonly revision: string } | { readonly failure: string }>;
  /** Build that immutable revision's attribute without linking it, BEFORE the profile is touched. */
  nixBranchBuild(
    follow: NixBranchFollow,
    revision: string,
    observer?: UpdateObserver,
  ): Promise<{ readonly outPath: string } | { readonly failure: string }>;
  /** The commit time (unix seconds) of that revision: what a Nix build of it reports as its `build`. `undefined` when unreadable. */
  nixBranchCommitTime(follow: NixBranchFollow, revision: string): Promise<number | undefined>;
  /**
   * Move the element to the judged revision with one `nix profile upgrade`, which keeps its source, attribute and
   * priority. Before: the entry must still be the judged one. After: it must hold exactly the judged revision, in
   * the one profile generation this step made, else the profile goes back to the remembered generation.
   */
  nixBranchUpgrade(element: string, target: LockedNixTarget, observer?: UpdateObserver): Promise<NixBranchMove>;
  /** Go back to the generation before `generation.before`, only while the profile is still exactly the one this update made. */
  nixBranchRollback(generation: NixGeneration): Promise<CommandOutcome>;
  brewUpgrade(cask: string, observer?: UpdateObserver): Promise<CommandOutcome>;
  nixProfileUpgrade(
    element: string,
    target: LockedNixTarget | undefined,
    observer?: UpdateObserver,
  ): Promise<CommandOutcome>;
  nixProfileRollback(): Promise<CommandOutcome>;
  nixProfileInstall(flake: string, observer?: UpdateObserver, target?: LockedNixTarget): Promise<CommandOutcome>;
}

/** A release unpacked beside the current binaries, verified, and not yet in place. */
export interface StagedRelease {
  readonly directory: string;
  /** The binary names that were staged as `<name>.new`. */
  readonly names: readonly string[];
}

/** Why a standalone release was not staged — said to a person as it is. */
export interface StandaloneRefusal {
  readonly refused: string;
}

/** The unfinished journal's waiting state; unreadable is never treated as a clean installation. */
export type StandalonePendingState = 'swapping' | 'activated' | 'restored' | 'unreadable';

/** Owner's daemon state before an activation can interrupt it. No credentials belong in the journal. */
export interface StandaloneDaemonState {
  readonly running: boolean;
  readonly home: string;
}

/**
 * Replacing a standalone install's binaries with a verified release.
 *
 * `stage` downloads, verifies the signature and the checksum, and unpacks next to the current
 * binaries; nothing a running daemon uses changes until `swap`. `swap` keeps every replaced binary as
 * `<name>.previous`, which is what `rollback` puts back.
 */
export interface IStandaloneReleasePort {
  /** One OS lease for preflight, recovery, activation and health verification of this installation. */
  lock?(directory: string): Promise<() => void>;
  /**
   * Repair an interrupted or unverified activation before inspecting installed versions or deciding no update is needed. Answers
   * whether it put an old set back (the installed binaries then differ from what a still-running daemon was started from).
   */
  recover?(directory: string): Promise<boolean>;
  recoveryDaemon?(directory: string): Promise<StandaloneDaemonState | undefined>;
  /** Clear a restored journal only after reconciling the daemon (or proving it was stopped). */
  completeRecovery?(directory: string): Promise<void>;
  pendingState?(directory: string): Promise<StandalonePendingState | undefined>;
  /** Read-only: whether an activation that was never verified waits for `recover`. Takes no lock and writes nothing. */
  pending?(directory: string): Promise<boolean>;
  /** The health check passed: the activation this attempt made is now final, and no later run may put the old set back. */
  commit?(directory: string): Promise<void>;
  stage(version: string, directory: string, observer?: UpdateObserver): Promise<StagedRelease | StandaloneRefusal>;
  /** Owns any partial activation and repairs its own changes before throwing; a refused preflight has no undo. */
  swap(staged: StagedRelease, daemon?: StandaloneDaemonState): Promise<void>;
  rollback(directory: string): Promise<void>;
}

/**
 * The daemon lifecycle, as an update needs it.
 *
 * Every call builds its answer FRESH: an update changes the installed executable under the same path
 * (or, for a profile switch, at a new one), so a lifecycle that remembered which daemon it resolved
 * before the upgrade would restart into the old version's memory of itself.
 */
export interface IUpdateLifecyclePort {
  /** The installed daemon, resolved now. Throws, with the remedy, when there is none. */
  installed(): InstalledDaemonBinary;
  /** What `<path> --version` says now, or `undefined` when it does not answer. */
  versionOf(path: string): string | undefined;
  /** Whether `path` is an executable file. */
  executable(path: string): boolean;
  /** `fy daemon restart`. */
  restart(options?: { readonly ferretsKeepRunning?: number }): Promise<void>;
  /** `fy daemon install`, for this exact executable. */
  installAt(path: string): Promise<void>;
  /**
   * Why the installed service definition has to be rewritten for the daemon to run as intended — a
   * launchd job with no `ProcessType` is throttled by macOS — or `undefined` when it does not.
   */
  staleDefinition(): Promise<string | undefined>;
  /**
   * The program a path stands for: the Nix store package it resolves into, else the resolved file. `undefined` when it
   * cannot be resolved.
   */
  programOf(path: string): string | undefined;
  /** Every store path a launched path leads through: the resolved file and each symlink hop (empty when unreadable). */
  launchedStorePaths(path: string): Promise<readonly string[]>;
  /** Whether this host can say which program a serving process runs (Linux: `/proc/<pid>/exe`). Elsewhere a weaker proof is used. */
  readsPrograms(): boolean;
  /** The program the serving process runs (on Linux its `/proc/<pid>/exe`); `undefined` where that cannot be read. */
  servingProgram(): Promise<string | undefined>;
  /** The commit time the serving daemon was built from (`build` of `GET /v1/health`), or `undefined` when it does not say. */
  servingBuild(): Promise<number | undefined>;
  /**
   * Which build serves; the update never judges the protocol (the guard does). The `pid` is the serving process:
   * after a restart it is what tells the new daemon from the old one when both report one version.
   */
  probe(): Promise<{ readonly version: string; readonly pid?: number } | undefined>;
  /** Prove a stopped standalone install serves in a disposable home; never start the owner's daemon. */
  verifyIsolated(path: string, version: string, timeoutMs: number): Promise<void>;
}

/** The daemon's own account of its update state; `undefined` when the daemon does not answer. */
export interface IDaemonUpdateViewPort {
  view(): Promise<DaemonUpdateView | undefined>;
}
