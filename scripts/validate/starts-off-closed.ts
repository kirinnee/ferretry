/** `starts-off-closed` (docs/design/plugin-system.md §4.4): a plugin that starts off is not core or chat set, and nothing that starts on needs it. */
import { type Check, runMain } from '../gen/lib/check.ts';
import { startsOffClosedFindings } from '../gen/lib/graph.ts';

export const check: Check = {
  name: 'starts-off-closed',
  summary: 'a plugin that starts off is neither core nor in the chat set, and no plugin that starts on needs it',
  async run(ctx) {
    const { graph } = await ctx.model();
    return startsOffClosedFindings(graph);
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
