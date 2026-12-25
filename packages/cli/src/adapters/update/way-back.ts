/** `IWayBackPort` on a real home: reads `backups/` and the daemon's own rules, leaves one request file, moves nothing else. */
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rename, rm, statfs } from 'node:fs/promises';
import {
  BACKUPS_FOLDER,
  COPY_LIST_NAME,
  COPY_RULES_PATH,
  type CopySize,
  CopyListSchema,
  CopyRulesSchema,
  LAST_PUT_BACK_PATH,
  type LastPutBack,
  LastPutBackSchema,
  PUT_BACK_JOURNAL_PATH,
  PUT_BACK_REQUEST_PATH,
  PutBackJournalSchema,
  type PutBackRequest,
  placeCovers,
} from '@ferretry/kernel/contract/copies';
import type { IWayBackPort, WayBackCopy } from '../../lib/update/way-back.ts';

const FINAL_NAME = /^\d{8}T\d{6}Z-/u;
const PARTIAL = '.partial-';
const LIMIT = 32 * 1024 * 1024;
const FOLDERS = ['state', 'config'] as const;

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function json(path: string): Promise<unknown> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > LIMIT) return undefined;
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The bytes under `root`, links not followed, skipping what `leave` names (home-relative paths). */
async function bytesUnder(
  home: string,
  relative: string,
  leave: (path: string) => boolean,
  files: { count: number; bytes: number; biggest: number },
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(`${home}/${relative}`);
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
  for (const name of names) {
    const path = `${relative}/${name}`;
    if (leave(path)) continue;
    const info = await lstat(`${home}/${path}`);
    if (info.isDirectory()) await bytesUnder(home, path, leave, files);
    else if (info.isFile()) {
      files.count += 1;
      files.bytes += info.size;
      files.biggest = Math.max(files.biggest, info.size);
    }
  }
}

export class HomeWayBack implements IWayBackPort {
  async measure(home: string): Promise<{ size: CopySize; free: number | undefined } | undefined> {
    if ((await lstat(`${home}/home.json`).catch(() => undefined)) === undefined) return undefined;
    // The rules the RUNNING build copies by, which it writes at each start. A build that never wrote them cannot be
    // measured here: the daemon's own count at its start decides, so nothing is refused on a guess.
    const rules = CopyRulesSchema.safeParse(await json(`${home}/${COPY_RULES_PATH}`));
    if (!rules.success) return undefined;
    const counted = { count: 0, bytes: 0, biggest: 0 };
    const left = (path: string): boolean => rules.data.rules.some(rule => placeCovers(rule.place, path));
    for (const folder of FOLDERS) await bytesUnder(home, folder, left, counted);
    const space = await statfs(home).catch(() => undefined);
    return {
      size: { files: counted.count, bytes: counted.bytes, biggest: counted.biggest },
      free: space === undefined ? undefined : Number(space.bavail) * Number(space.bsize),
    };
  }

  async copies(home: string): Promise<readonly WayBackCopy[]> {
    const names = (await readdir(`${home}/${BACKUPS_FOLDER}`).catch(() => [] as string[]))
      .filter(name => FINAL_NAME.test(name))
      .sort();
    const found: WayBackCopy[] = [];
    for (const name of names) {
      const list = CopyListSchema.safeParse(await json(`${home}/${BACKUPS_FOLDER}/${name}/${COPY_LIST_NAME}`));
      if (list.success) found.push({ name, list: list.data });
    }
    return found;
  }

  async workInProgress(home: string): Promise<number | undefined> {
    const journal = PutBackJournalSchema.safeParse(await json(`${home}/${PUT_BACK_JOURNAL_PATH}`));
    if (journal.success) return journal.data.next;
    const names = (await readdir(`${home}/${BACKUPS_FOLDER}`).catch(() => [] as string[])).filter(name =>
      name.startsWith(PARTIAL),
    );
    if (names.length === 0) return undefined;
    const counted = { count: 0, bytes: 0, biggest: 0 };
    for (const name of names) await bytesUnder(home, `${BACKUPS_FOLDER}/${name}`, () => false, counted).catch(() => undefined);
    return counted.bytes;
  }

  async request(home: string, request: PutBackRequest): Promise<void> {
    await mkdir(`${home}/${BACKUPS_FOLDER}`, { recursive: true, mode: 0o700 });
    const target = `${home}/${PUT_BACK_REQUEST_PATH}`;
    const temporary = `${target}.${process.pid}.tmp`;
    await rm(temporary, { force: true });
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(request)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  }

  async withdraw(home: string): Promise<boolean> {
    const stood = (await lstat(`${home}/${PUT_BACK_REQUEST_PATH}`).catch(() => undefined)) !== undefined;
    await rm(`${home}/${PUT_BACK_REQUEST_PATH}`, { force: true });
    return stood;
  }

  async lastPutBack(home: string): Promise<LastPutBack | undefined> {
    const parsed = LastPutBackSchema.safeParse(await json(`${home}/${LAST_PUT_BACK_PATH}`));
    return parsed.success ? parsed.data : undefined;
  }
}
