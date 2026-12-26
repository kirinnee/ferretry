import {
  classifyInstallMethod,
  type DaemonUpdateView,
  type InstallFacts,
  type InstallMethod,
  type LatestRelease,
  parsePreviewText,
  type PreviewBuild,
  previewTextUrl,
  type PreviewWay,
  previewWay,
  serializeUpdateReport,
} from '@ferretry/plugin-updates/contract';
import type { InstalledDaemonBinary } from './machine.ts';
import type { CommandOutcome } from './machine.ts';
import type { UpdateObserver } from './activity.ts';
import type { DaemonStartHandle } from '../daemon/ports.ts';
import type { RecordedBind } from '../daemon/restart-bind.ts';
import type { FormsFile, LookResult } from './forms.ts';

/** What the preview's update takes from the Updates plugin, by this one door. */
export {
  classifyInstallMethod,
  type InstallFacts,
  type InstallMethod,
  parsePreviewText,
  type PreviewBuild,
  previewTextUrl,
  type PreviewWay,
  previewWay,
  serializeUpdateReport,
};

/** How the stored data is kept, as an update looks at it from outside, and where it keeps its looks while it runs. */
export interface IFormsPort {
  /** Whether `home` is a Ferretry home with stored data (it carries its marker). A folder that is not is never written into. */
  tracked(home: string): Promise<boolean>;
  /** Looks at the forms under `state/`; changes nothing on disk. A look that cannot be made says why. */
  look(home: string): Promise<LookResult>;
  /** What the update left: absent, or a file that cannot be read. */
  read(home: string): Promise<FormsFile | undefined | 'damaged'>;
  /** Writes the looks durably (a temporary name, sync, rename, sync of the folder). */
  write(home: string, file: FormsFile): Promise<void>;
  clear(home: string): Promise<void>;
  /** A sentence when a program other than this one still has the data open; absent: none, or this host cannot tell. */
  holders(home: string): Promise<string | undefined>;
}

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
   * The latest release. With a `current` the release LIST is read, because while a 5.x is held `releases/latest` names
   * 4.x: a test build gets the newest release of its own major, pre-releases included; a stable build gets the newest
   * stable release of its own major, or a later major's when its own has nothing newer (told, never installed unasked).
   * With no `current` GitHub's own `releases/latest` answers.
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
  /**
   * The new set STAYS: a swap that was cut short is finished forward from the staged files (a half-swapped set is never left),
   * then the activation is made final. Says why not when the staged files are gone: the set is then mixed.
   */
  settle?(directory: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: string }>;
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
  /**
   * `fy daemon restart`. `returnTo` is the way BACK of a failed update: the address the old daemon had, read before the
   * first stop, because nothing answers by the time the second restart needs it.
   */
  restart(options?: {
    readonly ferretsKeepRunning?: number;
    readonly returnTo?: RecordedBind;
    /** Called with the address of the daemon about to be stopped, read inside the claim, before it is stopped. */
    readonly onIncumbent?: (bind: RecordedBind | undefined) => void;
    /** Called once the old daemon is stopped and proved gone, before the new one starts: the moment to look at the data. */
    readonly afterStop?: () => Promise<void>;
  }): Promise<DaemonStartHandle | undefined>;
  /**
   * Ends the daemon of this home and proves its process gone; never starts anything. `launched` is the process a start made,
   * for one that does not answer yet. Says why not when it would not stop.
   */
  stopNew(
    launched?: DaemonStartHandle,
  ): Promise<{ readonly stopped: true } | { readonly stopped: false; readonly why: string }>;
  /** The line to say once the daemon runs on another port than `was`, or `undefined` when it did not move. */
  movedFrom?(was: RecordedBind | undefined): Promise<string | undefined>;
  /** `fy daemon install`, for this exact executable. `afterStop` as for `restart`. */
  installAt(path: string, options?: { readonly afterStop?: () => Promise<void> }): Promise<void>;
  /**
   * Why the installed service definition has to be rewritten for the daemon to run as intended — a
   * launchd job with no `ProcessType` is throttled by macOS — or `undefined` when it does not.
   */
  staleDefinition(): Promise<string | undefined>;
  /** Which build serves; the update never judges the protocol (the guard does). */
  probe(
    launched?: DaemonStartHandle,
    at?: RecordedBind,
  ): Promise<{ readonly version: string; readonly pid?: number | undefined } | undefined>;
  /** Prove a stopped standalone install serves in a disposable home; never start the owner's daemon. */
  verifyIsolated(path: string, version: string, timeoutMs: number): Promise<void>;
}

/** The daemon's own account of its update state; `undefined` when the daemon does not answer. */
export interface IDaemonUpdateViewPort {
  view(): Promise<DaemonUpdateView | undefined>;
}
