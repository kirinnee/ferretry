import type { DownloadProgress } from '../pinned-archive.ts';
import type { HarnessInstall, HarnessMissing } from './harness.ts';

/** Public discovery only. Credentials stay behind the login/Vault launch path. */
export interface HarnessRuntimeModels {
  readonly choices: readonly {
    readonly id: string;
    readonly label: string;
    readonly context?: number;
    readonly reasoning?: boolean;
    /** Native variant ids actually reported by this harness; absent means no effort control. */
    readonly variants?: readonly string[];
  }[];
  /** Valid only when it exactly names a choice. No implicit first-choice default. */
  readonly default?: string;
  /**
   * No exact default is named, and none is needed: a start with no model starts on the TOOL'S OWN default (the maker names none we may
   * rely on). The page then says so instead of asking for a model. Ignored when `default` names a choice.
   */
  readonly ownDefault?: true;
}

/** An opt-in to Runtimes' generic path. It grants no import, settings, MCP, asset or history support. */
export interface HarnessRuntimeDescriptor {
  readonly binary: string;
  /**
   * Who holds the harness's sign-in. `'machine'`: its own CLI, once per machine (the OS keyring), so Ferretry holds no credential:
   * a runtime of it names no login record and spends none; several runtimes may use it, and they share its limits. Absent: a login record is required, as always.
   */
  readonly signIn?: 'machine';
  /**
   * Optional cheap look for a `signIn: 'machine'` tool: is it signed in on this machine? Spends nothing, never returns or stores an
   * account, a path or a token (a file's NAME only). `unknown` = it cannot say (a keyring). A slow or failing look counts as unknown.
   */
  readonly signedIn?: () => Promise<'yes' | 'no' | 'unknown'>;
  /**
   * The harness's own plugin signs in from the app: it fills the `settings` slot with a panel named `sign-in`. A tool that takes keys too
   * is then offered its sign-in first and a key second, whichever of the two its ferrets spend now.
   */
  readonly ownSignIn?: true;
  /** Environment variable names and paths relative to a private runtime home; never credential values. */
  readonly homeEnv: Readonly<Record<string, string>>;
  readonly detect: () => Promise<HarnessInstall | HarnessMissing>;
  /** Arguments to the named package manager. Missing managers are not offered. */
  readonly install?: Readonly<Partial<Record<'npm' | 'brew', readonly string[]>>>;
  /**
   * For a harness with no package manager of its own: the vendor release it installs itself, pinned and verified (see `installPinnedArchive`).
   * `command` is the one sentence setup shows before it runs (a package-manager plan is preferred when both exist).
   */
  readonly installer?: {
    readonly command: string;
    /**
     * A heavy install setup never folds into "install everything missing": first-run setup offers it on its own, its size
     * first, and an empty answer leaves it out. It is still installable on demand (`machine install <tool>`, the app's Install).
     */
    readonly optIn?: true;
    /** `onBytes` is told how far the download is (received, total bytes), when the program is a pinned download. */
    readonly run: (onBytes?: DownloadProgress) => Promise<{ readonly installed: boolean }>;
  };
  readonly models: (login: string) => Promise<HarnessRuntimeModels>;
}
