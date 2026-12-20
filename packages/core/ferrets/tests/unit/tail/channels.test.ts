import { describe, expect, test } from 'bun:test';
import type { BusErrorCode } from '@ferretry/kernel/contract/bus';
import { type BusPayload, type BusResult, BUS_ERROR_SENTENCES } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import type { ChannelCallWire, DeliverRequest } from '../../../contract/index.ts';
import {
  type ChannelTransport,
  createRemoteChannel,
  createRemoteChannels,
  routeChannels,
} from '../../../tail/lib/channels.ts';

const clock = fixedClock(1_000);
const request = (channel: DeliverRequest['attempt']['channel'], n = 1): DeliverRequest => ({
  sendId: 'send-1',
  attempt: { n, channel, phase: 'handed', at: instantFromEpochMs(1_000) },
  text: 'hello oak',
});

/** A daemon that answers what it is told to, and records every call it was asked. */
function daemon(answer: () => BusResult<BusPayload>) {
  const calls: ChannelCallWire[] = [];
  const transport: ChannelTransport = {
    ask: call => {
      calls.push(call);
      return Promise.resolve(answer());
    },
  };
  return { calls, transport };
}
const failed = (code: BusErrorCode): BusResult<BusPayload> => ({
  ok: false,
  error:
    code === 'refused'
      ? { code, reason: 'x', sentence: BUS_ERROR_SENTENCES[code] }
      : { code, sentence: BUS_ERROR_SENTENCES[code] },
});

describe('a remote channel', () => {
  test('a channel send is acked with the send id as its proof key, whatever key the daemon answered', async () => {
    const { calls, transport } = daemon(() => ({ ok: true, value: { result: 'acked', key: 'someone-else' } }));
    const channel = createRemoteChannel({ ferret: 'oak', kind: 'mcp-channel', transport, clock });
    expect(await channel.deliver(request('mcp-channel'))).toEqual({ result: 'acked', key: 'send-1' });
    expect(calls).toEqual([{ ferret: 'oak', kind: 'mcp-channel', sendId: 'send-1', n: 1, text: 'hello oak' }]);
    expect(channel.kind).toBe('mcp-channel');
    expect(channel.health().state).toBe('up');
  });

  test('a typed send is acked with no key (the uuid comes later, as a proof), and keeps a key the daemon did name', async () => {
    const bare = daemon(() => ({ ok: true, value: { result: 'acked' } }));
    const typed = createRemoteChannel({ ferret: 'oak', kind: 'typed', transport: bare.transport, clock });
    expect(await typed.deliver(request('typed'))).toEqual({ result: 'acked' });
    const keyed = daemon(() => ({ ok: true, value: { result: 'acked', key: 'uuid-1' } }));
    const again = createRemoteChannel({ ferret: 'oak', kind: 'typed', transport: keyed.transport, clock });
    expect(await again.deliver(request('typed'))).toEqual({ result: 'acked', key: 'uuid-1' });
  });

  test("the daemon's own refusal and unknown pass through, and the channel is degraded until it acks again", async () => {
    let next: BusResult<BusPayload> = { ok: true, value: { result: 'refused', reason: 'nobody is listening' } };
    const channel = createRemoteChannel({
      ferret: 'oak',
      kind: 'mcp-channel',
      transport: daemon(() => next).transport,
      clock,
    });
    expect(await channel.deliver(request('mcp-channel'))).toEqual({ result: 'refused', reason: 'nobody is listening' });
    expect(channel.health()).toMatchObject({ kind: 'mcp-channel', state: 'degraded', errorCode: 'refused' });
    const since = channel.health().since;
    next = { ok: true, value: { result: 'unknown', reason: 'claimed, not seen' } };
    expect(await channel.deliver(request('mcp-channel', 2))).toEqual({
      result: 'unknown',
      reason: 'claimed, not seen',
    });
    expect(channel.health()).toMatchObject({ state: 'degraded', errorCode: 'unknown' });
    next = { ok: true, value: { result: 'acked' } };
    await channel.deliver(request('mcp-channel', 3));
    expect(channel.health()).toEqual({ kind: 'mcp-channel', state: 'up', since: channel.health().since });
    expect(since).toBe(clock.now());
  });

  test.each(['not-granted', 'unknown-method', 'too-large', 'busy', 'parked', 'conflict', 'refused'] as const)(
    'a bus that ran nothing (%s) is a refusal, so the ledger may try the next channel',
    async code => {
      const channel = createRemoteChannel({
        ferret: 'oak',
        kind: 'typed',
        transport: daemon(() => failed(code)).transport,
        clock,
      });
      const answer = await channel.deliver(request('typed'));
      expect(answer.result).toBe('refused');
      expect(answer).toMatchObject({ reason: `the daemon would not take it (${code})` });
      expect(channel.health().state).toBe(code === 'parked' ? 'down' : 'degraded');
    },
  );

  test.each(['closed', 'timeout', 'cancelled', 'failed', 'stale-fence', 'unfenced'] as const)(
    'a bus that may have run it (%s) is unknown, never refused',
    async code => {
      const channel = createRemoteChannel({
        ferret: 'oak',
        kind: 'mcp-channel',
        transport: daemon(() => failed(code)).transport,
        clock,
      });
      expect(await channel.deliver(request('mcp-channel'))).toEqual({
        result: 'unknown',
        reason: `the daemon did not answer (${code})`,
      });
      expect(channel.health().state).toBe(code === 'closed' ? 'down' : 'degraded');
    },
  );

  test('an answer this host cannot read is unknown', async () => {
    for (const value of [{ result: 'sent' }, null, 'acked', { result: 'refused' }] as BusPayload[]) {
      const channel = createRemoteChannel({
        ferret: 'oak',
        kind: 'typed',
        transport: daemon(() => ({ ok: true, value })).transport,
        clock,
      });
      expect(await channel.deliver(request('typed'))).toEqual({
        result: 'unknown',
        reason: 'the daemon answered in a shape this host does not read',
      });
    }
  });
});

describe('the channels of a ferret', () => {
  test('are one per kind in the order named, and the router sends by the kind the attempt names', async () => {
    const { calls, transport } = daemon(() => ({ ok: true, value: { result: 'acked' } }));
    const channels = createRemoteChannels({ ferret: 'oak', kinds: ['mcp-channel', 'typed'], transport, clock });
    expect(channels.map(channel => channel.kind)).toEqual(['mcp-channel', 'typed']);
    const router = routeChannels(channels);
    expect(await router.deliver(request('typed'))).toEqual({ result: 'acked' });
    expect(await router.deliver(request('mcp-channel', 2))).toEqual({ result: 'acked', key: 'send-1' });
    expect(calls.map(call => call.kind)).toEqual(['typed', 'mcp-channel']);
  });

  test('a channel the ferret lacks provably sent nothing, and asks the daemon nothing', async () => {
    const { calls, transport } = daemon(() => ({ ok: true, value: { result: 'acked' } }));
    const router = routeChannels(createRemoteChannels({ ferret: 'oak', kinds: ['typed'], transport, clock }));
    expect(await router.deliver(request('mcp-channel'))).toEqual({
      result: 'refused',
      reason: 'this ferret has no mcp-channel channel',
    });
    expect(await router.deliver(request('acp'))).toMatchObject({ result: 'refused' });
    expect(calls).toEqual([]);
  });
});
