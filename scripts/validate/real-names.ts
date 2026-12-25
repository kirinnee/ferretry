/**
 * `real-names`: no real person, organisation, machine or work-laptop name in a tracked text file. The judging is in
 * `real-names-core.ts` (it needs no package, so a script can run it alone); this file is only the check's wiring.
 * The contract, the two lists and what it cannot see are written at the top of that file.
 */
import { type Check, runMain } from '../gen/lib/check.ts';
import { judge, NAME, readFiles, readLists } from './real-names-core.ts';

export const check: Check = {
  name: NAME,
  summary: 'no real name (listed by hash) and no host or laptop name shape in a tracked file',
  async run(ctx) {
    return judge(readFiles(ctx.root), readLists(ctx.root));
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
