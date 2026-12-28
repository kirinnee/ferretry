import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsForms } from '../../../src/adapters/update/forms-look.ts';
import { compareLooks } from '../../../src/lib/update/forms.ts';

const PLACE = { folder: 'updates', file: 'update/forms.json' } as const;
const FORMS_FILE = `state/${PLACE.folder}/${PLACE.file}`;
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function home(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'fy-forms-'));
  homes.push(path);
  await writeFile(join(path, 'home.json'), '{"format":1}');
  await mkdir(join(path, 'state'), { recursive: true });
  return path;
}

/** Every file under a folder with its size and mtime: a look must leave exactly this behind. */
async function snapshot(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const info = await stat(path);
        out.push(`${path.slice(root.length)} ${String(info.size)} ${String(info.mtimeMs)}`);
      }
    }
  };
  await walk(root);
  return out.sort();
}

describe('FsForms.look — forms from outside, changing nothing', () => {
  test('reads a database user_version and schema, a JSON format, a JSONL first line, and files with none', async () => {
    const root = await home();
    await mkdir(join(root, 'state/conversation'), { recursive: true });
    const db = new Database(join(root, 'state/conversation/index.sqlite'));
    db.run('PRAGMA journal_mode = WAL');
    db.run('CREATE TABLE t (a INTEGER)');
    db.run('PRAGMA user_version = 7');
    await mkdir(join(root, 'state/ferrets'), { recursive: true });
    await writeFile(join(root, 'state/ferrets/registry.json'), '{ "format": 2, "rows": [] }');
    await writeFile(join(root, 'state/ferrets/log.jsonl'), '{"format":4,"a":1}\n{"x":1}\n');
    await writeFile(join(root, 'state/ferrets/plain.json'), '{"name":"x"}');
    const result = await new FsForms(PLACE).look(root);
    db.close();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { entries } = result.look;
    expect(entries['conversation/index.sqlite']).toMatchObject({ kind: 'database', userVersion: 7 });
    expect(entries['ferrets/registry.json']).toEqual({ kind: 'document', ending: 'json', format: 2 });
    expect(entries['ferrets/log.jsonl']).toEqual({ kind: 'document', ending: 'jsonl', format: 4 });
    expect(entries['ferrets/plain.json']).toEqual({ kind: 'document', ending: 'json', format: null });
  });

  test('reads a database WITH its write-ahead file, and a schema change shows as another look', async () => {
    const root = await home();
    await mkdir(join(root, 'state/conversation'), { recursive: true });
    const path = join(root, 'state/conversation/index.sqlite');
    const db = new Database(path);
    db.run('PRAGMA journal_mode = WAL');
    db.run('PRAGMA wal_autocheckpoint = 0');
    db.run('CREATE TABLE t (a INTEGER)');
    const forms = new FsForms(PLACE);
    const first = await forms.look(root);
    // The change lives only in the write-ahead file (no checkpoint): a look that ignored it would miss it.
    db.run('ALTER TABLE t ADD COLUMN b TEXT');
    db.run('PRAGMA user_version = 2');
    const second = await forms.look(root);
    db.close();
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(compareLooks(first.look, second).same).toBe(false);
  });

  test('changes nothing on disk, not even the -shm and -wal of a database a daemon holds open', async () => {
    const root = await home();
    await mkdir(join(root, 'state/conversation'), { recursive: true });
    const db = new Database(join(root, 'state/conversation/index.sqlite'));
    db.run('PRAGMA journal_mode = WAL');
    db.run('CREATE TABLE t (a INTEGER)');
    db.run('INSERT INTO t VALUES (1)');
    await writeFile(join(root, 'state/conversation/state.json'), '{"format":1}');
    const before = await snapshot(root);
    const forms = new FsForms(PLACE);
    await forms.look(root);
    await forms.look(root);
    const after = await snapshot(root);
    db.close();
    expect(after).toEqual(before);
  });

  test('leaves out what another program writes and the update’s own folder', async () => {
    const root = await home();
    for (const folder of [
      'claude-code/agent-homes/x',
      'claude-code/downloads',
      'codex/history-pool',
      'ferrets/conversation-leases',
      'updates/update',
    ]) {
      await mkdir(join(root, 'state', folder), { recursive: true });
      await writeFile(join(root, 'state', folder, 'noise.json'), '{"format":9}');
      await writeFile(join(root, 'state', folder, 'noise.sqlite'), 'not a database');
    }
    await mkdir(join(root, 'state/ferrets'), { recursive: true });
    await writeFile(join(root, 'state/ferrets/registry.json'), '{"format":2}');
    const result = await new FsForms(PLACE).look(root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.look.entries)).toEqual(['ferrets/registry.json']);
  });

  test('a database that cannot be read fails the whole look with its name, never a partial one', async () => {
    const root = await home();
    await mkdir(join(root, 'state/mail'), { recursive: true });
    await writeFile(join(root, 'state/mail/box.sqlite'), 'this is not a database at all, just bytes');
    await writeFile(join(root, 'state/mail/ok.json'), '{"format":1}');
    const result = await new FsForms(PLACE).look(root);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.why).toContain('mail/box.sqlite');
  });

  test('does not follow a symbolic link out of the home', async () => {
    const root = await home();
    const outside = await mkdtemp(join(tmpdir(), 'fy-forms-outside-'));
    homes.push(outside);
    await writeFile(join(outside, 'other.json'), '{"format":1}');
    await symlink(outside, join(root, 'state/link'));
    await symlink(join(outside, 'other.json'), join(root, 'state/file.json'));
    const result = await new FsForms(PLACE).look(root);
    expect(result.ok && Object.keys(result.look.entries)).toEqual([]);
  });

  test('a state folder that cannot be read fails the whole look and says why', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fy-forms-nostate-'));
    homes.push(root);
    await writeFile(join(root, 'home.json'), '{"format":1}');
    await writeFile(join(root, 'state'), 'not a folder');
    const result = await new FsForms(PLACE).look(root);
    expect(result).toEqual({ ok: false, why: 'state cannot be read (ENOTDIR)' });
  });
});

describe('FsForms.holders — who still has a database open', () => {
  /** A real process that keeps files open until it is ended; `ready` is printed once they are open. */
  async function holding(root: string, files: string[]) {
    const opens = files.map((file, index) => `exec ${String(index + 3)}<'${join(root, 'state', file)}'`).join('; ');
    const child = Bun.spawn(['sh', '-c', `${opens}; echo ready; exec sleep 120`], { stdout: 'pipe', stderr: 'ignore' });
    const reader = child.stdout.getReader();
    await reader.read();
    reader.releaseLock();
    return child;
  }

  test('names the program and the database it holds, the write-ahead file included', async () => {
    const root = await home();
    await mkdir(join(root, 'state/conversation'), { recursive: true });
    await writeFile(join(root, 'state/conversation/index.sqlite'), '');
    await writeFile(join(root, 'state/conversation/index.sqlite-wal'), '');
    const child = await holding(root, ['conversation/index.sqlite-wal']);
    try {
      const said = await new FsForms(PLACE).holders(root);
      expect(said).toMatch(/^\S+ \(process \d+\) still has conversation\/index\.sqlite-wal open$/u);
    } finally {
      child.kill();
      await child.exited;
    }
  });

  test('a program holding a file that is not a database, or one in the update’s own folder, is no reason to wait', async () => {
    const root = await home();
    await mkdir(join(root, 'state/ferrets'), { recursive: true });
    await mkdir(join(root, `state/${PLACE.folder}/update`), { recursive: true });
    await writeFile(join(root, 'state/ferrets/registry.json'), '{"format":2}');
    await writeFile(join(root, `state/${PLACE.folder}/own.sqlite`), '');
    const child = await holding(root, ['ferrets/registry.json', `${PLACE.folder}/own.sqlite`]);
    try {
      expect(await new FsForms(PLACE).holders(root)).toBeUndefined();
    } finally {
      child.kill();
      await child.exited;
    }
  });

  test('a made-up process table: one with no fd folder and one whose fd is no link are passed over, one with no comm file is still named', async () => {
    // The rows above read the REAL /proc, where a process closing a file at that very instant is luck: this table is made up, so
    // every `continue` and the missing comm file are reached each time.
    const root = await home();
    const proc = join(root, 'proc');
    await mkdir(join(proc, '101'), { recursive: true }); // no fd folder: readdir fails
    await mkdir(join(proc, '102', 'fd'), { recursive: true });
    await writeFile(join(proc, '102', 'fd', '3'), 'x'); // a plain file: readlink fails
    // with only those two the order they are listed in cannot matter: both are read, and nothing is held
    expect(await new FsForms(PLACE, proc).holders(root)).toBeUndefined();
    await mkdir(join(root, 'state', 'conversation'), { recursive: true });
    await writeFile(join(root, 'state', 'conversation', 'index.sqlite'), '');
    await mkdir(join(proc, '103', 'fd'), { recursive: true });
    await symlink(
      join(await realpath(join(root, 'state')), 'conversation', 'index.sqlite'),
      join(proc, '103', 'fd', '3'),
    ); // no comm file
    const said = await new FsForms(PLACE, proc).holders(root);
    expect(said).toMatch(/^a program \(process 103\) still has conversation\/index\.sqlite open$/u);
  });

  test('a system without /proc (a Mac) claims nothing: only stopNew proves the new daemon is gone', async () => {
    const root = await home();
    expect(await new FsForms(PLACE, join(root, 'no-such-proc')).holders(root)).toBeUndefined();
  });

  test('a home with no state folder has nothing held', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fy-forms-nostate-'));
    homes.push(root);
    expect(await new FsForms(PLACE).holders(root)).toBeUndefined();
  });
});

describe('FsForms — the update’s own file', () => {
  test('writes it durably beside the update report, reads it back, clears it', async () => {
    const root = await home();
    const forms = new FsForms(PLACE);
    expect(await forms.read(root)).toBeUndefined();
    await forms.write(root, {
      format: 1,
      before: { entries: { 'a/b.json': { kind: 'document', ending: 'json', format: 1 } } },
    });
    expect((await stat(join(root, FORMS_FILE))).mode & 0o777).toBe(0o600);
    expect(await forms.read(root)).toMatchObject({ format: 1 });
    await forms.clear(root);
    expect(await forms.read(root)).toBeUndefined();
  });

  test('a file that is not ours reads as damaged, never as a look', async () => {
    const root = await home();
    await mkdir(join(root, 'state/updates/update'), { recursive: true });
    await writeFile(join(root, FORMS_FILE), '{"format":1,"before":"nope"}');
    expect(await new FsForms(PLACE).read(root)).toBe('damaged');
    await writeFile(join(root, FORMS_FILE), 'not json');
    expect(await new FsForms(PLACE).read(root)).toBe('damaged');
  });

  test('a home without its marker is not tracked, so nothing is written into it', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'fy-forms-empty-'));
    homes.push(empty);
    expect(await new FsForms(PLACE).tracked(empty)).toBe(false);
    expect(await new FsForms(PLACE).tracked(await home())).toBe(true);
  });
});
