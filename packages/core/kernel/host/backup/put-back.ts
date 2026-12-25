/**
 * The way back for DATA: what the OLD build does at its start, under the home lock, before it opens a single file, when
 * `fy update` left a request to put a copy back (the new build never proved itself).
 *
 * The rules, each of them a promise the tests hold:
 *  - Only a copy that is WHOLE (every file and size, every database opens from it) and that was made FROM this very build
 *    is put back. Anything else is declined, with its reason in the result, and the start goes on as it always did.
 *  - Before anything moves, every private file this build can read in one form is looked at: if a newer build wrote one in
 *    a form this build cannot read, the put-back STOPS, names them, and changes nothing. A private file is never put back,
 *    overwritten, set aside or emptied — a copy holds none, and "not in the copy" is never read as "delete".
 *  - Nothing is deleted. A file the new build replaced is set aside whole in `backups/undone-<time>/`, and so is a file the
 *    new build added (the old build marks an unknown member of a collection damaged; a store it never knew sits unread).
 *    A database goes back as ONE unit — main file, -wal and -shm together; a -wal the copy never had is set aside too.
 *  - Files another program writes (a harness home, the shared history pool, conversation leases) and files a rule leaves out
 *    are exactly as they are. `config/` is left alone: a right narrowed a minute ago must not widen again by itself.
 *  - The put-back is file by file, so it has a journal: the steps and how far it got. A crash after file 7 of 20 is finished
 *    by the next start, and no start ever serves a half put-back home.
 */
import {
  BACKUPS_FOLDER,
  type Build,
  CopyNameSchema,
  COPY_LIST_NAME,
  type CopyList,
  CopyListSchema,
  LAST_PUT_BACK_PATH,
  type LastPutBack,
  PUT_BACK_JOURNAL_PATH,
  PUT_BACK_PROGRESS_PATH,
  PUT_BACK_REQUEST_PATH,
  placeCovers,
  putBackRoomSentence,
  type PutBackJournal,
  PutBackJournalSchema,
  PutBackProgressSchema,
  PutBackRequestSchema,
} from '../../contract/copies.ts';
import { type CopySkip, type PrivateFormat, skipFor } from '../../manifest/copy-skips.ts';
import { type ConfigSource, unreadableConfig } from './config-readable.ts';
import type { CopyDisk } from './disk.ts';
import { stillHeld } from './held.ts';
import { DATABASE, judge } from './judge.ts';

export interface PutBackInput {
  readonly home: string;
  /** This build. */
  readonly build: Build;
  /** The product's client program name, as every sentence about a configuration file says it. */
  readonly binary: string;
  /** This build's skip rules (the same list a copy is made with). */
  readonly skips: readonly CopySkip[];
  readonly formats: readonly PrivateFormat[];
  /** The configuration this build declares: it must be able to read what it would find. */
  readonly configs: readonly ConfigSource[];
  readonly nowMs: number;
  readonly disk: CopyDisk;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type PutBack =
  /** No request. */
  | { readonly kind: 'nothing' }
  | { readonly kind: 'done'; readonly copy: string; readonly restored: number; readonly setAside: number }
  /** The request cannot be done and was removed; the start goes on as it always did. One sentence for the log. */
  | { readonly kind: 'declined'; readonly sentence: string }
  /** The start is refused with this sentence; nothing was changed, or what was started is finished by the next start. */
  | { readonly kind: 'stopped'; readonly sentence: string };

const LIMIT = 32 * 1024 * 1024;
const STATE = 'state/';
const FORMAT_HEAD = /^\s*\{\s*"format"\s*:\s*(\d+)/u;
const TEMPORARY = '.put-back-tmp';
/**
 * The progress note is written after this many steps, and never more than about a hundred times in all (every max(25, steps/100)):
 * a step is safe to run twice, so the note may lag, and a home of 60 000 files must not spend its time on notes.
 */
const PROGRESS_EVERY = 25;
/** What a stop for a reason that is there for good ends with: the one thing a person does, which also shows the data still serves. */
const WAY_OUT = 'Start the newer Ferretry again to go on with your data as it is now.';
/** What a stop for a reason that goes away by itself ends with: the request stays, so the next start does it. */
const TRY_AGAIN = 'Start Ferretry again to try once more.';

const stamp = (ms: number): string =>
  new Date(ms)
    .toISOString()
    .replaceAll(/[-:]/gu, '')
    .replace(/\.\d+Z$/u, 'Z');

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? 'an error';

async function readJson(disk: CopyDisk, path: string): Promise<unknown> {
  const text = await disk.readText(path, LIMIT);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function writeResult(input: PutBackInput, result: Omit<LastPutBack, 'format' | 'at'>): Promise<void> {
  const record: LastPutBack = { format: 1, at: input.nowMs, ...result };
  await input.disk
    .writeAtomic(`${input.home}/${LAST_PUT_BACK_PATH}`, `${JSON.stringify(record, null, 2)}\n`, 0o600)
    .catch(() => undefined);
}

async function declined(input: PutBackInput, copy: string, sentence: string): Promise<PutBack> {
  await writeResult(input, { copy, outcome: 'stopped', restored: 0, setAside: 0, sentence });
  await input.disk.removeTree(`${input.home}/${PUT_BACK_REQUEST_PATH}`).catch(() => undefined);
  return { kind: 'declined', sentence };
}

/**
 * A stop KEEPS the request. Its sentence tells the person one thing to do and then start again; with the request gone the
 * old build would serve on the data the new build touched, without a word. A request that is for another build is removed
 * by the build that finds it (`declined`), so starting the newer one ends it.
 */
async function stopped(input: PutBackInput, copy: string, sentence: string, retry = false): Promise<PutBack> {
  await writeResult(input, {
    copy,
    outcome: 'stopped',
    restored: 0,
    setAside: 0,
    sentence,
    ...(retry ? { retry: true as const } : {}),
  });
  return { kind: 'stopped', sentence };
}

/**
 * The copy a request or a journal names, judged: one plain name, a real folder (never a link) inside `backups/`, made FROM
 * this very build, and whole. A sentence when it is not.
 */
async function checkedCopy(
  input: PutBackInput,
  name: string,
): Promise<{ readonly folder: string; readonly list: CopyList } | string> {
  const { home, disk } = input;
  const plain = CopyNameSchema.safeParse(name);
  if (!plain.success)
    return 'The copy named in the request is not a plain name inside backups/, so nothing was put back.';
  const folder = `${home}/${BACKUPS_FOLDER}/${name}`;
  if ((await disk.kind(folder)) !== 'directory')
    return `The copy named in the request (backups/${name}) is not there or is not a folder, so nothing was put back.`;
  const parsed = CopyListSchema.safeParse(await readJson(disk, `${folder}/${COPY_LIST_NAME}`));
  if (!parsed.success)
    return `The copy named in the request (backups/${name}) cannot be read, so nothing was put back.`;
  const from = parsed.data.from;
  if (from === undefined || from.version !== input.build.version || from.buildTime !== input.build.buildTime)
    return `The copy backups/${name} was made from another build of Ferretry than this one, so it was not put back.`;
  const problem = await judge(disk, folder, parsed.data.files);
  if (problem !== undefined) return `The copy backups/${name} is not whole (${problem}), so nothing was put back.`;
  return { folder, list: parsed.data };
}

export async function putBackBeforeStart(input: PutBackInput): Promise<PutBack> {
  const { home, disk } = input;
  const journal = PutBackJournalSchema.safeParse(await readJson(disk, `${home}/${PUT_BACK_JOURNAL_PATH}`));
  if (journal.success) {
    // A put-back under way can only be finished by the build the copy was made from: a newer build that finds it says which.
    const under = CopyListSchema.safeParse(
      CopyNameSchema.safeParse(journal.data.copy).success
        ? await readJson(disk, `${home}/${BACKUPS_FOLDER}/${journal.data.copy}/${COPY_LIST_NAME}`)
        : undefined,
    );
    const maker = under.success ? under.data.from : undefined;
    if (maker !== undefined && (maker.version !== input.build.version || maker.buildTime !== input.build.buildTime))
      return {
        kind: 'stopped',
        sentence: `Ferretry did not start: putting your data back was under way and was cut short, and only Ferretry ${maker.version} can finish it. Nothing was moved now. Start Ferretry ${maker.version} again.`,
      };
    // The journal names files to move, so it names a copy that must still be there, whole and ours.
    const named = await checkedCopy(input, journal.data.copy);
    if (typeof named === 'string')
      return { kind: 'stopped', sentence: `Ferretry did not start: ${named} Nothing was moved. ${WAY_OUT}` };
    return await resume(input, journal.data);
  }
  if (await disk.exists(`${home}/${PUT_BACK_JOURNAL_PATH}`))
    return {
      kind: 'stopped',
      sentence: `Ferretry did not start: the record of a put-back that was under way (${PUT_BACK_JOURNAL_PATH}) cannot be read, so nothing was moved and the file stays where it is. ${WAY_OUT}`,
    };
  if (!(await disk.exists(`${home}/${PUT_BACK_REQUEST_PATH}`))) return { kind: 'nothing' };

  const request = PutBackRequestSchema.safeParse(await readJson(disk, `${home}/${PUT_BACK_REQUEST_PATH}`));
  if (!request.success)
    return await declined(
      input,
      'unknown',
      'A request to put a copy of your data back could not be read, so nothing was put back. Your data is as it was.',
    );
  const name = request.data.copy;
  if (request.data.for.version !== input.build.version || request.data.for.buildTime !== input.build.buildTime)
    return await declined(
      input,
      name,
      'A request to put a copy of your data back was meant for another build of Ferretry, so nothing was put back. Your data is as it was.',
    );
  const named = await checkedCopy(input, name);
  if (typeof named === 'string') return await declined(input, name, `${named} Your data is as it was.`);
  const { folder, list } = named;

  // What lies there now, and what a put-back would do about it. Nothing has moved yet.
  const rules: CopySkip[] = [
    ...input.skips,
    ...list.rules,
    ...list.skipped.map(skipped => ({ place: skipped.path, why: 'outside-writer' as const })),
  ];
  const left = (path: string): boolean => skipFor(rules, path) !== undefined;
  let live: readonly string[];
  try {
    live = (await disk.walk(`${home}/state`))
      .filter(entry => entry.kind === 'file')
      .map(entry => `${STATE}${entry.path}`);
  } catch (error) {
    return await stopped(
      input,
      name,
      `Ferretry could not read your data to put the copy back (${codeOf(error)}), so it did not start. Nothing was changed. ${TRY_AGAIN}`,
      true,
    );
  }

  // Nobody else may have a database open. A holder that lets go closes its database properly (its -wal written into the
  // file and removed), so what lay there before the wait is listed again after it.
  const heldPaths = (paths: readonly string[]): string[] =>
    paths.filter(path => DATABASE.test(path.replace(/-(wal|shm)$/u, ''))).map(path => `${home}/${path}`);
  const waitedFor = await stillHeld(disk, heldPaths(live), input.sleep);
  if (waitedFor.held !== undefined)
    return await stopped(
      input,
      name,
      `${waitedFor.held.program} (process ${waitedFor.held.pid}) has ${waitedFor.held.path.slice(home.length + 1)} open, so Ferretry cannot put your data back safely and did not start. End that program, then start Ferretry again: your data is put back then. Nothing was changed.`,
      true,
    );
  if (waitedFor.waited) {
    try {
      live = (await disk.walk(`${home}/state`))
        .filter(entry => entry.kind === 'file')
        .map(entry => `${STATE}${entry.path}`);
    } catch (error) {
      return await stopped(
        input,
        name,
        `Ferretry could not read your data to put the copy back (${codeOf(error)}), so it did not start. Nothing was changed. ${TRY_AGAIN}`,
        true,
      );
    }
  }

  // Before anything moves: what this build cannot read of what a newer build wrote. A private file is never put back and
  // never touched; configuration is left alone. Either one that this build refuses stops the put-back with its name.
  const unreadable: string[] = [];
  for (const path of live) {
    const wanted = input.formats.find(one => placeCovers(one.place, path));
    if (wanted === undefined) continue;
    const head = await disk.readHead(`${home}/${path}`, 512);
    const written = head === undefined ? undefined : FORMAT_HEAD.exec(head)?.[1];
    if (written !== undefined && Number(written) > wanted.format) unreadable.push(path);
  }
  const config = await unreadableConfig(disk, home, folder, input.configs, input.binary);
  if (unreadable.length > 0 || config.length > 0)
    return await stopped(
      input,
      name,
      `A newer Ferretry wrote ${[...unreadable, ...config].join(', ')} in a form this one cannot read, so the copy was not put back and Ferretry did not start. Nothing was changed${config.length > 0 ? `; the older version of each configuration file lies in backups/${name}/config` : ''}, and no private file is ever put back or overwritten. ${WAY_OUT}`,
    );

  const inCopy = new Set(list.files.map(file => file.path));
  const toRestore = list.files.map(file => file.path).filter(path => path.startsWith(STATE) && !left(path));
  const present = new Set(live);
  const steps: PutBackJournal['steps'] = [
    ...live.filter(path => !inCopy.has(path) && !left(path)).map(path => ({ do: 'aside' as const, path })),
    ...toRestore.filter(path => present.has(path)).map(path => ({ do: 'aside' as const, path })),
    ...toRestore.map(path => ({ do: 'restore' as const, path })),
  ];

  // Room: the files it writes. The set-asides are renames and free nothing, so the same count as a copy of them decides, before anything moves.
  const sizes = new Map(list.files.map(file => [file.path, file.size] as const));
  const written = toRestore.map(path => sizes.get(path) ?? 0);
  const noRoom = putBackRoomSentence(
    {
      files: written.length,
      bytes: written.reduce((sum, size) => sum + size, 0),
      biggest: written.reduce((most, size) => Math.max(most, size), 0),
    },
    await disk.freeBytes(home),
  );
  if (noRoom !== undefined) return await stopped(input, name, `Ferretry did not start: ${noRoom}`, true);

  const planned: PutBackJournal = {
    format: 1,
    copy: name,
    at: input.nowMs,
    aside: `undone-${stamp(input.nowMs)}`,
    steps,
  };
  try {
    await disk.mkdirp(`${home}/${BACKUPS_FOLDER}`, 0o700);
    await disk.syncFolder(home);
    // A note of progress left by a put-back that ended cannot be about this one.
    await disk.removeTree(`${home}/${PUT_BACK_PROGRESS_PATH}`);
    await writeJournal(input, planned);
  } catch (error) {
    return await stopped(
      input,
      name,
      `Ferretry could not start putting the copy back (${codeOf(error)}), so it did not start. Nothing was changed. ${TRY_AGAIN}`,
      true,
    );
  }
  return await resume(input, planned);
}

async function writeJournal(input: PutBackInput, journal: PutBackJournal): Promise<void> {
  await input.disk.writeAtomic(`${input.home}/${PUT_BACK_JOURNAL_PATH}`, `${JSON.stringify(journal)}\n`, 0o600);
}

async function writeProgress(input: PutBackInput, next: number): Promise<void> {
  await input.disk.writeAtomic(`${input.home}/${PUT_BACK_PROGRESS_PATH}`, `${JSON.stringify({ format: 1, next })}\n`, 0o600);
}

/** Runs the steps from where the journal says, then finishes: result, request, journal — in that order. */
async function resume(input: PutBackInput, journal: PutBackJournal): Promise<PutBack> {
  const { home, disk } = input;
  const copyFolder = `${home}/${BACKUPS_FOLDER}/${journal.copy}`;
  const asideFolder = `${home}/${BACKUPS_FOLDER}/${journal.aside}`;
  // Where it got to, from the small note (absent or unreadable: from the start; every step is safe to run twice).
  const noted = PutBackProgressSchema.safeParse(await readJson(disk, `${home}/${PUT_BACK_PROGRESS_PATH}`));
  let at = noted.success ? Math.min(noted.data.next, journal.steps.length) : 0;
  const every = Math.max(PROGRESS_EVERY, Math.ceil(journal.steps.length / 100));
  // The folders whose entries changed since the last journal write. A rename is not durable until its folder is synced, and
  // the journal says "done up to here": on a filesystem that reorders them, a journal that is ahead of its renames would make
  // a restart skip a set-aside and rename OVER the new build's file. So every one of them is synced BEFORE each journal write.
  const touched = new Set<string>();
  const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
  const flush = async (): Promise<void> => {
    const every = new Set<string>();
    for (const start of touched)
      for (let folder = start; folder.length >= home.length; folder = folderOf(folder)) {
        every.add(folder);
        if (folder === home) break;
      }
    for (const folder of [...every].sort((a, b) => b.length - a.length))
      if (await disk.exists(folder)) await disk.syncFolder(folder);
    touched.clear();
  };
  try {
    for (; at < journal.steps.length; at++) {
      const step = journal.steps[at] as PutBackJournal['steps'][number];
      const target = `${home}/${step.path}`;
      if (step.do === 'aside') {
        const destination = `${asideFolder}/${step.path}`;
        // A step that is skipped may still be one whose rename is only in memory (the program died, the computer did not):
        // its folders are synced before the next note like the ones it changed itself.
        touched.add(folderOf(target));
        touched.add(folderOf(destination));
        // Never over a file already set aside: a step run twice must not trade the new build's file for the restored one.
        if ((await disk.fileSize(target)) === undefined || (await disk.exists(destination))) continue;
        await disk.mkdirp(destination.slice(0, destination.lastIndexOf('/')), 0o700);
        await disk.rename(target, destination);
      } else {
        const temporary = `${target}${TEMPORARY}`;
        await disk.removeTree(temporary);
        await disk.mkdirp(target.slice(0, target.lastIndexOf('/')), 0o700);
        await disk.copyFile(`${copyFolder}/${step.path}`, temporary, 0o600);
        await disk.rename(temporary, target);
        touched.add(folderOf(target));
      }
      if ((at + 1) % every === 0) {
        await flush();
        await writeProgress(input, at + 1);
      }
    }
    await flush();
    await writeProgress(input, journal.steps.length);
  } catch (error) {
    return {
      kind: 'stopped',
      sentence: `Putting your data back stopped after ${at} of ${journal.steps.length} steps (${codeOf(error)}), so Ferretry did not start. Nothing is lost: what was set aside is in backups/${journal.aside}. The next start finishes it.`,
    };
  }
  const restored = journal.steps.filter(step => step.do === 'restore');
  const setAside = journal.steps.filter(step => step.do === 'aside').length;
  for (const step of restored) {
    if (!DATABASE.test(step.path)) continue;
    const verdict = await disk.checkDatabase(`${home}/${step.path}`);
    // Opening a database to check it makes the index (-shm) and may make an empty -wal: not part of what was put back.
    const listed = new Set(restored.map(one => one.path));
    if (!listed.has(`${step.path}-shm`)) await disk.removeTree(`${home}/${step.path}-shm`).catch(() => undefined);
    if (!listed.has(`${step.path}-wal`) && (await disk.fileSize(`${home}/${step.path}-wal`)) === 0)
      await disk.removeTree(`${home}/${step.path}-wal`).catch(() => undefined);
    if (verdict !== 'ok') {
      const sentence = `${step.path} did not pass its check after it was put back (${verdict}), so Ferretry did not start. What was set aside is in backups/${journal.aside}. Start the newer Ferretry again: it reads this data too.`;
      await finish(input, journal, { outcome: 'stopped', restored: restored.length, setAside, sentence });
      return { kind: 'stopped', sentence };
    }
  }
  try {
    await finish(input, journal, { outcome: 'done', restored: restored.length, setAside });
  } catch (error) {
    // Everything is back; only the note that it is over could not be removed. The next start finds the finished journal and ends it.
    return {
      kind: 'stopped',
      sentence: `Your data is put back, but Ferretry could not mark it finished (${codeOf(error)}), so it did not start. Nothing is lost: what was set aside is in backups/${journal.aside}. The next start finishes it.`,
    };
  }
  return { kind: 'done', copy: journal.copy, restored: restored.length, setAside };
}

async function finish(
  input: PutBackInput,
  journal: PutBackJournal,
  result: Pick<LastPutBack, 'outcome' | 'restored' | 'setAside' | 'sentence'>,
): Promise<void> {
  await writeResult(input, {
    copy: journal.copy,
    ...result,
    ...(result.setAside > 0 ? { aside: journal.aside } : {}),
  });
  await input.disk.removeTree(`${input.home}/${PUT_BACK_REQUEST_PATH}`);
  // The note of progress goes BEFORE the journal: a journal with no note starts from the first step, which is safe.
  await input.disk.removeTree(`${input.home}/${PUT_BACK_PROGRESS_PATH}`);
  await input.disk.removeTree(`${input.home}/${PUT_BACK_JOURNAL_PATH}`);
  // The removals are entries of backups/: make them durable, so a restart never finds a finished journal with no result.
  await input.disk.syncFolder(`${input.home}/${BACKUPS_FOLDER}`);
}
