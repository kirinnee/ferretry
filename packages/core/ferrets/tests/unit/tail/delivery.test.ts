import { describe, expect, test } from 'bun:test';
import type { BusPayload, BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import type { AttemptResult, DeliverEventWire, TailDelivery, TailDeliveryRequest } from '../../../contract/index.ts';
import { DELIVERY_MEMORY, createTailDeliveryListener } from '../../../tail/lib/delivery.ts';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { settle } from './support.ts';

const event = (n = 1, sendId = 's1', channel: DeliverEventWire['channel'] = 'mcp-channel'): DeliverEventWire => ({
  ferretId: 'oak',
  sendId,
  n,
  channel,
  text: 'hello',
});

/** A Tail host link: events the host announces, calls the daemon makes. */
function link() {
  const listeners = new Set<(body: BusPayload) => void>();
  const calls: { method: string; body: unknown }[] = [];
  const peer = {
    onEvent: (_topic: string, listener: (body: BusPayload) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    call: async (_id: BusRequestId, method: string, body: unknown) => {
      calls.push({ method, body });
      return { ok: true, value: null };
    },
  } as unknown as BusPeer<TailsApi>;
  return {
    peer,
    calls,
    listeners,
    announce: (body: unknown) => {
      for (const listener of listeners) listener(body as BusPayload);
    },
  };
}
let ids = 0;
const nextId = (): BusRequestId => {
  ids += 1;
  return `d-${ids}` as BusRequestId;
};
const make = () => createTailDeliveryListener({ newId: nextId });
const delivered = (calls: { method: string; body: unknown }[]) =>
  calls.filter(call => call.method === 'tails.delivered').map(call => (call.body as { result: AttemptResult }).result);

describe('the daemon side of a tail send', () => {
  test('an announced attempt goes to the registered delivery, and the answer goes back to the host', async () => {
    const { peer, calls, announce } = link();
    const listener = make();
    const seen: TailDeliveryRequest[] = [];
    listener.register({
      deliver: async request => {
        seen.push(request);
        return { result: 'acked' };
      },
    });
    listener.onState('up', () => peer);
    announce(event());
    await settle();
    expect(seen).toEqual([{ ferretId: 'oak', sendId: 's1', n: 1, channel: 'mcp-channel', text: 'hello' }]);
    expect(calls).toEqual([
      {
        method: 'tails.delivered',
        body: { ferretId: 'oak', sendId: 's1', n: 1, channel: 'mcp-channel', result: { result: 'acked' } },
      },
    ]);
  });

  test('with no delivery registered the attempt is refused: nothing left', async () => {
    const { peer, calls, announce } = link();
    const listener = make();
    listener.onState('up', () => peer);
    announce(event());
    await settle();
    expect(delivered(calls)).toEqual([{ result: 'refused', reason: 'nothing on this daemon sends for the Tail host' }]);
  });

  test('a delivery that throws is unknown, never refused', async () => {
    const { peer, calls, announce } = link();
    const listener = make();
    listener.register({ deliver: () => Promise.reject(new Error('boom')) });
    listener.onState('up', () => peer);
    announce(event());
    await settle();
    expect(delivered(calls)).toEqual([{ result: 'unknown', reason: 'the daemon could not tell what the channel did' }]);
  });

  test('a repeat while it runs joins it, and a repeat after it answered gets the FIRST answer: one delivery', async () => {
    const { peer, calls, announce } = link();
    const listener = make();
    let runs = 0;
    let release: (() => void) | undefined;
    listener.register({
      deliver: async () => {
        runs += 1;
        await new Promise<void>(resolve => (release = resolve));
        return runs === 1 ? { result: 'acked' } : { result: 'refused', reason: 'second' };
      },
    });
    listener.onState('up', () => peer);
    announce(event());
    announce(event());
    await settle();
    release?.();
    await settle();
    announce(event());
    await settle();
    expect(runs).toBe(1);
    expect(delivered(calls)).toEqual([{ result: 'acked' }, { result: 'acked' }, { result: 'acked' }]);
  });

  test('a body that does not parse is ignored, and distinct attempts are distinct deliveries', async () => {
    const { peer, calls, announce } = link();
    const listener = make();
    const seen: string[] = [];
    listener.register({
      deliver: async request => {
        seen.push(`${request.n}${request.channel}`);
        return { result: 'acked' };
      },
    });
    listener.onState('up', () => peer);
    announce({ ferretId: 'oak' });
    announce(null);
    announce(event(1, 's1', 'mcp-channel'));
    announce(event(2, 's1', 'typed'));
    announce(event(1, 's2', 'mcp-channel'));
    await settle();
    expect(seen).toEqual(['1mcp-channel', '2typed', '1mcp-channel']);
    expect(calls).toHaveLength(3);
  });

  test('it listens only while the host is up, and never twice on one link', async () => {
    const { peer, listeners, calls, announce } = link();
    const listener = make();
    listener.register({ deliver: async () => ({ result: 'acked' }) });
    listener.onState('up', () => peer);
    listener.onState('up', () => peer);
    expect(listeners.size).toBe(1);
    listener.onState('down' as never, () => peer);
    expect(listeners.size).toBe(0);
    announce(event());
    await settle();
    expect(calls).toEqual([]);
    listener.onState('up', () => peer);
    listener.stop();
    listener.stop();
    expect(listeners.size).toBe(0);
  });

  test('a registration ends with its own cancel only, and the latest one stands', async () => {
    const { peer, calls, announce } = link();
    const listener = make();
    const first: TailDelivery = { deliver: async () => ({ result: 'acked' }) };
    const second: TailDelivery = { deliver: async () => ({ result: 'unknown', reason: 'second' }) };
    const cancelFirst = listener.register(first);
    const cancelSecond = listener.register(second);
    cancelFirst();
    listener.onState('up', () => peer);
    announce(event(1));
    await settle();
    cancelSecond();
    announce(event(2));
    await settle();
    expect(delivered(calls)).toEqual([
      { result: 'unknown', reason: 'second' },
      { result: 'refused', reason: 'nothing on this daemon sends for the Tail host' },
    ]);
  });

  test('its memory is bounded: the oldest answered attempts are forgotten, so an old one may run again', async () => {
    const { peer, announce } = link();
    const listener = make();
    let runs = 0;
    listener.register({
      deliver: async () => {
        runs += 1;
        return { result: 'acked' };
      },
    });
    listener.onState('up', () => peer);
    for (let n = 1; n <= DELIVERY_MEMORY + 2; n += 1) {
      announce(event(n));
      await settle();
    }
    expect(runs).toBe(DELIVERY_MEMORY + 2);
    announce(event(1));
    await settle();
    expect(runs).toBe(DELIVERY_MEMORY + 3);
    announce(event(DELIVERY_MEMORY + 2));
    await settle();
    expect(runs).toBe(DELIVERY_MEMORY + 3);
  });
});
