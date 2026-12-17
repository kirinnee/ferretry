/** `chat-set-closed` (docs/code-plugins.md "Simple mode"): a chat-set manifest consumes only core or chat-set plugins. */
import { type Check, runMain } from '../gen/lib/check.ts';
import { chatSetClosedFindings } from '../gen/lib/graph.ts';

export const check: Check = {
  name: 'chat-set-closed',
  summary: 'the chat set depends on nothing outside the core and itself',
  async run(ctx) {
    return chatSetClosedFindings((await ctx.model()).graph);
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
