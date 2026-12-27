/** What the running daemon executable is (today's update install facts seams). */
export interface ExecutableFacts {
  /** `process.argv0`: the path the daemon was launched as (a link the install made, often). */
  readonly argv0: string;
  /** `process.execPath`: the executable itself. */
  readonly execPath: string;
  /** `execPath` with every link resolved; `execPath` itself when it cannot be resolved. */
  readonly resolvedExecPath: string;
  /** `Bun.main`: `/$bunfs/…` inside a compiled binary, a source file otherwise. */
  readonly main: string;
  readonly workingDirectory: string;
  readonly platform: string;
  /** The service this daemon runs in (`fyd.service`), by its own cgroup; absent outside a service and off Linux. */
  readonly unit?: string;
}

export type UpdateLaunchOutcome = { readonly kind: 'started' } | { readonly kind: 'failed'; readonly reason: string };

/** The preview update started last. It outlives the daemon that started it, so it is known by its process and not by who started it. */
export interface PreviewRun {
  /** When it was started (ISO 8601). */
  readonly at: string;
  /** Whether that very process (its pid AND its start time) still runs. */
  readonly alive: boolean;
}

/** One copy of the Ferretry folder an update made beside it. */
export interface HomeCopy {
  /** When it was made, by the computer's own clock, and its only name here: `20261227-121100`. The path never leaves the host. */
  readonly stamp: string;
  readonly kilobytes: number;
  /** Whether the press would delete it: never one of the newest three, and never the one `back` goes back to. */
  readonly older: boolean;
}

export interface HomeCopies {
  /** The newest first. */
  readonly copies: readonly HomeCopy[];
  /** The copy the way back would take, `null` when there is none with its programs beside it. Never `older`. */
  readonly back: string | null;
  /** What a deletion that was cut off left; the next press takes it too. */
  readonly unfinishedKilobytes: number;
  /** A deletion runs now. The sizes are the ones known before it. */
  readonly deleting: boolean;
  /** The last deletion could not take everything away. */
  readonly failed: boolean;
}

/** `changed`: the copies are not the ones that were shown any more; nothing was deleted. `busy`: a deletion runs already. */
export type DeleteCopiesOutcome = { readonly kind: 'started' | 'changed' | 'busy' };

/**
 * EVERY VARIABLE A PREVIEW UPDATE GETS from whoever starts it; nothing else reaches the script that replaces the programs. So no
 * shell and no service can name another place to download from, another daemon, or code for bash to run first (`BASH_ENV`).
 */
export const PREVIEW_UPDATE_ENVIRONMENT = [
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TERM',
  'PATH',
  'FY_HOME',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'DBUS_SESSION_BUS_ADDRESS',
  // Nix and git: certificates, where the store and the profile are, and the way out through a proxy. Never `NIX_CONFIG`, which can
  // name another source of programs.
  'XDG_STATE_HOME',
  'NIX_REMOTE',
  'NIX_SSL_CERT_FILE',
  'SSL_CERT_FILE',
  'GIT_SSL_CAINFO',
  'http_proxy',
  'https_proxy',
  'no_proxy',
] as const;

export function previewUpdateEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    PREVIEW_UPDATE_ENVIRONMENT.flatMap(name => {
      const value = environment[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/**
 * The daemon's own update seam (today's `DaemonUpdateService` host parts): the release this build carries, what the
 * running executable is, and one launch: `<fy> update --run --yes --to <target> --report <report>` (the verb is the host's
 * `UPDATE_LAUNCH_VERB`), detached in its own process group so it survives the daemon's restart. The plugin's declared
 * state files `report` and `log` (its manifest `data.state`) say where the report is written and the output is
 * appended; the host spells neither path. No other command.
 */
export interface UpdateHostPort {
  /** The release number this build carries. */
  readonly release: string;
  /** Whether this is a compiled release (a source run has no release to compare with). */
  readonly compiled: boolean;
  /**
   * Whether the daemon asks GitHub for a newer release: a compiled build AND `FY_UPDATE_CHECK` not `off` (the
   * operator / CI switch). The kernel reads the switch, so the plugin never reads the environment.
   */
  readonly checks: boolean;
  executable(): Promise<ExecutableFacts>;
  /** `target` is a release number (`5.1.0`, `v5.1.0-rc.1`); anything else is refused without a launch. */
  launchUpdate(target: string): Promise<UpdateLaunchOutcome>;
  /** `<fy> update --run --yes --report <report>` on a preview build: the newest one, with only {@link PREVIEW_UPDATE_ENVIRONMENT}. */
  launchPreview(): Promise<UpdateLaunchOutcome>;
  /** The preview update started last, also by the daemon before this one; `undefined` when there was none. */
  previewRun(): Promise<PreviewRun | undefined>;
  /** The copies the updates left beside the Ferretry folder. Reads their sizes from the disk, so only a page that shows them asks. */
  homeCopies(): Promise<HomeCopies>;
  /** Deletes the older ones, and only when `stamps` are exactly the ones {@link HomeCopy.older} marks now. */
  deleteOlderCopies(stamps: readonly string[]): Promise<DeleteCopiesOutcome>;
  /**
   * `<fy> daemon restart`, detached the same way: the client's own restart verb, so the restart takes the same lifecycle
   * claim, hands the daemon back to whatever supervises it (or starts it again itself) and keeps ferrets running. The
   * launch does not wait: the daemon that asked goes down a moment later and the answer to the asker is already sent.
   * `failed` (no client beside the daemon, a refused spawn) means nothing was started and nothing will bring the daemon back
   * by itself, so the caller says how to restart by hand.
   */
  launchRestart(): Promise<UpdateLaunchOutcome>;
}
