/**
 * Everything one `fy` invocation needs from the outside, handed to the pure router (doctrine: `lib` never touches
 * `process`, the network or the disk). `bin/fy.ts` builds the real one from the adapters; tests build fakes.
 */
import type { Health, PluginInventory } from '@ferretry/kernel/contract';
import type { CliContext, Manifest, TerminalIo } from '@ferretry/kernel/manifest';
import type { Duration } from '@ferretry/std';
import type { DaemonTransport, InventoryCache } from './client.ts';
import type { Environment } from './credential.ts';
import type { CommandRegistry } from './registry.ts';
import type { StatuslinePorts } from './commands/statusline.ts';
import type { DaemonController, DaemonControlReads } from './daemon/controller.ts';
import type { RunningUnit } from './daemon/running-unit.ts';
import type { IDaemonPrompt } from './update/machine.ts';
import type { DaemonUpdateOptions } from './update/updater.ts';
import type { IDaemonUpdateViewPort } from './update/ports.ts';

export interface Identity {
  /** The binary name, single-sourced from `packages/cli/package.json` `bin`. */
  readonly binary: string;
  readonly version: string;
}

/** What a public `GET /v1/health` came to. No credential is read or sent. */
export type Probe =
  | { readonly state: 'up'; readonly baseUrl: string; readonly health: Health }
  | { readonly state: 'down'; readonly baseUrl: string; readonly why: string };

/** A daemon connection: where it is, how to talk to it, and its plugin inventory. */
export interface Connection {
  readonly baseUrl: string;
  readonly transport: DaemonTransport;
  readonly inventory: InventoryCache;
}

export type LaunchResult =
  | { readonly started: true; readonly baseUrl: string }
  | { readonly started: false; readonly why: string };

/**
 * What every plugin's `cli` half is handed beyond its client and the terminal (`CliContext`: `clock`, `sleep`,
 * `readText`, `ownState`). `env` is not here: it is the allowed part of {@link CliWorld.environment}.
 */
export interface PluginHost {
  readonly clock: NonNullable<CliContext<Manifest>['clock']>;
  /** Waits, and ends early (rejecting with the signal's reason) when the signal aborts. */
  sleep(delay: Duration, signal?: AbortSignal): Promise<void>;
  /**
   * As today's `readRecipe`: UTF-8 text from a path relative to the working directory; `-` reads standard input. No size
   * cap unless `limitBytes` is given: then at most that many bytes are read and the rest is never taken.
   */
  readText(path: string, limitBytes?: number): Promise<string>;
  /** The raw bytes of a path by the same rules as `readText` (relative to the working directory, `-` is standard input, no size cap). */
  readBytes(path: string): Promise<Uint8Array>;
  /** As today's `existsSync(resolve(cwd, path))`: a directory or an unreadable file exists; `-` is a file name. */
  exists(path: string): Promise<boolean>;
  /** Standard input as it arrives, for a verb that answers each line as it comes (`mcp serve`). */
  stdin(): AsyncIterable<Uint8Array>;
  /** The CLI's real working directory, never the inherited `PWD`, which a parent's `cwd:` option leaves stale. */
  cwd(): string;
  /** The kernel's state port over ONLY this plugin's own declared opaque files; any other file is refused. */
  ownState(manifest: Manifest): NonNullable<CliContext<Manifest>['ownState']>;
}

export interface CliWorld {
  readonly host: PluginHost;
  readonly io: TerminalIo;
  readonly environment: Environment;
  readonly identity: Identity;
  /** The state home this `fy` resolved (`FY_HOME`): what a verb that must work with no daemon answers from. */
  readonly home: string;
  readonly registry: CommandRegistry;
  probe(): Promise<Probe>;
  /**
   * Opens the connection on first use; starts the daemon first when none answers and this is a person's shell. A
   * `ferretBearer` is the ONE credential presented: `FY_TOKEN`, `asOwner` and the admin token are not consulted (a verb that acts only as its ferret).
   */
  connect(options: { readonly asOwner: boolean; readonly ferretBearer?: string }): Promise<Connection>;
  /** Starts the daemon now (`fy daemon start`). */
  launch(): Promise<LaunchResult>;
  /**
   * Why this `fy` may not work with its home (a folder of an older Ferretry, refused by the kernel's `decideHome`) with the way
   * back for how this program was installed, or `undefined` when the home is fine. Reads only. Absent in a world that has no home to look at.
   */
  foreignHome?(options?: { readonly actsHere: boolean }): Promise<string | undefined>;
  /** What the last start said about the copy of the data (refused, or went on without one), or `undefined`. Reads only. */
  lastStart?(): Promise<string | undefined>;
  /**
   * The daemon's process control (`fy daemon stop|restart|install|uninstall|logs|which|reset`), built (and loaded) for one verb.
   * The verb hands in the two reads that need a connection; this world opens none of its own for them.
   */
  daemon?(reads: DaemonControlReads): Promise<{ readonly controller: DaemonController; exitCode(): number }>;
  /** Asks a person one question on the terminal and reads the line they type. Never used off a terminal. */
  readonly prompt?: IDaemonPrompt;
  /** Whether standard error, where a question is written, is a terminal. Absent: the world cannot say, and `io.isTty` decides. */
  readonly stderrIsTty?: boolean;
  /**
   * Reads one line typed at the terminal without echoing it (`fy secret set`): `undefined` when standard input is not a
   * terminal. The value goes to the caller and nowhere else.
   */
  readonly promptHidden?: (question: string) => Promise<string | undefined>;
  /** A local file's text; throws when it cannot be read. */
  readText?(path: string): Promise<string>;
  /** A regular file's text, never reached through a link; `undefined` when it is not one or cannot be read. */
  readRegularText?(path: string): Promise<string | undefined>;
  /**
   * The systemd user unit the RUNNING daemon lives in, read-only from its pid (Linux): what a person restarts when
   * `daemon restart` cannot use its own unit. `undefined` off Linux, with no unit, or when nothing can be read.
   */
  runningUnit?(): Promise<RunningUnit | undefined>;
  /** `fy statusline`'s two effects: the passive usage file and the person's own command. Absent: nothing is recorded. */
  readonly statusline?: StatuslinePorts;
  /** The shell's local update transaction. Never depends on an enabled plugin. */
  update?(options: DaemonUpdateOptions, view: IDaemonUpdateViewPort): Promise<number>;
}

export type { PluginInventory };
