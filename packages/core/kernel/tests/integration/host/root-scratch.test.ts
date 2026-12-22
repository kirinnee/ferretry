import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { FencedPath, RootHandle } from '../../../contract/index.ts';
import { diskScratchRoot } from '../../../testing/disk-root.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const UUID = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';
const SLUG = '-work-proj';
const HELD = `.fy-remove-${'a'.repeat(64)}`;
const at = (root: RootHandle, name: string): FencedPath => {
  const resolved = root.resolve(name);
  if (!resolved.ok) throw new Error(`${name}: ${resolved.error}`);
  return resolved.value;
};

/** Claude's scratch base as it is on a machine: conversation and session folders, and the hand-named folders beside them. */
async function fresh(options: Parameters<typeof diskScratchRoot>[1] = {}) {
  const parent = await mkdtemp(`${tmpdir()}/fy-scratch-`);
  parents.push(parent);
  const made = await diskScratchRoot(parent, options);
  const { base } = made;
  await mkdir(`${base}/${SLUG}/${UUID}/sub`, { recursive: true });
  await writeFile(`${base}/${SLUG}/${UUID}/sub/a.txt`, 'a');
  await writeFile(`${base}/${SLUG}/${UUID}/b.txt`, 'b');
  await mkdir(`${base}/${SLUG}/${OTHER}`, { recursive: true });
  await mkdir(`${base}/s/123456789012/scratchpad`, { recursive: true });
  await writeFile(`${base}/s/123456789012/scratchpad/n.txt`, 'n');
  await mkdir(`${base}/briefs/rebuild`, { recursive: true });
  await writeFile(`${base}/briefs/rebuild/brief.md`, 'keep me');
  await mkdir(`${base}/heavy`, { recursive: true });
  await writeFile(`${base}/heavy/lock`, 'lock');
  await writeFile(`${base}/loose.txt`, 'loose');
  return { ...made, parent, unit: `${SLUG}/${UUID}`, session: 's/123456789012' };
}

describe('the scratch root names only a unit, what is inside it and its held name', () => {
  test('every other name is outside: the base, slugs, `s`, briefs, heavy, locks and loose files', async () => {
    const f = await fresh();
    for (const name of [
      '.',
      SLUG,
      's',
      'briefs',
      'briefs/rebuild',
      'briefs/rebuild/brief.md',
      'heavy',
      'heavy/lock',
      'loose.txt',
      'work-proj/' + UUID,
      `${SLUG}/not-a-uuid`,
      `${SLUG}/${UUID.toUpperCase().replace(/[0-9]/gu, 'A')}`,
      's/12345',
      's/scratchpad',
      `${SLUG}/${HELD.slice(0, -1)}`,
      '../escape',
      `${SLUG}/../briefs`,
      `${SLUG}/${UUID}/../../briefs`,
    ]) {
      const asked = f.root.resolve(name);
      const target = asked.ok ? asked.value : (`${f.base}/${name}` as FencedPath);
      await expect(f.root.lstat(target)).rejects.toThrow(/outside|refused/u);
      await expect(f.root.remove(target)).rejects.toThrow(/outside|refused/u);
    }
    expect(await readFile(`${f.base}/briefs/rebuild/brief.md`, 'utf8')).toBe('keep me');
    expect(await readFile(`${f.base}/heavy/lock`, 'utf8')).toBe('lock');
    expect(await readFile(`${f.base}/loose.txt`, 'utf8')).toBe('loose');
  });

  test('a name outside the base cannot be made into a path of this root', async () => {
    const f = await fresh();
    expect(f.root.resolve('../elsewhere').ok).toBe(false);
    expect(f.root.resolve('/etc/passwd').ok).toBe(false);
  });

  test('looking works inside a unit and for a session folder', async () => {
    const f = await fresh();
    expect((await f.root.lstat(at(f.root, f.unit)))?.kind).toBe('directory');
    expect((await f.root.entries(at(f.root, f.unit))).map(entry => entry.name).sort()).toEqual(['b.txt', 'sub']);
    expect(await f.root.list(at(f.root, `${f.unit}/sub`))).toEqual(['a.txt']);
    expect((await f.root.stat(at(f.root, `${f.session}/scratchpad`)))?.kind).toBe('directory');
    expect(await f.root.fileIdentity(at(f.root, f.unit))).toBeDefined();
    expect(await f.root.lstat(at(f.root, `${SLUG}/${'f'.repeat(8)}-2222-3333-4444-555555555555`))).toBeUndefined();
  });

  test('every other call is refused: writes, links, renames, reads of files, pins', async () => {
    const f = await fresh();
    const target = at(f.root, `${f.unit}/new.txt`);
    const inside = at(f.root, `${f.unit}/b.txt`);
    const calls: readonly (() => unknown)[] = [
      () => f.root.writeText(target, 'x'),
      () => f.root.writeBytes(target, new Uint8Array(1)),
      () => f.root.publish(target, new Uint8Array(1)),
      () => f.root.makeDirectory(target),
      () => f.root.rename(inside, target),
      () => f.root.unlink(inside),
      () => f.root.setMode(inside, 0o600),
      () => f.root.readText(inside),
      () => f.root.readBytes(inside),
      () => f.root.pin(at(f.root, f.unit)),
      () => f.root.copyTree(f.root, at(f.root, f.unit), at(f.root, `${f.unit}-copy`)),
      () => f.root.trashRename?.(inside, target, { device: 1n, inode: 1n }),
    ];
    for (const call of calls) await expect(Promise.resolve().then(call)).rejects.toThrow(/read_only|refused|outside/u);
    expect(await readFile(`${f.base}/${f.unit}/b.txt`, 'utf8')).toBe('b');
  });

  test('a plugin that is not Ferrets cannot hold the root, and a host with no base names none', async () => {
    const parent = await mkdtemp(`${tmpdir()}/fy-scratch-`);
    parents.push(parent);
    await expect(diskScratchRoot(parent, { plugin: 'tidy' })).rejects.toThrow(/not_declared|refused/u);
    await expect(diskScratchRoot(parent, { declared: false })).rejects.toThrow(/not_declared|refused/u);
  });
});

describe('moving a unit to its held name and removing it', () => {
  test('quarantine, restore and an identity-bound removal touch only the unit', async () => {
    const f = await fresh();
    const unit = at(f.root, f.unit);
    const identity = (await f.root.fileIdentity(unit))!;
    const held = at(f.root, `${SLUG}/${HELD}`);
    await f.root.quarantineRename!(unit, held, identity, undefined, true);
    expect(await f.root.lstat(unit)).toBeUndefined();
    await f.root.quarantineRestore!(held, unit, identity);
    expect(await f.root.fileIdentity(unit)).toEqual(identity);
    await f.root.quarantineRename!(unit, held, identity, undefined, true);
    const receipts: string[] = [];
    expect(
      await f.root.remove(held, {
        expectedIdentity: identity,
        afterDelete: async relative => void receipts.push(relative),
      }),
    ).toBe('deleted');
    expect(receipts.at(-1)).toBe('');
    expect(receipts.sort()).toEqual(['', 'b.txt', 'sub', 'sub/a.txt'].sort());
    expect(await f.root.lstat(held)).toBeUndefined();
    // Its neighbours are exactly as they were.
    expect((await f.root.lstat(at(f.root, `${SLUG}/${OTHER}`)))?.kind).toBe('directory');
    expect(await readFile(`${f.base}/briefs/rebuild/brief.md`, 'utf8')).toBe('keep me');
    expect(await readFile(`${f.base}/s/123456789012/scratchpad/n.txt`, 'utf8')).toBe('n');
  });

  test('a unit cannot be moved to a name that is not a held name, or into another folder', async () => {
    const f = await fresh();
    const unit = at(f.root, f.unit);
    const identity = (await f.root.fileIdentity(unit))!;
    for (const to of [`${SLUG}/renamed`, `${SLUG}/${OTHER}`, 'briefs/stolen', `s/${HELD}-x`, 'loose2']) {
      await expect(
        Promise.resolve().then(() =>
          f.root.quarantineRename!(
            unit,
            f.root.resolve(to).ok ? at(f.root, to) : (`${f.base}/${to}` as FencedPath),
            identity,
            undefined,
            true,
          ),
        ),
      ).rejects.toThrow(/outside|refused/u);
    }
    expect(await f.root.fileIdentity(unit)).toEqual(identity);
  });

  test('a folder swapped for another under the same name is never removed (dev:inode)', async () => {
    const f = await fresh();
    const unit = at(f.root, f.unit);
    const identity = (await f.root.fileIdentity(unit))!;
    await rename(`${f.base}/${f.unit}`, `${f.base}/${SLUG}/moved-away`);
    await mkdir(`${f.base}/${f.unit}`);
    await writeFile(`${f.base}/${f.unit}/imposter.txt`, 'new');
    await expect(f.root.remove(unit, { expectedIdentity: identity })).rejects.toThrow(/changed/u);
    expect(await readFile(`${f.base}/${f.unit}/imposter.txt`, 'utf8')).toBe('new');
    await expect(
      f.root.quarantineRename!(unit, at(f.root, `${SLUG}/${HELD}`), identity, undefined, true),
    ).rejects.toThrow(/changed/u);
    expect(await readFile(`${f.base}/${f.unit}/imposter.txt`, 'utf8')).toBe('new');
  });

  test('a link in place of the unit is removed as a link; what it points at is untouched', async () => {
    const f = await fresh();
    const elsewhere = `${f.parent}/precious`;
    await mkdir(elsewhere);
    await writeFile(`${elsewhere}/keep.txt`, 'precious');
    await rm(`${f.base}/${SLUG}/${OTHER}`, { recursive: true });
    await symlink(elsewhere, `${f.base}/${SLUG}/${OTHER}`);
    expect((await f.root.lstat(at(f.root, `${SLUG}/${OTHER}`)))?.kind).toBe('symlink');
    // Nothing inside the link is reachable.
    await expect(f.root.entries(at(f.root, `${SLUG}/${OTHER}`))).rejects.toThrow(/link_escape|outside|refused/u);
    await f.root.remove(at(f.root, `${SLUG}/${OTHER}`));
    expect(await readFile(`${elsewhere}/keep.txt`, 'utf8')).toBe('precious');
  });

  test('a link inside a unit is never followed out of it', async () => {
    const f = await fresh();
    const elsewhere = `${f.parent}/precious`;
    await mkdir(elsewhere);
    await writeFile(`${elsewhere}/keep.txt`, 'precious');
    await symlink(elsewhere, `${f.base}/${f.unit}/out`);
    const unit = at(f.root, f.unit);
    const identity = (await f.root.fileIdentity(unit))!;
    expect(await f.root.remove(unit, { expectedIdentity: identity })).toBe('deleted');
    expect(await readFile(`${elsewhere}/keep.txt`, 'utf8')).toBe('precious');
  });

  test('a project slug that is a link to another folder reaches nothing', async () => {
    const f = await fresh();
    const elsewhere = `${f.parent}/elsewhere`;
    await mkdir(`${elsewhere}/${UUID.replace('1111', '2222')}`, { recursive: true });
    await symlink(elsewhere, `${f.base}/-linked-slug`);
    const target = `-linked-slug/${UUID.replace('1111', '2222')}`;
    await expect(f.root.lstat(at(f.root, target))).rejects.toThrow(/link_escape|outside|refused/u);
    await expect(f.root.remove(at(f.root, target))).rejects.toThrow(/link_escape|outside|refused/u);
    expect(await readFile(`${elsewhere}/${UUID.replace('1111', '2222')}/../../elsewhere/`).catch(() => 'dir')).toBe(
      'dir',
    );
  });

  test('a base that is itself a link reaches nothing', async () => {
    const f = await fresh();
    const real = `${f.parent}/real-base`;
    await rename(f.base, real);
    await symlink(real, f.base);
    await expect(f.root.lstat(at(f.root, f.unit))).rejects.toThrow(/link_escape|outside|refused/u);
    expect(await readFile(`${real}/${f.unit}/b.txt`, 'utf8')).toBe('b');
  });

  test('a unit owned by another user, or a base anyone may write, is outside', async () => {
    const stranger = await fresh({ daemonUid: (process.getuid?.() ?? 1000) + 1 });
    await expect(stranger.root.lstat(at(stranger.root, stranger.unit))).rejects.toThrow(/outside|refused/u);
    await expect(stranger.root.remove(at(stranger.root, stranger.unit))).rejects.toThrow(/outside|refused/u);
    const open = await fresh();
    await chmod(open.base, 0o777);
    await expect(open.root.lstat(at(open.root, open.unit))).rejects.toThrow(/outside|refused/u);
    await chmod(open.base, 0o700);
    expect((await open.root.lstat(at(open.root, open.unit)))?.kind).toBe('directory');
  });

  test('a host that cannot name its own uid refuses to judge an owner', async () => {
    const f = await fresh({ daemonUid: -1 });
    await expect(f.root.lstat(at(f.root, f.unit))).rejects.toThrow(/outside|refused/u);
  });
});
