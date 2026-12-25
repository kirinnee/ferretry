/**
 * The copy a NEW build makes of the home before it opens a single file of it (docs/updating.md, "Going back").
 *
 * It runs under the home's lock, so nobody else is on the files; the databases are closed, so they are copied whole with
 * their -wal and -shm. It is the same code whichever way the daemon was started (`fy update`, a package manager, a
 * service restart), which is the point: every way ends in "a daemon of another build starts on this folder".
 *
 * The order is the promise: judge the build, count the room, prove nobody else has a database open, copy under a
 * temporary name, judge the copy WHOLE (every file and size, every database opens from the copy and passes
 * `quick_check`), and only then give it its name. A copy that is not whole is removed and the start is refused with one
 * sentence; nothing in the home was changed.
 */
import { type CopySkip, skipFor } from '../../manifest/copy-skips.ts';
import type { CopyDisk, DiskEntry } from './disk.ts';
import {
  BACKUPS_FOLDER,
  type Build,
  COPY_LIST_NAME,
  type CopyList,
  CopyListSchema,
  LAST_BUILD_PATH,
  type LastBuild,
  LastBuildSchema,
} from './records.ts';
import { type CopySize, decideSpace, spaceNeeded } from './space.ts';

/** The folders of the home a copy holds, plus the one file. */
const COPIED_FOLDERS = ['state', 'config'] as const;
const COPIED_FILE = 'home.json';
const PARTIAL = '.partial-';
const FINAL_NAME = /^\d{8}T\d{6}Z-/u;
const DATABASE = /\.(sqlite3?|db)$/u;
const SIDECAR = /-(wal|shm)$/u;
const COPY_LIST_LIMIT = 32 * 1024 * 1024;
const RECORD_LIMIT = 64 * 1024;

/** How many whole copies are kept; an older one goes only after the new build SERVED. */
const COPIES_KEPT = 2;

export interface BeforeStartInput {
  readonly home: string;
  readonly build: Build;
  readonly skips: readonly CopySkip[];
  readonly nowMs: number;
  readonly disk: CopyDisk;
}

export type BeforeStart =
  /** Same build, or a home that did not exist yet. */
  | { readonly kind: 'nothing' }
  | {
      readonly kind: 'copied';
      /** The folder name inside `backups/`. */
      readonly name: string;
      readonly reused: boolean;
      readonly files: number;
      readonly bytes: number;
      readonly from: Build | undefined;
    }
  /** No room, same forms: it starts, and says so (log line and doctor). */
  | { readonly kind: 'without-copy'; readonly note: string }
  /** One sentence; nothing was changed. */
  | { readonly kind: 'refused'; readonly sentence: string };

/** The record of the last build, or `undefined` when there is none or it cannot be read (then the home is "another build"). */
export async function readLastBuild(disk: CopyDisk, home: string): Promise<LastBuild | undefined> {
  const text = await disk.readText(`${home}/${LAST_BUILD_PATH}`, RECORD_LIMIT).catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const parsed = LastBuildSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const serializeLastBuild = (record: LastBuild): string => `${JSON.stringify(record, null, 2)}\n`;

const sameBuild = (a: Build | undefined, b: Build): boolean =>
  a !== undefined && a.version === b.version && a.buildTime === b.buildTime;

const sameBuildOrNone = (a: Build | undefined, b: Build | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.version === b.version && a.buildTime === b.buildTime;

/** `20261224T153000Z`: sorts as time, and carries no colon a file system might refuse. */
function stamp(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replaceAll(/[-:]/gu, '')
    .replace(/\.\d+Z$/u, 'Z');
}

interface Plan {
  readonly dirs: readonly string[];
  readonly files: readonly { readonly path: string; readonly size: number }[];
  readonly skipped: CopyList['skipped'];
  readonly size: CopySize;
}

/** What a copy would hold: whole folders minus the named places. Nothing is written. */
async function plan(disk: CopyDisk, home: string, skips: readonly CopySkip[]): Promise<Plan> {
  const dirs: string[] = [];
  const files: { path: string; size: number }[] = [];
  const skipped: { path: string; why: CopyList['skipped'][number]['why'] }[] = [];
  const left = (path: string): boolean =>
    skipped.some(entry => path === entry.path || path.startsWith(`${entry.path}/`));
  for (const folder of COPIED_FOLDERS) {
    const entries = [...(await disk.walk(`${home}/${folder}`))].sort((a, b) => (a.path < b.path ? -1 : 1));
    dirs.push(folder);
    for (const entry of entries) {
      const path = entry.path === '' ? folder : `${folder}/${entry.path}`;
      const skip = skipFor(skips, path);
      if (skip !== undefined) {
        if (!left(path)) skipped.push({ path, why: skip.why });
        continue;
      }
      if (left(path)) continue;
      if (entry.kind === 'directory') dirs.push(path);
      else if (entry.kind === 'file') files.push({ path, size: entry.size });
      else skipped.push({ path, why: entry.kind === 'unreadable' ? 'unreadable' : 'not-a-file' });
    }
  }
  const homeJson = await disk.fileSize(`${home}/${COPIED_FILE}`);
  if (homeJson !== undefined) files.push({ path: COPIED_FILE, size: homeJson });
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const biggest = files.reduce((most, file) => Math.max(most, file.size), 0);
  return { dirs, files, skipped, size: { files: files.length, bytes, biggest } };
}

/** The copy of this pair that is already whole in `backups/`, if any (a start that died after its copy and before its record). */
async function wholeCopy(
  disk: CopyDisk,
  home: string,
  from: Build | undefined,
  to: Build,
): Promise<{ name: string; list: CopyList } | undefined> {
  for (const name of [...(await disk.list(`${home}/${BACKUPS_FOLDER}`))].sort().reverse()) {
    if (!FINAL_NAME.test(name)) continue;
    const text = await disk
      .readText(`${home}/${BACKUPS_FOLDER}/${name}/${COPY_LIST_NAME}`, COPY_LIST_LIMIT)
      .catch(() => undefined);
    if (text === undefined) continue;
    try {
      const parsed = CopyListSchema.safeParse(JSON.parse(text));
      if (parsed.success && sameBuildOrNone(parsed.data.from, from) && sameBuild(parsed.data.to, to))
        return { name, list: parsed.data };
    } catch {
      /* a list that is not JSON is not a whole copy */
    }
  }
  return undefined;
}

/** A half copy of a start that died is removed: it was never judged, and nothing reads it. */
async function removePartials(disk: CopyDisk, home: string): Promise<void> {
  for (const name of await disk.list(`${home}/${BACKUPS_FOLDER}`))
    if (name.startsWith(PARTIAL)) await disk.removeTree(`${home}/${BACKUPS_FOLDER}/${name}`);
}

const refusal = (sentence: string): BeforeStart => ({ kind: 'refused', sentence });

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? 'an error';

export async function copyBeforeStart(input: BeforeStartInput): Promise<BeforeStart> {
  const { home, build, skips, nowMs, disk } = input;
  // A home that is not there yet has nothing to lose: the daemon makes it, and records itself as its first build.
  if (!(await disk.exists(`${home}/${COPIED_FILE}`))) return { kind: 'nothing' };
  const record = await readLastBuild(disk, home);
  if (sameBuild(record?.build, build)) return { kind: 'nothing' };
  const from = record?.build;

  await removePartials(disk, home);
  const kept = await wholeCopy(disk, home, from, build);
  if (kept !== undefined)
    return {
      kind: 'copied',
      name: kept.name,
      reused: true,
      files: kept.list.files.length,
      bytes: kept.list.files.reduce((sum, file) => sum + file.size, 0),
      from,
    };

  let made: Plan;
  try {
    made = await plan(disk, home, skips);
  } catch (error) {
    return refusal(
      `Ferretry could not read your data to copy it before starting (${codeOf(error)}), so it did not start. Nothing was changed.`,
    );
  }
  const need = spaceNeeded(made.size);
  const sameForms = record !== undefined && record.build.forms === build.forms;
  const room = decideSpace({ need, free: await disk.freeBytes(home), sameForms });
  if (room.kind === 'refuse') return refusal(room.sentence);
  if (room.kind === 'without-copy') return { kind: 'without-copy', note: room.note };

  // Nobody else may have a database open: a copy of a file somebody is writing is not a copy.
  const databases = made.files.map(file => file.path).filter(path => DATABASE.test(path.replace(SIDECAR, '')));
  const held = await disk.heldOpen(databases.map(path => `${home}/${path}`));
  if (held !== undefined && held.length > 0)
    return refusal(
      `Another program has ${held[0]?.slice(home.length + 1) ?? 'a database'} open, so Ferretry cannot make a safe copy of your data and did not start. Close that program (or end the old Ferretry daemon) and start again. Nothing was changed.`,
    );

  const backups = `${home}/${BACKUPS_FOLDER}`;
  const partial = `${backups}/${PARTIAL}${stamp(nowMs)}`;
  const name = `${stamp(nowMs)}-${from?.version ?? 'none'}-${from?.buildTime ?? 0}`;
  const failed = async (sentence: string): Promise<BeforeStart> => {
    await disk.removeTree(partial).catch(() => undefined);
    return refusal(sentence);
  };
  try {
    await disk.mkdirp(backups, 0o700);
    await disk.mkdirp(partial, 0o700);
    for (const dir of made.dirs) await disk.mkdirp(`${partial}/${dir}`, 0o700);
    for (const file of made.files) {
      await disk.mkdirp(`${partial}/${file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')))}`, 0o700);
      await disk.copyFile(`${home}/${file.path}`, `${partial}/${file.path}`, 0o600);
    }
    const list: CopyList = {
      format: 1,
      ...(from === undefined ? {} : { from }),
      fromServed: record?.servedAt !== undefined,
      to: build,
      at: nowMs,
      files: made.files.map(file => ({ path: file.path, size: file.size })),
      rules: skips.map(skip => ({ place: skip.place, why: skip.why })),
      skipped: [...made.skipped],
    };
    await disk.writeNew(`${partial}/${COPY_LIST_NAME}`, `${JSON.stringify(list, null, 2)}\n`, 0o600);
    for (const dir of [...made.dirs].reverse()) await disk.syncFolder(`${partial}/${dir}`);
    await disk.syncFolder(partial);
    const problem = await judge(disk, partial, made.files);
    if (problem !== undefined)
      return await failed(
        `The copy of your data made before this start did not pass its checks (${problem}), so Ferretry did not start. Nothing was changed; the unfinished copy was removed.`,
      );
    await disk.rename(partial, `${backups}/${name}`);
    await disk.syncFolder(backups);
  } catch (error) {
    if (codeOf(error) === 'ENOSPC') {
      await disk.removeTree(partial).catch(() => undefined);
      const free = Math.min((await disk.freeBytes(home)) ?? 0, need - 1);
      const decided = decideSpace({ need, free, sameForms });
      if (decided.kind === 'without-copy') return { kind: 'without-copy', note: decided.note };
      if (decided.kind === 'refuse') return refusal(decided.sentence);
    }
    return await failed(
      `Ferretry could not make a copy of your data before starting (${codeOf(error)}), so it did not start. Nothing was changed; the unfinished copy was removed.`,
    );
  }
  return {
    kind: 'copied',
    name,
    reused: false,
    files: made.files.length,
    bytes: made.size.bytes,
    from,
  };
}

/** What is wrong with the copy, in a few words, or `undefined` when it is whole. */
async function judge(
  disk: CopyDisk,
  folder: string,
  expected: readonly { readonly path: string; readonly size: number }[],
): Promise<string | undefined> {
  const found = new Map<string, DiskEntry>();
  for (const entry of await disk.walk(folder)) if (entry.kind === 'file') found.set(entry.path, entry);
  found.delete(COPY_LIST_NAME);
  if (found.size !== expected.length) return `${expected.length} files expected, ${found.size} found`;
  for (const file of expected) {
    const got = found.get(file.path);
    if (got === undefined) return `${file.path} is missing`;
    if (got.size !== file.size) return `${file.path} has ${got.size} bytes, ${file.size} expected`;
  }
  for (const file of expected) {
    if (!DATABASE.test(file.path)) continue;
    const verdict = await disk.checkDatabase(`${folder}/${file.path}`);
    if (verdict !== 'ok') return `${file.path} does not open from the copy: ${verdict}`;
  }
  return undefined;
}

/** The record to write once the home is open: this build, not served yet. Keeps the first-start time of the same build. */
export function recordFor(build: Build, nowMs: number, previous: LastBuild | undefined): LastBuild {
  return sameBuild(previous?.build, build) && previous !== undefined
    ? previous
    : { format: 1, build, startedAt: nowMs };
}

/** Marks the record served and gives up the copies beyond {@link COPIES_KEPT} — only ever after the build SERVED. */
export async function markServedAndPrune(
  disk: CopyDisk,
  home: string,
  record: LastBuild,
  nowMs: number,
): Promise<LastBuild> {
  const served: LastBuild = { ...record, servedAt: record.servedAt ?? nowMs };
  const names = (await disk.list(`${home}/${BACKUPS_FOLDER}`)).filter(name => FINAL_NAME.test(name)).sort();
  for (const name of names.slice(0, Math.max(0, names.length - COPIES_KEPT)))
    await disk.removeTree(`${home}/${BACKUPS_FOLDER}/${name}`);
  await removePartials(disk, home);
  return served;
}
