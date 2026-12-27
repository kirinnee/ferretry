/**
 * A first boot makes `config`, `state`, `state/kernel`, `run` and `logs` (and takes `run/daemon.lock`) BEFORE it writes
 * `home.json`. A kill or a power loss in that few-ms window left a folder with no `home.json`, and the next boot refused
 * it as "not empty" with the remedy "delete the folder". A home holding only that scaffolding is empty; anything else in
 * it keeps the refusal. Real files in a temporary home, through the real probe and the real decision.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instantFromEpochMs } from '@ferretry/std';
import { decideHome, HOME_PLUGINS_TEXT } from '../../../contract/home.ts';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { openHome, probeHome } from '../../../host/home.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const fs = nodeFs(() => 'r');
const NOW = instantFromEpochMs(Date.UTC(2026, 11, 23));
const SCAFFOLDING = ['config', 'state', 'state/kernel', 'run', 'logs'];

/** A home folder holding exactly the folders named (parents first), nothing else. */
async function homeWith(folders: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fy-home-scaffold-'));
  roots.push(root);
  const home = join(root, 'home');
  await mkdir(home, { mode: 0o700 });
  for (const folder of folders) await mkdir(join(home, folder), { recursive: true, mode: 0o700 });
  return home;
}

const decide = async (home: string) => decideHome(home, await probeHome(fs, home));

describe('a home with nothing but our own scaffolding is empty', () => {
  test('an empty folder and a missing one are created', async () => {
    expect((await decide(await homeWith([]))).kind).toBe('create');
    const home = await homeWith([]);
    await rm(home, { recursive: true });
    expect((await decide(home)).kind).toBe('create');
  });

  test('only the five scaffolding folders: created', async () => {
    expect((await decide(await homeWith(SCAFFOLDING))).kind).toBe('create');
  });

  test('only some of them: created', async () => {
    expect((await decide(await homeWith(['config', 'state']))).kind).toBe('create');
    expect((await decide(await homeWith(['state/kernel']))).kind).toBe('create');
  });

  test('the home lock (run/daemon.lock) taken before them is ours too: created', async () => {
    const home = await homeWith(['run']);
    await writeFile(join(home, 'run/daemon.lock'), '');
    expect((await decide(home)).kind).toBe('create');
    const more = await homeWith(SCAFFOLDING);
    await writeFile(join(more, 'run/daemon.lock'), '');
    expect((await decide(more)).kind).toBe('create');
  });

  test('the home.json temp file a kill in writeAtomic leaves, beside the lock and folders: created', async () => {
    const home = await homeWith(SCAFFOLDING);
    await writeFile(join(home, 'run/daemon.lock'), '');
    await writeFile(join(home, 'home.json.683458cc-162f-4e9c-a0a4-2b3d9d048263.tmp'), '{\n  "format": 1,\n');
    expect((await decide(home)).kind).toBe('create');
  });

  test('openHome on that home sets it up: home.json is written and the folders are kept', async () => {
    const home = await homeWith(SCAFFOLDING);
    const outcome = await openHome(fs, home, 'fyd 5.0.0', NOW);
    expect(outcome.kind).toBe('ready');
    expect(outcome.kind === 'ready' && outcome.created).toBe(true);
    expect(JSON.parse(await readFile(join(home, 'home.json'), 'utf8')).format).toBe(1);
    expect((await decide(home)).kind).toBe('start');
  });
});

describe('anything else keeps the refusal', () => {
  const refused = async (home: string) => {
    const decision = await decide(home);
    expect(decision.kind).toBe('refuse');
    expect(decision.kind === 'refuse' && decision.found).toBe('not-empty-no-home-json');
  };

  test('scaffolding plus one file at the top', async () => {
    const home = await homeWith(SCAFFOLDING);
    await writeFile(join(home, 'notes.txt'), 'mine');
    await refused(home);
  });

  test('a file inside a scaffolding folder (a log line, a config, a lock with the wrong name)', async () => {
    for (const file of ['logs/fyd.log', 'config/machine.yaml', 'state/kernel/identity.json', 'run/daemon.pid']) {
      const home = await homeWith(SCAFFOLDING);
      await writeFile(join(home, file), 'x');
      await refused(home);
    }
  });

  test('a file named like a scaffolding folder, and a lock that is a folder', async () => {
    const asFile = await homeWith(['state']);
    await writeFile(join(asFile, 'config'), 'x');
    await refused(asFile);
    const asFolder = await homeWith(['run/daemon.lock']);
    await refused(asFolder);
  });

  test('scaffolding plus an unknown folder, at the top or inside one', async () => {
    const top = await homeWith([...SCAFFOLDING, 'cache']);
    await refused(top);
    const inside = await homeWith([...SCAFFOLDING, 'state/vault']);
    await refused(inside);
  });

  test('a link in place of a folder, or in place of the lock', async () => {
    const elsewhere = await homeWith([]);
    const linked = await homeWith(['config', 'state']);
    await symlink(elsewhere, join(linked, 'run'));
    await refused(linked);
    const lockLinked = await homeWith(['run']);
    await symlink(join(elsewhere, 'x'), join(lockLinked, 'run/daemon.lock'));
    await refused(lockLinked);
  });

  test('daemon.lock in the wrong place, as a folder, as a link, or over the size cap', async () => {
    const elsewhere = await homeWith([]);
    for (const where of ['logs/daemon.lock', 'daemon.lock', 'state/kernel/daemon.lock', 'run/sub/daemon.lock']) {
      const home = await homeWith(['run', 'logs', 'state/kernel', 'run/sub']);
      await writeFile(join(home, where), '');
      await refused(home);
    }
    const linked = await homeWith(['run']);
    await writeFile(join(elsewhere, 'real.lock'), '');
    await symlink(join(elsewhere, 'real.lock'), join(linked, 'run/daemon.lock'));
    await refused(linked);
    const big = await homeWith(['run']);
    await writeFile(join(big, 'run/daemon.lock'), Buffer.alloc(65_537));
    await refused(big);
    const atCap = await homeWith(['run']);
    await writeFile(join(atCap, 'run/daemon.lock'), Buffer.alloc(65_536));
    expect((await decide(atCap)).kind).toBe('create');
  });

  test("another file beside the lock in run/ is somebody's", async () => {
    const home = await homeWith(['run']);
    await writeFile(join(home, 'run/daemon.lock'), '');
    await writeFile(join(home, 'run/other.pid'), '');
    await refused(home);
  });

  test('a temp file that is not the home.json one: another name, a folder, a link, too big, or in a folder', async () => {
    const elsewhere = await homeWith([]);
    const named = async (name: string, make: (path: string) => Promise<void>) => {
      const home = await homeWith(SCAFFOLDING);
      await make(join(home, name));
      await refused(home);
    };
    await named('home.json.abc.bak', path => writeFile(path, ''));
    await named('other.json.abc.tmp', path => writeFile(path, ''));
    await named('home.json.abc.tmp', path => mkdir(path));
    await named('home.json.abc.tmp', path => symlink(join(elsewhere, 'x'), path));
    await named('home.json.abc.tmp', path => writeFile(path, Buffer.alloc(4097)));
    await named('logs/home.json.abc.tmp', path => writeFile(path, ''));
  });

  test('more than 200 entries is not scaffolding, however empty', async () => {
    const home = await homeWith(['config']);
    for (let n = 0; n < 201; n += 1) await mkdir(join(home, `config/d${n}`));
    const probe = await probeHome(fs, home);
    expect(probe.kind === 'no-home-json' && probe.entries).toBe('too-many');
    await refused(home);
  });

  test('a refused home is left exactly as it was', async () => {
    const home = await homeWith(SCAFFOLDING);
    await writeFile(join(home, 'logs/fyd.log'), 'line\n');
    const outcome = await openHome(fs, home, 'fyd 5.0.0', NOW);
    expect(outcome.kind).toBe('refused');
    expect(await readFile(join(home, 'logs/fyd.log'), 'utf8')).toBe('line\n');
    await expect(readFile(join(home, 'home.json'))).rejects.toThrow();
  });
});

describe('a home with a home.json is read as before', () => {
  test('format 1 starts, whatever folders sit beside it', async () => {
    const home = await homeWith(['config', 'cache']);
    await writeFile(
      join(home, 'home.json'),
      JSON.stringify({ format: 1, createdBy: 'fyd 5.0.0', createdAt: '2026-12-23T09:00:00Z' }),
    );
    expect((await decide(home)).kind).toBe('start');
  });
});

describe('decideHome on facts alone', () => {
  const folder = (path: string) => ({ path, kind: 'directory' as const });
  test('the lock file counts only when its size is known and small', () => {
    const lock = (size?: number) => ({
      path: 'run/daemon.lock',
      kind: 'file' as const,
      ...(size === undefined ? {} : { size }),
    });
    const at = (entry: ReturnType<typeof lock>) =>
      decideHome('/h', { kind: 'no-home-json', entries: [folder('run'), entry] }).kind;
    expect(at(lock(0))).toBe('create');
    expect(at(lock(65_537))).toBe('refuse');
    expect(at(lock())).toBe('refuse');
    const temp = (size?: number) => ({
      path: 'home.json.a1-b2.tmp',
      kind: 'file' as const,
      ...(size === undefined ? {} : { size }),
    });
    expect(at(temp(120))).toBe('create');
    expect(at(temp(4097))).toBe('refuse');
    expect(at(temp())).toBe('refuse');
  });
  test('a probe that did not look (no entries) is a refusal, as before', () => {
    expect(decideHome('/h', { kind: 'no-home-json' }).kind).toBe('refuse');
  });
  test('only our folders is empty; one file, link or unknown name is not', () => {
    expect(decideHome('/h', { kind: 'no-home-json', entries: [folder('run'), folder('logs')] }).kind).toBe('create');
    for (const entry of [
      { path: 'notes', kind: 'file' as const },
      { path: 'run', kind: 'link' as const },
      { path: 'other', kind: 'other' as const },
      folder('cache'),
    ])
      expect(decideHome('/h', { kind: 'no-home-json', entries: [folder('run'), entry] }).kind).toBe('refuse');
    expect(decideHome('/h', { kind: 'no-home-json', entries: 'too-many' }).kind).toBe('refuse');
  });
});

describe('a NEW home is given work: on right after home.json, an existing one is not', () => {
  const PLUGINS = 'config/plugins.yaml';
  const read = async (home: string): Promise<string | undefined> =>
    await readFile(join(home, PLUGINS), 'utf8').catch(() => undefined);
  const STAMP = JSON.stringify({ format: 1, createdBy: 'fyd 5.0.0', createdAt: '2026-12-23T09:00:00Z' });

  test('the text is a comment and one line, work: on, and says nothing of Loops', () => {
    expect(HOME_PLUGINS_TEXT.split('\n')).toEqual([expect.stringMatching(/^# /u), 'work: on', '']);
    expect(HOME_PLUGINS_TEXT).not.toContain('loops');
  });

  test('a missing, an empty and a scaffolding-only home each get it, with home.json beside it', async () => {
    const missing = await homeWith([]);
    await rm(missing, { recursive: true });
    for (const home of [await homeWith([]), missing, await homeWith(SCAFFOLDING)]) {
      const outcome = await openHome(fs, home, 'fyd 5.0.0', NOW);
      expect(outcome.kind === 'ready' && outcome.created).toBe(true);
      expect(outcome.kind === 'ready' && outcome.pluginsFileFailed).toBeUndefined();
      // The start is told it wrote the file, so the config service can take exactly that text as the daemon's own.
      expect(outcome.kind === 'ready' && outcome.pluginsFileWritten).toBe(true);
      expect(await read(home)).toBe(HOME_PLUGINS_TEXT);
      expect((await decide(home)).kind).toBe('start');
    }
  });

  test('a kill before home.json: the next start makes the home anew, with the three on', async () => {
    const home = await homeWith(SCAFFOLDING);
    await writeFile(join(home, 'home.json.5f1c-a2.tmp'), '{\n  "format": 1,');
    expect((await decide(home)).kind).toBe('create');
    await openHome(fs, home, 'fyd 5.0.0', NOW);
    expect(await read(home)).toBe(HOME_PLUGINS_TEXT);
  });

  test('a kill between the two writes: the next start finds a home that exists, with the three off, and writes nothing', async () => {
    const home = await homeWith(SCAFFOLDING);
    await writeFile(join(home, 'home.json'), STAMP);
    expect((await decide(home)).kind).toBe('start');
    const outcome = await openHome(fs, home, 'fyd 5.0.0', NOW);
    expect(outcome.kind === 'ready' && outcome.created).toBe(false);
    expect(outcome.kind === 'ready' && outcome.pluginsFileWritten).toBeUndefined();
    expect(await read(home)).toBeUndefined();
  });

  test('a kill after both: the next start leaves the file as it is', async () => {
    const home = await homeWith([]);
    await openHome(fs, home, 'fyd 5.0.0', NOW);
    const again = await openHome(fs, home, 'fyd 5.0.0', NOW);
    expect(again.kind === 'ready' && again.created).toBe(false);
    expect(await read(home)).toBe(HOME_PLUGINS_TEXT);
  });

  test('a home that exists is left as it is: no file, no work line, work: off', async () => {
    for (const file of [undefined, 'plugins:\n  loops: on\n', 'work: off\n']) {
      const home = await homeWith(['config']);
      await writeFile(join(home, 'home.json'), STAMP);
      if (file !== undefined) await writeFile(join(home, PLUGINS), file);
      const outcome = await openHome(fs, home, 'fyd 5.0.0', NOW);
      expect(outcome.kind === 'ready' && outcome.created).toBe(false);
      expect(await read(home)).toBe(file);
    }
  });

  test('a file that is there in a home made now is never written over', async () => {
    // only reachable through scaffolding that holds a plugins.yaml: refused as today, so nothing is written
    const home = await homeWith(SCAFFOLDING);
    await writeFile(join(home, PLUGINS), 'work: off\n');
    expect((await openHome(fs, home, 'fyd 5.0.0', NOW)).kind).toBe('refused');
    expect(await read(home)).toBe('work: off\n');
  });

  test('a write that fails (a file where config/ should be a folder) is reported, and the start goes on', async () => {
    const home = await homeWith(['state', 'state/kernel', 'run', 'logs']);
    const failing = {
      ...fs,
      writeAtomic: async (path: string, data: string | Uint8Array, mode?: number) => {
        if (path.endsWith('plugins.yaml')) throw new Error('no space left on device');
        return fs.writeAtomic(path, data, mode);
      },
    } as typeof fs;
    const outcome = await openHome(failing, home, 'fyd 5.0.0', NOW);
    expect(outcome.kind).toBe('ready');
    expect(outcome.kind === 'ready' && outcome.pluginsFileFailed).toBe('no space left on device');
    expect((await decide(home)).kind).toBe('start');
  });
});
