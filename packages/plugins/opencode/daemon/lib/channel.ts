import type { HarnessProtocolFact, RunnerKey, RuntimeChannel } from '@ferretry/core-ferrets/contract';
import { resolveChannel } from '@ferretry/plugin-runtimes/contract';

/**
 * Whether a runtime that leaves `channel` out (`default`) runs OpenCode on its protocol while Live replies is on. It is `false` on
 * purpose, for now: Settings › Runtimes cannot yet switch a runtime of a harness other than Claude Code or Codex back to Normal
 * (the Copilot change makes that write work), so a live default would have no off switch in the app. Only an explicit
 * `channel: protocol` runs `opencode acp`. The ONE line to flip once that lands.
 */
const OPENCODE_DEFAULT_IS_LIVE = false;

/**
 * The runner a NEW OpenCode ferret is created on, from the runtime's `channel` (the one resolver, `resolveChannel`): `acp` for the
 * protocol, `undefined` for a pane (the harness names no runner; Ferrets stamps `tmux`). Pure: no read, no wait.
 */
export function opencodeRunnerFor(
  asked: RuntimeChannel | undefined,
  protocol: HarnessProtocolFact,
  liveRepliesOn: boolean,
): Extract<RunnerKey, 'acp'> | undefined {
  return resolveChannel(asked, protocol, liveRepliesOn && OPENCODE_DEFAULT_IS_LIVE, 'OpenCode').channel === 'protocol'
    ? 'acp'
    : undefined;
}
