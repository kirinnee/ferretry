import { afterEach, describe, expect, test } from 'bun:test';
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { type HostFs, nodeFs } from '../../../host/adapters/node-fs.ts';
import { type PrivateGuard, privatelyHeld } from '../../../host/fence-guard.ts';
import { identityKey } from '../../../host/fence-index.ts';

// Every call walks all ancestors. Successful reads create no clear-walk memory.

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const REAL = nodeFs(() => 'r');

async function layout() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-clear-folders-`));
  parents.push(parent);
  const base = `${parent}/base`;
  const folder = `${base}/projects/-work`;
  const secret = `${parent}/secret.json`;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(`${folder}/conv.jsonl`, 'FAKE-transcript');
  await writeFile(secret, 'FAKE-private');
  const identity = await REAL.identity(secret);
  if (identity === undefined) throw new Error('the secret is there');
  const guard: PrivateGuard = {
    keys: { has: key => key === identityKey(identity), size: 1 },
    closed: new Set(),
  };
  return { parent, base, folder, file: `${folder}/conv.jsonl`, secret, guard };
}

/** The disk, counting every `identity` look it is asked for. */
function counting(): { readonly fs: HostFs; readonly looks: string[] } {
  const looks: string[] = [];
  return {
    looks,
    fs: {
      ...REAL,
      identity: async path => {
        looks.push(path);
        return await REAL.identity(path);
      },
    },
  };
}

describe('privatelyHeld checks every ancestor on every call', () => {
  test('repeated reads identify the entire chain without an expiry window', async () => {
    const l = await layout();
    const { fs, looks } = counting();
    for (let attempt = 0; attempt < 3; attempt++) {
      looks.length = 0;
      expect(await privatelyHeld(fs, l.guard, l.file, l.base)).toBe(false);
      expect(looks).toEqual([l.file, l.folder, l.base + '/projects', l.base]);
    }
  });
  test('a replacement private file and a missing file are refused immediately', async () => {
    const l = await layout();
    expect(await privatelyHeld(REAL, l.guard, l.file, l.base)).toBe(false);
    await rm(l.file);
    await link(l.secret, l.file);
    expect(await privatelyHeld(REAL, l.guard, l.file, l.base)).toBe(true);
    await rm(l.file);
    expect(await privatelyHeld(REAL, l.guard, l.file, l.base)).toBe(true);
  });
  test('a newly private ancestor above the parent is seen without waiting', async () => {
    const l = await layout();
    const key = identityKey((await REAL.identity(l.base + '/projects'))!);
    let held = false;
    const guard: PrivateGuard = { keys: { has: value => held && value === key, size: 1 }, closed: new Set() };
    expect(await privatelyHeld(REAL, guard, l.file, l.base)).toBe(false);
    held = true;
    expect(await privatelyHeld(REAL, guard, l.file, l.base)).toBe(true);
  });
});
