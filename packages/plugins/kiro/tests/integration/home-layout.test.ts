/**
 * A ferret made on the old home layout (sessions under `home/.kiro/sessions` or `sessions`) over the REAL kernel roots: the launch
 * prepares the `kiro` home and carries NOTHING across (declared GAP), follows no link planted in the old layout, and creates and
 * removes nothing outside the ferret's own `kiro` folder.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { PinRegistry } from '../../../../core/kernel/host/pins.ts';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { platformRootPinner } from '../../../../core/kernel/host/adapters/pinned/index.ts';
import { kiroHomes } from '../../daemon/lib/home.ts';

const ferret = 'f1' as FerretId;
const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world() {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-kiro-layout-'));
  worlds.push(parent);
  const home = join(parent, 'fy');
  await mkdir(join(home, 'state/kiro/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/kiro', 'state/kiro/agent-homes']) await chmod(join(home, folder), 0o700);
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'kiro' }, ['agent-homes']);
  const roots = rootsPortFor(
    fs,
    { home, plugin: 'kiro', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
    { hardLinkRoots: [], pins: new PinRegistry(() => platformRootPinner()) },
  ) as unknown as KernelPorts['roots'];
  const ferretHome = join(home, 'state/kiro/agent-homes', ferret);
  await mkdir(ferretHome, { recursive: true });
  const prepare = async () => {
    const homes = kiroHomes({ roots });
    const spec = {
      ferret,
      home: await homes.homeFor(ferret),
      parts: [],
      instructions: [],
    } as unknown as LaunchSpec;
    await homes.prepareHome(spec);
  };
  return { parent, ferretHome, prepare };
}

describe('the old home layout is not carried', () => {
  test('sessions of either old layout stay where they are and nothing is copied to the kiro home', async () => {
    const w = await world();
    for (const base of ['home/.kiro/sessions', 'sessions']) {
      const session = join(w.ferretHome, base, 'd99a65eea9039456/sess_old');
      await mkdir(session, { recursive: true });
      await writeFile(join(session, 'messages.jsonl'), 'the whole conversation\n');
    }
    await w.prepare();
    await w.prepare();
    expect(await readdir(join(w.ferretHome, 'kiro'))).not.toContain('sessions');
    expect(await readdir(join(w.ferretHome, 'kiro'))).not.toContain('session-copies');
    expect(await readFile(join(w.ferretHome, 'sessions/d99a65eea9039456/sess_old/messages.jsonl'), 'utf8')).toBe(
      'the whole conversation\n',
    );
    expect(await readdir(join(w.ferretHome, 'kiro/steering'))).toEqual(['AGENTS.md']);
  });

  test('a link planted in the old layout is never followed and nothing is created or removed outside the ferret home', async () => {
    const w = await world();
    const outside = join(w.parent, 'outside');
    await mkdir(join(outside, 'sess_x'), { recursive: true });
    await writeFile(join(outside, 'sess_x/messages.jsonl'), 'not yours\n');
    await mkdir(join(w.ferretHome, 'home/.kiro/sessions'), { recursive: true });
    await symlink(outside, join(w.ferretHome, 'home/.kiro/sessions/d99a65eea9039456'));
    await symlink(outside, join(w.ferretHome, 'sessions'));
    await w.prepare();
    expect(await readdir(outside)).toEqual(['sess_x']);
    expect(await readdir(join(outside, 'sess_x'))).toEqual(['messages.jsonl']);
    expect(await readFile(join(outside, 'sess_x/messages.jsonl'), 'utf8')).toBe('not yours\n');
    expect(await readdir(join(w.ferretHome, 'kiro'))).not.toContain('sessions');
    expect((await readdir(w.parent)).sort()).toEqual(['fy', 'outside']);
  });
});
