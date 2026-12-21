import { expect, test } from 'bun:test';
import type { TailRecord, TailEvent, SendProof } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { TypedProofs } from '../../../daemon/lib/attempts/typed-proofs.ts';
import { rig } from './support.ts';

const record = (patch: Partial<TailRecord> = {}): TailRecord => ({
  recordId: 'invented-record',
  version: { epoch: 1, seq: 1 },
  kind: 'user',
  text: 'Invented complete words.',
  at: instantFromEpochMs(1_800_000_000_000),
  source: { via: 'transcript', identity: '0123456789abcdef', offset: 42, length: 123 },
  ...patch,
});
function world(initial: TailRecord[] = []) {
  const upstream = rig();
  upstream.ledger.dispose();
  const rows = [...initial];
  const listeners = new Set<(event: TailEvent) => void>();
  const aliases: SendProof[] = [];
  let gaps = 0;
  const proofs = new TypedProofs(
    {
      all: () => rows,
      subscribe: listener => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    upstream.port,
    proof => {
      aliases.push(proof);
    },
    () => {
      gaps += 1;
    },
  );
  const seen: SendProof[] = [];
  const stop = proofs.port.onProof(proof => {
    seen.push(proof);
  });
  return {
    proofs,
    seen,
    aliases,
    upstream,
    listeners,
    gaps: () => gaps,
    push: (row: TailRecord) => {
      rows.push(row);
      for (const listener of listeners) listener({ type: 'record', record: row });
    },
    reset: () => {
      rows.length = 0;
      for (const listener of listeners) listener({ type: 'reset', epoch: 2 });
    },
    stop,
  };
}

test('only a complete USER supplies words, its own time and its exact source position, without a guessed launch identity', () => {
  const w = world([record()]);
  try {
    expect(w.seen).toEqual([{ key: 'invented-record', recordId: 'invented-record', via: 'transcript' }]);
    expect(w.proofs.textOf('invented-record')).toBe('Invented complete words.');
    expect(w.proofs.sourceOf('invented-record')).toEqual({
      processId: '0123456789abcdef',
      position: 42,
      at: record().at,
    });
    expect(w.aliases).toEqual([]);
    expect(w.proofs.native.aliases('invented-record')).toEqual([]);
  } finally {
    w.proofs.dispose();
  }
});

for (const patch of [
  { kind: 'assistant-text' },
  { kind: 'note' },
  { text: undefined },
  { at: undefined },
  { at: 'invented-invalid-time' },
  { clipped: 200 },
  { source: undefined },
  { source: { via: 'transcript', offset: 42, length: 123 } },
  { source: { via: 'transcript', identity: 'i:12:34', offset: 42, length: 123 } },
  { source: { via: 'transcript', identity: 'ABCDEF0123456789', offset: 42, length: 123 } },
] as readonly Partial<TailRecord>[])
  test(`an incomplete or foreign record never supplies word proof: ${JSON.stringify(patch)}`, () => {
    const w = world([record(patch)]);
    try {
      expect(w.seen).toEqual([]);
      expect(w.proofs.textOf('invented-record')).toBeUndefined();
      expect(w.proofs.sourceOf('invented-record')).toBeUndefined();
    } finally {
      w.proofs.dispose();
    }
  });

test('clipped text still carries its exact native key, but never words or a word-derived alias', () => {
  const w = world([record({ clipped: 200, sent: { key: 'invented-native-key', via: 'transcript' } })]);
  try {
    expect(w.seen).toEqual([{ key: 'invented-native-key', recordId: 'invented-record', via: 'transcript' }]);
    expect(w.proofs.textOf('invented-record')).toBeUndefined();
    expect(w.proofs.native.aliases('invented-record')).toEqual(['invented-native-key']);
  } finally {
    w.proofs.dispose();
  }
});

test('live rows supply word proof while source gaps and resets signal doubt; disposal ends both follows', () => {
  const w = world();
  w.push(record());
  expect(w.seen).toHaveLength(1);
  w.push(record({ recordId: 'gap:invented-reason:invented-anchor', kind: 'turn', text: '[masked]' }));
  expect(w.gaps()).toBe(1);
  w.reset();
  expect(w.gaps()).toBe(2);
  expect(w.proofs.textOf('invented-record')).toBeUndefined();
  w.stop();
  w.push(record({ recordId: 'invented-later' }));
  expect(w.seen).toHaveLength(1);
  w.proofs.dispose();
  expect(w.listeners.size).toBe(0);
  expect(w.upstream.port.listeners()).toBe(0);
  expect(w.proofs.sourceOf('invented-later')).toBeUndefined();
  expect(typeof w.proofs.port.onProof(() => {})).toBe('function');
});
