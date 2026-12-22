/**
 * R-0198: the compare of the real path with the spelling in `folderProblem` (`realpath(real) !== real`, host/roots.ts).
 *
 * Without a `within` anchor (as Relocate opens a repository folder) the scoped folder is opened by its path, so a PARENT
 * (`a`, or `b` below it) turned into a link to a hostile tree right before that open makes the hostile folder the one
 * that is opened AND the one the check by identity finds at the path: the two agree, and only the compare refuses. The
 * verbs are the ones that ask the folder alone (stat, which lstat shares, list, entries): a file read is judged again by
 * its own path after the open. The folder itself (`c`) turned into a link is refused by the identity check, not here.
 *
 * With an anchor the walk by descriptor holds the right folder whatever its name says now; there the compare is what
 * says `changed` for a name that no longer reaches the folder where it was.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanUp, disks, expectNothingOutside, observe, sweep, world } from './imports-descriptor-support.ts';

afterEach(cleanUp);

const PARENTS = ['a', 'b'] as const;
const FOLDER_VERBS = ['stat', 'list', 'entries'] as const;

describe('R-0198 without within: a parent folder swapped for a link to a hostile tree answers nothing outside', () => {
  for (const which of PARENTS) {
    for (const verb of FOLDER_VERBS) {
      test(`R-0198 linux, no within: ${verb} with ${which} swapped after any step of the call answers the inside or a refusal`, async () => {
        const { dry, seen } = await sweep('linux', verb, which, { anchored: false });
        // seen[0] is the swap BEFORE the call: with no `within`, a link that is already there is the folder the caller named.
        expect(seen[0]).toEqual({ kind: 'answer', leak: true, inside: false });
        expectNothingOutside(dry, seen.slice(1));
      }, 120_000);

      // One swap point, not every step: such a host has no path through the held folder, so once the folder is proven its
      // entries are reached by path (`entry`), and a swap after that proof is not what this compare guards.
      test(`R-0198 macOS, no within: ${verb} with ${which} swapped right before the folder is opened is refused changed`, async () => {
        const w = await world(disks.macOS());
        const inner = disks.macOS();
        let swapped = false;
        const racing = {
          ...inner,
          openDirectory: async (path: string) => {
            if (!swapped && path === w.scoped) {
              swapped = true;
              w.swap(which);
            }
            return await inner.openDirectory(path);
          },
        };
        const seen = await observe(w.rootFor(racing, { subfolder: w.scoped }), w.scoped, verb);
        expect(swapped).toBe(true);
        expect(seen).toEqual({ kind: 'refused', refusal: 'changed' });
      });
    }
  }
});

describe('R-0198 with within: a parent folder moved aside and its name made a link to the moved tree is refused as changed', () => {
  for (const host of ['linux', 'macOS'] as const) {
    for (const which of PARENTS) {
      // One verb: all three reach the folder through the same walk and the same proof.
      test(`R-0198 ${host}: list with ${which} moved aside and its name linked to the moved tree (the same folders) answers changed where the swap lands before the last look`, async () => {
        const { dry, seen } = await sweep(host, 'list', which, { sameTree: true });
        expectNothingOutside(dry, seen);
        expect(seen).toContainEqual({ kind: 'refused', refusal: 'changed' });
      }, 120_000);
    }
  }
});
