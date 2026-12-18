/** `chat-set-closed` (docs/simple-mode.md): a chat-set manifest consumes only core or chat-set plugins, and the kept set still serves a runner, a carrier and placement. */
import { type Check, runMain } from '../gen/lib/check.ts';
import { chatSetClosedFindings, chatSetServesFindings } from '../gen/lib/graph.ts';

export const check: Check = {
  name: 'chat-set-closed',
  summary:
    'the chat set depends on nothing outside the core and itself, and still serves runners, carriers and placement',
  async run(ctx) {
    const { graph } = await ctx.model();
    return [...chatSetClosedFindings(graph), ...chatSetServesFindings(graph)];
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
