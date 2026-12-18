import type { HarnessProtocolFact, RunnerKey, RuntimeChannel } from '@ferretry/core-ferrets/contract';
import { resolveChannel } from '@ferretry/plugin-runtimes/contract';

/** The measured run behind `streams: true` (docs/reply-streaming.md, "Antigravity and Kiro"). */
export const ANTIGRAVITY_PROTOCOL_EVIDENCE = 'agy 1.5.32: 10 chunks ~0.12 s apart on a 15-line reply';

/**
 * Whether an ACP ferret can sign in: the host's agy login linked IN PLACE into each ferret's private home (never a copy).
 * Not built yet (the kernel shares a host login for Codex only; README "Sharing the host login: the spec"), so a protocol
 * ferret would start signed out. While it is `false` the protocol is not offered, and every Antigravity runtime runs in a
 * pane. The ONE line to flip once the link exists and a ferret is proven signed in through it.
 */
export const HOST_LOGIN_LINKED = false;

/** What the harness declares of its own protocol as data (`HarnessFacts.protocol`). */
export function antigravityProtocolFact(hostLoginLinked: boolean): HarnessProtocolFact {
  return {
    kind: 'acp',
    streams: hostLoginLinked,
    typedRoute: true,
    evidence: hostLoginLinked
      ? ANTIGRAVITY_PROTOCOL_EVIDENCE
      : `${ANTIGRAVITY_PROTOCOL_EVIDENCE}; offered once an ACP ferret can sign in through the host login link, which is not built yet`,
  };
}

/**
 * The runner a NEW Antigravity ferret is created on, from the runtime's `channel` (the one resolver, `resolveChannel`):
 * `acp` for the protocol, `undefined` for a pane (the harness names no runner; Ferrets stamps `tmux`). Pure: no read, no wait.
 */
export function antigravityRunnerFor(
  asked: RuntimeChannel | undefined,
  protocol: HarnessProtocolFact,
  liveRepliesOn: boolean,
): Extract<RunnerKey, 'acp'> | undefined {
  return resolveChannel(asked, protocol, liveRepliesOn, 'Antigravity').channel === 'protocol' ? 'acp' : undefined;
}
