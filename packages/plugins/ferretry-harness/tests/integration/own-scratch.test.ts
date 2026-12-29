/** The ferret's own folder for things thrown away on a real disk: its short name, and its end over the kernel's real roots. */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { PinRegistry } from '../../../../core/kernel/host/pins.ts';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { platformRootPinner } from '../../../../core/kernel/host/adapters/pinned/index.ts';
import { ownScratch, writableIn } from '../../agent/core/own-scratch.ts';
import { createFence } from '../../agent/tools/fence.ts';
import { FERRETRY_HARNESS, HARNESS_KEYS } from '../../contract/index.ts';
import { ferretryHomes } from '../../daemon/lib/home.ts';

const worlds: string[] = [];
const parent = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'own-scratch-'));
  worlds.push(made);
  return made;
};
afterEach(() => {
  for (const made of worlds.splice(0)) rmSync(made, { recursive: true, force: true });
});

describe('the name its commands are told', () => {
  const long = (): { readonly home: string; readonly links: string } => {
    const base = parent();
    const links = join(base, 'l');
    mkdirSync(links);
    const home = join(base, 'a-long-way-to-the-home-of-one-ferret'.repeat(2), 'f1');
    mkdirSync(home, { recursive: true });
    return { home, links };
  };

  test('is a short link to the folder, the same at every start', async () => {
    const { home, links } = long();
    const first = await ownScratch(home, links);
    expect(first.folder).toBe(join(home, 'tmp'));
    expect(first.told).toMatch(/\/l\/fy-[0-9a-f]{12}$/u);
    expect(readlinkSync(first.told)).toBe(first.folder);
    writeFileSync(join(first.told, 'a'), 'x');
    expect(readdirSync(first.folder)).toEqual(['a']);
    expect(lstatSync(first.folder).mode & 0o777).toBe(0o700);
    const { now, ...said } = first;
    const { now: again, ...next } = await ownScratch(home, links);
    expect(next).toEqual(said);
    expect(await now()).toEqual(await again());
  });

  test('is right again before the next command when the ferret tidied away the link, the folder, or put something else there', async () => {
    const { home, links } = long();
    const { folder, told, now } = await ownScratch(home, links);
    // The link went: it is a link again, never a real folder by the short name.
    rmSync(told);
    expect(await now()).toEqual({ mine: folder, told });
    expect(readlinkSync(told)).toBe(folder);
    // The folder went by its long name, so the link leads to nothing.
    rmSync(folder, { recursive: true });
    expect(await now()).toEqual({ mine: folder, told });
    expect(lstatSync(folder).mode & 0o777).toBe(0o700);
    // Somebody else has a real folder by the short name.
    rmSync(told);
    mkdirSync(told);
    expect(await now()).toEqual({ mine: folder, told: folder });
    // A link stands where the folder was: nothing is its own, wherever it leads.
    rmSync(folder, { recursive: true });
    symlinkSync(links, folder);
    expect(await now()).toEqual({ told: folder });
    rmSync(folder);
    symlinkSync(join(links, 'nothing'), folder);
    expect(await now()).toEqual({ told: folder });
  });

  test('is the folder’s own when that is short, or when something else stands at the link', async () => {
    const { home, links } = long();
    const { told } = await ownScratch(home, links);
    rmSync(told);
    symlinkSync('/etc', told);
    expect((await ownScratch(home, links)).told).toBe(join(home, 'tmp'));
    expect(readlinkSync(told)).toBe('/etc');
    rmSync(told);
    writeFileSync(told, 'a file');
    expect((await ownScratch(home, links)).told).toBe(join(home, 'tmp'));
    expect((await ownScratch('/nowhere', links)).told).toBe('/nowhere/tmp');
  });
});

describe('its file tools', () => {
  test('write in it, and nowhere when a link stood in its place at the start or stands there later', async () => {
    const base = parent();
    const other = join(base, 'other');
    const home = join(base, 'f1');
    const cwd = join(base, 'work');
    for (const folder of [other, home, cwd]) mkdirSync(folder);
    const fenceOf = async () =>
      createFence({
        cwd,
        home,
        note: () => undefined,
        signal: AbortSignal.timeout(60_000),
        writableRoots: writableIn(await ownScratch(home, base)),
      } as Parameters<typeof createFence>[0]);
    const fence = await fenceOf();
    expect((await fence.resolveWrite(join(home, 'tmp', 'a'))).real).toBe(join(home, 'tmp', 'a'));
    rmSync(join(home, 'tmp'), { recursive: true });
    symlinkSync(other, join(home, 'tmp'));
    for (const each of [fence, await fenceOf()]) {
      await expect(each.resolveWrite(join(home, 'tmp', 'a'))).rejects.toThrow('Refusing to write');
      await expect(each.resolveWrite(join(other, 'a'))).rejects.toThrow('Refusing to write');
    }
  });
});

describe('its end', () => {
  test('empties that folder alone, follows no link, and keeps the rest of the home', async () => {
    const base = parent();
    const home = join(base, 'fy');
    const homesAt = join(home, 'state', FERRETRY_HARNESS, 'agent-homes');
    mkdirSync(homesAt, { recursive: true });
    for (const folder of [home, join(home, 'state'), join(home, 'state', FERRETRY_HARNESS), homesAt])
      chmodSync(folder, 0o700);
    const fs = nodeFs(() => crypto.randomUUID());
    await ensureInternalRootBases(fs, { home, plugin: FERRETRY_HARNESS }, ['agent-homes']);
    const roots = rootsPortFor(
      fs,
      { home, plugin: FERRETRY_HARNESS, worktrees: join(base, 'worktrees') },
      ['agent-homes'],
      () => undefined,
      { hardLinkRoots: [], pins: new PinRegistry(() => platformRootPinner()) },
    ) as unknown as KernelPorts['roots'];
    const homes = ferretryHomes({ roots }, HARNESS_KEYS.strict);
    expect(await homes.ferrets()).toEqual([]);

    const kept = join(base, 'kept');
    mkdirSync(kept);
    writeFileSync(join(kept, 'a'), 'x');
    const own = join(homesAt, HARNESS_KEYS.strict, 'f1');
    mkdirSync(join(own, 'tmp', 'deep'), { recursive: true, mode: 0o700 });
    writeFileSync(join(own, 'tmp', 'deep', 'a'), 'x');
    symlinkSync(kept, join(own, 'tmp', 'out'));
    writeFileSync(join(own, 'AGENTS.md'), 'kept');
    const linked = join(homesAt, HARNESS_KEYS.strict, 'f2');
    mkdirSync(linked);
    symlinkSync(kept, join(linked, 'tmp'));

    expect([...(await homes.ferrets())].sort()).toEqual(['f1', 'f2']);
    expect([...(await homes.scratchOf('f1'))].sort()).toEqual(['deep', 'out']);
    expect(await homes.scratchOf('f2')).toEqual([]);
    await homes.clearScratch('f1');
    expect(await homes.scratchOf('f1' as FerretId)).toEqual([]);
    expect(readdirSync(join(own, 'tmp'))).toEqual([]);
    expect(readFileSync(join(own, 'AGENTS.md'), 'utf8')).toBe('kept');
    expect(readdirSync(kept)).toEqual(['a']);
    expect(homes.scratchOf('../f1')).rejects.toThrow('plain ferret ID');
  });
});
