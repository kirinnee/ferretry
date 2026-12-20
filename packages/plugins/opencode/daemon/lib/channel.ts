import type { HarnessProtocolFact, RunnerKey, RuntimeChannel } from '@ferretry/core-ferrets/contract';
import { resolveChannel } from '@ferretry/plugin-runtimes/contract';

/**
 * The runner a NEW OpenCode ferret is created on, from the runtime's `channel` (the one resolver, `resolveChannel`, the same call
 * the Replies view makes): `acp` for the protocol, `undefined` for a pane (the harness names no runner; Ferrets stamps `tmux`).
 * OpenCode streams, so a runtime left on `default` is Live while Live replies is on; `typed` is the Normal switch. Pure: no read, no wait.
 */
export function opencodeRunnerFor(
  asked: RuntimeChannel | undefined,
  protocol: HarnessProtocolFact,
  liveRepliesOn: boolean,
): Extract<RunnerKey, 'acp'> | undefined {
  return resolveChannel(asked, protocol, liveRepliesOn, 'OpenCode').channel === 'protocol' ? 'acp' : undefined;
}
