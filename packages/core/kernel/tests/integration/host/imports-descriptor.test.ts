/**
 * The `imports` root with a `within` anchor reaches its scoped folder BY DESCRIPTOR (the anchor opened once and proven,
 * each folder below it opened from its parent's descriptor with `O_DIRECTORY | O_NOFOLLOW`), so a folder swapped for a
 * link at ANY step of ONE call reads, stats and lists nothing outside it. Real temp disk, fixture text only.
 *
 * This file holds the Linux sweep and every single-case describe. The macOS sweep is imports-descriptor-macos.test.ts, the
 * sweep of the host with no descriptor reach is imports-descriptor-no-reach.test.ts; the helpers are
 * imports-descriptor-support.ts. They were one file until it passed the 30 s line; no case was dropped or weakened.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { renameSync, symlinkSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import type { HostFs, OpenedDirectory } from '../../../host/adapters/node-fs.ts';
import {
  INSIDE,
  OUTSIDE,
  VERBS,
  at,
  cleanUp,
  disks,
  expectNothingOutside,
  observe,
  sweep,
  world,
} from './imports-descriptor-support.ts';

afterEach(cleanUp);

describe('R-0198 imports reaches its scoped folder by descriptor: a folder swapped for a link inside ONE call', () => {
  for (const host of ['linux'] as const) {
    for (const which of ['c', 'b', 'a'] as const) {
      for (const verb of VERBS) {
        test(`R-0198 ${host}: ${verb} with the ${which === 'c' ? 'scoped folder' : which === 'b' ? "scoped folder's parent" : 'first folder below the anchor'} swapped at any step answers nothing outside`, async () => {
          const { dry, seen } = await sweep(host, verb, which);
          expectNothingOutside(dry, seen);
        }, 120_000);
      }
    }
  }
});

describe('R-0198 each folder below the anchor is opened from its parent without following a link', () => {
  for (const host of ['linux', 'macOS'] as const) {
    test(`R-0198 ${host}: the scoped folder swapped for a link right after its parent was opened is link_escape, not a followed link`, async () => {
      for (const verb of VERBS) {
        const w = await world(disks[host]());
        const inner = disks[host]();
        const watched = (folder: OpenedDirectory): OpenedDirectory => ({
          ...folder,
          openChild: async (leaf, make) => {
            const child = await folder.openChild(leaf, make);
            // Right after the parent of the scoped folder (`b`) was opened, before the scoped folder (`c`) is.
            if (leaf === 'b') w.swap('c');
            return { ...child, folder: watched(child.folder) };
          },
        });
        const racing = { ...inner, openDirectory: async (path: string) => watched(await inner.openDirectory(path)) };
        const seen = await observe(w.rootFor(racing as HostFs), w.scoped, verb);
        expect(seen).toEqual({ kind: 'refused', refusal: 'link_escape' });
      }
    });
  }
});

describe('R-0198 a folder missing at the walk and planted as a link right after its look', () => {
  for (const host of ['linux', 'macOS'] as const) {
    for (const which of ['a', 'b', 'c'] as const) {
      test(`R-0198 a folder missing at the walk and planted as a link right after its look is refused on every verb (${host}, ${which})`, async () => {
        for (const verb of VERBS) {
          const w = await world(disks[host]());
          renameSync(w.folders[which], `${w.folders[which]}-moved`);
          const inner = disks[host]();
          let planted = false;
          const racing = {
            ...inner,
            lstat: async (path: string) => {
              const found = await inner.lstat(path);
              if (!planted && path === w.folders[which] && found === undefined) {
                planted = true;
                symlinkSync(w.hostile[which], w.folders[which]);
              }
              return found;
            },
          } as HostFs;
          const seen = await observe(w.rootFor(racing), w.scoped, verb);
          expect(planted).toBe(true);
          expect(seen).toEqual({ kind: 'refused', refusal: 'link_escape' });
        }
      });
    }
  }
});

describe('R-0198 a base whose real path is not its spelling below the anchor is refused', () => {
  /**
   * The spelling check (`spellingHolds`) judged in isolation: the swap puts a link to a SIBLING folder INSIDE the project
   * where a folder was, so the real path stays below the anchor (no "outside" proof can object) but is not the spelled
   * path. Measured (the check skipped, all seven verbs logged): the spelling rule is the ONLY guard on all four hosts,
   * Linux and macOS included, and every sweep leaked (168 of 168) without it, which is why the test sweeps every host.
   * Its answer is `link_escape`, never the sibling's names, size or text.
   */
  const SIBLING = 'sibling';
  /** The project folder at `which` and the sibling beside it holding the hostile (fake) tree of the same shape. */
  const sibling = async (w: Awaited<ReturnType<typeof world>>, which: 'a' | 'b' | 'c'): Promise<string> => {
    const tail = { a: 'b/c', b: 'c', c: '' }[which];
    const beside = `${w.folders[which]}-${SIBLING}`;
    const leaf = tail === '' ? beside : `${beside}/${tail}`;
    await mkdir(leaf, { recursive: true });
    await writeFile(`${leaf}/f.txt`, OUTSIDE);
    await writeFile(`${leaf}/OUTSIDE.txt`, OUTSIDE);
    return beside;
  };
  /** `planted`: when the link lands: after the look found the folder missing, or after it found the folder in place. */
  for (const planted of ['missing', 'present'] as const) {
    for (const host of ['noReach', 'macOSNoBracket', 'macOS', 'linux'] as const) {
      for (const which of ['a', 'b', 'c'] as const) {
        test(`R-0198 a base whose real path is not its spelling below the anchor is refused on every verb (${host}, ${which} ${planted} at the look, swapped for a sibling inside the project)`, async () => {
          for (const verb of VERBS) {
            const w = await world(disks[host]());
            const beside = await sibling(w, which);
            if (planted === 'missing') renameSync(w.folders[which], `${w.folders[which]}-moved`);
            const inner = disks[host]();
            let swapped = false;
            const racing = {
              ...inner,
              lstat: async (path: string) => {
                const found = await inner.lstat(path);
                if (!swapped && path === w.folders[which]) {
                  swapped = true;
                  if (planted === 'present') renameSync(w.folders[which], `${w.folders[which]}-moved`);
                  symlinkSync(beside, w.folders[which]);
                }
                return found;
              },
            } as HostFs;
            const seen = await observe(w.rootFor(racing), w.scoped, verb);
            expect(swapped).toBe(true);
            expect(seen).toEqual({ kind: 'refused', refusal: 'link_escape' });
          }
        });
      }
    }
  }
});

describe('R-0198 the anchor is proven once and held', () => {
  test('R-0198 the anchor swapped for a link to a same-shaped tree right after it was opened reads nothing outside (changed)', async () => {
    const w = await world();
    const hostileProject = `${w.parent}/out-project`;
    await mkdir(`${hostileProject}/a/b/c`, { recursive: true });
    await writeFile(`${hostileProject}/a/b/c/f.txt`, OUTSIDE);
    const inner = disks.linux();
    let fired = false;
    const racing = {
      ...inner,
      openDirectory: async (path: string) => {
        const opened = await inner.openDirectory(path);
        if (!fired && path === w.proj) {
          fired = true;
          renameSync(w.proj, `${w.proj}-moved`);
          symlinkSync(hostileProject, w.proj);
        }
        return opened;
      },
    } as HostFs;
    const seen = await observe(w.rootFor(racing), w.scoped, 'readText');
    // The anchor is opened by descriptor and proven once: the swap after that open is not followed (the descriptor
    // keeps pointing at the original), and the closing look that finds the project's path elsewhere now is `changed`.
    expect(fired).toBe(true);
    expect(seen).toEqual({ kind: 'refused', refusal: 'changed' });
  });
});

describe('R-0198 a link anywhere below the anchor is refused; the project folder itself may be a link', () => {
  test('R-0198 a project folder that is a link reads, lists and stats (the anchor is excluded)', async () => {
    const w = await world();
    const linked = `${w.parent}/linked-proj`;
    await symlink(w.proj, linked);
    const root = w.rootFor(disks.linux(), { subfolder: `${linked}/a/b/c`, within: linked });
    for (const verb of VERBS)
      expect(await observe(root, `${linked}/a/b/c`, verb)).toMatchObject({ kind: 'answer', leak: false });
    expect(await root.readText(at(root, `${linked}/a/b/c/f.txt`), 1000)).toBe(INSIDE);
  });

  for (const which of ['a', 'b', 'c'] as const) {
    test(`R-0198 a link at ${which} (even to a folder inside the project) is refused link_escape on every verb`, async () => {
      const w = await world();
      w.swap(which, `${w.parent}/out-${which}`);
      for (const verb of VERBS) {
        expect(await observe(w.rootFor(), w.scoped, verb)).toEqual({ kind: 'refused', refusal: 'link_escape' });
      }
    });
  }

  test('R-0198 a dangling link and a link loop at the scoped folder are refused link_escape', async () => {
    for (const kind of ['dangling', 'loop'] as const) {
      const w = await world();
      renameSync(w.scoped, `${w.scoped}-moved`);
      await symlink(kind === 'dangling' ? `${w.parent}/nowhere` : w.scoped, w.scoped);
      for (const verb of VERBS) {
        expect(await observe(w.rootFor(), w.scoped, verb)).toEqual({ kind: 'refused', refusal: 'link_escape' });
      }
    }
  });

  test('R-0198 no within: a scoped folder that is a link reads as before', async () => {
    const w = await world();
    const linked = `${w.parent}/linked-scoped`;
    await symlink(w.scoped, linked);
    const root = w.rootFor(disks.linux(), { subfolder: linked });
    expect(await root.readText(at(root, `${linked}/f.txt`), 1000)).toBe(INSIDE);
    expect(await root.list(at(root, linked))).toEqual(['f.txt']);
  });

  test('R-0198 within equal to the scoped folder walks nothing: a link there reads', async () => {
    const w = await world();
    const linked = `${w.parent}/linked-scoped`;
    await symlink(w.scoped, linked);
    const root = w.rootFor(disks.linux(), { subfolder: linked, within: linked });
    expect(await root.readText(at(root, `${linked}/f.txt`), 1000)).toBe(INSIDE);
    expect(await root.list(at(root, linked))).toEqual(['f.txt']);
  });
});

describe('R-0198 a host that reaches no folder by descriptor path', () => {
  test('R-0198 macOS (no /proc/self/fd, the C calls loaded) reads, stats and lists every verb', async () => {
    const w = await world(disks.macOS());
    for (const verb of VERBS)
      expect(await observe(w.rootFor(), w.scoped, verb)).toMatchObject({ kind: 'answer', leak: false, inside: true });
  });

  test('R-0198 macOS with the C calls but no working-directory bracket still reads, stats and lists every verb', async () => {
    const w = await world(disks.macOSNoBracket());
    for (const verb of VERBS)
      expect(await observe(w.rootFor(), w.scoped, verb)).toMatchObject({ kind: 'answer', leak: false, inside: true });
  });

  test('R-0198 a host with neither (the C library unloadable) fails closed: every verb is refused no_descriptor_reach, never read by path', async () => {
    const w = await world(disks.noReach());
    for (const verb of VERBS)
      expect(await observe(w.rootFor(), w.scoped, verb)).toEqual({ kind: 'refused', refusal: 'no_descriptor_reach' });
  });
});
