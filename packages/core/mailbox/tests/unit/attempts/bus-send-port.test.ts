import { describe, expect, test } from 'bun:test';
import type { AttemptSettled, DeliverRequest, SendProof } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  busSendPort,
  type SendBus,
  type SendBusAnswer,
  type SendWireRequest,
} from '../../../daemon/lib/attempts/index.ts';

const request: DeliverRequest = {
  sendId: 's1',
  text: 'words',
  attempt: { n: 2, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1_000) },
};

function bus(answer: SendBusAnswer = { ok: true }) {
  const calls: { id: string; body: SendWireRequest }[] = [];
  const settled = new Set<(body: unknown) => void>();
  const proofs = new Set<(body: unknown) => void>();
  const wire: SendBus = {
    send: (id, body) => {
      calls.push({ id, body });
      return Promise.resolve(answer);
    },
    onSettled: listener => {
      settled.add(listener);
      return () => void settled.delete(listener);
    },
    onProof: listener => {
      proofs.add(listener);
      return () => void proofs.delete(listener);
    },
  };
  return {
    wire,
    calls,
    settle: (body: unknown) => {
      for (const listener of settled) listener(body);
    },
    proof: (body: unknown) => {
      for (const listener of proofs) listener(body);
    },
    listeners: () => settled.size + proofs.size,
  };
}

describe('busSendPort', () => {
  test('hands an attempt over under an id that names the send and the attempt, so a repeat is one call', async () => {
    const world = bus();
    await busSendPort(world.wire, 'oak').deliver(request);
    expect(world.calls).toEqual([
      { id: 's1#2', body: { ferretId: 'oak', sendId: 's1', attempt: request.attempt, text: 'words' } },
    ]);
  });

  test('a host that did not take the attempt is a failed hand-over, which the ledger answers with evidence', async () => {
    const world = bus({ ok: false });
    await expect(busSendPort(world.wire, 'oak').deliver(request)).rejects.toThrow('did not take');
  });

  test("passes on this ferret's settled answers, each shape of result, and nothing of another ferret", () => {
    const world = bus();
    const heard: AttemptSettled[] = [];
    busSendPort(world.wire, 'oak').onSettled(settled => heard.push(settled));
    world.settle({ ferretId: 'oak', sendId: 's1', n: 1, result: { result: 'acked', key: 'k' } });
    world.settle({ ferretId: 'oak', sendId: 's2', n: 1, result: { result: 'refused', reason: 'no' } });
    world.settle({ ferretId: 'oak', sendId: 's3', n: 3, result: { result: 'unknown', reason: '?' } });
    world.settle({ ferretId: 'elm', sendId: 's4', n: 1, result: { result: 'acked' } });
    expect(heard).toEqual([
      { sendId: 's1', n: 1, result: { result: 'acked', key: 'k' } },
      { sendId: 's2', n: 1, result: { result: 'refused', reason: 'no' } },
      { sendId: 's3', n: 3, result: { result: 'unknown', reason: '?' } },
    ]);
  });

  test('drops a settled body that does not fit its schema, never half-read', () => {
    const world = bus();
    const heard: AttemptSettled[] = [];
    busSendPort(world.wire, 'oak').onSettled(settled => heard.push(settled));
    for (const body of [
      null,
      'x',
      {},
      { ferretId: 'oak', sendId: 's', n: 0, result: { result: 'acked' } },
      { ferretId: 'oak', sendId: 's', n: 1, result: { result: 'lost' } },
    ])
      world.settle(body);
    expect(heard).toEqual([]);
  });

  test("passes on this ferret's proofs and drops another ferret's and malformed ones", () => {
    const world = bus();
    const heard: SendProof[] = [];
    busSendPort(world.wire, 'oak').onProof(proof => heard.push(proof));
    world.proof({ ferretId: 'oak', key: 'k1', recordId: 'r1', via: 'transcript' });
    world.proof({ ferretId: 'elm', key: 'k2', recordId: 'r2', via: 'transcript' });
    world.proof({ ferretId: 'oak', key: 'k3', recordId: 'r3', via: 'smoke-signal' });
    expect(heard).toEqual([{ key: 'k1', recordId: 'r1', via: 'transcript' }]);
  });

  test('stops listening when asked', () => {
    const world = bus();
    const port = busSendPort(world.wire, 'oak');
    const stops = [port.onSettled(() => undefined), port.onProof(() => undefined)];
    expect(world.listeners()).toBe(2);
    for (const stop of stops) stop();
    expect(world.listeners()).toBe(0);
  });
});
