import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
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
