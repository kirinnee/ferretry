/**
 * THE TAIL HOST'S SEND CHANNELS (FT-A2c): what a tail runtime sends through. The host is its own process, and the things a
 * Claude ferret is talked through (the MCP server's outbox, the pane) belong to the daemon, so each channel here is a thin
 * REMOTE one: it asks the daemon to put ONE attempt on ONE channel (`channel.deliver`) and reports what came back, as the
 * three answers a channel may give (S-3). It holds no policy: whether to try another channel is the ledger's call, one
 * attempt at a time, and an attempt names the channel it wants (`attempt.channel`), so a router picks by that and nothing else.
 *
 * WHAT EACH ANSWER IS:
 *   - `acked` is the daemon's word that the channel took it. A channel send (`mcp-channel`) is proved by the wrapper's
 *     `send_id`, which is the send's own id, so the key is set HERE and never read from the answer; a typed send is proved by
 *     the Claude user-message uuid, which exists only once the transcript shows it, so it is acked with no key (the proof
 *     event carries the uuid later).
 *   - `refused` only when the bus provably ran nothing (not granted, no such method, too large, too busy, parked) or the
 *     daemon itself said so. A send whose daemon cannot be asked is never reported as sent.
 *   - `unknown` for everything else (the daemon ended or timed out mid-call, an answer that does not parse): the call may
 *     have gone. The request id is derived from (ferret, sendId, n), so the ledger's repeat is the same call and answers the
 *     first result instead of putting the words in twice.
 */
import type { BusPayload, BusResult } from '@ferretry/kernel/contract/bus';
import type { Clock } from '@ferretry/kernel/contract';
import {
  type AttemptResult,
  type ChannelCallWire,
  type ChannelHealth,
  type ChannelKind,
  type DeliverRequest,
  type HarnessChannel,
  type RemoteChannelKind,
  ChannelAnswerSchema,
} from '../../contract/index.ts';

/** How long one `channel.deliver` may take: under the send lane's 30 s, so the answer is ours and not the lane's timeout. */
export const CHANNEL_CALL_DEADLINE_MS = 25_000;

export interface ChannelTransport {
  /** One `channel.deliver` call. Never rejects; the transport derives the bus request id from (ferret, sendId, n). */
  ask(call: ChannelCallWire): Promise<BusResult<BusPayload>>;
}

/** The bus errors that mean the daemon provably ran nothing for this call. */
const NOTHING_RAN = new Set(['not-granted', 'unknown-method', 'too-large', 'busy', 'parked', 'conflict', 'refused']);

const refused = (reason: string): AttemptResult => ({ result: 'refused', reason });
const unknown = (reason: string): AttemptResult => ({ result: 'unknown', reason });

/** One channel of a ferret's: asks the daemon for ONE attempt on `kind`, and keeps what it last saw as its health. */
export function createRemoteChannel(deps: {
  readonly ferret: string;
  readonly kind: RemoteChannelKind;
  readonly transport: ChannelTransport;
  readonly clock: Clock;
}): HarnessChannel {
  let health: ChannelHealth = { kind: deps.kind, state: 'up', since: deps.clock.now() };
  const note = (state: ChannelHealth['state'], errorCode?: string): void => {
    if (health.state === state && health.errorCode === errorCode) return;
    health = { kind: deps.kind, state, since: deps.clock.now(), ...(errorCode === undefined ? {} : { errorCode }) };
  };
  const settle = (answer: AttemptResult, request: DeliverRequest): AttemptResult => {
    if (answer.result === 'acked') {
      note('up');
      if (deps.kind === 'mcp-channel') return { result: 'acked', key: request.sendId };
      return answer.key === undefined ? { result: 'acked' } : answer;
    }
    note('degraded', answer.result);
    return answer;
  };
  return {
    kind: deps.kind,
    health: () => health,
    deliver: async request => {
      const asked = await deps.transport.ask({
        ferret: deps.ferret,
        kind: deps.kind,
        sendId: request.sendId,
        n: request.attempt.n,
        text: request.text,
      });
      if (!asked.ok) {
        const { code } = asked.error;
        const answer = settle(
          NOTHING_RAN.has(code)
            ? refused(`the daemon would not take it (${code})`)
            : unknown(`the daemon did not answer (${code})`),
          request,
        );
        if (code === 'closed' || code === 'parked') note('down', code);
        return answer;
      }
      const parsed = ChannelAnswerSchema.safeParse(asked.value);
      return settle(
        parsed.success ? parsed.data : unknown('the daemon answered in a shape this host does not read'),
        request,
      );
    },
  };
}

/** The channels a ferret has, in the order its harness names them, each a remote one. */
export function createRemoteChannels(deps: {
  readonly ferret: string;
  readonly kinds: readonly RemoteChannelKind[];
  readonly transport: ChannelTransport;
  readonly clock: Clock;
}): readonly HarnessChannel[] {
  return deps.kinds.map(kind => createRemoteChannel({ ...deps, kind }));
}

/**
 * What a tail runtime sends through: the channel the attempt NAMES. A ferret that lacks it provably got nothing (S-3), so
 * the ledger may try its next channel; the router never tries another by itself.
 */
export function routeChannels(channels: readonly HarnessChannel[]): Pick<HarnessChannel, 'deliver'> {
  const byKind = new Map<ChannelKind, HarnessChannel>(channels.map(channel => [channel.kind, channel]));
  return {
    deliver: request => {
      const channel = byKind.get(request.attempt.channel);
      return channel === undefined
        ? Promise.resolve(refused(`this ferret has no ${request.attempt.channel} channel`))
        : channel.deliver(request);
    },
  };
}
