import { expect, test } from 'bun:test';
import type { FerretTailView, SendProof, TailEvent, TailRecord } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { NativeProofs } from '../../../daemon/lib/attempts/native-proofs.ts';
import { rig, flush } from './support.ts';

const at = instantFromEpochMs(1800000000000);
const record = (recordId = 'invented-record', key: string | null = 'invented-send'): TailRecord => ({
  recordId,
  version: { epoch: 1, seq: 1 },
  kind: 'user',
  at,
  ...(key === null ? {} : { sent: { key, via: 'transcript' } }),
});
function world(initial: readonly TailRecord[] = []) {
  let rows = [...initial];
  const listeners = new Set<(event: TailEvent) => void>();
  const view: FerretTailView = {
    all: () => rows,
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const upstream = rig();
  upstream.ledger.dispose();
  const proofs = new NativeProofs(view, upstream.port);
  return {
    upstream,
    proofs,
    followers: () => listeners.size,
    push: (row: TailRecord) => {
      rows.push(row);
      for (const listener of listeners) listener({ type: 'record', record: row });
    },
    reset: () => {
      rows = [];
      for (const listener of listeners) listener({ type: 'reset', epoch: 2 });
    },
  };
}

test('recovery uses stored sent despite missing, masked, clipped or source-less words', async () => {
  for (const extra of [{}, { text: '[masked]' }, { text: 'short', clipped: 9999 }]) {
    const row = { ...record(), ...extra };
    const w = world([row]);
    expect(w.followers()).toBe(1);
    expect(
      await w.proofs.look({
        sendId: 'invented-send',
        text: 'Original invented words.',
        attempt: {
          n: 1,
          channel: 'mcp-channel',
          phase: 'handed',
          at,
        },
      }),
    ).toEqual({
      kind: 'found',
      key: 'invented-send',
      proof: { key: 'invented-send', recordId: row.recordId, via: 'transcript' },
    });
    w.proofs.dispose();
    expect(w.followers()).toBe(0);
  }
});

test('a stored row with no sent is honestly unknown; matching text or a matching record id supplies no native proof', async () => {
  const w = world([{ ...record('invented-send', null), text: 'Original invented words.' }]);
  const heard: SendProof[] = [];
  w.proofs.port.onProof(proof => {
    heard.push(proof);
  });
  expect(heard).toEqual([]);
  expect(
    await w.proofs.look({
      sendId: 'invented-send',
      text: 'Original invented words.',
      attempt: {
        n: 1,
        channel: 'mcp-channel',
        phase: 'handed',
        at,
      },
    }),
  ).toEqual({ kind: 'unknown' });
  w.proofs.dispose();
});

test('an app-server proof needs its saved exact key and never treats its send id as a guessed key', async () => {
  const w = world([record('invented-record', 'invented-protocol-key')]);
  const attempt = { n: 1, channel: 'app-server' as const, phase: 'acked' as const, at };
  expect(await w.proofs.look({ sendId: 'invented-send', text: '', attempt })).toEqual({ kind: 'unknown' });
  expect(
    await w.proofs.look({ sendId: 'invented-send', text: '', attempt: { ...attempt, key: 'invented-protocol-key' } }),
  ).toMatchObject({ kind: 'found', key: 'invented-protocol-key' });
  w.proofs.dispose();
});

test('a proof in a later batch remains usable in this process, but is not manufactured on restart', async () => {
  const row = record('invented-record', null);
  const w = world([row]);
  const proof: SendProof = { key: 'invented-send', recordId: row.recordId, via: 'protocol-echo' };
  w.upstream.port.proof(proof);
  const query = {
    sendId: 'invented-send',
    text: '',
    attempt: { n: 1, channel: 'mcp-channel' as const, phase: 'handed' as const, at },
  };
  expect(await w.proofs.look(query)).toMatchObject({ kind: 'found', proof });
  w.proofs.dispose();
  const restart = world([row]);
  expect(await restart.proofs.look(query)).toEqual({ kind: 'unknown' });
  restart.proofs.dispose();
});

test('two canonical records carrying one key are both replayed, while listener cancellation stops future events', () => {
  const w = world([record('invented-a'), record('invented-b')]);
  const heard: SendProof[] = [];
  const cancel = w.proofs.port.onProof(proof => {
    heard.push(proof);
  });
  expect(heard.map(proof => proof.recordId)).toEqual(['invented-a', 'invented-b']);
  cancel();
  w.push(record('invented-c'));
  expect(heard).toHaveLength(2);
  w.proofs.dispose();
});

test('the composed ledger consumes the exact native receipt once before or after its acknowledgement', async () => {
  for (const beforeAck of [true, false]) {
    const w = world();
    const ledger = rig({ port: w.proofs.port, evidence: w.proofs, texts: { textOf: () => undefined } });
    await ledger.ledger.send({ sendId: 'invented-send', text: 'Original invented words.', order: ['mcp-channel'] });
    const sent = w.upstream.port.requests[0]!;
    if (beforeAck) w.push({ ...record(), clipped: 999, text: 'short' });
    w.upstream.port.settle(sent, { result: 'acked', key: 'invented-send' });
    if (!beforeAck) w.push({ ...record(), text: '[masked]' });
    await flush();
    expect((await ledger.ledger.status('invented-send'))?.state).toBe('proven');
    w.upstream.port.proof({ key: 'invented-send', recordId: 'invented-record', via: 'transcript' });
    await flush();
    expect(w.upstream.port.requests).toHaveLength(1);
    ledger.ledger.dispose();
    w.proofs.dispose();
  }
});

test('reset cannot turn missing native evidence into absence and stopping ends both subscriptions', async () => {
  const w = world([record()]);
  w.reset();
  expect(
    await w.proofs.look({
      sendId: 'invented-send',
      text: '',
      attempt: { n: 1, channel: 'mcp-channel', phase: 'handed', at },
    }),
  ).toEqual({ kind: 'unknown' });
  w.proofs.dispose();
  expect(w.upstream.port.listeners()).toBe(0);
  expect(w.followers()).toBe(0);
});
