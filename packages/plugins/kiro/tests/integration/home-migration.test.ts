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
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { kiroHomes } from '../../daemon/lib/home.ts';

const ferret = 'f1' as FerretId;
const HASH = 'd99a65eea9039456';
const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world(
  wrap: (handle: RootHandle) => RootHandle = handle => handle,
  limits: { maxSessionEntries?: number } = {},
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
    { hardLinkRoots: [] },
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
    await kiroHomes({ roots }, limits).carryEarlierSessions(handle);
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
            if (property !== 'writeBytes') return typeof value === 'function' ? value.bind(target) : value;
            return async (...args: Parameters<RootHandle['writeBytes']>) => {
              // The copy died after the folder and one file were written.
              if (++writes === 2) throw new Error('the copy was interrupted');
              await target.writeBytes(...args);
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
    // The old folder is untouched and nothing is left staged.
    expect(
      await readFile(join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old/messages.jsonl'), 'utf8'),
    ).toContain('whole');
    expect(await readdir(join(w.ferretHome, 'kiro/session-copies'))).toEqual([]);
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

  test('a session too large to carry stops the carry and is never published', async () => {
    const w = await world();
    const session = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
    await writeFile(join(session, 'huge.bin'), '');
    await truncate(join(session, 'huge.bin'), 300 * 1024 * 1024);
    await expect(w.carry()).rejects.toThrow('too large');
    await expect(stat(w.placed)).rejects.toThrow();
  });

  test('a session with too many files stops the carry', async () => {
    const w = await world(undefined, { maxSessionEntries: 3 });
    const session = join(w.ferretHome, 'home/.kiro/sessions', HASH, 'sess_old');
    for (const name of ['a', 'b', 'c']) await writeFile(join(session, name), '');
    await expect(w.carry()).rejects.toThrow('too many');
    await expect(stat(w.placed)).rejects.toThrow();
  });
});
