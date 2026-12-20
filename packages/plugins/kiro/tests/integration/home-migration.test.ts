/**
 * Carrying a ferret's sessions from the old home layout into the `kiro` home, over the REAL kernel roots (a fenced temp folder):
 * a copy that died half way is redone by the next launch, and a name in the new place always means a complete session.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { PinRegistry } from '../../../../core/kernel/host/pins.ts';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { platformRootPinner } from '../../../../core/kernel/host/adapters/pinned/index.ts';
import { sessionCarrier } from '../../daemon/adapters/session-carry.ts';

const ferret = 'f1' as FerretId;
const HASH = 'd99a65eea9039456';
const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world(
  wrap: (handle: RootHandle) => RootHandle = handle => handle,
  limits: { maxSessionEntries?: number; stageName?: () => string } = {},
) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-kiro-home-'));
  worlds.push(parent);
  const home = join(parent, 'fy');
  await mkdir(join(home, 'state/kiro/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/kiro', 'state/kiro/agent-homes']) await chmod(join(home, folder), 0o700);
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'kiro' }, ['agent-homes']);
  const real = rootsPortFor(
    fs,
    { home, plugin: 'kiro', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
    { hardLinkRoots: [], pins: new PinRegistry(() => platformRootPinner()) },
  );
  const roots = {
    ...real,
    root: (...args: Parameters<typeof real.root>) => wrap(real.root(...args)),
  } as unknown as KernelPorts['roots'];
  const ferretHome = join(home, 'state/kiro/agent-homes', ferret);
  await mkdir(join(ferretHome, 'kiro'), { recursive: true });
  const old = join(ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
  await mkdir(old, { recursive: true });
  await writeFile(join(old, 'session.json'), '{"id":"sess_old"}');
  await writeFile(join(old, 'messages.jsonl'), 'the whole conversation\n');
  const carry = async () => {
    const handle = roots.root('agent-homes', { ferret, subfolder: ferret });
    await sessionCarrier(limits)(handle);
  };
  const placed = join(ferretHome, 'kiro/sessions', HASH, 'sess_old');
  return { carry, placed, ferretHome };
}

describe('carrying earlier sessions', () => {
  test('an interrupted copy leaves no session in the new place and the next launch carries the complete one', async () => {
    let writes = 0;
    const w = await world(
      handle =>
        new Proxy(handle, {
          get(target, property) {
            const value = Reflect.get(target, property) as unknown;
            if (property !== 'publish') return typeof value === 'function' ? value.bind(target) : value;
            return async (...args: Parameters<RootHandle['publish']>) => {
              // The copy died after one file was written.
              if (++writes === 2) throw new Error('the copy was interrupted');
              return await target.publish(...args);
            };
          },
        }),
    );
    await expect(w.carry()).rejects.toThrow('interrupted');
    // Never a half-copied session under a name Kiro or the reader would take as whole.
    await expect(stat(w.placed)).rejects.toThrow();
    await w.carry();
    expect(await readFile(join(w.placed, 'messages.jsonl'), 'utf8')).toBe('the whole conversation\n');
    expect(await readFile(join(w.placed, 'session.json'), 'utf8')).toBe('{"id":"sess_old"}');
    // The old folder is untouched. The half copy stays where it was staged (nothing is ever deleted) and is never a session name.
    expect(
      await readFile(join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old/messages.jsonl'), 'utf8'),
    ).toContain('whole');
    expect(await readdir(join(w.ferretHome, 'kiro/session-copies'))).toHaveLength(1);
  });

  test('a session already published is left alone', async () => {
    const w = await world();
    await w.carry();
    await writeFile(join(w.placed, 'messages.jsonl'), 'newer\n');
    await w.carry();
    expect(await readFile(join(w.placed, 'messages.jsonl'), 'utf8')).toBe('newer\n');
  });

  test('only regular files and folders are carried: a link or a hard-linked file is left behind', async () => {
    const w = await world();
    const session = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
    await mkdir(join(session, 'nested/deeper'), { recursive: true });
    await writeFile(join(session, 'nested/deeper/part.json'), 'deep');
    await writeFile(join(w.ferretHome, 'secret.txt'), 'outside');
    await symlink(join(w.ferretHome, 'secret.txt'), join(session, 'alias.txt'));
    await link(join(w.ferretHome, 'secret.txt'), join(session, 'hard.txt'));
    await w.carry();
    expect(await readFile(join(w.placed, 'nested/deeper/part.json'), 'utf8')).toBe('deep');
    expect((await readdir(w.placed)).sort()).toEqual(['messages.jsonl', 'nested', 'session.json']);
    expect((await stat(join(w.placed, 'messages.jsonl'))).mode & 0o777).toBe(0o600);
  });

  test('both old layouts are carried; names Kiro never uses, loose files and a session already carried are left alone', async () => {
    const w = await world();
    const honoured = join(w.ferretHome, 'sessions', HASH, 'sess_honoured');
    await mkdir(honoured, { recursive: true });
    await writeFile(join(honoured, 'messages.jsonl'), 'from the ferret folder\n');
    const old = join(w.ferretHome, 'home/.kiro/sessions');
    await mkdir(join(old, 'cli'), { recursive: true });
    await writeFile(join(old, 'cli/sess_a.history'), 'x');
    await mkdir(join(old, 'not a name/sess_x'), { recursive: true });
    await writeFile(join(old, HASH, 'loose.txt'), 'x');
    await mkdir(join(old, HASH, 'not a name'), { recursive: true });
    // One was already carried (and changed since): it is never overwritten.
    await mkdir(w.placed, { recursive: true });
    await writeFile(join(w.placed, 'messages.jsonl'), 'newer\n');
    await w.carry();
    expect(await readFile(join(w.placed, 'messages.jsonl'), 'utf8')).toBe('newer\n');
    expect(await readFile(join(w.ferretHome, 'kiro/sessions', HASH, 'sess_honoured/messages.jsonl'), 'utf8')).toBe(
      'from the ferret folder\n',
    );
    expect(await readdir(join(w.ferretHome, 'kiro/sessions'))).toEqual([HASH]);
    expect((await readdir(join(w.ferretHome, 'kiro/sessions', HASH))).sort()).toEqual(['sess_honoured', 'sess_old']);
    // A second launch changes nothing, and the old folder stays where it was.
    await w.carry();
    expect(await readFile(join(honoured, 'messages.jsonl'), 'utf8')).toBe('from the ferret folder\n');
  });

  test('a staged copy left by a launch that died is never reused or removed: the session is carried whole from a new stage', async () => {
    const w = await world();
    const leftover = join(w.ferretHome, 'kiro/session-copies', `${HASH}.sess_old`);
    await mkdir(leftover, { recursive: true });
    await writeFile(join(leftover, 'session.json'), 'partial');
    await writeFile(join(leftover, 'stale.txt'), 'stale');
    await w.carry();
    expect(await readFile(join(w.placed, 'session.json'), 'utf8')).toBe('{"id":"sess_old"}');
    expect((await readdir(w.placed)).sort()).toEqual(['messages.jsonl', 'session.json']);
    expect(await readFile(join(leftover, 'stale.txt'), 'utf8')).toBe('stale');
    // The stage was MOVED into place, so no shell of it is left behind.
    expect(await readdir(join(w.ferretHome, 'kiro/session-copies'))).toEqual([`${HASH}.sess_old`]);
  });

  test('a stage name that is already taken abandons that session: nothing is merged into it or moved', async () => {
    const w = await world(undefined, { stageName: () => 'taken' });
    await mkdir(join(w.ferretHome, 'kiro/session-copies/taken'), { recursive: true });
    await writeFile(join(w.ferretHome, 'kiro/session-copies/taken/mine.txt'), 'mine');
    await w.carry();
    await expect(stat(join(w.ferretHome, 'kiro/sessions'))).rejects.toThrow();
    expect(await readdir(join(w.ferretHome, 'kiro/session-copies/taken'))).toEqual(['mine.txt']);
  });

  test('a file of the stage taken by someone else first abandons that session', async () => {
    const w = await world(
      handle =>
        new Proxy(handle, {
          get(target, property) {
            const value = Reflect.get(target, property) as unknown;
            if (property !== 'publish') return typeof value === 'function' ? value.bind(target) : value;
            return async (...args: Parameters<RootHandle['publish']>) => {
              await target.publish(...args);
              return await target.publish(...args);
            };
          },
        }),
    );
    await w.carry();
    await expect(stat(join(w.ferretHome, 'kiro/sessions'))).rejects.toThrow();
  });

  test('sessions of one workspace carried together share its folder; later ones go below what the first made', async () => {
    const w = await world();
    const second = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_two');
    await mkdir(second, { recursive: true });
    await writeFile(join(second, 'messages.jsonl'), 'two\n');
    await w.carry();
    expect((await readdir(join(w.ferretHome, 'kiro/sessions', HASH))).sort()).toEqual(['sess_old', 'sess_two']);
    expect(await readFile(join(w.ferretHome, 'kiro/sessions', HASH, 'sess_two/messages.jsonl'), 'utf8')).toBe('two\n');
    expect(await readdir(join(w.ferretHome, 'kiro/session-copies'))).toEqual([]);
  });

  test('a session that holds no regular file leaves nothing behind', async () => {
    const w = await world();
    const session = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
    await rm(join(session, 'session.json'));
    await rm(join(session, 'messages.jsonl'));
    await mkdir(join(session, 'empty'));
    await w.carry();
    await expect(stat(w.placed)).rejects.toThrow();
  });

  test('a session too large to carry stops the carry and is never published', async () => {
    const w = await world();
    const session = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
    await writeFile(join(session, 'huge.bin'), '');
    await truncate(join(session, 'huge.bin'), 300 * 1024 * 1024);
    await expect(w.carry()).rejects.toThrow('too large');
    await expect(stat(w.placed)).rejects.toThrow();
    // Refused on the first look: nothing was staged, so nothing is left behind.
    await expect(readdir(join(w.ferretHome, 'kiro/session-copies'))).rejects.toThrow();
  });

  test('a session with too many files stops the carry', async () => {
    const w = await world(undefined, { maxSessionEntries: 3 });
    const session = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
    for (const name of ['a', 'b', 'c']) await writeFile(join(session, name), '');
    await expect(w.carry()).rejects.toThrow('too many');
    await expect(stat(w.placed)).rejects.toThrow();
  });
});

/**
 * A link planted at ANY level is never followed, at either end. What a link could reach is a folder INSIDE the ferret's own home
 * (the case the generic root calls would follow): `outside/`, holding a session-shaped tree and a marker the carry must not read,
 * write over or remove.
 */
describe('a planted link is never followed', () => {
  async function planted() {
    const w = await world();
    const outside = join(w.ferretHome, 'outside');
    await mkdir(join(outside, 'sess_old'), { recursive: true });
    await writeFile(join(outside, 'sess_old/stolen.json'), 'not this ferret session');
    await writeFile(join(outside, 'marker.txt'), 'marker');
    const names = async (folder: string) => (await readdir(folder)).sort();
    return { ...w, outside, names };
  }

  test('the old sessions folder is a link: nothing is carried through it', async () => {
    const w = await planted();
    await rm(join(w.ferretHome, 'home/.kiro/sessions'), { recursive: true });
    await mkdir(join(w.outside, HASH), { recursive: true });
    await mkdir(join(w.outside, HASH, 'sess_old'), { recursive: true });
    await writeFile(join(w.outside, HASH, 'sess_old/stolen.json'), 'x');
    await symlink(w.outside, join(w.ferretHome, 'home/.kiro/sessions'));
    await w.carry();
    await expect(stat(join(w.ferretHome, 'kiro/sessions'))).rejects.toThrow();
  });

  test('a workspace folder, a session folder or a folder inside a session is a link: that part is not carried', async () => {
    const w = await planted();
    const sessions = join(w.ferretHome, 'home/.kiro/sessions');
    await mkdir(join(w.outside, 'ws'), { recursive: true });
    await writeFile(join(w.outside, 'ws/stolen.json'), 'x');
    await symlink(join(w.outside, 'ws'), join(sessions, 'linkedws'));
    await symlink(join(w.outside, 'sess_old'), join(sessions, HASH, 'sess_linked'));
    await symlink(w.outside, join(sessions, HASH, 'sess_old/nested'));
    await w.carry();
    // Only the real session came across, and only its own files: nothing from `outside`.
    expect(await w.names(join(w.ferretHome, 'kiro/sessions'))).toEqual([HASH]);
    expect(await w.names(join(w.ferretHome, 'kiro/sessions', HASH))).toEqual(['sess_old']);
    expect(await w.names(w.placed)).toEqual(['messages.jsonl', 'session.json']);
  });

  test('the session folder named by the listing is swapped for a link before it is read: it is left uncopied', async () => {
    const w = await planted();
    const session = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
    await rm(session, { recursive: true });
    await symlink(join(w.outside, 'sess_old'), session);
    await w.carry();
    await expect(stat(join(w.ferretHome, 'kiro/sessions'))).rejects.toThrow();
  });

  test('the destination sessions folder or its workspace folder is a link: nothing is written through it', async () => {
    const w = await planted();
    await symlink(w.outside, join(w.ferretHome, 'kiro/sessions'));
    await w.carry();
    expect(await w.names(w.outside)).toEqual(['marker.txt', 'sess_old']);
    expect(await w.names(join(w.outside, 'sess_old'))).toEqual(['stolen.json']);
    await rm(join(w.ferretHome, 'kiro/sessions'));
    await mkdir(join(w.ferretHome, 'kiro/sessions'));
    await symlink(w.outside, join(w.ferretHome, 'kiro/sessions', HASH));
    await w.carry();
    expect(await w.names(w.outside)).toEqual(['marker.txt', 'sess_old']);
    expect(await w.names(join(w.outside, 'sess_old'))).toEqual(['stolen.json']);
  });

  test('the staging folder is a link: nothing is written through it and nothing in it is removed', async () => {
    const w = await planted();
    await symlink(w.outside, join(w.ferretHome, 'kiro/session-copies'));
    await w.carry();
    expect(await w.names(w.outside)).toEqual(['marker.txt', 'sess_old']);
    // Nothing is ever removed, so a same-named folder behind the link is untouched too.
    await mkdir(join(w.outside, 'same'));
    await writeFile(join(w.outside, 'same/keep.txt'), 'kept');
    const again = await world(undefined, { stageName: () => 'same' });
    await symlink(w.outside, join(again.ferretHome, 'kiro/session-copies'));
    await again.carry();
    expect(await readFile(join(w.outside, 'same/keep.txt'), 'utf8')).toBe('kept');
    expect(await w.names(w.outside)).toEqual(['marker.txt', 'same', 'sess_old']);
    await expect(stat(w.placed)).rejects.toThrow();
  });

  test('a link left at an old-style staging name is left alone; what it points at is untouched, and the session is carried', async () => {
    const w = await planted();
    await mkdir(join(w.ferretHome, 'kiro/session-copies'), { recursive: true });
    await symlink(join(w.outside, 'sess_old'), join(w.ferretHome, 'kiro/session-copies', `${HASH}.sess_old`));
    await w.carry();
    expect(await readFile(join(w.outside, 'sess_old/stolen.json'), 'utf8')).toBe('not this ferret session');
    expect(await w.names(w.placed)).toEqual(['messages.jsonl', 'session.json']);
  });
});

/**
 * The folder that is looked at is swapped for a link to a sibling folder of the ferret home AFTER the look and BEFORE the act
 * (the look is a Proxy around the real root that swaps once it has answered). Whatever the act does, nothing outside `kiro/` is
 * created, written or deleted.
 */
describe('a folder swapped for a link between the look and the act', () => {
  const snapshot = async (folder: string): Promise<string[]> =>
    (await readdir(folder, { recursive: true, withFileTypes: true }))
      .map(entry => `${entry.parentPath}/${entry.name}:${entry.isDirectory() ? 'd' : 'f'}`)
      .sort();

  /** Runs the carry with `swap` fired right after the look at `when` answered. */
  async function swapped(
    when: (path: string) => boolean,
    swap: (ferretHome: string, outside: string) => Promise<void>,
  ) {
    let ferretHome = '';
    let outside = '';
    let fired = false;
    const w = await world(
      handle =>
        new Proxy(handle, {
          get(target, property) {
            const value = Reflect.get(target, property) as unknown;
            if (property !== 'lstat') return typeof value === 'function' ? value.bind(target) : value;
            return async (...args: Parameters<RootHandle['lstat']>) => {
              const answer = await target.lstat(...args);
              if (!fired && when(String(args[0]).slice(ferretHome.length + 1))) {
                fired = true;
                await swap(ferretHome, outside);
              }
              return answer;
            };
          },
        }),
      { stageName: () => 'stage-fixed' },
    );
    ferretHome = w.ferretHome;
    outside = join(w.ferretHome, 'outside');
    await mkdir(join(outside, 'stage-fixed/sessions'), { recursive: true });
    await mkdir(join(outside, HASH, 'sess_old'), { recursive: true });
    await writeFile(join(outside, 'stage-fixed/keep.txt'), 'kept');
    await writeFile(join(outside, HASH, 'sess_old/keep.txt'), 'kept');
    const before = await snapshot(outside);
    return { ...w, outside, before, fired: () => fired };
  }

  test('the sessions folder is made a link after it was seen missing: nothing is created outside kiro/', async () => {
    const w = await swapped(
      path => path === 'kiro/sessions',
      async (ferretHome, outside) => {
        await symlink(outside, join(ferretHome, 'kiro/sessions'));
      },
    );
    await w.carry();
    expect(w.fired()).toBe(true);
    expect(await snapshot(w.outside)).toEqual(w.before);
    expect(await readFile(join(w.outside, 'stage-fixed/keep.txt'), 'utf8')).toBe('kept');
  });

  test('the workspace folder seen as a folder is swapped for a link to a sibling: nothing is written or deleted there', async () => {
    const w = await swapped(
      path => path === `kiro/sessions/${HASH}`,
      async (ferretHome, outside) => {
        const at = join(ferretHome, 'kiro/sessions', HASH);
        await rm(at, { recursive: true });
        await symlink(join(outside, HASH), at);
      },
    );
    // The workspace folder exists (another session of it was carried before), so the stage is only the session.
    await mkdir(join(w.ferretHome, 'kiro/sessions', HASH, 'sess_earlier'), { recursive: true });
    await writeFile(join(w.ferretHome, 'kiro/sessions', HASH, 'sess_earlier/messages.jsonl'), 'x');
    await w.carry();
    expect(w.fired()).toBe(true);
    expect(await snapshot(w.outside)).toEqual(w.before);
  });

  test('the staging folder is swapped for a link to a sibling that holds the same stage name: it is neither written nor emptied', async () => {
    const w = await swapped(
      path => path === `kiro/sessions`,
      async (ferretHome, outside) => {
        await mkdir(join(ferretHome, 'kiro/session-copies'), { recursive: true });
        await rm(join(ferretHome, 'kiro/session-copies'), { recursive: true });
        await symlink(outside, join(ferretHome, 'kiro/session-copies'));
      },
    );
    await w.carry();
    expect(w.fired()).toBe(true);
    expect(await snapshot(w.outside)).toEqual(w.before);
    expect(await readFile(join(w.outside, 'stage-fixed/keep.txt'), 'utf8')).toBe('kept');
    await expect(stat(w.placed)).rejects.toThrow();
  });
});

describe('the staged copy is moved while its folder is swapped', () => {
  test('the staging folder becomes a link to a sibling folder just before the move: the sibling is not moved from, written or emptied', async () => {
    let ferretHome = '';
    const w = await world(
      handle =>
        new Proxy(handle, {
          get(target, property) {
            const value = Reflect.get(target, property) as unknown;
            if (property !== 'rename') return typeof value === 'function' ? value.bind(target) : value;
            return async (...args: Parameters<RootHandle['rename']>) => {
              const outside = join(ferretHome, 'outside');
              await mkdir(join(outside, 'stage-fixed/pre/existing'), { recursive: true });
              await writeFile(join(outside, 'stage-fixed/pre/existing/keep.txt'), 'kept');
              await rm(join(ferretHome, 'kiro/session-copies'), { recursive: true });
              await symlink(outside, join(ferretHome, 'kiro/session-copies'));
              return await target.rename(...args);
            };
          },
        }),
      { stageName: () => 'stage-fixed' },
    );
    ferretHome = w.ferretHome;
    await w.carry();
    expect(await readFile(join(ferretHome, 'outside/stage-fixed/pre/existing/keep.txt'), 'utf8')).toBe('kept');
    expect(await readdir(join(ferretHome, 'outside'))).toEqual(['stage-fixed']);
    expect(await readdir(join(ferretHome, 'outside/stage-fixed'))).toEqual(['pre']);
    await expect(stat(join(ferretHome, 'kiro/sessions'))).rejects.toThrow();
  });
});

describe('a host that cannot hold a folder open, or a read that fails', () => {
  const withPin = (pin: RootHandle['pin']) => (handle: RootHandle) =>
    new Proxy(handle, {
      get(target, property) {
        if (property === 'pin') return pin;
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

  test('a refusal to hold the home open carries nothing (never a walk by name)', async () => {
    const refusal = Object.assign(new Error('no descriptor reach'), { name: 'FsError' });
    const w = await world(
      withPin(async () => {
        throw refusal;
      }),
    );
    await w.carry();
    await expect(stat(join(w.ferretHome, 'kiro/sessions'))).rejects.toThrow();
  });

  test('any other failure to hold the home open is raised', async () => {
    const w = await world(
      withPin(async () => {
        throw new Error('the disk failed');
      }),
    );
    await expect(w.carry()).rejects.toThrow('the disk failed');
  });

  test('a read that fails for any other reason is raised, and the held home is still closed', async () => {
    let closed = false;
    const w = await world(handle =>
      withPin(async path => {
        const held = await handle.pin(path);
        return {
          ...held,
          open: async () => {
            throw new Error('the read failed');
          },
          close: async () => {
            closed = true;
            await held.close();
          },
        };
      })(handle),
    );
    await expect(w.carry()).rejects.toThrow('the read failed');
    expect(closed).toBe(true);
  });
});
