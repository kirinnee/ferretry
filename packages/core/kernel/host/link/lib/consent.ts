/**
 * WHAT THE OWNER OF A LINKED MACHINE ALLOWS (FT-24 part b): the folders a ferret may be started in there, kept in
 * `allow.json` beside the host key. It is written only by `fyd tails allow` and `deny`, typed on that machine; no bus method
 * writes it, and nothing is allowed until somebody types one. An allowed folder is where an agent starts, not a sandbox: a
 * ferret there runs as this machine's user.
 *
 * Every read fails closed: a file that cannot be trusted or parsed allows nothing and says why. The list is given to ONE
 * daemon, the one this machine was paired with when it was typed: paired with another, it allows nothing.
 */
import { z } from 'zod';
import type { LinkHostLogin, LinkHostOffer } from '../../../contract/host-link.ts';

/** The harnesses a linked machine may be allowed for. Codex joins when its launch builder moves. */
const HARNESSES = ['claude-code'] as const;
type Harness = (typeof HARNESSES)[number];

const MAX_FOLDERS = 64;
/** Closed on purpose: a name travels to the daemon and back in a start request, so it can never read as an option. */
const NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/u;

const Folder = z.strictObject({
  name: z.string().regex(NAME),
  /** The real path, as it resolved when it was allowed. */
  path: z.string().startsWith('/'),
  harness: z.array(z.enum(HARNESSES)).min(1),
  auto: z.boolean(),
});
export type AllowedFolder = z.infer<typeof Folder>;

const AllowFile = z.strictObject({
  version: z.literal(1),
  /** The daemon these folders were allowed to. */
  daemonId: z.string().min(1),
  folders: z.array(Folder).max(MAX_FOLDERS),
});

const NOT_PAIRED = 'This machine is not paired with a daemon yet: pair first (fyd tails link), then allow folders.';

/** What is said of a list given to another daemon. */
export const otherDaemon = (given: string): string =>
  `allow.json was written for another daemon (${given}), so it allows nothing here; allow your folders again.`;

/** One command's turn at the list: taken before it is read, so another command's change is never written over. */
export interface ConsentLock {
  /** Replaces the list with this text and ends the turn. */
  readonly commit: (text: string) => Promise<void>;
  /** Ends the turn without writing; nothing after a commit. */
  readonly release: () => Promise<void>;
}

export interface ConsentStore {
  /** The file's text; `undefined` when there is none. Rejects with a sentence when somebody else could have written it. */
  readonly read: () => Promise<string | undefined>;
  /** Waits briefly for another command to finish; rejects with a sentence when it does not. */
  readonly lock: () => Promise<ConsentLock>;
}

export interface ConsentPlaces {
  /** The real path of a folder, or `undefined` when there is no folder there. */
  readonly realFolder: (path: string) => Promise<string | undefined>;
  /** What no allowed folder may be in or contain: the Ferretry home (the host key is in it) and every harness home. */
  readonly forbidden: readonly string[];
}

/** Whether `path` is `root` or inside it. */
const under = (path: string, root: string): boolean =>
  path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`);

/**
 * The forbidden place `path` (already real) lies in or holds. Holding one counts too: an agent started in the parent reads
 * the key and the sign-ins as files of its own project.
 */
async function forbiddenBy(
  places: ConsentPlaces,
  path: string,
): Promise<{ readonly root: string; readonly holds: boolean } | undefined> {
  for (const root of places.forbidden) {
    const real = (await places.realFolder(root)) ?? root;
    if (under(path, real)) return { root, holds: false };
    if (under(real, path)) return { root, holds: true };
  }
  return undefined;
}

/** The folders allowed to `daemonId`; `other` names the daemon the list was given to when it is not this one. */
export async function readAllowed(
  store: ConsentStore,
  daemonId: string | undefined,
): Promise<{ readonly folders: readonly AllowedFolder[]; readonly other?: string } | { readonly refused: string }> {
  let text: string | undefined;
  try {
    text = await store.read();
  } catch (error) {
    return { refused: error instanceof Error ? error.message : 'allow.json could not be read.' };
  }
  if (text === undefined) return { folders: [] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const parsed = AllowFile.safeParse(value);
  if (!parsed.success)
    return { refused: 'allow.json is damaged, so nothing is allowed; delete it and allow your folders again.' };
  return parsed.data.daemonId === daemonId
    ? { folders: parsed.data.folders }
    : { folders: [], other: parsed.data.daemonId };
}

const listText = (daemonId: string, folders: readonly AllowedFolder[]): string =>
  `${JSON.stringify({ version: 1, daemonId, folders }, null, 2)}\n`;

/** Runs `change` on the list while no other command can: it reads, decides and commits inside one turn. */
async function inTurn<T>(
  store: ConsentStore,
  change: (commit: ConsentLock['commit']) => Promise<T>,
): Promise<T | { readonly refused: string }> {
  let lock: ConsentLock;
  try {
    lock = await store.lock();
  } catch (error) {
    return { refused: error instanceof Error ? error.message : 'allow.json could not be changed.' };
  }
  try {
    return await change(lock.commit);
  } finally {
    await lock.release();
  }
}

/** Whether a start in an allowed folder would still be in the folder that was allowed. */
export async function stillThere(places: ConsentPlaces, folder: AllowedFolder): Promise<boolean> {
  const now = await places.realFolder(folder.path);
  return now === folder.path && (await forbiddenBy(places, now)) === undefined;
}

export interface AllowRequest {
  readonly folder: string;
  readonly harness: string;
  readonly auto: boolean;
  readonly name: string | undefined;
}

/** Allows one folder, replacing what was allowed for that folder before: what was typed last is what counts. */
export async function allowFolder(
  store: ConsentStore,
  places: ConsentPlaces,
  daemonId: string | undefined,
  asked: AllowRequest,
): Promise<{ readonly allowed: AllowedFolder; readonly replaced?: string } | { readonly refused: string }> {
  if (daemonId === undefined) return { refused: NOT_PAIRED };
  const harness = HARNESSES.find(known => known === asked.harness);
  if (harness === undefined) return { refused: `--harness must be one of: ${HARNESSES.join(', ')}.` };
  const path = await places.realFolder(asked.folder);
  if (path === undefined) return { refused: `There is no folder at ${asked.folder}.` };
  const forbidden = await forbiddenBy(places, path);
  if (forbidden !== undefined)
    return {
      refused: forbidden.holds
        ? `${path} contains ${forbidden.root}, which holds keys or sign-ins: allow a folder inside it instead.`
        : `${path} is inside ${forbidden.root}, which holds keys or sign-ins: it can never be allowed.`,
    };
  return await inTurn(store, async commit => {
    const read = await readAllowed(store, daemonId);
    if ('refused' in read) return read;
    const before = read.folders.find(folder => folder.path === path);
    const others = read.folders.filter(folder => folder.path !== path);
    const name = asked.name ?? before?.name ?? path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    if (!NAME.test(name))
      return {
        refused: `"${name}" cannot be a folder's name (small letters, digits, ".", "_" and "-", starting with a letter or digit): give one with --name.`,
      };
    const taken = others.find(folder => folder.name === name);
    if (taken !== undefined)
      return { refused: `"${name}" already names ${taken.path}: give this folder another with --name.` };
    if (others.length >= MAX_FOLDERS) return { refused: `No more than ${MAX_FOLDERS} folders can be allowed.` };
    const allowed: AllowedFolder = { name, path, harness: [harness satisfies Harness], auto: asked.auto };
    await commit(listText(daemonId, [...others, allowed]));
    return { allowed, ...(read.other === undefined ? {} : { replaced: read.other }) };
  });
}

/** Takes a folder back, by its name or its path (a folder that has since moved or gone is still named by both). */
export async function denyFolder(
  store: ConsentStore,
  places: ConsentPlaces,
  daemonId: string | undefined,
  which: string,
): Promise<{ readonly denied: AllowedFolder } | { readonly refused: string }> {
  if (daemonId === undefined) return { refused: NOT_PAIRED };
  const real = await places.realFolder(which);
  return await inTurn(store, async commit => {
    const read = await readAllowed(store, daemonId);
    if ('refused' in read) return read;
    if (read.other !== undefined) return { refused: otherDaemon(read.other) };
    const denied =
      read.folders.find(folder => folder.name === which) ??
      read.folders.find(folder => folder.path === which || folder.path === real);
    if (denied === undefined) return { refused: `Nothing is allowed by the name or path ${which}.` };
    await commit(
      listText(
        daemonId,
        read.folders.filter(folder => folder !== denied),
      ),
    );
    return { denied };
  });
}

/** What this machine tells the daemon it offers: names only, and only folders a start would still be in. */
export async function hostOffer(
  store: ConsentStore,
  places: ConsentPlaces,
  daemonId: string,
  logins: () => Promise<readonly LinkHostLogin[]>,
  say: (line: string) => void,
): Promise<LinkHostOffer> {
  const read = await readAllowed(store, daemonId);
  if ('refused' in read) say(read.refused);
  else if (read.other !== undefined) say(otherDaemon(read.other));
  const folders = [];
  for (const folder of 'folders' in read ? read.folders : []) {
    if (await stillThere(places, folder))
      folders.push({ name: folder.name, harness: [...folder.harness], auto: folder.auto });
  }
  return { folders, logins: await logins() };
}
