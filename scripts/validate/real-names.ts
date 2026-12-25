/**
 * `real-names`: no real person, organisation, machine or work-laptop name in a tracked text file. The judging is in
 * `real-names-core.ts` (it needs no package, so a script can run it alone); this file is only the check's wiring.
 * The contract, the two lists and what it cannot see are written at the top of that file.
 */
import { type Check, runMain } from '../gen/lib/check.ts';
import { join } from 'node:path';
import { hitsIn, judgeHits, NAME, readFiles, readLists } from './real-names-core.ts';

export const check: Check = {
  name: NAME,
  summary: 'no real name (listed by hash) and no host or laptop name shape in a tracked file',
  async run(ctx) {
    const lists = readLists(ctx.root);
    if (lists.problems.length > 0)
      return lists.problems.map(message => ({ check: NAME, where: 'scripts/validate', message }));
    // What a file holds is a pure function of its bytes and of the two lists (both under scripts/validate, so they are in the cache key).
    const found = new Map<string, { line: number; rule: string }[]>();
    for (const [path, text] of readFiles(ctx.root))
      found.set(
        path,
        ctx.cache.get('real-names', join(ctx.root, path), path, () => hitsIn(text, lists.hashes)),
      );
    ctx.cache.flush();
    return judgeHits(found, lists);
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
