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
  COPY_LIST_NAME,
  type CopyList,
  CopyListSchema,
  LAST_PUT_BACK_PATH,
  type LastPutBack,
  PUT_BACK_JOURNAL_PATH,
  PUT_BACK_REQUEST_PATH,
  placeCovers,
  type PutBackJournal,
  PutBackJournalSchema,
  PutBackRequestSchema,
} from '../../contract/copies.ts';
import { type CopySkip, type PrivateFormat, skipFor } from '../../manifest/copy-skips.ts';
import type { CopyDisk } from './disk.ts';
import { stillHeld } from './held.ts';
import { DATABASE, judge } from './judge.ts';

export interface PutBackInput {
  readonly home: string;
  /** This build. */
  readonly build: Build;
  /** This build's skip rules (the same list a copy is made with). */
  readonly skips: readonly CopySkip[];
  readonly formats: readonly PrivateFormat[];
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
/** The journal is written after this many steps (and at the end of the set-asides); a step is safe to run twice. */
const JOURNAL_EVERY = 25;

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

export async function putBackBeforeStart(input: PutBackInput): Promise<PutBack> {
  const { home, disk } = input;
  const journal = PutBackJournalSchema.safeParse(await readJson(disk, `${home}/${PUT_BACK_JOURNAL_PATH}`));
  if (journal.success) return await resume(input, journal.data);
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
  const folder = `${home}/${BACKUPS_FOLDER}/${name}`;
  const parsed = /^[\w.-]+$/u.test(name)
    ? CopyListSchema.safeParse(await readJson(disk, `${folder}/${COPY_LIST_NAME}`))
    : undefined;
  if (parsed === undefined || !parsed.success)
    return await declined(
      input,
      name,
      `The copy named in the request (backups/${name}) is not there or cannot be read, so nothing was put back. Your data is as it was.`,
    );
  const list = parsed.data;
  if (list.from === undefined || list.from.version !== input.build.version || list.from.buildTime !== input.build.buildTime)
    return await declined(
      input,
      name,
      `The copy backups/${name} was made from another build of Ferretry than this one, so it was not put back. Your data is as it was.`,
    );
  const problem = await judge(disk, folder, list.files);
  if (problem !== undefined)
    return await declined(
      input,
      name,
      `The copy backups/${name} is not whole (${problem}), so nothing was put back. Your data is as it was.`,
    );

  // What lies there now, and what a put-back would do about it. Nothing has moved yet.
  const rules: CopySkip[] = [
    ...input.skips,
    ...list.rules,
    ...list.skipped.map(skipped => ({ place: skipped.path, why: 'outside-writer' as const })),
  ];
  const left = (path: string): boolean => skipFor(rules, path) !== undefined;
  let live: readonly string[];
  try {
    live = (await disk.walk(`${home}/state`)).filter(entry => entry.kind === 'file').map(entry => `${STATE}${entry.path}`);
  } catch (error) {
    return await stopped(input, name, `Ferretry could not read your data to put the copy back (${codeOf(error)}), so it did not start. Nothing was changed.`);
  }

  const unreadable: string[] = [];
  for (const path of live) {
    const wanted = input.formats.find(one => placeCovers(one.place, path));
    if (wanted === undefined) continue;
    const head = await disk.readHead(`${home}/${path}`, 512);
    const written = head === undefined ? undefined : FORMAT_HEAD.exec(head)?.[1];
    if (written !== undefined && Number(written) > wanted.format) unreadable.push(path);
  }
  if (unreadable.length > 0)
    return await stopped(
      input,
      name,
      `A newer Ferretry wrote ${unreadable.join(', ')} in a form this one cannot read, so the copy was not put back and Ferretry did not start. Nothing was changed, and no private file is ever put back or overwritten. Install the newer Ferretry again, or move those files away yourself.`,
    );

  const inCopy = new Set(list.files.map(file => file.path));
  const toRestore = list.files.map(file => file.path).filter(path => path.startsWith(STATE) && !left(path));
  const present = new Set(live);
  const steps: PutBackJournal['steps'] = [
    ...live.filter(path => !inCopy.has(path) && !left(path)).map(path => ({ do: 'aside' as const, path })),
    ...toRestore.filter(path => present.has(path)).map(path => ({ do: 'aside' as const, path })),
    ...toRestore.map(path => ({ do: 'restore' as const, path })),
  ];

  const held = await stillHeld(
    disk,
    live.filter(path => DATABASE.test(path.replace(/-(wal|shm)$/u, ''))).map(path => `${home}/${path}`),
    input.sleep,
  );
  if (held !== undefined)
    return await stopped(
      input,
      name,
      `${held.program} (process ${held.pid}) has ${held.path.slice(home.length + 1)} open, so Ferretry cannot put your data back safely and did not start. End that program and start Ferretry again. Nothing was changed.`,
    );

  const planned: PutBackJournal = {
    format: 1,
    copy: name,
    at: input.nowMs,
    aside: `undone-${stamp(input.nowMs)}`,
    steps,
    next: 0,
  };
  try {
    await disk.mkdirp(`${home}/${BACKUPS_FOLDER}`, 0o700);
    await writeJournal(input, planned);
  } catch (error) {
    return await stopped(input, name, `Ferretry could not start putting the copy back (${codeOf(error)}), so it did not start. Nothing was changed.`);
  }
  return await resume(input, planned);
}

async function writeJournal(input: PutBackInput, journal: PutBackJournal): Promise<void> {
  await input.disk.writeAtomic(`${input.home}/${PUT_BACK_JOURNAL_PATH}`, `${JSON.stringify(journal)}\n`, 0o600);
}

async function stopped(input: PutBackInput, copy: string, sentence: string): Promise<PutBack> {
  await writeResult(input, { copy, outcome: 'stopped', restored: 0, setAside: 0, sentence });
  await input.disk.removeTree(`${input.home}/${PUT_BACK_REQUEST_PATH}`).catch(() => undefined);
  return { kind: 'stopped', sentence };
}

/** Runs the steps from where the journal says, then finishes: result, request, journal — in that order. */
async function resume(input: PutBackInput, journal: PutBackJournal): Promise<PutBack> {
  const { home, disk } = input;
  const copyFolder = `${home}/${BACKUPS_FOLDER}/${journal.copy}`;
  const asideFolder = `${home}/${BACKUPS_FOLDER}/${journal.aside}`;
  let at = journal.next;
  try {
    for (; at < journal.steps.length; at++) {
      const step = journal.steps[at] as PutBackJournal['steps'][number];
      const target = `${home}/${step.path}`;
      if (step.do === 'aside') {
        const destination = `${asideFolder}/${step.path}`;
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
      }
      if ((at + 1) % JOURNAL_EVERY === 0) await writeJournal(input, { ...journal, next: at + 1 });
    }
    await writeJournal(input, { ...journal, next: journal.steps.length });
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
    if (verdict !== 'ok') {
      const sentence = `${step.path} did not pass its check after it was put back (${verdict}), so Ferretry did not start. What was set aside is in backups/${journal.aside}.`;
      await finish(input, journal, { outcome: 'stopped', restored: restored.length, setAside, sentence });
      return { kind: 'stopped', sentence };
    }
  }
  await finish(input, journal, { outcome: 'done', restored: restored.length, setAside });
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
  await input.disk.removeTree(`${input.home}/${PUT_BACK_JOURNAL_PATH}`);
}
