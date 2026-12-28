import type { ChildEnvironmentOpener, FencedPath } from '../contract/bound.ts';
import type { StateFileDef } from '../contract/define.ts';
import { CORE_IDS } from '../contract/ids.ts';
import type { FetchPort, SpawnOptions, SpawnPort, WebSocketPort, WorkersPort } from '../contract/ports.ts';
import { WORKER_STATE_KEY } from '../worker.ts';
import { embeddedWorkerFile, isCompiledModule } from './adapters/embedded-worker.ts';
import { serveWorkerGrants, type WorkerGrantSources } from './worker-grants/serve.ts';
import { WORKER_GRANTS_KEY } from './worker-grants/wire.ts';
import type { ItemKind, Manifest, PermissionEntry } from '../manifest/types.ts';
import { DAEMON_PROGRAM, hostAllowed, programAmong, programName, WILDCARD } from '../manifest/reach.ts';
import { readOnlySpawnAllows, type ReadOnlySpawnEntry } from '../manifest/read-only-spawn.ts';
import type { PinRegistry } from './pins.ts';
import { type DetachedCall, detachedAsked, detachedNotOffered, detachedRefusal, plainEnvironment } from './detached.ts';
import { PLUGIN_CHILD_FLAG } from './plugin-child.ts';
import { gitCommandIndex, gitReadPathsAllow } from './git-read-paths.ts';
import { tiedAsked } from './tied-start.ts';

export { hostAllowed, WILDCARD };

/** What the items of one kind name (installed, pinned ones and the owner's live config ones): programs and hosts. */
export interface ItemReach {
  readonly programs: readonly string[];
  readonly hosts: readonly string[];
}

/** The installed items' reach, asked when a call is made. */
export type ItemReachOf = (kind: ItemKind) => ItemReach;

export const NO_ITEMS: ItemReachOf = () => ({ programs: [], hosts: [] });

/**
 * The declared strings plus what each `{ items }` entry's installed items name now (a resolver is asked apart). An
 * item's name with `*` in it is dropped: `'*'` (and any pattern) is a core piece's alone, never an item's.
 */
function expand(declared: readonly PermissionEntry[], items: ItemReachOf, pick: keyof ItemReach): readonly string[] {
  return declared.flatMap(entry =>
    typeof entry === 'string'
      ? [entry]
      : 'items' in entry
        ? items(entry.items)[pick].filter(name => !name.includes('*'))
        : [],
  );
}

/** A plugin's declared resolvers (programs in `spawn`, hosts in `network`) by name (its daemon half's `resolvers` section), asked at each call. */
export type ResolverOf = (name: string) => (() => readonly string[]) | undefined;

export const NO_RESOLVERS: ResolverOf = () => undefined;

/**
 * Whether a `{ resolver }` entry allows this address: the resolver is called with NOTHING about the request, and
 * one of its answers must equal the host or `host:port` exactly. A wildcard answer allows nothing; a missing or
 * throwing resolver refuses.
 */
function resolverAllows(
  declared: readonly PermissionEntry[],
  resolve: ResolverOf,
  hostname: string,
  host: string,
): boolean {
  const lowerName = hostname.toLowerCase();
  const lowerHost = host.toLowerCase();
  return resolverAnswers(declared, resolve).some(wanted => {
    const lower = wanted.toLowerCase();
    return lower === lowerName || lower === lowerHost;
  });
}

/**
 * What the declared `{ resolver }` entries answer now, each resolver called with NOTHING about the request. A missing
 * or throwing resolver answers nothing (fail closed), and so does an answer that is not a string or has `*` in it:
 * a pattern is a core piece's alone, never a resolver's.
 */
function resolverAnswers(declared: readonly PermissionEntry[], resolve: ResolverOf): readonly string[] {
  const answered: string[] = [];
  for (const entry of declared) {
    if (typeof entry !== 'object' || !('resolver' in entry)) continue;
    const resolver = resolve(entry.resolver);
    if (resolver === undefined) continue;
    let answers: readonly string[];
    try {
      answers = resolver();
    } catch {
      continue;
    }
    if (!Array.isArray(answers)) continue;
    for (const answer of answers)
      if (typeof answer === 'string' && answer !== '' && !answer.includes('*')) answered.push(answer);
  }
  return answered;
}
import { resolveEnv } from './adapters/process.ts';

export class PermissionError extends Error {
  constructor(
    sentence: string,
    readonly code?: 'pin_write_required',
  ) {
    super(sentence);
    this.name = 'PermissionError';
  }
}

/** What a pinned spawn was judged to be, and the snapshot the child must receive. */
interface PinnedSpawn<O> {
  readonly options: O;
  /** A Git child on a READ pin: it must pass {@link readGitArguments} first, and it may never be a long-lived `start`. */
  readonly readGit: boolean;
}

/** Snapshot and authorize a pinned cwd before forwarding it; shared by the real and in-memory hosts. */
export function pinnedSpawn<O extends SpawnOptions | undefined>(
  plugin: string,
  program: string,
  args: readonly string[],
  options: O,
  pins?: Pick<PinRegistry, 'lookup'>,
  readOnlySpawn?: readonly ReadOnlySpawnEntry[],
): PinnedSpawn<O> {
  const owned = options === undefined ? options : { ...options };
  const cwd = owned?.cwd;
  // Exact external Git metadata is a kernel-judged claim, never forwarded to the adapter.
  const metadata = owned?.gitMetadata;
  if (owned !== undefined && 'gitMetadata' in owned) delete (owned as { gitMetadata?: unknown }).gitMetadata;
  if (cwd === undefined || typeof cwd === 'string') return { options: owned as O, readGit: false };
  const minted = pins?.lookup(plugin, cwd);
  if (minted === undefined)
    throw new PermissionError(`${plugin} may start a child only in a folder one of its own roots holds open.`);
  // The environment used for a conditional read-only declaration must be exactly what the child receives.
  const env =
    minted.authority === 'read' && plainEnvironment(owned?.env)
      ? (Object.freeze({ ...owned?.env }) as Readonly<Record<string, string>>)
      : undefined;
  const forwarded = env === undefined ? owned : { ...owned, env };
  const git = programName(program) === 'git';
  const readOnly =
    minted.authority === 'read' &&
    readOnlySpawnAllows(readOnlySpawn, program, args, env) &&
    (!git || gitReadPathsAllow(args, minted.alias ?? minted.hold.root.rootReal, plugin, pins, metadata));
  if (minted.authority !== 'write' && !(minted.authority === 'read' && readOnly))
    throw new PermissionError(
      `${plugin} needs write authority on the pinned root to run ${programName(program)}.`,
      'pin_write_required',
    );
  return {
    options: (minted.alias === undefined ? forwarded : { ...forwarded, cwd: minted.alias as FencedPath }) as O,
    readGit: git && minted.authority === 'read',
  };
}

/** Snapshot and authorize a pinned cwd before forwarding it (the options alone; see {@link pinnedSpawn}). */
export function pinnedSpawnOptions<O extends SpawnOptions | undefined>(
  plugin: string,
  program: string,
  args: readonly string[],
  options: O,
  pins?: Pick<PinRegistry, 'lookup'>,
  readOnlySpawn?: readonly ReadOnlySpawnEntry[],
): O {
  return pinnedSpawn(plugin, program, args, options, pins, readOnlySpawn).options;
}

const FILTER_PREFLIGHT_LIMIT = 1024 * 1024;
/** The ONLY shape of a config key naming a content-filter driver the preflight can switch off by name. */
const SAFE_FILTER_KEY = /^filter\.([A-Za-z0-9_.-]+)\.[A-Za-z0-9-]+$/u;
/** A key that Git might treat as a filter key under any case or Unicode folding: it must be the safe shape or refuse. */
const FILTER_PREFIX = /^filter\./iu;

/** What one listed config key means for a read pin: a driver to switch off by name, nothing to do, or a refusal. */
type KeyVerdict =
  | { readonly kind: 'driver'; readonly name: string }
  | { readonly kind: 'other' }
  | { readonly kind: 'refused' };

/**
 * Judge ONE listed config key. Total: every string gets exactly one verdict, there is no skip. Any key that is, or
 * could fold into, a `filter.` key and is not fully the safe shape refuses (an empty name, a line terminator, an
 * `=`, a quote, a control byte, any non-ASCII); an empty key refuses (a valid listing never has one). Everything
 * else names no filter driver.
 */
export function judgeConfigKey(key: string): KeyVerdict {
  if (key === '') return { kind: 'refused' };
  const safe = SAFE_FILTER_KEY.exec(key);
  if (safe !== null) return { kind: 'driver', name: safe[1] as string };
  const folded = key.normalize('NFKC');
  return FILTER_PREFIX.test(key) || FILTER_PREFIX.test(folded) || key.toLowerCase().startsWith('filter.')
    ? { kind: 'refused' }
    : { kind: 'other' };
}

/**
 * Judge a whole NUL-terminated `git config --list --name-only -z` listing. Total and fail-closed: the stream must
 * be well-formed UTF-8 that ends in a NUL, and every key is judged by {@link judgeConfigKey}; one refusal refuses all.
 */
export function judgeConfigListing(listing: Uint8Array): readonly string[] | undefined {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(listing);
  } catch {
    return undefined;
  }
  if (text === '') return [];
  if (!text.endsWith('\0')) return undefined;
  const names = new Set<string>();
  for (const key of text.slice(0, -1).split('\0')) {
    const verdict = judgeConfigKey(key);
    if (verdict.kind === 'refused') return undefined;
    if (verdict.kind === 'driver') names.add(verdict.name);
  }
  return [...names];
}

/**
 * A read pin may only ever READ. A repository's own config can name a clean/smudge/process driver, and Git runs it
 * for a plain `status`: a program, started by a read-only capability, free to write anywhere the user can. So before
 * a Git child starts on a read pin the kernel lists the repository's config keys (config reading runs nothing),
 * switches every safely-named driver off on the command line, and refuses a bare repository found by search. The
 * listing is NUL-separated and judged by one total function: a key it cannot prove safe, or a listing it cannot
 * read in full, refuses the call, because an unlisted driver would run.
 */
export async function readGitArguments(
  base: Pick<SpawnPort, 'runBytes'>,
  program: string,
  args: readonly string[],
  options: SpawnOptions | undefined,
): Promise<readonly string[]> {
  const { names } = await judgedListing(base, program, args, options);
  return Object.freeze([
    '-c',
    'safe.bareRepository=explicit',
    ...names.flatMap(name => [
      '-c',
      `filter.${name}.clean=`,
      '-c',
      `filter.${name}.smudge=`,
      '-c',
      `filter.${name}.process=`,
      '-c',
      `filter.${name}.required=false`,
    ]),
    ...args,
  ]);
}

const CONFIG_LISTING = ['config', '--list', '--includes', '--name-only', '-z'] as const;

/** Whether the asked command IS the preflight's own listing, with room for all of it: its judged answer is then the answer. */
const asksTheListing = (
  args: readonly string[],
  options: SpawnOptions & { readonly maxStdoutBytes?: number },
): boolean => {
  const command = args.slice(gitCommandIndex(args));
  return (
    command.length === CONFIG_LISTING.length &&
    CONFIG_LISTING.every((word, index) => command[index] === word) &&
    (options.maxStdoutBytes ?? FILTER_PREFLIGHT_LIMIT) >= FILTER_PREFLIGHT_LIMIT
  );
};

/** Lists the repository's config keys and judges them: the bytes that were judged and the drivers to switch off, or a refusal. */
async function judgedListing(
  base: Pick<SpawnPort, 'runBytes'>,
  program: string,
  args: readonly string[],
  options: SpawnOptions | undefined,
): Promise<{ readonly listed: Awaited<ReturnType<SpawnPort['runBytes']>>; readonly names: readonly string[] }> {
  const probe = [...args.slice(0, gitCommandIndex(args)), ...CONFIG_LISTING];
  const { stdin: _stdin, ...rest } = options ?? {};
  let listed: Awaited<ReturnType<SpawnPort['runBytes']>>;
  try {
    listed = await base.runBytes(program, Object.freeze(['-c', 'safe.bareRepository=explicit', ...probe]), {
      ...rest,
      maxStdoutBytes: FILTER_PREFLIGHT_LIMIT,
    });
  } catch {
    throw new PermissionError('Git could not be started safely on a read-only pinned root.');
  }
  if (listed.exitCode !== 0 || listed.timedOut === true || listed.stdoutTruncated)
    throw new PermissionError(
      'the repository configuration could not be listed, so Git was not started on a read-only pinned root.',
    );
  const names = judgeConfigListing(listed.stdout);
  if (names === undefined)
    throw new PermissionError(
      'the repository names a content filter that cannot be switched off safely, so Git was not started on a read-only pinned root.',
    );
  return { listed, names };
}

/**
 * Whether `program` is declared: a declared name matches the program or its basename (an absolute path to a declared
 * program passes, today's rule); an installed item that names an ABSOLUTE path allows exactly that path, never another
 * file of the same name. A `{ resolver }` entry's answers follow the same rule (an absolute answer allows only that
 * path, a bare name its basename), never a wildcard. Shared with the test host so both refuse alike.
 *
 * `$daemon` is the daemon's own executable, a program that can run anything its arguments say, so it is granted only as
 * `<daemon> --plugin-child <program> …` (`plugin-child.ts` then runs only a declared worker program): given the `args`
 * of a call, any other first argument is refused. A caller that names no arguments asks only whether the program is declared.
 */
export function spawnPermitted(
  declared: readonly PermissionEntry[],
  items: ItemReachOf,
  program: string,
  resolve: ResolverOf = NO_RESOLVERS,
  args?: readonly string[],
): boolean {
  const named = expand(declared, items, 'programs');
  if (
    programAmong(
      named.filter(entry => entry !== DAEMON_PROGRAM),
      program,
    ) ||
    programAmong(resolverAnswers(declared, resolve), program)
  )
    return true;
  return programAmong(named, program) && (args === undefined || args[0] === PLUGIN_CHILD_FLAG);
}

/** Whether `hostname` is declared, directly or by an installed item of a declared `{ items }` kind. */
export function hostPermitted(
  declared: readonly PermissionEntry[],
  items: ItemReachOf,
  hostname: string,
  resolve: ResolverOf = NO_RESOLVERS,
  host: string = hostname,
): boolean {
  const named = expand(declared, items, 'hosts');
  return named.includes(WILDCARD) || hostAllowed(hostname, named) || resolverAllows(declared, resolve, hostname, host);
}

/** What the host hands the restrict wrappers: a non-core manifest's `'*'` is dropped, so it grants nothing. */
export function effectivePermissions(plugin: string, declared: readonly PermissionEntry[]): readonly PermissionEntry[] {
  return (CORE_IDS as readonly string[]).includes(plugin) ? declared : declared.filter(entry => entry !== WILDCARD);
}

/**
 * The plugins that may declare `permissions.revealMinted` (the Vault's one getter, docs/secrets.md › The one exception):
 * MCP, for a running ferret's renewed MCP token, and the ChatGPT sign-in, for a running ferret's renewed ChatGPT access
 * token. Each reads back only a secret it minted itself. No other plugin may.
 */
export const REVEAL_MINTED_PLUGINS: readonly string[] = ['mcp', 'chatgpt-signin'];

/** The only plugin that may declare `permissions.helperChannel` (docker's credential helper, docs/secrets.md). */
export const HELPER_CHANNEL_PLUGINS: readonly string[] = ['accounts'];

/**
 * Refuses, at boot and before the plugin builds, a manifest that declares a permission only one plugin may hold: marks
 * it failed with the reason and answers `true`. It reads the manifest alone, so it holds whether the plugin needs the
 * Vault, only uses it, or names no Vault at all.
 */
export async function refusedPermission(
  manifest: Pick<Manifest, 'id' | 'title' | 'permissions'>,
  failed: (id: string, why: string) => Promise<void>,
): Promise<boolean> {
  if (manifest.permissions?.helperChannel === true && !HELPER_CHANNEL_PLUGINS.includes(manifest.id)) {
    await failed(
      manifest.id,
      `${manifest.title} declares permissions.helperChannel, which only ${HELPER_CHANNEL_PLUGINS.join(' and ')} may hold.`,
    );
    return true;
  }
  if (manifest.permissions?.revealMinted !== true || REVEAL_MINTED_PLUGINS.includes(manifest.id)) return false;
  await failed(
    manifest.id,
    `${manifest.title} declares permissions.revealMinted, which only ${REVEAL_MINTED_PLUGINS.join(' and ')} may hold.`,
  );
  return true;
}

/** Only declared programs (§3.7); authorization and forwarding use the same kernel-owned, frozen argv snapshot. */
export function restrictSpawn(
  plugin: string,
  declared: readonly PermissionEntry[],
  base: SpawnPort,
  items: ItemReachOf = NO_ITEMS,
  pins?: Pick<PinRegistry, 'lookup'>,
  resolve: ResolverOf = NO_RESOLVERS,
  readOnlySpawn?: readonly ReadOnlySpawnEntry[],
): SpawnPort {
  /** Refuses an undeclared program, and a pinned cwd this plugin's roots did not mint; a Linux pin's alias is used. */
  const check = <O extends SpawnOptions | undefined>(
    program: string,
    args: readonly string[],
    options: O,
    allowTied = false,
  ): PinnedSpawn<O> => {
    // A detached start is offered only by `allowDetachedSpawn` around this port; through this one it is refused.
    if (detachedAsked(options)) throw new PermissionError(detachedNotOffered(plugin, program));
    // A tied start is a long-lived child: only `start` offers it (the requested program is judged below, like any other).
    if (tiedAsked(options) && !allowTied)
      throw new PermissionError(
        `${plugin} may not run ${programName(program)} tied to the daemon: only a start can be.`,
      );
    if (!spawnPermitted(declared, items, program, resolve, args))
      throw new PermissionError(`${plugin} may not run ${programName(program)}: its manifest does not declare it.`);
    return pinnedSpawn(plugin, program, args, options, pins, readOnlySpawn);
  };
  return {
    run: async (program, args, options) => {
      const argv = Object.freeze([...args]);
      const { options: forwarded, readGit } = check(program, argv, options);
      return await base.run(
        program,
        readGit ? await readGitArguments(base, program, argv, forwarded) : argv,
        forwarded,
      );
    },
    runBytes: async (program, args, options) => {
      const argv = Object.freeze([...args]);
      const { options: forwarded, readGit } = check(program, argv, options);
      // The same listing twice in a row proves nothing more: the bytes the preflight judged are handed on, so the caller reads exactly
      // what was judged. Every refusal stays the preflight's.
      if (readGit && asksTheListing(argv, { ...forwarded }))
        return (await judgedListing(base, program, argv, forwarded)).listed;
      return await base.runBytes(
        program,
        readGit ? await readGitArguments(base, program, argv, forwarded) : argv,
        forwarded,
      );
    },
    start: (program, args, options) => {
      const argv = Object.freeze([...args]);
      const { options: forwarded, readGit } = check(program, argv, options, true);
      // The driver preflight is asynchronous and a start cannot wait for it: a read pin starts no Git child this way.
      if (readGit) throw new PermissionError(`${plugin} may not start a long-lived git on a read-only pinned root.`);
      // `tied` goes on to the adapter with the program it was judged for: the adapter starts that program itself and
      // runs the kernel's watcher beside it, which the manifest never names and the plugin cannot give anything to.
      return base.start(program, argv, forwarded);
    },
  };
}

/**
 * `SpawnOptions.detached` (kernel batch #15) around a `restrictSpawn` port: a call without `detached` goes to
 * `restricted` unchanged; a detached one is judged by `detachedRefusal` (`permissions.detached` by name, inside
 * `permissions.spawn`, `start` only, none of the refused options) and, allowed, started on `base` directly. `started`
 * hears the program's NAME and the pid, never its arguments (a URL may carry a query).
 */
export function allowDetachedSpawn(
  plugin: string,
  declared: readonly string[] | undefined,
  spawnDeclared: readonly PermissionEntry[],
  restricted: SpawnPort,
  base: SpawnPort,
  items: ItemReachOf = NO_ITEMS,
  started: (program: string, pid: number) => void = () => undefined,
  resolve: ResolverOf = NO_RESOLVERS,
): SpawnPort {
  const judge = (call: DetachedCall, program: string, args: readonly string[], options: SpawnOptions): void => {
    const why = detachedRefusal(
      plugin,
      declared,
      spawnPermitted(spawnDeclared, items, program, resolve, args),
      call,
      program,
      options,
    );
    if (why !== undefined) throw new PermissionError(why);
  };
  return {
    run: async (program, args, options) => {
      if (detachedAsked(options)) judge('run', program, args, options);
      return await restricted.run(program, args, options);
    },
    runBytes: async (program, args, options) => {
      if (detachedAsked(options)) judge('runBytes', program, args, options);
      return await restricted.runBytes(program, args, options);
    },
    start: (program, args, options) => {
      if (!detachedAsked(options)) return restricted.start(program, args, options);
      if (tiedAsked(options))
        throw new PermissionError(
          `${plugin} may not start ${programName(program)} both detached and tied to the daemon.`,
        );
      const argv = Object.freeze([...args]);
      judge('start', program, argv, options);
      const handle = base.start(program, argv, options);
      started(programName(program), handle.pid);
      return handle;
    },
  };
}

/** HTTP only to hosts the manifest declared in `permissions.network`; refused before a socket opens. */
export function restrictFetch(
  plugin: string,
  declared: readonly PermissionEntry[],
  base: FetchPort,
  items: ItemReachOf = NO_ITEMS,
  resolve: ResolverOf = NO_RESOLVERS,
): FetchPort {
  return {
    request: async (url, init) => {
      let parsed: URL;
      try {
        parsed = new URL(String(url));
      } catch {
        throw new PermissionError(`${plugin} asked for a malformed address.`);
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
        throw new PermissionError(`${plugin} may only make HTTP requests.`);
      if (!hostPermitted(declared, items, parsed.hostname, resolve, parsed.host))
        throw new PermissionError(`${plugin} may not reach ${parsed.hostname}: its manifest does not declare it.`);
      // Redirects are not followed blindly: a declared host could bounce the request anywhere.
      return await base.request(parsed, { ...init, redirect: 'manual' });
    },
  };
}

/**
 * Opens a Vault `ChildEnvironment` handle inside the kernel, at the moment the child starts (lead decision 9). The half
 * only ever held the opaque handle; the values go from the opener straight into the adapter's spawn call.
 */
export function openChildEnvironments(base: SpawnPort, opener: () => ChildEnvironmentOpener | undefined): SpawnPort {
  const resolved = (options?: SpawnOptions): SpawnOptions | undefined =>
    options?.env === undefined ? options : { ...options, env: resolveEnv(options.env, opener()) };
  return {
    run: async (program, args, options) => await base.run(program, args, resolved(options)),
    runBytes: async (program, args, options) => await base.runBytes(program, args, resolved(options)),
    start: (program, args, options) => base.start(program, args, resolved(options)),
  };
}

/** How a plugin's lifecycle ends the grants of its workers: `onStop` registers, `stopping` refuses a late start. */
export interface WorkerGrantEnding {
  onStop(fn: () => void): void;
  stopping(): boolean;
}

/**
 * The worker programs a plugin declares (its half's `workers`), for the one rule that needs them: in a COMPILED binary
 * a worker program is found by its file stem alone, so the URL a plugin starts must carry the stem of a program the
 * plugin declares — a typo or an undeclared spelling that happens to share a declared stem would start that program
 * instead of failing. From source the URL is the file itself and nothing is checked.
 */
export interface DeclaredWorkers {
  readonly urls: () => Readonly<Record<string, URL>> | undefined;
  /** Whether the binary is compiled; this process's own answer unless a test asks how a compiled one behaves. */
  readonly compiled?: boolean;
}

/** The embedded file of a worker URL, or `undefined` when its name cannot be read (broken percent escapes). */
function stemOf(url: URL): string | undefined {
  try {
    return embeddedWorkerFile(url);
  } catch {
    return undefined;
  }
}

/**
 * Workers for one plugin: each `state` grant is resolved by that plugin's own state port (declared, sqlite only, in
 * its folder) and handed to the worker as `workerData`; an ungrantable one refuses the start before a thread exists.
 * `roots` and `network` are granted from `reach` (this plugin's own roots port and `kernel.fetch`): READ-ONLY roots and
 * the manifest's own hosts, served over one channel the kernel keeps the main end of; anything the manifest does not
 * declare refuses the start. The plugin's options are never forwarded as they are: only what is named below goes in.
 */
export function workersFor(
  base: WorkersPort,
  grant: () => ((def: StateFileDef, name?: string) => { readonly path: string; readonly label: string }) | undefined,
  reach?: WorkerGrantSources,
  ending?: WorkerGrantEnding,
  declared?: DeclaredWorkers,
): WorkersPort {
  // One entry per live granted worker, drained by ONE stop handler for the plugin: a worker that ends takes its entry out.
  const live = new Set<() => void>();
  let registered = false;
  return {
    // A store's own report (`track`, `warn`) is the base port's, passed through as it is.
    ...(base.track === undefined ? {} : { track: base.track }),
    ...(base.warn === undefined ? {} : { warn: base.warn }),
    start: (given, options) => {
      // ONE reading of the URL, checked and started: the caller's own URL is mutable, and reading `options` below runs
      // the caller's getters, which could retarget it between the stem check and the start.
      const moduleUrl = new URL(given.href);
      if (declared !== undefined && moduleUrl.protocol === 'file:' && (declared.compiled ?? isCompiledModule())) {
        const stem = stemOf(moduleUrl);
        const known = Object.values(declared.urls() ?? {}).map(stemOf);
        if (stem === undefined || !known.includes(stem))
          throw new TypeError('this plugin declares no worker program by that file name');
      }
      const wanted = options?.state ?? [];
      const resolve = grant();
      if (wanted.length > 0 && resolve === undefined) throw new TypeError('this plugin has no state to grant a worker');
      const grants = wanted.map(entry => {
        const def = 'def' in entry ? entry.def : entry;
        const name = 'def' in entry ? entry.name : undefined;
        const at = (resolve as NonNullable<typeof resolve>)(def, name);
        return {
          file: { name: def.name, path: def.path, store: def.store, format: def.format },
          ...(name === undefined ? {} : { name }),
          path: at.path,
          label: at.label,
        };
      });
      const asked = (options?.roots?.length ?? 0) > 0 || options?.network !== undefined;
      if (asked && ending?.stopping() === true)
        throw new TypeError('this plugin has stopped, so it cannot start a worker with grants');
      if (asked && reach === undefined) throw new TypeError('this plugin has no roots or network to grant a worker');
      const served =
        reach === undefined
          ? undefined
          : serveWorkerGrants(reach, { roots: options?.roots, network: options?.network });
      const forward = {
        ...(options?.name === undefined ? {} : { name: options.name }),
        ...(options?.env === undefined ? {} : { env: options.env }),
        ...(grants.length === 0 && served === undefined
          ? {}
          : {
              workerData: {
                ...(grants.length === 0 ? {} : { [WORKER_STATE_KEY]: grants }),
                ...(served === undefined ? {} : { [WORKER_GRANTS_KEY]: served.data }),
              },
            }),
        ...(served === undefined ? {} : { transferList: served.transfer }),
      };
      if (served === undefined) return base.start(moduleUrl, forward);
      let handle: ReturnType<WorkersPort['start']>;
      try {
        handle = base.start(moduleUrl, forward);
      } catch (error) {
        served.close();
        throw error;
      }
      // The channel lives and dies with the thread: a dead worker's requests are not answered. It also ends with the
      // plugin: a plugin that failed to build or stopped keeps no grant, and its thread is ended with it.
      const entry = (): void => {
        served.close();
        void Promise.resolve(handle.terminate()).catch(() => undefined);
      };
      live.add(entry);
      if (ending !== undefined && !registered) {
        registered = true;
        ending.onStop(() => {
          const entries = [...live];
          live.clear();
          for (const end of entries) end();
        });
      }
      handle.onExit(() => {
        live.delete(entry);
        served.close();
      });
      return {
        ...handle,
        terminate: async () => {
          live.delete(entry);
          served.close();
          await handle.terminate();
        },
      };
    },
  };
}

/**
 * WebSocket clients only to hosts the manifest declared in `permissions.network`, `ws:`/`wss:` only; refused with the
 * same `PermissionError` as {@link restrictFetch}, synchronously, before a socket opens.
 */
export function restrictWebSocket(
  plugin: string,
  declared: readonly PermissionEntry[],
  base: WebSocketPort,
  items: ItemReachOf = NO_ITEMS,
  resolve: ResolverOf = NO_RESOLVERS,
): WebSocketPort {
  return {
    connect: url => {
      let parsed: URL;
      try {
        parsed = new URL(String(url));
      } catch {
        throw new PermissionError(`${plugin} asked for a malformed address.`);
      }
      if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:')
        throw new PermissionError(`${plugin} may only open WebSocket connections.`);
      if (!hostPermitted(declared, items, parsed.hostname, resolve, parsed.host))
        throw new PermissionError(`${plugin} may not reach ${parsed.hostname}: its manifest does not declare it.`);
      return base.connect(parsed);
    },
  };
}
