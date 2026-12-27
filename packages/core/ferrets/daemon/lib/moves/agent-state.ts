import type { FerretId, Runner, RunnerHandle } from '../../../contract/index.ts';

/** What a move's gate learns of an agent that keeps no log it can read open tools from. */
export type AgentState = 'idle' | 'busy' | 'gone' | 'unanswered';

/**
 * Whether anything is under way in an agent that keeps no log, asked of the runner that runs it, never guessed:
 *
 *   - a runner that says it itself (`quiet`: the ACP runner) is believed, and nothing live behind the handle is `gone`;
 *   - a runner that only LOOKS (a pane: Copilot by default, Kiro, Antigravity and OpenCode when their channel is the pane) is read
 *     once: at its prompt and nothing working, no permission, no question and no dialog is `idle`, anything else is `busy`;
 *   - a runner with neither, a look that answers nothing (a Vault hold refuses the read: nothing was seen) or a read that throws is
 *     `unanswered`, which the gate refuses on. "Could not look" is never "free".
 */
export async function agentStateOf(
  runner: Pick<Runner, 'quiet' | 'look'> | undefined,
  handle: RunnerHandle,
  ferret: FerretId,
): Promise<AgentState> {
  try {
    if (runner?.quiet !== undefined) return (await runner.quiet(handle, ferret)) ?? 'gone';
    if (runner?.look === undefined) return 'unanswered';
    const look = await runner.look(handle, ferret);
    if (look === undefined) return 'unanswered';
    const resting =
      look.atPrompt &&
      !look.working &&
      !look.permission &&
      look.prompt === undefined &&
      look.dialog === undefined &&
      look.request === undefined;
    return resting ? 'idle' : 'busy';
  } catch {
    return 'unanswered';
  }
}
