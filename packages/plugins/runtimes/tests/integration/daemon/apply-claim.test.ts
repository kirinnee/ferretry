/**
 * The exclusive claim over the fleet folder (F-0038..F-0054: `.fy-fleet-apply.lock/claim-<token>.json`, staged as
 * `.fy-fleet-apply.<uuid>`): one holder at a time, published whole, released by proof of its token, taken over only when its process has ended.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { lstat, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { applyClaimFor } from '../../../daemon/adapters/apply-claim.ts';
import type { FleetDisk } from '../../../daemon/adapters/fleet-disk.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';
import { faultingDisk } from '../support/faulting-disk.ts';

afterEach(cleanupWorlds);

const manifestOf = (fleet: string): string => join(fleet, 'manifest.json');
const lockOf = (fleet: string): string => join(fleet, '.fy-fleet-apply.lock');

describe('the fleet apply claim', () => {
  it('is published whole as a folder holding one token file, and leaves nothing behind when released', async () => {
    const world = await fleetWorld();
    const claim = world.claimFor(manifestOf(world.fleet));

    const token = await claim.acquire();

    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    const body = JSON.parse(await readFile(join(lockOf(world.fleet), `claim-${token}.json`), 'utf8'));
    expect(Object.keys(body).toSorted()).toEqual(['at', 'run', 'token']);
    expect(await claim.release(token)).toBeUndefined();
    expect((await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply'))).toEqual([]);
  });

  it('refuses a second holder while the first holds it, naming the claim, and never takes it over', async () => {
    const world = await fleetWorld();
    const first = world.claimFor(manifestOf(world.fleet));
    const token = await first.acquire();

    const second = world.claimFor(manifestOf(world.fleet), 30).acquire();

    await expect(second).rejects.toThrow(/another fleet apply holds .*\.fy-fleet-apply\.lock, claimed at /u);
    // The first holder's claim is exactly as it was.
    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    expect(await first.release(token)).toBeUndefined();
    // And once released the second may take it.
    const taken = await world.claimFor(manifestOf(world.fleet)).acquire();
    expect(taken).not.toBe(token);
  });

  it('does not leave a staged claim behind when it loses the race', async () => {
    const world = await fleetWorld();
    const token = await world.claimFor(manifestOf(world.fleet)).acquire();
    await world
      .claimFor(manifestOf(world.fleet), 20)
      .acquire()
      .catch(() => undefined);

    expect(
      (await readdir(world.fleet)).filter(
        name => name.startsWith('.fy-fleet-apply.') && name !== '.fy-fleet-apply.lock',
      ),
    ).toEqual([]);
    expect(token).toBeDefined();
  });

  it('release never removes a claim that is not its own: it is put back and reported', async () => {
    const world = await fleetWorld();
    const claim = world.claimFor(manifestOf(world.fleet));
    const mine = await claim.acquire();
    // A person cleared our claim and a successor took the name.
    await world.disk.remove(lockOf(world.fleet));
    const successor = await world.claimFor(manifestOf(world.fleet)).acquire();

    const residue = await claim.release(mine);

    expect(residue).toBe(lockOf(world.fleet));
    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${successor}.json`]);
  });

  it('reports a claim it cannot read rather than taking it over', async () => {
    const world = await fleetWorld();
    await mkdir(lockOf(world.fleet));
    await writeFile(join(lockOf(world.fleet), 'claim-x.json'), 'not json');

    const act = world.claimFor(manifestOf(world.fleet), 20).acquire();

    await expect(act).rejects.toThrow(/its claim could not be read; remove that folder once no apply is running/u);
    expect(await readdir(lockOf(world.fleet))).toEqual(['claim-x.json']);
  });

  it('releasing a claim that is already gone is a release', async () => {
    const world = await fleetWorld();
    const claim = world.claimFor(manifestOf(world.fleet));
    const token = await claim.acquire();
    await world.disk.remove(lockOf(world.fleet));

    expect(await claim.release(token)).toBeUndefined();
  });
});

/**
 * A disk that runs `before` ahead of every call the code under test makes, so a test can look at the world at each
 * step (the claim is only a lock if the name is never free while somebody else's claim is meant to hold it).
 */
function watched(disk: FleetDisk, before: (call: string) => Promise<void>): FleetDisk {
  return new Proxy(disk, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function' || typeof property !== 'string') return value;
      return async (...args: unknown[]) => {
        await before(property);
        return await value.apply(target, args);
      };
    },
  });
}

describe('releasing a superseded claim', () => {
  it('M3 P8 never frees the lock name under a live successor: no step of the release leaves the name free', async () => {
    const world = await fleetWorld();
    const manifest = manifestOf(world.fleet);
    const superseded = world.claimFor(manifest);
    const mine = await superseded.acquire();
    // A person cleared our claim (as the refusal invites) and a successor took the name.
    await world.disk.remove(lockOf(world.fleet));
    const successor = await world.claimFor(manifest).acquire();
    const seen: string[] = [];
    let thirdHeld = false;
    const watching = watched(world.disk, async call => {
      // At EVERY call the release makes, the successor's claim is at the name, and a third contender cannot take it.
      const names = await readdir(lockOf(world.fleet)).catch(() => undefined);
      seen.push(`${call}:${names?.join(',') ?? 'FREE'}`);
      const third = await world
        .claimFor(manifest, 0)
        .acquire()
        .then(
          () => true,
          () => false,
        );
      thirdHeld ||= third;
    });
    const releasing = applyClaimFor(watching, manifest, {
      now: () => 0,
      sleep: async () => undefined,
      waitMs: 0,
    });

    const residue = await releasing.release(mine);

    expect(thirdHeld).toBe(false);
    expect(seen.filter(line => line.endsWith(':FREE'))).toEqual([]);
    // The successor's claim is exactly where it was, and the release says the claim it found was not its own.
    expect(residue).toBe(lockOf(world.fleet));
    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${successor}.json`]);
    expect((await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply-releasing'))).toEqual([]);
  });

  it('M3 a release whose own claim is there removes its token file, then the emptied folder, and nothing else', async () => {
    const world = await fleetWorld();
    const manifest = manifestOf(world.fleet);
    const claim = world.claimFor(manifest);
    const token = await claim.acquire();
    const calls: string[] = [];
    const watching = applyClaimFor(
      watched(world.disk, async call => {
        calls.push(call);
      }),
      manifest,
      { now: () => 0, sleep: async () => undefined },
    );

    expect(await watching.release(token)).toBeUndefined();

    expect(calls).not.toContain('rename');
    expect((await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply'))).toEqual([]);
  });

  it('M3 never removes an empty folder at the name that is not the one it published', async () => {
    const world = await fleetWorld();
    const manifest = manifestOf(world.fleet);
    let swapped = false;
    const watching = applyClaimFor(
      watched(world.disk, async call => {
        // Right after our own token file went and before the emptied folder is removed: a person clears the name and
        // somebody else's (empty) folder is there instead.
        if (call !== 'identity' || swapped) return;
        const emptied = await readdir(lockOf(world.fleet)).catch(() => undefined);
        if (emptied?.length !== 0) return;
        swapped = true;
        // The old folder is moved away (not removed), so the new one cannot be handed its inode number back.
        await rename(lockOf(world.fleet), join(world.fleet, 'moved-lock'));
        await mkdir(lockOf(world.fleet));
      }),
      manifest,
      { now: () => 0, sleep: async () => undefined },
    );
    const token = await watching.acquire();
    swapped = false;

    const residue = await watching.release(token);

    expect(swapped).toBe(true);
    expect(residue).toBe(lockOf(world.fleet));
    expect(await lstat(lockOf(world.fleet))).toBeDefined();
  });

  it('M3 a claim folder that still holds something else after our token went is reported, not removed', async () => {
    const world = await fleetWorld();
    const claim = world.claimFor(manifestOf(world.fleet));
    const token = await claim.acquire();
    await writeFile(join(lockOf(world.fleet), 'stray'), 'somebody else’s');

    expect(await claim.release(token)).toBe(lockOf(world.fleet));

    expect(await readdir(lockOf(world.fleet))).toEqual(['stray']);
  });

  it('M5 the refusal after a crashed apply names the claim and the originals it left moved aside', async () => {
    const world = await fleetWorld();
    const holder = world.claimFor(manifestOf(world.fleet));
    await holder.acquire();
    // An apply that was killed: its originals sit beside the files they replaced, under reserved names.
    await mkdir(join(world.fleet, 'homes', 'one'), { recursive: true });
    await writeFile(join(world.fleet, '.fy-fleet-backup-aaaa'), 'original manifest');
    await writeFile(join(world.fleet, 'homes', 'one', '.fy-fleet-backup-bbbb'), 'original settings');

    const refusal = await world
      .claimFor(manifestOf(world.fleet), 20)
      .acquire()
      .then(
        () => '',
        error => (error as Error).message,
      );

    expect(refusal).toMatch(/another fleet apply holds .*\.fy-fleet-apply\.lock, claimed at /u);
    expect(refusal).toContain('.fy-fleet-backup-aaaa');
    expect(refusal).toContain('homes/one/.fy-fleet-backup-bbbb');
    expect(refusal).toMatch(/only copy/u);
  });

  it('M5 a refusal with no leftovers names only the claim', async () => {
    const world = await fleetWorld();
    await world.claimFor(manifestOf(world.fleet)).acquire();

    const refusal = await world
      .claimFor(manifestOf(world.fleet), 20)
      .acquire()
      .then(
        () => '',
        error => (error as Error).message,
      );

    expect(refusal).not.toContain('.fy-fleet-backup-');
  });
});

const faulting = faultingDisk;

const impatient = { now: () => 0, sleep: async () => undefined, waitMs: 0 };

describe('the claim when the disk misbehaves', () => {
  it('lets the holder of the name keep it when the move onto it is refused, and refuses the waiter', async () => {
    const world = await fleetWorld();
    const manifest = manifestOf(world.fleet);
    const racing = faulting(world.disk, async call => {
      // Another claimer lands on the name between this holder's look and its move.
      if (call === 'rename') {
        await mkdir(lockOf(world.fleet), { recursive: true });
        await writeFile(
          join(lockOf(world.fleet), 'claim-rival.json'),
          `${JSON.stringify({ token: 'rival', at: 1, run: 'this-run' })}\n`,
        );
      }
    });

    const act = applyClaimFor(racing, manifest, { ...impatient, run: 'this-run' }).acquire();

    await expect(act).rejects.toThrow(/another fleet apply holds/u);
    expect(
      (await readdir(world.fleet)).filter(
        name => name.startsWith('.fy-fleet-apply.') && name !== '.fy-fleet-apply.lock',
      ),
    ).toEqual([]);
  });

  it('raises a move that fails for any other reason, since nothing holds the name', async () => {
    const world = await fleetWorld();
    const broken = faulting(world.disk, async call => {
      if (call === 'rename') throw new Error('the disk refused the move');
    });

    const act = applyClaimFor(broken, manifestOf(world.fleet), impatient).acquire();

    await expect(act).rejects.toThrow('the disk refused the move');
    expect(await readdir(world.fleet)).toEqual([]);
  });

  it('says the claim is gone when the holder it waited on released before the refusal was worded', async () => {
    const world = await fleetWorld();
    await mkdir(lockOf(world.fleet));
    let looks = 0;
    const clearing = faulting(world.disk, async (call, args) => {
      if (call !== 'lstat' || args[0] !== lockOf(world.fleet)) return;
      looks += 1;
      // The first look (the attempt) sees the holder; by the second (the refusal's) it has released.
      if (looks === 2) await rm(lockOf(world.fleet), { recursive: true });
    });

    const act = applyClaimFor(clearing, manifestOf(world.fleet), impatient).acquire();

    await expect(act).rejects.toThrow(/and the claim is now gone; run the apply again/u);
  });

  it('says the claim could not be read when the disk will not list it', async () => {
    const world = await fleetWorld();
    await world.claimFor(manifestOf(world.fleet)).acquire();
    const blind = faulting(world.disk, async (call, args) => {
      if (call === 'entries' && args[0] === lockOf(world.fleet)) throw new Error('the folder could not be listed');
    });

    const act = applyClaimFor(blind, manifestOf(world.fleet), impatient).acquire();

    await expect(act).rejects.toThrow(/its claim could not be read/u);
  });

  it('words the refusal without leftovers when the folder cannot be walked', async () => {
    const world = await fleetWorld();
    const token = await world.claimFor(manifestOf(world.fleet)).acquire();
    await writeFile(join(world.fleet, '.fy-fleet-backup-aaaa'), 'original manifest');
    const blind = faulting(world.disk, async (call, args) => {
      if (call === 'entries' && args[0] === world.fleet) throw new Error('the folder could not be listed');
    });

    const refusal = await applyClaimFor(blind, manifestOf(world.fleet), impatient)
      .acquire()
      .then(
        () => '',
        error => (error as Error).message,
      );

    expect(refusal).toMatch(/another fleet apply holds .*\.fy-fleet-apply\.lock, claimed at /u);
    expect(refusal).not.toContain('.fy-fleet-backup-');
    expect(token).toBeDefined();
  });

  it('says the leftover search was only in part when the folder holds more entries than it will look through', async () => {
    const world = await fleetWorld();
    await world.claimFor(manifestOf(world.fleet)).acquire();
    await writeFile(join(world.fleet, '.fy-fleet-backup-aaaa'), 'original manifest');
    await mkdir(join(world.fleet, 'many'));
    await Promise.all(
      Array.from(
        { length: 5001 },
        async (_unused, index) => await writeFile(join(world.fleet, 'many', `f${String(index)}`), ''),
      ),
    );

    const refusal = await world
      .claimFor(manifestOf(world.fleet), 20)
      .acquire()
      .then(
        () => '',
        error => (error as Error).message,
      );

    expect(refusal).toContain('.fy-fleet-backup-aaaa');
    expect(refusal).toContain('(and more: the folder was only searched in part)');
  });

  it('reports a claim that could not be cleared when its own token file will not go', async () => {
    const world = await fleetWorld();
    const token = await world.claimFor(manifestOf(world.fleet)).acquire();
    const stuck = faulting(world.disk, async call => {
      if (call === 'remove') throw new Error('the disk refused the removal');
    });

    const residue = await applyClaimFor(stuck, manifestOf(world.fleet), impatient).release(token);

    expect(residue).toBe(lockOf(world.fleet));
    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
  });

  it('reports the folder, not the file, when the token file went although the removal said it failed', async () => {
    const world = await fleetWorld();
    const token = await world.claimFor(manifestOf(world.fleet)).acquire();
    const fickle = faulting(world.disk, async (call, args) => {
      if (call !== 'remove' || !String(args[0]).endsWith(`claim-${token}.json`)) return;
      await rm(String(args[0]));
      throw new Error('the disk said it failed');
    });

    const residue = await applyClaimFor(fickle, manifestOf(world.fleet), impatient).release(token);

    // The token file is gone, but the emptied folder was not removed by this release: it is named.
    expect(residue).toBe(lockOf(world.fleet));
    expect(await readdir(lockOf(world.fleet))).toEqual([]);
  });

  it('names the claim when the emptied folder cannot even be listed', async () => {
    const world = await fleetWorld();
    const token = await world.claimFor(manifestOf(world.fleet)).acquire();
    const blind = faulting(world.disk, async (call, args) => {
      if (call === 'entries' && args[0] === lockOf(world.fleet)) throw new Error('the folder could not be listed');
    });

    const residue = await applyClaimFor(blind, manifestOf(world.fleet), impatient).release(token);

    expect(residue).toBe(lockOf(world.fleet));
  });

  it('still releases when the disk cannot say whether the token file is there', async () => {
    const world = await fleetWorld();
    const token = await world.claimFor(manifestOf(world.fleet)).acquire();
    let refused = false;
    const unsure = faulting(world.disk, async (call, args) => {
      if (call !== 'lstat' || refused || !String(args[0]).endsWith(`claim-${token}.json`)) return;
      refused = true;
      throw new Error('the disk could not be asked');
    });

    const residue = await applyClaimFor(unsure, manifestOf(world.fleet), impatient).release(token);

    expect(refused).toBe(true);
    expect(residue).toBeUndefined();
    expect(await readdir(world.fleet)).toEqual([]);
  });
});

describe('the claim’s names (F-0038, F-0039, F-0040, F-0053, F-0054)', () => {
  it('F-0038 the lock is `.fy-fleet-apply.lock` in the manifest’s folder', async () => {
    const world = await fleetWorld();
    const claim = world.claimFor(manifestOf(world.fleet));

    expect(claim.path).toBe(lockOf(world.fleet));
    await claim.acquire();
    expect((await lstat(lockOf(world.fleet))).isDirectory()).toBe(true);
  });

  it('F-0039 and F-0040 a claim is built as `.fy-fleet-apply.<uuid>/claim-<token>.json` and published by one move', async () => {
    const world = await fleetWorld();
    const staged: string[] = [];
    const watching = applyClaimFor(
      watched(world.disk, async call => {
        if (call !== 'rename') return;
        for (const name of await readdir(world.fleet)) {
          if (/^\.fy-fleet-apply\.[0-9a-f-]{36}$/u.test(name)) {
            staged.push(`${name}/${(await readdir(join(world.fleet, name))).join(',')}`);
          }
        }
      }),
      manifestOf(world.fleet),
      { now: () => 0, sleep: async () => undefined },
    );

    const token = await watching.acquire();

    expect(staged).toHaveLength(1);
    expect(staged[0]).toMatch(new RegExp(`^\\.fy-fleet-apply\\.[0-9a-f-]{36}/claim-${token}\\.json$`, 'u'));
    // Published whole: the staged name is gone and the lock holds the one token file.
    expect(await readdir(world.fleet)).toEqual(['.fy-fleet-apply.lock']);
  });

  it('F-0053 and F-0054 a claim is read from `<lock>/<name>` and held only if the one file is `claim-<its token>.json`', async () => {
    const world = await fleetWorld();
    await mkdir(lockOf(world.fleet));
    // The right shape: one file, named for the token its document carries.
    await writeFile(
      join(lockOf(world.fleet), 'claim-abc.json'),
      `${JSON.stringify({ token: 'abc', at: 1_700_000_000_000, run: 'live' })}\n`,
    );
    await expect(world.claimFor(manifestOf(world.fleet), 20, 'live').acquire()).rejects.toThrow(
      /claimed at 2023-11-14T22:13:20\.000Z/u,
    );
    // A name that disagrees with the document is not a claim anyone published.
    await writeFile(join(lockOf(world.fleet), 'claim-abc.json'), `${JSON.stringify({ token: 'other', at: 1 })}\n`);
    await expect(world.claimFor(manifestOf(world.fleet), 20).acquire()).rejects.toThrow(/could not be read/u);
  });
});

/**
 * The stale fleet lock: an apply killed (SIGKILL or SIGTERM, no release) left its claim and the originals it moved aside,
 * and every later boot refused ("another fleet apply holds …") for ever. A claim made by a run that has ended is taken
 * over; a live one is respected; the originals are never touched. `world.claimFor(manifest, wait, run)` stands for a
 * process with that run id: a killed process is a claim that was acquired and never released.
 */
describe('a claim whose process has ended', () => {
  const originalsOf = async (fleet: string) =>
    (await readdir(fleet)).filter(name => name.startsWith('.fy-fleet-backup-'));

  it("is taken over at once, the lock is the new holder's, and the originals it left are untouched and named", async () => {
    const world = await fleetWorld();
    // Killed after the claim was published, with its apply half done: an original moved aside, nothing released.
    await world.claimFor(manifestOf(world.fleet), 50, 'killed-run').acquire();
    await writeFile(join(world.fleet, '.fy-fleet-backup-aaaa'), 'original manifest');
    await mkdir(join(world.fleet, 'homes', 'one'), { recursive: true });
    await writeFile(join(world.fleet, 'homes', 'one', '.fy-fleet-backup-bbbb'), 'original settings');

    const next = world.claimFor(manifestOf(world.fleet), 50, 'next-run');
    const token = await next.acquire();

    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    expect(await originalsOf(world.fleet)).toEqual(['.fy-fleet-backup-aaaa']);
    expect(await readFile(join(world.fleet, '.fy-fleet-backup-aaaa'), 'utf8')).toBe('original manifest');
    expect(await readFile(join(world.fleet, 'homes', 'one', '.fy-fleet-backup-bbbb'), 'utf8')).toBe(
      'original settings',
    );
    expect(world.reaped).toHaveLength(1);
    expect(world.reaped[0]).toContain('by a process that has ended');
    expect(world.reaped[0]).toContain('.fy-fleet-backup-aaaa');
    expect(world.reaped[0]).toContain('homes/one/.fy-fleet-backup-bbbb');
    expect(await next.release(token)).toBeUndefined();
    expect((await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply'))).toEqual([]);
  });

  it('is taken over when it was written before runs were recorded (the {token, at} shape the update test left)', async () => {
    const world = await fleetWorld();
    await mkdir(lockOf(world.fleet));
    await writeFile(
      join(lockOf(world.fleet), 'claim-fc71fe40.json'),
      `${JSON.stringify({ token: 'fc71fe40', at: 1_797_986_958_976 })}\n`,
    );
    await writeFile(join(world.fleet, '.fy-fleet-backup-8ff38eba'), 'only copy');

    const token = await world.claimFor(manifestOf(world.fleet)).acquire();

    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    expect(await originalsOf(world.fleet)).toEqual(['.fy-fleet-backup-8ff38eba']);
  });

  it('is never taken from a live holder of this run, however old it is', async () => {
    const world = await fleetWorld();
    const live = world.claimFor(manifestOf(world.fleet), 50, 'live-run');
    const token = await live.acquire();

    await expect(world.claimFor(manifestOf(world.fleet), 30, 'live-run').acquire()).rejects.toThrow(
      /another fleet apply holds/u,
    );

    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    expect(world.reaped).toEqual([]);
  });

  it("never removes a successor that took the name between the taker's look and its removal", async () => {
    const world = await fleetWorld();
    await world.claimFor(manifestOf(world.fleet), 50, 'killed-run').acquire();
    let successor: string | undefined;
    // The taker has removed the dead token file and is about to remove the (now empty) folder: another claimer of this
    // process takes the empty folder over and publishes its own claim in that instant (a controlled interleaving).
    const slow = faulting(world.disk, async (call, args) => {
      if (call !== 'remove' || args[0] !== lockOf(world.fleet) || successor !== undefined) return;
      successor = await world.claimFor(manifestOf(world.fleet), 50, 'next-run').acquire();
    });

    const taker = applyClaimFor(slow, manifestOf(world.fleet), {
      now: () => 0,
      sleep: async () => undefined,
      waitMs: 0,
      run: 'next-run',
      graceMs: 0,
    });

    await expect(taker.acquire()).rejects.toThrow(/another fleet apply holds/u);

    expect(successor).toBeDefined();
    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${successor}.json`]);
  });

  it('never takes the empty folder from a release that is between its token file and its folder', async () => {
    const world = await fleetWorld();
    let armed = false;
    let waiterSaid: string | undefined;
    // The release has removed its token file and is about to remove the folder: another claimer looks at the empty folder.
    const paused = faulting(world.disk, async (call, args) => {
      if (call !== 'remove' || args[0] !== lockOf(world.fleet) || !armed) return;
      armed = false;
      waiterSaid = await world
        .claimFor(manifestOf(world.fleet), 30, 'next-run')
        .acquire()
        .then(
          () => 'took it',
          error => (error as Error).message,
        );
    });
    const live = applyClaimFor(paused, manifestOf(world.fleet), {
      now: () => 0,
      sleep: async () => undefined,
      run: 'live-run',
      graceMs: 0,
    });
    const token = await live.acquire();

    armed = true;
    const left = await live.release(token);

    expect(waiterSaid).toMatch(/could not be read/u);
    expect(left).toBeUndefined();
    expect((await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply'))).toEqual([]);
  });

  it('reports nothing and removes nothing when another taker already removed the dead token file', async () => {
    const world = await fleetWorld();
    await world.claimFor(manifestOf(world.fleet), 50, 'killed-run').acquire();
    let raced = false;
    // Between this taker's read and its removal of the dead token file, another taker removes it.
    const racing = faulting(world.disk, async (call, args) => {
      if (call === 'lstat' && String(args[0]).includes('/claim-') && !raced) {
        raced = true;
        for (const name of await readdir(lockOf(world.fleet))) await rm(join(lockOf(world.fleet), name));
      }
    });
    const taker = applyClaimFor(racing, manifestOf(world.fleet), {
      now: () => 0,
      sleep: async () => undefined,
      run: 'next-run',
      graceMs: 0,
      reaped: sentence => world.reaped.push(sentence),
    });

    const token = await taker.acquire();

    expect(raced).toBe(true);
    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    // The one line is the empty folder it took over afterwards, never a second "took over the claim" for the same one.
    expect(world.reaped.filter(sentence => sentence.includes('by a process that has ended'))).toEqual([]);
  });

  it('a release whose folder removal meets a claim that arrived leaves it alone, and names only a folder it cannot read', async () => {
    const world = await fleetWorld();
    for (const [content, expected] of [
      [`${JSON.stringify({ token: 'other', at: 1, run: 'other-run' })}\n`, 'undefined'],
      ['not json', 'lock'],
    ] as const) {
      let armed = false;
      const arriving = faulting(world.disk, async (call, args) => {
        if (call !== 'remove' || args[0] !== lockOf(world.fleet) || !armed) return;
        armed = false;
        await writeFile(join(lockOf(world.fleet), 'claim-other.json'), content);
      });
      const live = applyClaimFor(arriving, manifestOf(world.fleet), {
        now: () => 0,
        sleep: async () => undefined,
        run: 'live-run',
        graceMs: 0,
      });
      const token = await live.acquire();
      armed = true;

      const left = await live.release(token);

      expect(left === undefined ? 'undefined' : 'lock').toBe(expected);
      expect(await readdir(lockOf(world.fleet))).toEqual(['claim-other.json']);
      await rm(lockOf(world.fleet), { recursive: true });
    }
  });

  it('leaves a dead claim as it is, and refuses, when the disk will not let it look at the token file', async () => {
    const world = await fleetWorld();
    const dead = await world.claimFor(manifestOf(world.fleet), 50, 'killed-run').acquire();
    const broken = faulting(world.disk, async (call, args) => {
      if (call === 'lstat' && String(args[0]).includes('/claim-')) throw new Error('the disk refused the look');
    });
    const taker = applyClaimFor(broken, manifestOf(world.fleet), {
      now: () => 0,
      sleep: async () => undefined,
      waitMs: 0,
      run: 'next-run',
      graceMs: 0,
    });

    await expect(taker.acquire()).rejects.toThrow(/another fleet apply holds|could not be read/u);

    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${dead}.json`]);
    expect(world.reaped).toEqual([]);
  });

  it('two releases of one claim at once both finish, and the lock is gone after them', async () => {
    const world = await fleetWorld();
    const holder = world.claimFor(manifestOf(world.fleet), 50, 'live-run');
    const token = await holder.acquire();

    const both = await Promise.all([holder.release(token), holder.release(token)]);

    expect(both.filter(left => left !== undefined).length).toBeLessThanOrEqual(1);
    expect((await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply'))).toEqual([]);
  });

  it('removes the emptied folder even when the other of two releases of one claim finishes while this one checks the folder is its own', async () => {
    const world = await fleetWorld();
    let gating = false;
    let held = false;
    let first: Promise<unknown> = new Promise(() => undefined);
    let second: Promise<unknown> = new Promise(() => undefined);
    let identityAsked: () => void = () => undefined;
    const asked = new Promise<void>(resolve => {
      identityAsked = resolve;
    });
    let removes = 0;
    const slow = faultingDisk(world.disk, async (call, args) => {
      if (!gating) return;
      // The second release unlinks its token file after the first one already did, and the disk answers it is already gone (as it
      // does when the two unlinks overlap).
      if (call === 'remove' && String(args[0]).includes('claim-')) {
        removes += 1;
        if (removes === 2) {
          // Not before the first release is asking whose folder this is: its unlink is done by then.
          await asked;
          throw Object.assign(new Error('ENOENT: no such file or directory, unlink'), { code: 'ENOENT' });
        }
      }
      // The release that found its token already taken looks at the lock's name last: it waits until the other one is
      // asking whose folder this is, so the other has read what it recorded before this one ends.
      if (call === 'lstat' && args[0] === lockOf(world.fleet)) await asked;
      if (call !== 'identity' || held) return;
      held = true;
      identityAsked();
      // The first release to ask whose folder this is waits until the OTHER release of the same claim has fully finished.
      await Promise.race([first, second]);
    });
    const holder = applyClaimFor(slow, manifestOf(world.fleet), {
      run: 'live-run',
      graceMs: 0,
      now: () => 0,
      sleep: async () => undefined,
      waitMs: 50,
      pollMs: 10,
    });
    const token = await holder.acquire();
    gating = true;

    first = holder.release(token);
    second = holder.release(token);
    const both = await Promise.all([first, second]);
    // The gate was really reached: the interleaving below is the one ordered above, not a lucky pass.
    expect(Boolean(await Promise.resolve(held))).toBe(true);

    // The release that found its token already taken may say the folder is still there (it was, a moment before the other one
    // removed it); the folder itself must be gone, and only that one answer may name it.
    expect(both.filter(left => left !== undefined).length).toBeLessThanOrEqual(1);
    expect((await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply'))).toEqual([]);
  });

  it("leaves a malformed lock exactly as it is: a link at the name, and a link as the claim's token file", async () => {
    const world = await fleetWorld();
    await mkdir(join(world.fleet, 'elsewhere'));
    await symlink(join(world.fleet, 'elsewhere'), lockOf(world.fleet));

    await expect(world.claimFor(manifestOf(world.fleet), 20).acquire()).rejects.toThrow(/could not be read/u);

    expect((await lstat(lockOf(world.fleet))).isSymbolicLink()).toBe(true);
    await rm(lockOf(world.fleet));
    await mkdir(lockOf(world.fleet));
    await writeFile(join(world.fleet, 'real-claim.json'), `${JSON.stringify({ token: 'abc', at: 1 })}\n`);
    await symlink(join(world.fleet, 'real-claim.json'), join(lockOf(world.fleet), 'claim-abc.json'));

    await expect(world.claimFor(manifestOf(world.fleet), 20).acquire()).rejects.toThrow(/could not be read/u);

    expect(await readdir(lockOf(world.fleet))).toEqual(['claim-abc.json']);
  });

  it('waits until this process has run for the grace period before it takes a dead claim over', async () => {
    const world = await fleetWorld();
    await world.claimFor(manifestOf(world.fleet), 50, 'killed-run').acquire();
    let clock = 0;
    const waiting = applyClaimFor(world.disk, manifestOf(world.fleet), {
      now: () => clock,
      sleep: async ms => {
        clock += ms;
      },
      waitMs: 60_000,
      pollMs: 1_000,
      run: 'next-run',
      startedMs: 0,
      graceMs: 30_000,
    });

    const token = await waiting.acquire();

    // It took the claim only once 30 s had passed since the process started, polling in between.
    expect(clock).toBeGreaterThanOrEqual(30_000);
    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
  });

  it('takes a dead claim over without waiting or sleeping once the grace has passed', async () => {
    const world = await fleetWorld();
    await world.claimFor(manifestOf(world.fleet), 50, 'killed-run').acquire();
    const slept: number[] = [];
    const next = applyClaimFor(world.disk, manifestOf(world.fleet), {
      now: () => 0,
      sleep: async ms => {
        slept.push(ms);
      },
      run: 'next-run',
      graceMs: 0,
    });

    await next.acquire();

    expect(slept).toEqual([]);
  });

  it('is taken over when the kill came after the token file went but before the emptied folder did', async () => {
    const world = await fleetWorld();
    await mkdir(lockOf(world.fleet));

    const token = await world.claimFor(manifestOf(world.fleet)).acquire();

    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    expect(world.reaped[0]).toContain('empty fleet apply claim folder');
  });

  it('is no obstacle when the kill came while the claim was still being built', async () => {
    const world = await fleetWorld();
    // Killed between making the staged folder and the move: a staged folder is left, the lock name never existed.
    await mkdir(join(world.fleet, '.fy-fleet-apply.11111111-1111-4111-8111-111111111111'));
    await writeFile(join(world.fleet, '.fy-fleet-apply.11111111-1111-4111-8111-111111111111', 'claim-x.json'), '{}');

    const token = await world.claimFor(manifestOf(world.fleet)).acquire();

    expect(await readdir(lockOf(world.fleet))).toEqual([`claim-${token}.json`]);
    expect(world.reaped).toEqual([]);
  });
});
