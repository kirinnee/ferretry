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
import type { CopyDisk } from './disk.ts';
import { stillHeld } from './held.ts';
import { DATABASE, judge, SIDECAR } from './judge.ts';
import {
  BACKUPS_FOLDER,
  type Build,
  COPY_LIST_NAME,
  type CopyList,
  CopyListSchema,
  type CopySize,
  decideSpace,
  LAST_BUILD_PATH,
  type LastBuild,
  LastBuildSchema,
  spaceNeeded,
} from '../../contract/copies.ts';

/** The folders of the home a copy holds, plus the one file. */
const COPIED_FOLDERS = ['state', 'config'] as const;
const COPIED_FILE = 'home.json';
const PARTIAL = '.partial-';
const FINAL_NAME = /^\d{8}T\d{6}Z-/u;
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
  /** Waits `ms`; the one real clock of this step. Absent: a real timer. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export type BeforeStart =
  /** Same build, or a home that did not exist yet. */
  | { readonly kind: 'nothing' }
  | {
      readonly kind: 'copied';
      /** The folder name inside `backups/`. */
      readonly name: string;
      readonly files: number;
      readonly bytes: number;
      readonly from: Build | undefined;
      /** Whether the build the copy was made from ever SERVED: a copy of a home that never served is not the good one. */
      readonly fromServed: boolean;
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

/**
 * Older whole copies of the SAME pair (from, to) are given up once the new one is named. A pair can come round again
 * (A -> B, back to A, a week of work, B again): the old copy then holds a home nobody has anymore, and it must never be
 * taken for a copy of the home as it is now. Reuse is gone for the same reason: a copy is only ever made from the home as
 * it lies this moment.
 */
async function removeSamePair(
  disk: CopyDisk,
  home: string,
  from: Build | undefined,
  to: Build,
  keep: string,
): Promise<void> {
  for (const name of await disk.list(`${home}/${BACKUPS_FOLDER}`)) {
    if (name === keep || !FINAL_NAME.test(name)) continue;
    const text = await disk
      .readText(`${home}/${BACKUPS_FOLDER}/${name}/${COPY_LIST_NAME}`, COPY_LIST_LIMIT)
      .catch(() => undefined);
    if (text === undefined) continue;
    try {
      const parsed = CopyListSchema.safeParse(JSON.parse(text));
      if (parsed.success && sameBuildOrNone(parsed.data.from, from) && sameBuild(parsed.data.to, to))
        await disk.removeTree(`${home}/${BACKUPS_FOLDER}/${name}`);
    } catch {
      /* a list that is not JSON is not a whole copy: left alone */
    }
  }
}

async function readCopyList(disk: CopyDisk, home: string, name: string): Promise<CopyList | undefined> {
  const text = await disk
    .readText(`${home}/${BACKUPS_FOLDER}/${name}/${COPY_LIST_NAME}`, COPY_LIST_LIMIT)
    .catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const parsed = CopyListSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** A half copy of a start that died is removed: it was never judged, and nothing reads it. */
async function removePartials(disk: CopyDisk, home: string): Promise<void> {
  for (const name of await disk.list(`${home}/${BACKUPS_FOLDER}`))
    if (name.startsWith(PARTIAL)) await disk.removeTree(`${home}/${BACKUPS_FOLDER}/${name}`);
}

const refusal = (sentence: string): BeforeStart => ({ kind: 'refused', sentence });

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? 'an error';

async function copyStep(input: BeforeStartInput): Promise<BeforeStart> {
  const { home, build, skips, nowMs, disk } = input;
  // A home that is not there yet has nothing to lose: the daemon makes it, and records itself as its first build.
  if (!(await disk.exists(`${home}/${COPIED_FILE}`))) return { kind: 'nothing' };
  const record = await readLastBuild(disk, home);
  if (sameBuild(record?.build, build)) return { kind: 'nothing' };
  const from = record?.build;

  await removePartials(disk, home);

  const sameForms = record !== undefined && record.build.forms === build.forms;
  const planned = async (): Promise<
    { readonly made: Plan; readonly need: number } | { readonly stop: BeforeStart }
  > => {
    let made: Plan;
    try {
      made = await plan(disk, home, skips);
    } catch (error) {
      return {
        stop: refusal(
          `Ferretry could not read your data to copy it before starting (${codeOf(error)}), so it did not start. Nothing was changed.`,
        ),
      };
    }
    const need = spaceNeeded(made.size);
    const room = decideSpace({ need, free: await disk.freeBytes(home), sameForms });
    if (room.kind === 'refuse') return { stop: refusal(room.sentence) };
    if (room.kind === 'without-copy') return { stop: { kind: 'without-copy', note: room.note } };
    return { made, need };
  };
  let first = await planned();
  if ('stop' in first) return first.stop;

  // Nobody else may have a database open: a copy of a file somebody is writing is not a copy.
  const databases = (files: Plan['files']): string[] =>
    files.map(file => file.path).filter(path => DATABASE.test(path.replace(SIDECAR, '')));
  const waitedFor = await stillHeld(
    disk,
    databases(first.made.files).map(path => `${home}/${path}`),
    input.sleep,
  );
  if (waitedFor.held !== undefined)
    return refusal(
      `${waitedFor.held.program} (process ${waitedFor.held.pid}) has ${waitedFor.held.path.slice(home.length + 1)} open, so Ferretry cannot make a safe copy of your data and did not start. End that program and start Ferretry again. Nothing was changed.`,
    );
  // A holder that let go closed its database properly: its -wal was written into the file and removed. The names and sizes
  // listed before the wait are no longer true, so the home is listed again, and the room counted again.
  if (waitedFor.waited) first = await planned();
  if ('stop' in first) return first.stop;
  const { made, need } = first;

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
    // Each file is synced on its own, and a sync is what takes the time (about 6 ms a file on a network disk): several at once.
    // The order of the promise is unchanged: all of them are written and synced, THEN the folders, THEN the list, THEN judged.
    await inParallel(made.files, COPY_WIDTH, async file => {
      await disk.mkdirp(`${partial}/${file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')))}`, 0o700);
      await disk.copyFile(`${home}/${file.path}`, `${partial}/${file.path}`, 0o600);
    });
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
    files: made.files.length,
    bytes: made.size.bytes,
    from,
    fromServed: record?.servedAt !== undefined,
  };
}

/** How many files are written and synced side by side. */
const COPY_WIDTH = 16;

/** Runs `work` over `items`, `width` at a time; the first failure stops new ones from starting and is thrown once the running ones end. */
async function inParallel<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { readonly error: unknown } | undefined;
  const runner = async (): Promise<void> => {
    while (failure === undefined) {
      const item = items[next];
      next += 1;
      if (item === undefined) return;
      try {
        await work(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, runner));
  if (failure !== undefined) throw failure.error;
}

/**
 * The copy, then the record of THIS build, before anything opens the home. The order is the invariant: a copy is only
 * ever used by a way back if no build opened the home since it was made, and the record is what says the next build
 * already has its copy. A death between the copy and the record makes a second copy of the same home (the older of the
 * pair goes when the new one is named); a death after the record finds "same build" and copies nothing. A record that
 * cannot be written refuses the start, because without it every start would copy again.
 */
export async function copyBeforeStart(input: BeforeStartInput): Promise<BeforeStart> {
  const outcome = await copyStep(input);
  if (outcome.kind !== 'copied' && outcome.kind !== 'without-copy') return outcome;
  try {
    await input.disk.mkdirp(`${input.home}/state/kernel`, 0o700);
    await input.disk.writeAtomic(
      `${input.home}/${LAST_BUILD_PATH}`,
      serializeLastBuild({ format: 1, build: input.build, startedAt: input.nowMs }),
      0o600,
    );
  } catch (error) {
    // Nothing opened the home, so the copy made for this start is taken away again: under a supervisor that restarts a
    // refused start, copies would otherwise fill the disk one by one.
    if (outcome.kind === 'copied')
      await input.disk.removeTree(`${input.home}/${BACKUPS_FOLDER}/${outcome.name}`).catch(() => undefined);
    return refusal(
      `Ferretry could not record which build is starting (${codeOf(error)}), so it did not start. Nothing was changed.`,
    );
  }
  // An older copy of the same pair goes only when this one is of a home that SERVED: otherwise the older one may be the
  // only copy of a good home (a start that died half way, an older build that started on what it left, never served).
  if (outcome.kind === 'copied' && outcome.fromServed)
    await removeSamePair(input.disk, input.home, outcome.from, input.build, outcome.name).catch(() => undefined);
  return outcome;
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
  // The newest copy made from a home that SERVED is the one good way back: the program never removes it.
  let good: string | undefined;
  for (const name of [...names].reverse()) {
    const list = await readCopyList(disk, home, name);
    if (list?.fromServed === true) {
      good = name;
      break;
    }
  }
  for (const name of names.slice(0, Math.max(0, names.length - COPIES_KEPT)))
    if (name !== good) await disk.removeTree(`${home}/${BACKUPS_FOLDER}/${name}`);
  await removePartials(disk, home);
  return served;
}
