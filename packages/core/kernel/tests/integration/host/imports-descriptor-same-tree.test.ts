/**
 * R-0198: a folder that lies somewhere else than its NAME says, while it is the very same folder.
 *
 * The swap here is not a link to a hostile tree: the folder (a, or b below it) is MOVED aside and its old name becomes a link
 * to that moved tree. Every inode is the same, so the check by identity (`folderProblem`: the folder opened is the one found
 * at the path) agrees; only the compare of the real path with the spelling (`folderProblem`'s `realpath(real) !== real`)
 * can see that the name no longer reaches the folder where it was. It lands after any step of one call, for a verb that asks
 * the FOLDER alone (stat, list, entries: a file read is judged again by its own path after the open). Where the swap lands before the
 * folder's last look, the answer is the content-free refusal `changed`; nothing is answered through the link's name.
 * (The folder itself, `c`, swapped this way is refused by the identity check, a second lock that is not what this file is about.)
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanUp, sweep } from './imports-descriptor-support.ts';

afterEach(cleanUp);

describe('R-0198 a parent folder moved aside and its name made a link to the moved tree is refused as changed', () => {
  for (const host of ['linux', 'macOS'] as const) {
    for (const which of ['a', 'b'] as const) {
      for (const verb of ['stat', 'list', 'entries'] as const) {
        test(`R-0198 ${host}: ${verb} with ${which} moved aside and its name linked to the moved tree (the same folders, the same text) answers changed where the swap lands before the last look`, async () => {
          const { dry, seen } = await sweep(host, verb, which, true);
          expect(dry).toMatchObject({ kind: 'answer', leak: false, inside: true });
          // Never anything but the inside answer or a refusal that carries no path, size or name.
          for (const one of seen) {
            if (one.kind === 'answer') expect(one).toMatchObject({ leak: false, inside: true });
            else expect(['link_escape', 'changed']).toContain(one.refusal);
          }
          // The swap that lands after the walk and before the folder's last look is refused `changed`, never answered.
          expect(seen.filter(one => one.kind === 'refused' && one.refusal === 'changed').length).toBeGreaterThan(0);
        }, 120_000);
      }
    }
  }
});
