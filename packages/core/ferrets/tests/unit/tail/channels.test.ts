import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import type { AttemptResult, ChannelKind, DeliverEventWire, DeliverRequest } from '../../../contract/index.ts';
import { DELIVER_DEADLINE_MS, createDelivery, routeChannels } from '../../../tail/lib/channels.ts';

const request = (channel: ChannelKind, n = 1, sendId = 'send-1'): DeliverRequest => ({
  sendId,
  attempt: { n, channel, phase: 'handed', at: instantFromEpochMs(1_000) },
  text: 'hello oak',
});
const answer = (
  channel: ChannelKind,
  result: AttemptResult,
  n = 1,
  sendId = 'send-1',
  ferretId = 'oak',
): Record<string, unknown> => ({ ferretId, sendId, n, channel, result });

function host(announces = true) {
  const clock = fixedClock();
  const announced: DeliverEventWire[] = [];
  const delivery = createDelivery({
    clock,
    announce: event => {
      if (announces) announced.push(event);
      return announces;
    },
  });
  const channels = delivery.channels('oak', ['mcp-channel', 'typed']);
  return { clock, announced, delivery, channels, router: routeChannels(channels) };
}

describe('a remote channel', () => {
  test('announces one attempt and settles on the first matching answer; a channel send is acked with its send id', async () => {
    const { announced, delivery, router } = host();
    const sent = router.deliver(request('mcp-channel'));
    expect(announced).toEqual([{ ferretId: 'oak', sendId: 'send-1', n: 1, channel: 'mcp-channel', text: 'hello oak' }]);
    delivery.answered(answer('mcp-channel', { result: 'acked', key: 'someone-else' }));
    expect(await sent).toEqual({ result: 'acked', key: 'send-1' });
  });

  test('a typed send is acked with no key (the uuid comes later as a proof), and keeps a key the daemon did name', async () => {
    const { delivery, router } = host();
    const bare = router.deliver(request('typed'));
    delivery.answered(answer('typed', { result: 'acked' }));
    expect(await bare).toEqual({ result: 'acked' });
    const keyed = router.deliver(request('typed', 2));
    delivery.answered(answer('typed', { result: 'acked', key: 'uuid-1' }, 2));
    expect(await keyed).toEqual({ result: 'acked', key: 'uuid-1' });
  });

  test("the daemon's refusal and unknown pass through, and health follows what was last seen", async () => {
    const { delivery, channels, router } = host();
    const [channel] = channels;
    expect(channel?.health()).toMatchObject({ kind: 'mcp-channel', state: 'up' });
    const refused = router.deliver(request('mcp-channel'));
    delivery.answered(answer('mcp-channel', { result: 'refused', reason: 'nobody is listening' }));
    expect(await refused).toEqual({ result: 'refused', reason: 'nobody is listening' });
    expect(channel?.health()).toMatchObject({ state: 'degraded', errorCode: 'refused' });
    const same = router.deliver(request('mcp-channel', 2));
    delivery.answered(answer('mcp-channel', { result: 'unknown', reason: 'claimed, not seen' }, 2));
    expect(await same).toEqual({ result: 'unknown', reason: 'claimed, not seen' });
    expect(channel?.health()).toMatchObject({ state: 'degraded', errorCode: 'unknown' });
    const again = router.deliver(request('mcp-channel', 3));
    delivery.answered(answer('mcp-channel', { result: 'acked' }, 3));
    await again;
    expect(channel?.health()).toMatchObject({ state: 'up' });
    expect(channel?.health().errorCode).toBeUndefined();
  });

  test('no answer in time is UNKNOWN (never refused), and a late answer is ignored', async () => {
    const { clock, delivery, router } = host();
    const sent = router.deliver(request('mcp-channel'));
    await clock.advance(DELIVER_DEADLINE_MS);
    expect(await sent).toEqual({ result: 'unknown', reason: 'the daemon did not answer in time' });
    delivery.answered(answer('mcp-channel', { result: 'acked' }));
    // The next attempt is its own: the late answer did not settle it.
    const next = router.deliver(request('mcp-channel', 2));
    delivery.answered(answer('mcp-channel', { result: 'acked' }, 1));
    delivery.answered(answer('mcp-channel', { result: 'refused', reason: 'x' }, 2));
    expect(await next).toEqual({ result: 'refused', reason: 'x' });
  });

  test('a second answer is ignored, and an answer nobody asked for or that does not parse changes nothing', async () => {
    const { clock, delivery, router } = host();
    const sent = router.deliver(request('typed'));
    for (const body of [
      null,
      { result: 'acked' },
      answer('typed', { result: 'sent' } as never),
      answer('typed', { result: 'acked' }, 9),
      answer('typed', { result: 'acked' }, 1, 'send-1', 'elm'),
      answer('mcp-channel', { result: 'acked' }),
    ])
      delivery.answered(body);
    delivery.answered(answer('typed', { result: 'unknown', reason: 'first' }));
    delivery.answered(answer('typed', { result: 'acked' }));
    expect(await sent).toEqual({ result: 'unknown', reason: 'first' });
    await clock.advance(DELIVER_DEADLINE_MS);
  });

  test('a duplicate delivery of the same attempt announces once and joins the first', async () => {
    const { announced, delivery, router } = host();
    const first = router.deliver(request('typed'));
    const second = router.deliver(request('typed'));
    delivery.answered(answer('typed', { result: 'acked' }));
    expect(await first).toEqual({ result: 'acked' });
    expect(await second).toEqual({ result: 'acked' });
    expect(announced).toHaveLength(1);
  });

  test('an attempt the host could not announce is refused: nothing left', async () => {
    const { announced, router } = host(false);
    expect(await router.deliver(request('typed'))).toEqual({
      result: 'refused',
      reason: 'the host could not announce the send to the daemon',
    });
    expect(announced).toEqual([]);
  });

  test('a ferret that is detached, or a host that stops, leaves what it waits on unknown', async () => {
    const { delivery, router } = host();
    const other = delivery.channels('elm', ['typed'])[0];
    const mine = router.deliver(request('typed'));
    const elms = other?.deliver(request('typed', 1, 'send-9'));
    delivery.release('oak');
    expect(await mine).toEqual({ result: 'unknown', reason: 'the ferret was detached before the daemon answered' });
    delivery.stop();
    expect(await elms).toEqual({ result: 'unknown', reason: 'the host stopped before the daemon answered' });
    delivery.stop();
  });

  test('no second channel is tried by itself: the router sends by the kind the attempt names', async () => {
    const { announced, delivery, channels, router } = host();
    expect(channels.map(channel => channel.kind)).toEqual(['mcp-channel', 'typed']);
    const sent = router.deliver(request('mcp-channel'));
    delivery.stop();
    expect(await sent).toMatchObject({ result: 'unknown' });
    expect(announced.map(event => event.channel)).toEqual(['mcp-channel']);
  });

  test('a channel the ferret lacks provably sent nothing and announces nothing', async () => {
    const { announced, delivery } = host();
    const router = routeChannels(delivery.channels('oak', ['typed']));
    expect(await router.deliver(request('mcp-channel'))).toEqual({
      result: 'refused',
      reason: 'this ferret has no mcp-channel channel',
    });
    expect(announced).toEqual([]);
  });
});
