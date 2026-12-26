/**
 * Looks at HOW the home's data is stored, from outside, changing nothing on disk (see `lib/update/forms.ts`).
 *
 *  - A database is never opened where it lies: opening a WAL database read-only still creates its `-shm` and may create an
 *    empty `-wal`. It is copied (with its `-wal`, so rows that live only there count) into a private temporary folder, and
 *    the copy is opened read-only. The copy uses a reflink where the disk has one.
 *  - A `.json` or `.jsonl` file is read for its first 512 bytes only: the `format`, when its first key says one.
 *  - Places another program writes in (a harness's own home, what a child downloads, the shared history pool, the leases
 *    `fy history claim` writes with no daemon) and the update's own folder are left out: they change on their own.
 *
 * A thing that cannot be read makes the WHOLE look fail with the reason, never a partial one that could pass.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { constants, type Dirent } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type FormEntry, type FormsFile, FormsFileSchema, type LookResult } from '../../lib/update/forms.ts';
import type { IFormsPort } from '../../lib/update/ports.ts';

/**
 * Where the update keeps its looks while it runs: `file` inside Updates' own folder `folder` under `state/`, both named by the
 * Updates contract and handed in by the composition root (this adapter names no plugin).
 */
export interface FormsPlace {
  readonly folder: string;
  readonly file: string;
}

/** The folders, one level below a plugin's own, that another program writes in. */
const OUTSIDE_WRITERS = new Set([
  'agent-homes',
  'downloads',
  'history-pool',
  'harness-history',
  'project-files',
  'work',
  'conversation-leases',
]);
const DATABASE = /\.(sqlite3?|db)$/u;
const FORMAT_HEAD = /^\s*\{\s*"format"\s*:\s*(-?\d+)/u;
const HEAD_BYTES = 512;

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | undefined)?.code ?? 'an error';

/** The names the walk never goes into: the update's own folder, and what another program writes. */
function left(relative: string[], own: string): boolean {
  if (relative[0] === own) return true;
  const below = relative[1];
  return relative.length >= 2 && below !== undefined && OUTSIDE_WRITERS.has(below);
}

async function formOfDatabase(path: string): Promise<FormEntry> {
  const scratch = await mkdtemp(join(tmpdir(), 'fy-forms-'));
  try {
    const copy = join(scratch, 'one.sqlite');
    await copyFile(path, copy, constants.COPYFILE_FICLONE);
    // The rows that live only in the write-ahead file are part of what the database says.
    await copyFile(`${path}-wal`, `${copy}-wal`, constants.COPYFILE_FICLONE).catch((error: unknown) => {
      if (codeOf(error) !== 'ENOENT') throw error;
    });
    const db = new Database(copy, { readonly: true });
    try {
      const version = db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0;
      const rows = db
        .query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>(
          'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name',
        )
        .all();
      const schema = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
      return { kind: 'database', userVersion: version, schema };
    } finally {
      db.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function formOfDocument(path: string, ending: 'json' | 'jsonl'): Promise<FormEntry> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await file.read(buffer, 0, HEAD_BYTES, 0);
    const found = FORMAT_HEAD.exec(buffer.subarray(0, bytesRead).toString('utf8'));
    return { kind: 'document', ending, format: found?.[1] === undefined ? null : Number(found[1]) };
  } finally {
    await file.close();
  }
}

export class FsForms implements IFormsPort {
  /** `proc` is where the process table is read from: `/proc` on Linux; a test points it at a folder that is not there. */
  constructor(
    private readonly place: FormsPlace,
    private readonly proc = '/proc',
  ) {}

  #file(home: string): string {
    return join(home, 'state', this.place.folder, this.place.file);
  }

  async tracked(home: string): Promise<boolean> {
    try {
      await stat(join(home, 'home.json'));
      return true;
    } catch {
      return false;
    }
  }

  async look(home: string): Promise<LookResult> {
    const entries: Record<string, FormEntry> = {};
    const state = join(home, 'state');
    const visit = async (relative: string[]): Promise<void> => {
      const folder = join(state, ...relative);
      let names: Dirent[];
      try {
        names = await readdir(folder, { withFileTypes: true });
      } catch (error) {
        if (codeOf(error) === 'ENOENT' && relative.length === 0) return;
        throw new Error(`${relative.join('/') || 'state'} cannot be read (${codeOf(error)})`);
      }
      for (const entry of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const here = [...relative, entry.name];
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (!left(here, this.place.folder)) await visit(here);
          continue;
        }
        if (!entry.isFile()) continue;
        const path = here.join('/');
        try {
          if (DATABASE.test(entry.name)) entries[path] = await formOfDatabase(join(state, path));
          else if (entry.name.endsWith('.jsonl')) entries[path] = await formOfDocument(join(state, path), 'jsonl');
          else if (entry.name.endsWith('.json')) entries[path] = await formOfDocument(join(state, path), 'json');
        } catch (error) {
          throw new Error(`${path} cannot be read (${error instanceof Error ? error.message : codeOf(error)})`);
        }
      }
    };
    try {
      await visit([]);
    } catch (error) {
      return { ok: false, why: error instanceof Error ? error.message : codeOf(error) };
    }
    return { ok: true, look: { entries } };
  }

  async read(home: string): Promise<FormsFile | undefined | 'damaged'> {
    let text: string;
    try {
      text = await readFile(this.#file(home), 'utf8');
    } catch (error) {
      return codeOf(error) === 'ENOENT' ? undefined : 'damaged';
    }
    try {
      const parsed = FormsFileSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : 'damaged';
    } catch {
      return 'damaged';
    }
  }

  async write(home: string, file: FormsFile): Promise<void> {
    const target = this.#file(home);
    const folder = dirname(target);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = `${target}.tmp`;
    const handle = await open(temporary, 'w', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(file)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
    const directory = await open(folder, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  async clear(home: string): Promise<void> {
    await rm(this.#file(home), { force: true });
    await rm(`${this.#file(home)}.tmp`, { force: true });
  }

  /** Linux: a process (not this one) with a file under `state/` open. Elsewhere there is no way to ask: nothing is claimed. */
  async holders(home: string): Promise<string | undefined> {
    let pids: string[];
    try {
      pids = (await readdir(this.proc)).filter(name => /^\d+$/u.test(name) && Number(name) !== process.pid);
    } catch {
      return undefined;
    }
    let root: string;
    try {
      root = `${await realpath(join(home, 'state'))}/`;
    } catch {
      return undefined;
    }
    for (const pid of pids) {
      let fds: string[];
      try {
        fds = await readdir(`${this.proc}/${pid}/fd`);
      } catch {
        continue;
      }
      for (const fd of fds) {
        let target: string;
        try {
          target = await readlink(`${this.proc}/${pid}/fd/${fd}`);
        } catch {
          continue;
        }
        if (!target.startsWith(root)) continue;
        // Only a database matters: its write-ahead file is what a read must wait for.
        const relative = target.slice(root.length);
        if (!DATABASE.test(relative.replace(/-(wal|shm)$/u, '')) || left(relative.split('/'), this.place.folder))
          continue;
        const program = (await readFile(`${this.proc}/${pid}/comm`, 'utf8').catch(() => 'a program')).trim();
        return `${program} (process ${pid}) still has ${target.slice(root.length)} open`;
      }
    }
    return undefined;
  }
}
