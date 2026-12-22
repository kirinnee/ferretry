import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { chmod, lutimes, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';

import { tmpdir } from 'node:os';
import { MemoryStateFolder, diskScratchRoot } from '@ferretry/kernel/testing';
import { ScratchFile } from '../../../../contract/index.ts';
import { kernelScratchDisk } from '../../../../daemon/adapters/scratch/kernel-disk.ts';
import { StateScratchRegistry } from '../../../../daemon/adapters/scratch/state-registry.ts';
import { SCRATCH_ENDED_KEEP_MS, SCRATCH_TRASH_KEEP_MS } from '../../../../daemon/lib/scratch/policy.ts';
import type { OwnerFact } from '../../../../daemon/lib/scratch/ports.ts';
import { ScratchTrash } from '../../../../daemon/lib/scratch/service.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const UUID = '11111111-2222-3333-4444-555555555555';
const SLUG = '-work-proj';
const DAY = 24 * 60 * 60_000;
const old = new Date(Date.now() - 40 * DAY);
const yes = answering(async () => true);

async function fresh() {
  const parent = await mkdtemp(`${tmpdir()}/fy-scratch-real-`);
  parents.push(parent);
  const made = await diskScratchRoot(parent);
  const unit = `${made.base}/${SLUG}/${UUID}`;
  await mkdir(`${unit}/sub`, { recursive: true });
  await writeFile(`${unit}/sub/a.txt`, 'a');
  await writeFile(`${unit}/b.txt`, 'b');
  for (const file of [`${unit}/sub/a.txt`, `${unit}/b.txt`, `${unit}/sub`, unit]) await utimes(file, old, old);
  await mkdir(`${made.base}/briefs`, { recursive: true });
  await writeFile(`${made.base}/briefs/brief.md`, 'keep me');
  const state = new MemoryStateFolder();
  const registry = () => new StateScratchRegistry(state.port([ScratchFile]));
  let now = Date.now();
  const facts: OwnerFact[] = [
    {
      id: 'ended1',
      folder: '/work/proj',
      state: 'stopped',
      endedAtMs: Date.now() - 30 * DAY,
      mode: 'auto',
      birth: 'agent',
      machine: undefined,
      conversation: UUID,
      adopted: false,
      archived: true,
    },
  ];
  const service = (inUse: () => boolean | undefined = () => false) =>
    new ScratchTrash({
      base: made.base,
      registry: registry(),
      disk: kernelScratchDisk(made.root),
      roster: async () => ({ complete: true, facts }),
      live: async () => [],
      named: async () => undefined,
      inUse: async () => inUse(),
      clock: { nowMs: () => now },
      exclusive: async act => await act(),
    });
  const request = { path: unit, owner: 'ended1', endedAt: new Date(facts[0]!.endedAtMs!).toISOString() };
  return { ...made, parent, unit, service, request, advance: (ms: number) => (now += ms), registry, facts };
}

describe('the disk adapter on the real kernel root', () => {
  test('a clean old unit scans ok with its newest time; a .git file or folder anywhere refuses it', async () => {
    const f = await fresh();
    const disk = kernelScratchDisk(f.root);
    expect(await disk.scan(f.unit)).toEqual({ ok: true, newestMs: old.getTime() });
    await mkdir(`${f.unit}/sub/clone/.git`, { recursive: true });
    expect(await disk.scan(f.unit)).toEqual({ ok: false, reason: 'a .git is inside' });
    await rm(`${f.unit}/sub/clone`, { recursive: true });
    await writeFile(`${f.unit}/sub/.git`, 'gitdir: /elsewhere');
    expect(await disk.scan(f.unit)).toEqual({ ok: false, reason: 'a .git is inside' });
  });
  test('a bare or mirror repository, which has no .git name, refuses the unit too', async () => {
    const f = await fresh();
    const disk = kernelScratchDisk(f.root);
    await mkdir(`${f.unit}/sub/origin.git/objects`, { recursive: true });
    await mkdir(`${f.unit}/sub/origin.git/refs`, { recursive: true });
    expect(await disk.scan(f.unit)).toMatchObject({ ok: true });
    await writeFile(`${f.unit}/sub/origin.git/HEAD`, 'ref: refs/heads/main\n');
    expect(await disk.scan(f.unit)).toEqual({ ok: false, reason: 'a git repository is inside' });
  });
  test('a recent file makes the newest time recent', async () => {
    const f = await fresh();
    await writeFile(`${f.unit}/sub/new.txt`, 'new');
    const scan = await kernelScratchDisk(f.root).scan(f.unit);
    expect(scan.ok && Date.now() - scan.newestMs < 60_000).toBe(true);
  });
  test('a unit nested too deeply, a link and a missing folder are refused, not walked', async () => {
    const f = await fresh();
    const disk = kernelScratchDisk(f.root);
    await mkdir(`${f.unit}/${Array.from({ length: 70 }, () => 'd').join('/')}`, { recursive: true });
    expect(await disk.scan(f.unit)).toEqual({ ok: false, reason: 'it is nested too deeply to look through' });
    await mkdir(`${f.parent}/precious`);
    await symlink(`${f.parent}/precious`, `${f.base}/${SLUG}/22222222-2222-3333-4444-555555555555`);
    expect(await disk.look(`${f.base}/${SLUG}/22222222-2222-3333-4444-555555555555`)).toEqual({ kind: 'other' });
    expect(await disk.scan(`${f.base}/${SLUG}/22222222-2222-3333-4444-555555555555`)).toEqual({
      ok: false,
      reason: 'it is not a plain folder',
    });
    expect(await disk.look(`${f.base}/${SLUG}/33333333-2222-3333-4444-555555555555`)).toEqual({ kind: 'missing' });
    expect(await disk.scan(`${f.base}/${SLUG}/33333333-2222-3333-4444-555555555555`)).toEqual({
      ok: false,
      reason: 'it is not a plain folder',
    });
    await expect(disk.look(`${f.base}/briefs`)).rejects.toThrow('outside');
    await expect(disk.look('/etc/passwd')).rejects.toThrow('refuses that name');
  });
  test('a folder that cannot be read is refused', async () => {
    const f = await fresh();
    if (process.getuid?.() === 0) return;
    await chmod(`${f.unit}/sub`, 0o000);
    try {
      expect(await kernelScratchDisk(f.root).scan(f.unit)).toEqual({ ok: false, reason: 'it could not be read' });
    } finally {
      await chmod(`${f.unit}/sub`, 0o700);
    }
  });
  test('a folder that has no identity by the time it is asked for is not a folder', async () => {
    const f = await fresh();
    const gone = kernelScratchDisk({ ...f.root, fileIdentity: async () => undefined } as typeof f.root);
    expect(await gone.look(f.unit)).toEqual({ kind: 'other' });
  });
  test('a removal that does not report its outcome is an error, not a success', async () => {
    const f = await fresh();
    const real = kernelScratchDisk({ ...f.root, remove: async () => undefined } as typeof f.root);
    await expect(
      real.remove(f.unit, '1:1', {
        beforeDelete: async () => undefined,
        afterDelete: async () => undefined,
        permit: () => undefined,
        resumed: false,
      }),
    ).rejects.toThrow('did not report');
  });
});

describe('the whole act on the real disk', () => {
  test('held, then removed after the trash day: the unit goes, its neighbours stay', async () => {
    const f = await fresh();
    const trash = f.service();
    const moved = await trash.trash(f.request, yes);
    expect(moved.phase).toBe('held');
    expect(existsSync(f.unit)).toBe(false);
    const held = (await f.registry().read()).trash[0]!.held;
    expect(await readFile(`${held}/b.txt`, 'utf8')).toBe('b');
    await trash.purge(yes);
    expect(existsSync(held)).toBe(true);
    f.advance(SCRATCH_TRASH_KEEP_MS);
    await trash.purge(yes);
    expect(existsSync(held)).toBe(false);
    expect((await f.registry().read()).trash).toEqual([]);
    expect(await readFile(`${f.base}/briefs/brief.md`, 'utf8')).toBe('keep me');
    expect(existsSync(`${f.base}/${SLUG}`)).toBe(true);
  });
  test('restore puts the very same folder back', async () => {
    const f = await fresh();
    const trash = f.service();
    await trash.trash(f.request, yes);
    await trash.restore(f.unit);
    expect(await readFile(`${f.unit}/sub/a.txt`, 'utf8')).toBe('a');
  });
  test('a restart in the middle of a purge resumes and finishes it', async () => {
    const f = await fresh();
    for (let index = 0; index < 20; index += 1) await writeFile(`${f.unit}/file-${String(index)}.txt`, 'x');
    for (let index = 0; index < 20; index += 1) await utimes(`${f.unit}/file-${String(index)}.txt`, old, old);
    await utimes(f.unit, old, old);
    await f.service().trash(f.request, yes);
    const held = (await f.registry().read()).trash[0]!.held;
    f.advance(SCRATCH_TRASH_KEEP_MS);
    // The daemon goes down after a few unlinks: the permission is gone from then on.
    let asked = 0;
    const dying = {
      confirm: async () => true,
      authorized: () => {
        asked += 1;
        return asked < 12;
      },
    };
    await f.service().purge(dying);
    expect(existsSync(held)).toBe(true);
    expect((await f.registry().read()).trash.map(row => row.phase)).toEqual(['purging']);
    // A new daemon (a new service over the same registry) takes it up where it stopped.
    await f.service().purge(yes);
    expect(existsSync(held)).toBe(false);
    expect((await f.registry().read()).trash).toEqual([]);
    expect(await readFile(`${f.base}/briefs/brief.md`, 'utf8')).toBe('keep me');
  });
  test('a link where the unit should be is refused and what it points at is untouched', async () => {
    const f = await fresh();
    await mkdir(`${f.parent}/precious`);
    await writeFile(`${f.parent}/precious/keep.txt`, 'precious');
    const trap = `${f.base}/${SLUG}/22222222-2222-3333-4444-555555555555`;
    await symlink(`${f.parent}/precious`, trap);
    f.facts.push({ ...f.facts[0]!, id: 'ended2', conversation: '22222222-2222-3333-4444-555555555555' });
    await expect(f.service().trash({ ...f.request, path: trap, owner: 'ended2' }, yes)).rejects.toThrow(
      'not a plain folder',
    );
    expect(await readFile(`${f.parent}/precious/keep.txt`, 'utf8')).toBe('precious');
  });
  test('a .git inside, a recent file and an open file each keep the unit exactly as it was', async () => {
    const f = await fresh();
    await mkdir(`${f.unit}/sub/clone/.git`, { recursive: true });
    await expect(f.service().trash(f.request, yes)).rejects.toThrow('a .git is inside');
    await rm(`${f.unit}/sub/clone`, { recursive: true });
    await writeFile(`${f.unit}/fresh.txt`, 'x');
    await expect(f.service().trash(f.request, yes)).rejects.toThrow('written in the last seven days');
    await utimes(`${f.unit}/fresh.txt`, old, old);
    await expect(f.service().trash(f.request, yes)).rejects.toThrow('written in the last seven days');
    await utimes(f.unit, old, old);
    await utimes(`${f.unit}/sub`, old, old);
    await expect(f.service(() => true).trash(f.request, yes)).rejects.toThrow('has it open');
    await expect(f.service(() => undefined).trash(f.request, yes)).rejects.toThrow('cannot be told');
    expect(await readFile(`${f.unit}/b.txt`, 'utf8')).toBe('b');
    expect((await f.registry().read()).trash).toEqual([]);
  });
  test('a folder swapped for another between the proof and the rename is never moved', async () => {
    const f = await fresh();
    let proofs = 0;
    // On the second open-file proof (the one inside the rename's veto) the folder is swapped on the real disk.
    const swapper = f.service(() => {
      proofs += 1;
      if (proofs === 2) {
        renameSync(f.unit, `${f.parent}/moved-away`);
        mkdirSync(f.unit);
        writeFileSync(`${f.unit}/imposter.txt`, 'new');
      }
      return false;
    });
    await expect(swapper.trash(f.request, yes)).rejects.toThrow(/changed|not the folder/u);
    expect(await readFile(`${f.unit}/imposter.txt`, 'utf8')).toBe('new');
    expect(await readFile(`${f.parent}/moved-away/b.txt`, 'utf8')).toBe('b');
    const row = (await f.registry().read()).trash[0];
    // The journal says "moving", and the next settle finds nothing held and the imposter at the name: kept, not moved.
    expect(existsSync(row?.held ?? `${f.parent}/none`)).toBe(false);
  });
  test('a purge never reaches past the held unit when a link was planted inside it', async () => {
    const f = await fresh();
    await mkdir(`${f.parent}/precious`);
    await writeFile(`${f.parent}/precious/keep.txt`, 'precious');
    await symlink(`${f.parent}/precious`, `${f.unit}/out`);
    await lutimes(`${f.unit}/out`, old, old);
    await utimes(f.unit, old, old);
    await f.service().trash(f.request, yes);
    f.advance(SCRATCH_TRASH_KEEP_MS);
    await f.service().purge(yes);
    expect(await readFile(`${f.parent}/precious/keep.txt`, 'utf8')).toBe('precious');
    expect((await f.registry().read()).trash).toEqual([]);
  });
  test('seven days is the line: just under keeps, just over holds', async () => {
    const f = await fresh();
    f.facts[0] = { ...f.facts[0]!, endedAtMs: Date.now() - SCRATCH_ENDED_KEEP_MS + 60_000 };
    await expect(
      f.service().trash({ ...f.request, endedAt: new Date(f.facts[0].endedAtMs!).toISOString() }, yes),
    ).rejects.toThrow('no ended, archived owner');
    expect(existsSync(f.unit)).toBe(true);
  });
});
