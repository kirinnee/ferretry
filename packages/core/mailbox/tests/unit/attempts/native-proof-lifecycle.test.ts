import { expect, test } from 'bun:test';
import type { FerretTailView, TailRecord } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { NativeProofs } from '../../../daemon/lib/attempts/native-proofs.ts';
import { rig } from './support.ts';

const at = instantFromEpochMs(1800000000000);
const request = {
  sendId: 'invented-send',
  text: 'Invented words.',
  attempt: { n: 1, channel: 'mcp-channel' as const, phase: 'handed' as const, at },
};
const view = (rows: readonly TailRecord[] = []): FerretTailView => ({ all: () => rows, subscribe: () => () => {} });

test('native subscribers are isolated, cancellation removes upstream listeners, and a stopped follower grants nothing', async () => {
  const upstream = rig();
  upstream.ledger.dispose();
  const follower = new NativeProofs(view(), upstream.port);
  follower.port.onProof(() => {
    throw new Error('invented broken consumer');
  });
  const heard: string[] = [];
  const cancelProof = follower.port.onProof(proof => {
    heard.push(proof.recordId);
  });
  const cancelSettled = follower.port.onSettled(answer => {
    heard.push(answer.result.result);
  });
  upstream.port.proof({ key: 'invented-key', recordId: 'invented-record', via: 'transcript' });
  upstream.port.settle(request, { result: 'acked' });
  expect(heard).toEqual(['invented-record', 'acked']);
  expect(follower.aliases('invented-record')).toEqual(['invented-key']);
  cancelProof();
  cancelSettled();
  upstream.port.settle(request, { result: 'acked' });
  expect(heard).toHaveLength(2);
  follower.dispose();
  follower.port.onProof(() => {
    throw new Error('must not replay after stop');
  })();
  follower.port.onSettled(() => {
    throw new Error('must not listen after stop');
  })();
  await expect(follower.port.deliver(request)).rejects.toThrow('stopped');
  expect(upstream.port.listeners()).toBe(0);
});

test('native receipt memory is bounded and an evicted receipt becomes unknown rather than absent', async () => {
  const rows: TailRecord[] = Array.from({ length: 1025 }, (_, index) => ({
    recordId: `invented-record-${index}`,
    kind: 'user',
    version: { epoch: 1, seq: index + 1 },
    sent: { key: `invented-key-${index}`, via: 'transcript' },
  }));
  const upstream = rig();
  upstream.ledger.dispose();
  const follower = new NativeProofs(view(rows), upstream.port);
  expect(
    await follower.look({
      sendId: request.sendId,
      attempt: { ...request.attempt, key: 'invented-key-0' },
      text: request.text,
    }),
  ).toEqual({ kind: 'unknown' });
  expect(
    await follower.look({
      sendId: request.sendId,
      attempt: { ...request.attempt, key: 'invented-key-1024' },
      text: request.text,
    }),
  ).toMatchObject({ kind: 'found' });
  follower.dispose();
});
