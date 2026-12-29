/**
 * The pure rules of `RootHandle.linkTo`, `RootHandle.setMode`, `RootHandle.rename`, `RootHandle.unlink` and
 * `RootsPort.harnessFile` (§7.7): one fact, read by the real roots port (`./roots.ts`, which adds the descriptor
 * checks) and by the testing host, so a plugin's unit test meets exactly the refusals production makes.
 */
import { posix } from 'node:path';
import { insideFence } from '../contract/home.ts';
import type { DirectoryChainFault, DirectoryChainProblem, RootName } from '../contract/ports.ts';
import { RootError } from './root-reads.ts';

/**
 * The roots a link may be WRITTEN into: internal, writable, made by the kernel, and holding a harness's home (a runtime
 * home in `fleet`, an agent home in `agent-homes`). Never an owner's root, never `sessions` or `credentials` (their
 * owners write files, not pointers), never `downloads` or `worktrees`.
 */
const LINK_ROOTS: ReadonlySet<RootName> = new Set(['fleet', 'agent-homes']);

/** Whether `linkTo` may write a link into this root. */
export function takesLinks(name: RootName): boolean {
  return LINK_ROOTS.has(name);
}

/**
 * The roots an entry may be MOVED inside (`RootHandle.rename`): the same internal, writable, kernel-made roots a link
 * may be written into, plus plugin-sources. Although people edit plugins there, that root is kernel-made and
 * exclusive to Plugin Host; it needs whole-folder staged replacements. This does not permit making links there.
 * Never an owner's root, never a read-only one.
 */
const RENAME_ROOTS: ReadonlySet<RootName> = new Set(['fleet', 'agent-homes', 'plugin-sources']);

/** Whether `rename` may move an entry inside this root. */
export function takesRenames(name: RootName): boolean {
  return RENAME_ROOTS.has(name);
}

/** Whether `publishFile` may move a file already on the disk onto a name in this root: the plugins' own downloaded programs, nothing else. */
export function takesFilePublish(name: RootName): boolean {
  return name === 'downloads';
}

/**
 * The roots a file may be written in PIECES (`RootHandle.pieces`): the sessions root ONLY. A finished part is MOVED onto another
 * name, and a rename is allowed in three roots only ({@link takesRenames}); pieces must not open the same act in the others
 * (harness homes, a person's projects). Never an owner's root, never a read-only one.
 */
export function takesPieces(name: RootName): boolean {
  return name === 'sessions';
}

/**
 * The refusal `rename` gives before any disk is asked, from the two names alone: `undefined` when both are sane. A
 * name is a string without NUL whose segments (after the one leading `/` of an absolute path) are all plain: no
 * `..`, no `.` and none empty (`a//b`, a trailing `/`), so both hosts read the same name the same way. The same name
 * at both ends moves nothing and is refused (`outside`) rather than reported as done.
 */
export function renameNamesRefusal(from: string, to: string): 'outside' | undefined {
  for (const name of [from, to]) {
    if (typeof name !== 'string' || name === '' || name.includes('\0')) return 'outside';
    const segments = name.split('/');
    if (name.startsWith('/')) segments.shift();
    if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return 'outside';
  }
  return from === to ? 'outside' : undefined;
}

/**
 * The bits `setMode` sets, or `undefined` for a mode that is refused (not an integer in `0..0o7777`). An internal root
 * keeps `mode & 0o700`: no group or other bit, ever. Any other writable root keeps `mode & 0o777`. Neither ever sets
 * setuid, setgid or sticky. Whether the root is writable at all is the caller's question (refused before this).
 */
export function permittedMode(internal: boolean, mode: number): number | undefined {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) return undefined;
  return mode & (internal ? 0o700 : 0o777);
}

/** One plain file name: never `.` or `..`, never a pattern, a path or NUL. `'*'` is not one, so it matches nothing. */
const PLAIN_FILE_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._+-]{1,255}$/u;

/** Whether `name` is one plain file name (see {@link PLAIN_FILE_NAME}); a non-string is not one. */
export const isPlainFileName = (name: unknown): name is string =>
  typeof name === 'string' && PLAIN_FILE_NAME.test(name);

/** Why `harnessFile` refused, before any disk is asked. */
export type HarnessFileRefusal = 'not_declared' | 'outside' | 'fenced';

export interface HarnessFileAsk {
  readonly plugin: string;
  /** Whether this plugin may open a harness file at all (`harnessFileGrant`: Runtimes, which holds `harness-home`, and Logins for its three pinned files). */
  readonly mayHold: boolean;
  /** The manifest's `permissions.roots`. */
  readonly roots: readonly RootName[];
  /**
   * The ONLY absolute paths this plugin may open, when it holds no `harness-home` root and only the file exception
   * (`harnessFileGrant`; it declares no `harness-home` root, the pins are the whole grant): EMPTY when they cannot be
   * named (no owner home known), so nothing opens. Absent: no pin (the plugin holds the root, declared it, and any
   * declared name beside a harness home is its own).
   */
  readonly pins?: readonly string[];
  /** The manifest's `permissions.harnessFiles`. */
  readonly names: readonly string[] | undefined;
  /** The kernel's home: the fence the file must be outside of. */
  readonly home: string;
  readonly absolutePath: string;
}

/**
 * The lexical half of `harnessFile`: the plugin may hold `harness-home` and declared it; the basename is one the
 * manifest lists, exactly, as a plain name; the path is absolute, normalized (no `.`/`..` segment, no doubled or
 * trailing slash), has a folder, carries no NUL, and is outside the fence by name. A PINNED plugin (Logins) declares no
 * `harness-home` root and opens its pinned paths only. The real host then judges the folder by identity (a pinned
 * folder must also BE the real place the pin names) and the file by descriptor.
 */
export function harnessFileRefusal(ask: HarnessFileAsk): HarnessFileRefusal | undefined {
  if (!ask.mayHold || (ask.pins === undefined && !ask.roots.includes('harness-home'))) return 'not_declared';
  const path = ask.absolutePath;
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) return 'outside';
  if (posix.normalize(path) !== path || path.endsWith('/')) return 'outside';
  const leaf = posix.basename(path);
  if (posix.dirname(path) === path || !PLAIN_FILE_NAME.test(leaf)) return 'outside';
  const declared = (ask.names ?? []).filter(name => PLAIN_FILE_NAME.test(name));
  if (!declared.includes(leaf)) return 'not_declared';
  if (ask.pins !== undefined && !ask.pins.includes(path)) return 'outside';
  if (insideFence(ask.home, path)) return 'fenced';
  return undefined;
}

/**
 * The owner's own files Logins reads for its `store: host` logins: the two sign-in files in the harnesses' default folders, and
 * Claude Code's account file BESIDE `~/.claude`, which names the account that sign-in belongs to.
 */
const OWNER_SIGN_INS = [['.claude', '.credentials.json'], ['.codex', 'auth.json'], ['.claude.json']] as const;

/**
 * What a plugin may do with `RootsPort.harnessFile`, from whether it HOLDS the `harness-home` root (`holdsRoot`, the
 * roots port's own ownership fact) and the owner's home. The holder (Runtimes) may open any declared name beside a
 * harness home. Logins holds no root and may open exactly THREE files: the owner's default sign-ins
 * (`<owner home>/.claude/.credentials.json` and `<owner home>/.codex/auth.json`: the first is read for its expiry and
 * shape to say whether a `store: host` login is dead, both for the one free usage read the owner allowed and to say in one word
 * whether a key or an account lies there) and
 * `<owner home>/.claude.json` (read for the two ids of the account a `store: host` Claude login is), never another
 * file of the same name, and needs no `harness-home` declaration for them. Where the person's Codex home is named elsewhere
 * (`codexHome`), the default folder's file is not the one a ferret signs in with, so it is not opened. With no owner home known
 * (none, relative, not normalized, or the filesystem root the kernel substitutes for an unset `HOME`) it opens nothing
 * (`pins: []`). Any other plugin may open nothing. One fact, read by the real roots port and the testing host.
 */
export function harnessFileGrant(
  plugin: string,
  holdsRoot: boolean,
  ownerHome: string | undefined,
  codexHome?: string,
): Pick<HarnessFileAsk, 'mayHold' | 'pins'> {
  if (holdsRoot) return { mayHold: true };
  if (plugin !== 'logins') return { mayHold: false };
  const known =
    ownerHome !== undefined &&
    ownerHome !== '/' &&
    ownerHome.startsWith('/') &&
    posix.normalize(ownerHome) === ownerHome &&
    !ownerHome.endsWith('/');
  if (!known) return { mayHold: true, pins: [] };
  const moved = codexHome !== undefined && codexHome !== posix.join(ownerHome, '.codex');
  const files = OWNER_SIGN_INS.filter(([folder]) => !(moved && folder === '.codex'));
  return { mayHold: true, pins: files.map(file => posix.join(ownerHome, ...file)) };
}

/**
 * The roots a link may be REMOVED from (`RootHandle.unlink`): the same internal, writable, kernel-made roots a link
 * may be written into, and no other. Never an owner's root, never a read-only one.
 */
const UNLINK_ROOTS: ReadonlySet<RootName> = new Set(['fleet', 'agent-homes']);

/** Whether `unlink` may remove a link inside this root. */
export function takesUnlinks(name: RootName): boolean {
  return UNLINK_ROOTS.has(name);
}

/**
 * The refusal `unlink` gives before any disk is asked, from the name alone: `undefined` when it is sane. A name is a
 * string without NUL, with no `..` segment and at least one segment.
 */
export function unlinkNameRefusal(name: string): 'outside' | undefined {
  return typeof name !== 'string' || name === '' || name.includes('\0') || name.split('/').includes('..')
    ? 'outside'
    : undefined;
}

/**
 * The roots that take an ABSOLUTE folder the caller names and so may also take `within`, the anchor above it
 * (`RootsPort.root(name, { subfolder, within })`). Any other root given a `within` resolves nothing.
 */
const ANCHORED_ROOTS: ReadonlySet<RootName> = new Set(['imports', 'harness-history', 'harness-home', 'project-files']);

/** Whether this root may be scoped with a `within` anchor. */
export function takesAnchor(name: RootName): boolean {
  return ANCHORED_ROOTS.has(name);
}

/**
 * Whether a `project-files` scope folder resolves to exactly its spelling BELOW the anchor (S179): `realFolder` (the
 * folder's real path) equals `realAnchor` (the real path of `within`) joined with the folder's path relative to
 * `within`. Without `within` the folder is its own anchor and must be its own real path (`realFolder === folder`). The
 * anchor and everything above it may be links; a link BELOW it makes the two differ. One fact, read by the real roots
 * port (disk answers) and by the testing host (its flat world's answers).
 */
export function spellingHolds(
  folder: string,
  within: string | undefined,
  realFolder: string,
  realAnchor: string,
): boolean {
  return realFolder === (within === undefined ? folder : posix.join(realAnchor, posix.relative(within, folder)));
}

/**
 * The folders, from the anchor's FIRST CHILD down to the scoped `folder` (the folder included, the anchor NOT), that the
 * kernel must find to be no link; `undefined` when `within` is not `folder` itself or one of its ancestors, or is not a
 * plain absolute folder (no NUL, no `.`, `..` or empty segment, never the filesystem root). Compared COMPONENT by
 * component: `/p/.claud` and `/p/.claude2` are not ancestors of `/p/.claude/skills`, whatever their spelling shares.
 * The anchor is the caller's own named base and is never looked at (a symlinked project folder works, as it did
 * where `checkedFolder` looked only at the parts below its root), and neither are the anchor's ancestors. When `within`
 * IS `folder` the walk is empty: it checks nothing, exactly as no `within` at all — allowed, never refused.
 * One fact, read by the real roots port and by the testing host.
 */
export function anchorWalk(folder: string, within: string): readonly string[] | undefined {
  const plain = (path: string): readonly string[] | undefined => {
    if (typeof path !== 'string' || path === '/' || !path.startsWith('/') || path.includes('\0')) return undefined;
    const parts = path.slice(1).split('/');
    return parts.some(part => part === '' || part === '.' || part === '..') ? undefined : parts;
  };
  const below = plain(folder);
  const anchor = plain(within);
  if (below === undefined || anchor === undefined || anchor.length > below.length) return undefined;
  if (anchor.some((part, index) => part !== below[index])) return undefined;
  return below.slice(anchor.length).map((_, index) => `/${below.slice(0, anchor.length + index + 1).join('/')}`);
}

/** What the chain policy needs of one folder on the way: the entry itself (`lstat`), nothing else. */
export interface ChainEntry {
  readonly kind: 'file' | 'directory' | 'link' | 'other';
  readonly owner: number;
  readonly mode: number;
}

/**
 * The directory-chain policy (`RootHandle.checkPrivateChain`, v4's launch-overlay `#ensureDirectory` as a kernel fact),
 * for ONE folder: `undefined` entry is missing; a link is refused whatever it points at; anything but a folder is not a
 * folder; an owner other than `uid` (or no known `uid`: nothing is proved) is refused; and a mode with a group or other
 * WRITE bit is refused. Read bits are none of its business (`0755` passes). One fact, read by the real roots port and
 * by the testing host.
 */
export function chainFault(entry: ChainEntry | undefined, uid: number | undefined): DirectoryChainFault | undefined {
  if (entry === undefined) return 'missing';
  if (entry.kind === 'link') return 'link';
  if (entry.kind !== 'directory') return 'not_directory';
  if (uid === undefined) return 'unknown_owner';
  if (entry.owner !== uid) return 'foreign_owner';
  if ((entry.mode & 0o022) !== 0) return 'writable_by_others';
  return undefined;
}

/** The plain sentence for a refused component (home-relative; `.` is the home): names the folder and the fix, no secret. */
export function chainProblem(
  component: string,
  fault: DirectoryChainFault,
  entry?: Pick<ChainEntry, 'mode'>,
): DirectoryChainProblem {
  const named = component === '.' ? 'the home' : component;
  const sentences: Readonly<Record<DirectoryChainFault, string>> = {
    missing: `${named} is missing, so no credential file is written under it`,
    not_directory: `${named} is not a plain directory, so no credential file is written under it`,
    link: `${named} is a symbolic link, so no credential file is written under it`,
    foreign_owner: `${named} is owned by another user, so no credential file is written under it`,
    writable_by_others: `${named} is writable by its group or by everyone${
      entry === undefined ? '' : ` (mode ${(entry.mode & 0o777).toString(8)})`
    }, so no credential file is written under it; make it private (mode 700)`,
    unknown_owner: `the daemon's own user could not be determined, so ${named} cannot be proved private and no credential file is written under it`,
    unreadable: `${named} could not be inspected, so no credential file is written under it`,
    outside_home: 'this folder is not below the home, so its folders are not judged here',
  };
  return { fault, component, reason: sentences[fault] };
}

/** A Claude Code conversation id (the folder under a project slug). Lower case, as the harness mints it. */
const SCRATCH_CONVERSATION = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** The sibling name a trashed unit is moved to (`.fy-remove-` and a SHA-256), the same spelling as a worktree's. */
const SCRATCH_HELD = '\\.fy-remove-[0-9a-f]{64}';
/**
 * The ONE shape the `scratch` root reaches, from the Claude Code scratch base (`/tmp/claude-<uid>`): a conversation folder
 * under a project slug (`-home-me-proj/<uuid>`), or a session folder under `s` (`s/<12 digits>`), or the held name
 * either is moved to, and whatever is inside them. The slug folder, `s`, the base itself, `briefs`, `heavy`, a lock, a loose
 * file and every other name are refused `outside` before the disk is asked, so no path this root is given can name them.
 */
const SCRATCH_UNIT = new RegExp(
  `^(?:-[A-Za-z0-9._-]{0,200}/(?:${SCRATCH_CONVERSATION}|${SCRATCH_HELD})|s/(?:[0-9]{12}|${SCRATCH_HELD}))(?:/.*)?$`,
  'u',
);

/** `outside` for a path (relative to the scratch base, no `..`) that is not inside one of the two unit shapes. */
export function scratchPathRefusal(relative: string): 'outside' | undefined {
  return SCRATCH_UNIT.test(relative) && !relative.includes('\0') ? undefined : 'outside';
}

/** What a `scratch` handle can do at all: look, and take away the unit it names (move it to its held name, put it back, remove it). */
const SCRATCH_CALLS: ReadonlySet<string> = new Set([
  'name',
  'internal',
  'resolve',
  'lstat',
  'entries',
  'list',
  'stat',
  'realPath',
  'fileIdentity',
  'remove',
  'quarantineRename',
  'quarantineRestore',
]);

/**
 * The `scratch` root narrowed to {@link SCRATCH_CALLS}: every other call (every write, link, rename, read of a file, pin) is
 * refused `read_only` here, so no new handle method can ever reach Claude's folder unless it is named above. Any other
 * root is returned as it is.
 */
export function narrowScratch<T extends object>(handle: T & { readonly name: RootName }): T {
  if (handle.name !== 'scratch') return handle;
  const refused = (): never => {
    throw new RootError('read_only', 'the scratch root only looks and removes');
  };
  return Object.fromEntries(
    Object.entries(handle).map(([key, value]) => [
      key,
      typeof value === 'function' && !SCRATCH_CALLS.has(key) ? refused : value,
    ]),
  ) as T;
}
