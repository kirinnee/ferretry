import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { decideHome, type HomeScanPort, HomeJsonSchema, scanHomeEntries } from '@ferretry/kernel/contract';
import type { IStateHomeClaimPort } from '../../lib/daemon/ports.ts';

/** The two disk reads the scan makes, so a test can make either fail. */
export interface HomeScanDisk {
  readonly lstat: typeof lstat;
  readonly readdir: (path: string) => Promise<string[]>;
}

/** The kernel's home scan over `disk` (the real one by default): a path that is gone is no entry. */
export function createNodeScan(disk: HomeScanDisk = { lstat, readdir }): HomeScanPort {
  return {
    lstat: async path => {
      // Gone is not an entry; any other failure is thrown, and the caller reads it as `unclaimed` (never as empty).
      const info = await disk.lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
        throw error;
      });
      if (info === undefined) return undefined;
      return {
        kind: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : info.isSymbolicLink() ? 'link' : 'other',
        size: info.size,
      };
    },
    list: path => disk.readdir(path),
  };
}

/**
 * Whether a state home carries the format-1 marker (`home.json`) the kernel writes when it creates one. Reads only,
 * never writes: the kernel makes a home itself, and a reset is the one verb that must prove a directory is ours before
 * it deletes it. A home that is not there is `absent`; one that is there with nothing in it is `empty`, which is what
 * the daemon's first start turns into a home, and so is a folder holding only a killed first boot's own leftovers (the
 * kernel's one scan and `decideHome`: the same answer the daemon gives). Anything else without the marker is `unclaimed`.
 */
export function createHomeMarker(scan: HomeScanPort): Pick<IStateHomeClaimPort, 'inspect'> {
  return {
    async inspect(home) {
      const found = await stat(home).catch(() => undefined);
      if (found === undefined) return 'absent';
      try {
        return HomeJsonSchema.safeParse(JSON.parse(await readFile(join(home, 'home.json'), 'utf8'))).success
          ? 'claimed'
          : 'unclaimed';
      } catch {
        const entries = found.isDirectory() ? await readdir(home).catch(() => undefined) : undefined;
        if (entries === undefined) return 'unclaimed';
        if (entries.length === 0) return 'empty';
        const inside = await scanHomeEntries(scan, home, entries).catch(() => undefined);
        return inside !== undefined && decideHome(home, { kind: 'no-home-json', entries: inside }).kind === 'create'
          ? 'empty'
          : 'unclaimed';
      }
    },
  };
}

export const homeMarker: Pick<IStateHomeClaimPort, 'inspect'> = createHomeMarker(createNodeScan());

/**
 * Why `home` may not be used at all (the kernel's `decideHome` says REFUSE: a folder with content, no usable `home.json`), or
 * `undefined` for a Ferretry 5 home, an empty or missing folder, or a killed first boot's leftovers. Reads only. This is the
 * question `fy` asks BEFORE it connects, starts a daemon or touches a service; it is `serviceRefusal` without the
 * "not yet a home" answers, which are no refusal.
 */
export async function homeRefusal(
  home: string,
): Promise<{ readonly sentence: string; readonly isFour: boolean } | undefined> {
  if ((await homeMarker.inspect(home)) !== 'unclaimed') return undefined;
  // ONLY a folder with content and NO home.json at all (not-empty-no-home-json). A home.json that is damaged, unreadable or of
  // another format is the daemon's own refusal, and `fy` behaves there as it did before: a living daemon stays reachable.
  const present = await lstat(join(home, 'home.json')).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR',
  );
  if (present) return undefined;
  const decision = decideHome(home, { kind: 'no-home-json' });
  if (decision.kind !== 'refuse' || decision.found !== 'not-empty-no-home-json') return undefined;
  // Ferretry 4's own mark: its layout-version file. Only such a folder is told the way back to 4.
  const isFour = await lstat(join(home, 'layout-version')).then(
    info => info.isFile(),
    () => false,
  );
  return { sentence: decision.sentence, isFour };
}

/**
 * Why a service definition may not be written for `home`, or `undefined` when it is a Ferretry 5 home. Reads only.
 * A folder with content and no usable `home.json` (a Ferretry 4 home above all) is refused with the SAME sentence the
 * daemon gives (`decideHome`, one owner of the words): it says Ferretry 5 does not read an older home,
 * and says nothing was changed. "The daemon creates it on its first start" is true only of a folder that is missing or
 * empty, so it is said only of those.
 */
export async function serviceRefusal(home: string): Promise<string | undefined> {
  const state = await homeMarker.inspect(home);
  if (state === 'claimed') return undefined;
  if (state === 'absent' || state === 'empty')
    return `${home} is not a Ferretry home; the daemon creates it on its first start`;
  const text = await readFile(join(home, 'home.json'), 'utf8').catch(() => undefined);
  const decision = decideHome(home, text === undefined ? { kind: 'no-home-json' } : { kind: 'home-json', text });
  return decision.kind === 'refuse' ? decision.sentence : undefined;
}
