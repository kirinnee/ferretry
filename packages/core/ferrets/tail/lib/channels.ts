/**
 * THE TAIL HOST'S SEND CHANNELS (FT-A2c): what a tail runtime sends through. The host is its own process, and what a Claude
 * ferret is talked through (the MCP server's outbox, the pane) belongs to the daemon, so each channel here is a thin REMOTE
 * one: it ANNOUNCES one attempt (`tails.deliver`, an event: no bus deadline is the clock for typing) and settles it on the
 * daemon's first matching answer (`tails.delivered`). It holds no policy: whether to try another channel is the ledger's
 * call, one attempt at a time, and an attempt names the channel it wants, so a router picks by that and nothing else.
 *
 * WHAT EACH ANSWER IS (S-3, `refused` means PROVABLY NOTHING LEFT, or the message goes out twice):
 *   - `refused`: the host never announced the attempt (the announce was not made), the ferret lacks the channel, or the
 *     daemon said nothing left (not connected, withdrawn unclaimed, nothing typed, no executor registered).
 *   - `unknown`: everything after the announce that has no answer: this host's deadline, the host stopping or the ferret's
 *     tail detached, a link that dropped, an answer that does not parse. Unknown never falls to the next channel.
 *   - `acked`: the daemon's word that the channel took it. A channel send (`mcp-channel`) is proved by the wrapper's `send_id`,
 *     which is the send's own id, so the key is set HERE and never read from the answer; a typed send is proved by the Claude
 *     user-message uuid, which exists only once the transcript shows it, so it is acked with no key and the proof event
 *     carries the uuid later.
 *
 * ONE ANSWER per attempt: the first matching `tails.delivered` settles it; a second, a late one (after the deadline) and one
 * nobody asked for are ignored. A repeated delivery of an attempt still waiting joins the one already announced, never a second.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type AttemptResult,
  type ChannelHealth,
  type ChannelKind,
  type DeliverEventWire,
  type DeliveredWire,
  type DeliverRequest,
  type HarnessChannel,
  DeliveredSchema,
} from '../../contract/index.ts';

/** How long one announced attempt waits for the daemon's answer: under the send lane's 30 s, so the answer is ours and not the lane's timeout. */
export const DELIVER_DEADLINE_MS = 25_000;

const refused = (reason: string): AttemptResult => ({ result: 'refused', reason });
const unknown = (reason: string): AttemptResult => ({ result: 'unknown', reason });

export interface DeliveryDeps {
  readonly clock: Clock;
  /** Announces one attempt to the daemon. `false` = it was NOT announced (nothing left, so the attempt is refused). */
  readonly announce: (event: DeliverEventWire) => boolean;
  readonly deadlineMs?: number;
}

export interface Delivery {
  /** The channels of ONE ferret, one per kind, in the order named. */
  channels(ferret: string, kinds: readonly ChannelKind[]): readonly HarnessChannel[];
  /** The daemon's answer for an attempt (`tails.delivered`). A body that does not parse, or matches nothing waiting, changes nothing. */
  answered(body: unknown): void;
  /** A ferret's tail ended: what it still waits on is unknown. */
  release(ferret: string): void;
  /** The host is stopping: everything waiting is unknown. */
  stop(): void;
}

interface Waiting {
  readonly ferret: string;
  readonly kind: ChannelKind;
  readonly sendId: string;
  readonly settle: (result: AttemptResult) => void;
  readonly done: Promise<AttemptResult>;
}

const keyOf = (ferret: string, sendId: string, n: number, kind: ChannelKind): string =>
  JSON.stringify([ferret, sendId, n, kind]);

export function createDelivery(deps: DeliveryDeps): Delivery {
  const waiting = new Map<string, Waiting>();
  const deadline = milliseconds(deps.deadlineMs ?? DELIVER_DEADLINE_MS);

  const begin = (ferret: string, kind: ChannelKind, request: DeliverRequest): Promise<AttemptResult> => {
    const key = keyOf(ferret, request.sendId, request.attempt.n, kind);
    const held = waiting.get(key);
    if (held !== undefined) return held.done;
    let settle!: (result: AttemptResult) => void;
    const done = new Promise<AttemptResult>(resolve => {
      settle = resolve;
    });
    let timer: Cancel | undefined;
    const entry: Waiting = {
      ferret,
      kind,
      sendId: request.sendId,
      done,
      settle: result => {
        if (waiting.get(key) !== entry) return;
        waiting.delete(key);
        timer?.();
        settle(result);
      },
    };
    waiting.set(key, entry);
    // Registered BEFORE the announce: an answer can only come after it, and a refusal to announce leaves nothing waiting.
    const announced = deps.announce({
      ferretId: ferret,
      sendId: request.sendId,
      n: request.attempt.n,
      channel: kind,
      text: request.text,
    });
    if (!announced) entry.settle(refused('the host could not announce the send to the daemon'));
    else timer = deps.clock.after(deadline, () => entry.settle(unknown('the daemon did not answer in time')));
    return done;
  };

  return {
    channels: (ferret, kinds) =>
      kinds.map(kind => {
        let health: ChannelHealth = { kind, state: 'up', since: deps.clock.now() };
        const note = (state: ChannelHealth['state'], errorCode?: string): void => {
          if (health.state === state && health.errorCode === errorCode) return;
          health = { kind, state, since: deps.clock.now(), ...(errorCode === undefined ? {} : { errorCode }) };
        };
        return {
          kind,
          health: () => health,
          deliver: async request => {
            const answer = await begin(ferret, kind, request);
            if (answer.result === 'acked') {
              note('up');
              // A channel send is proved by its own id; a typed one has no key until the transcript shows its uuid.
              if (kind === 'mcp-channel') return { result: 'acked', key: request.sendId };
              return answer;
            }
            note('degraded', answer.result);
            return answer;
          },
        } satisfies HarnessChannel;
      }),
    answered: body => {
      const parsed = DeliveredSchema.safeParse(body);
      if (!parsed.success) return;
      const wire: DeliveredWire = parsed.data;
      waiting.get(keyOf(wire.ferretId, wire.sendId, wire.n, wire.channel))?.settle(wire.result);
    },
    release: ferret => {
      for (const entry of [...waiting.values()])
        if (entry.ferret === ferret) entry.settle(unknown('the ferret was detached before the daemon answered'));
    },
    stop: () => {
      for (const entry of [...waiting.values()]) entry.settle(unknown('the host stopped before the daemon answered'));
    },
  };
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
