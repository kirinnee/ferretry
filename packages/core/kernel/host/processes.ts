/**
 * `kernel.processes` (§7.7): today's Codex app-server stopper's process rules
 * (`daemon/src/adapters/process/codex-app-server-stopper.ts` and the supervisor that decides over it), held by the
 * kernel so a plugin can neither widen them nor read what they read:
 *
 * - The plugin asks with pids and with folders of its OWN roots, and is answered with pids and booleans. The table
 *   below reads `environ` and `cmdline`; neither text ever leaves this module.
 * - `programsOn` says which programs of a plain name work in a folder of the plugin's own: numbers and how long they are open.
 * - `usersOf` matches only a variable the manifest lists in `permissions.processes.environment` (exact plain names;
 *   `'*'` is not a name, so it grants nothing), and only the value `<the folder's path>`: never free text, so no caller
 *   can ask which process carries a guessed credential.
 * - Only this user's processes (the table's rule), never pid 0 or 1, the daemon or one of its ancestors.
 * - SIGTERM only (the table has no other signal), and only to a process whose command line, read again at the moment
 *   of the signal, still starts with the folder's path plus `/` (today's `isCodexAppServerProcess` prefix rule).
 *
 * Pure but for the {@link ProcessTable} and the {@link OwnFolderSpellings}, which the real host answers from the disk
 * (`./adapters/process-table.ts`, `./roots.ts`) and the testing host from its own world: the same function decides
 * for both.
 */
import type {
  OpenProgram,
  OwnFolder,
  ProcessesPort,
  ProcessSignalOutcome,
  ProgramsOn,
  RootName,
} from '../contract/ports.ts';
import type { ProcessesPermission } from '../manifest/types.ts';
import { PermissionError } from './permissions.ts';

/** The highest pid any supported platform hands out (Linux's `pid_max` ceiling, 2^22). */
const MAX_PID = 4_194_304;

/** One plain environment variable name. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

/**
 * The host's view of this user's process table. Kernel-only: no plugin holds one. Every answer is about the daemon's
 * own uid; a process of another user is answered as absent.
 */
export interface ProcessTable {
  /** The daemon's own pid and every ancestor's it can find: never signalled, never said to run from anywhere. */
  protectedPids(): Promise<ReadonlySet<number>>;
  /** The command line of a live process of this user (arguments joined by one space), or `undefined`. */
  commandLine(pid: number): Promise<string | undefined>;
  /**
   * The pids of this user's live processes whose environment holds one of `entries` (each `NAME=value`) exactly, or
   * `undefined` when the table cannot be listed.
   */
  withEnvironment(entries: readonly string[]): Promise<readonly number[] | undefined>;
  /** Every live process of this user as its command line, or `undefined` when the table cannot be listed. */
  list(): Promise<readonly ListedProcess[] | undefined>;
  /**
   * The folder a variable of a process leads to, as its real path. `none`: it does not carry the variable (or is gone); `hidden`: nobody
   * may read its variables, or the folder cannot be told from the value.
   */
  folderIn(pid: number, variable: string): Promise<{ readonly real: string } | 'none' | 'hidden'>;
  /** SIGTERM one pid (no other signal exists here): `gone` when it had already exited, `refused` when not allowed. */
  sigterm(pid: number): Promise<ProcessSignalOutcome>;
}

export interface ListedProcess extends OpenProgram {
  /** The words of its command line, the program first. */
  readonly words: readonly string[];
}

/** A host with no process table wired: nothing can be listed, nothing runs from anywhere, nothing is signalled. */
export const NO_PROCESS_TABLE: ProcessTable = Object.freeze({
  protectedPids: async () => {
    throw new Error('this host has no process table');
  },
  commandLine: async () => undefined,
  withEnvironment: async () => undefined,
  list: async () => undefined,
  folderIn: async () => 'hidden' as const,
  sigterm: async (): Promise<ProcessSignalOutcome> => 'refused',
});

/** The roots whose folders `kernel.processes` accepts: the ones the kernel bases itself, never a caller-scoped owner root. */
export const PROCESS_FOLDER_ROOTS: ReadonlySet<RootName> = new Set<RootName>(['fleet', 'agent-homes']);

/**
 * Whether a folder, named relative to its root, is one `kernel.processes` accepts. The `fleet` root takes only a folder
 * at or under `homes/<id>` (today's stopper matched only inside one `fleet/homes/<id>`); `agent-homes` takes any.
 */
export const processFolderAllowed = (root: RootName, relative: string): boolean => {
  if (root !== 'fleet') return true;
  const parts = relative.split('/').filter(part => part !== '');
  return parts.length >= 2 && parts[0] === 'homes';
};

/**
 * Every spelling of an {@link OwnFolder} the kernel accepts (its real path, and the path as the root names it), or
 * `undefined` when `folder.root` is not a handle the kernel made for `plugin`. A path the root refuses throws the
 * root's own refusal.
 */
export type OwnFolderSpellings = (
  plugin: string,
  folder: OwnFolder,
  what?: 'folder' | 'launcher',
) => Promise<readonly string[] | undefined>;

/** Whether a file, named relative to its root, is a launch file `kernel.processes` accepts: `bin/<name>` of `fleet`. */
export const processLauncherAllowed = (root: RootName, relative: string): boolean =>
  root === 'fleet' && /^bin\/[^/]+$/u.test(relative);

/** A program's name as a caller may ask for it: one plain word. */
const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/u;

/** What runs a script: then the script's own name stands among its first arguments. */
const INTERPRETER = /^(?:node|nodejs|bun|deno|env|(?:ba|da|z|k|fi)?sh)(?:[-.\d]*)$/u;

/** What may stand behind a program's name: a version, the computer it was built for, the end of a script. */
const AFTER_NAME =
  /^(?:-code|-cli|-agent-sdk)?(?:[-_@]?v?\d[\w.+-]*|-(?:linux|darwin|win32|x86_64|x64|aarch64|arm64)[\w.-]*)?(?:\.(?:exe|[cm]?js))?$/u;

/** What Nix calls the program behind a start file of its own: `.claude-wrapped`, `.claude-unwrapped`, `.claude-wrapped_`. */
const NIX_NAME = /^-(?:un)?wrapped_*$/u;

/** A file or folder with a program's own name, whole: `claude`, `claude-code`, `codex-x86_64-unknown-linux-musl`. */
const isNamed = (part: string, named: readonly string[]): boolean =>
  named.some(
    name =>
      (part.startsWith(name) && AFTER_NAME.test(part.slice(name.length))) ||
      (part.startsWith(`.${name}`) && NIX_NAME.test(part.slice(name.length + 1))),
  );

/** A file that is the program only by the folder it lies in: a version, or the start of a package. */
const VERSION_FILE = /^v?\d[\w.+-]*$/u;
const PACKAGE_START = /^(?:cli|index|main)\.[cm]?js$/u;

/**
 * Whether a word is the path of one of these programs: by the name of its file, as `…/claude/versions/2.1`, or as `…/claude-code/cli.js`.
 * A word with a space that does not begin as a path is a line of text. A helper beside a tool (`claude-mem/worker.js`, `.claude/server.js`,
 * `codex/bin/codex-code-mode-host`) has a name of its own, and is not the tool.
 */
function isPathOf(word: string, named: readonly string[]): boolean {
  if (!word.startsWith('/') && /\s/u.test(word)) return false;
  const [file = '', folder = '', above = ''] = word.split('/').toReversed();
  if (isNamed(file, named)) return true;
  if (PACKAGE_START.test(file)) return isNamed(folder, named);
  return VERSION_FILE.test(file) && (isNamed(folder, named) || isNamed(above, named));
}

/** Whether a command line is one of these programs, started by itself or by what runs a script. */
export function isProgram([program = '', ...args]: readonly string[], named: readonly string[]): boolean {
  if (isPathOf(program, named)) return true;
  const base = program.slice(program.lastIndexOf('/') + 1).replace(/^-/u, '');
  return INTERPRETER.test(base) && args.slice(0, 3).some(word => isPathOf(word, named));
}

/** Whether `pid` is a whole number the kernel will ask about at all. */
const isAskablePid = (pid: unknown): pid is number =>
  Number.isSafeInteger(pid) && (pid as number) > 1 && (pid as number) <= MAX_PID;

const trimSlash = (path: string): string => (path.length > 1 ? path.replace(/\/+$/u, '') : path);

/** Today's prefix rule: the command line, leading space dropped, starts with one spelling plus `/`. */
export const runsBeneath = (commandLine: string, spellings: readonly string[]): boolean =>
  spellings.some(spelling => spelling !== '/' && commandLine.trimStart().startsWith(`${trimSlash(spelling)}/`));

/** The variable names a permission lists that this port will match: plain names only. */
export const matchableVariables = (permission: ProcessesPermission | undefined): ReadonlySet<string> =>
  new Set(
    (Array.isArray(permission?.environment) ? permission.environment : []).filter(
      (name): name is string => typeof name === 'string' && VARIABLE_NAME.test(name),
    ),
  );

/** What a plugin without `permissions.processes` holds: every member refuses, naming it. */
function undeclaredProcesses(plugin: string): ProcessesPort {
  const refuse = async (): Promise<never> => {
    throw new PermissionError(`${plugin} did not declare permissions.processes, so it asks about no process.`);
  };
  return Object.freeze({ runsFrom: refuse, usersOf: refuse, programsOn: refuse, terminate: refuse });
}

/** `kernel.processes` for one plugin, over the host's table and the host's own-root check. */
export function processesPortFor(
  plugin: string,
  permission: ProcessesPermission | undefined,
  spellingsOf: OwnFolderSpellings,
  table: ProcessTable,
): ProcessesPort {
  if (permission === undefined) return undeclaredProcesses(plugin);
  const variables = matchableVariables(permission);
  const own = async (folder: OwnFolder, what: 'folder' | 'launcher' = 'folder'): Promise<readonly string[]> => {
    const spellings =
      folder === null || typeof folder !== 'object' ? undefined : await spellingsOf(plugin, folder, what);
    if (spellings === undefined || spellings.length === 0)
      throw new PermissionError(`${plugin} may ask about processes only with a folder of one of its own roots.`);
    return spellings;
  };
  /**
   * Where `pid` stands against the folder right now: `absent` when it is not one of this user's live processes,
   * `refused` when it is one the kernel never signals or one that does not run from beneath the folder.
   */
  const standing = async (pid: number, spellings: readonly string[]): Promise<'runs' | 'absent' | 'refused'> => {
    if (!isAskablePid(pid)) return 'refused';
    // Which pids are the daemon's own line, unknown: nothing is signalled (fail closed).
    const guarded = await table.protectedPids().catch(() => undefined);
    if (guarded === undefined || guarded.has(pid)) return 'refused';
    const commandLine = await table.commandLine(pid).catch(() => undefined);
    if (commandLine === undefined) return 'absent';
    return runsBeneath(commandLine, spellings) ? 'runs' : 'refused';
  };
  const listed = (variable: string): void => {
    if (typeof variable !== 'string' || !variables.has(variable))
      throw new PermissionError(
        `${plugin} may match only the environment variables its permissions.processes lists, and not this one.`,
      );
  };
  return Object.freeze({
    runsFrom: async (pid: number, under: OwnFolder) => (await standing(pid, await own(under))) === 'runs',
    usersOf: async (variable: string, value: OwnFolder) => {
      listed(variable);
      const spellings = await own(value);
      const found = await table
        .withEnvironment(spellings.map(spelling => `${variable}=${spelling}`))
        .catch(() => undefined);
      // Pids only, each once, in order: nothing else about a process is said.
      return found === undefined ? undefined : [...new Set(found.filter(isAskablePid))].sort((a, b) => a - b);
    },
    programsOn: async (
      variable: string,
      value: OwnFolder,
      { named, launcher }: { readonly named: readonly string[]; readonly launcher: OwnFolder },
    ): Promise<ProgramsOn | undefined> => {
      listed(variable);
      if (named.length === 0 || !named.every(name => PROGRAM_NAME.test(name)))
        throw new PermissionError(`${plugin} may ask only for programs by one plain name each.`);
      const [folders, launchers] = [await own(value), await own(launcher, 'launcher')];
      const found = await table.list().catch(() => undefined);
      if (found === undefined) return undefined;
      const on = { running: [] as OpenProgram[], starting: [] as OpenProgram[], hidden: [] as OpenProgram[] };
      for (const { pid, words, openForSeconds } of found) {
        if (!isAskablePid(pid)) continue;
        const program = { pid, ...(openForSeconds === undefined ? {} : { openForSeconds }) };
        if (words.slice(0, 3).some(word => launchers.includes(word))) {
          on.starting.push(program);
          continue;
        }
        if (!isProgram(words, named)) continue;
        const folder = await table.folderIn(pid, variable).catch(() => 'hidden' as const);
        if (folder === 'none') continue;
        if (folder === 'hidden') on.hidden.push(program);
        else if (folders.includes(folder.real)) on.running.push(program);
      }
      return on;
    },
    terminate: async (pid: number, under: OwnFolder): Promise<ProcessSignalOutcome> => {
      const spellings = await own(under);
      // Read again right before the signal: a pid file's claim, or a pid reused since the last look, is not enough.
      const now = await standing(pid, spellings);
      if (now !== 'runs') return now === 'absent' ? 'gone' : 'refused';
      return await table.sigterm(pid).catch((): ProcessSignalOutcome => 'refused');
    },
  });
}
