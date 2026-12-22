/**
 * Real SQLite: a store that hiccups (its call throws, or its reply is lost and the next read throws) is RETRIED, never turned into a
 * gap. After the store recovers the good line and its proof are there once, and no gap row was written.
 */
import { expect, test } from 'bun:test';
import type { SendProof } from '../../../contract/index.ts';
import { createTailRuntime } from '../../../daemon/lib/tail/runtime.ts';
import { ids, proofOf, subject, user } from '../../unit/daemon/tail/receipt-support.ts';

const input = { input: { source: 'protocol' as const, events: [] } };
const gapsOf = (rig: ReturnType<typeof subject>) => ids(rig, 'gap:');

test('a store that throws twice on a good line: two failed ingests, then the line and its proof once, and no gap', async () => {
  const rig = subject(() => ({ records: [user(1)], proofs: [proofOf(1)] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  try {
    rig.lose.throwMutate = 2;
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect(ids(rig, 'u')).toEqual([]);
    expect(gapsOf(rig)).toEqual([]);
    expect(await runtime.ingest(input)).toMatchObject({ ok: true, value: { stored: 1, proofs: 1 } });
    expect(ids(rig, 'u')).toEqual(['u1']);
    expect(heard).toEqual([proofOf(1)]);
    expect(gapsOf(rig)).toEqual([]);
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(heard).toHaveLength(1);
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
  } finally {
    rig.db.raw.close();
  }
});

test('a commit whose reply is lost, then a head read that throws twice: the row and its proof once, and no gap', async () => {
  const rig = subject(() => ({ records: [user(1)], proofs: [proofOf(1)] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  try {
    rig.lose.replies = 1;
    rig.lose.throwRead = 2;
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect(gapsOf(rig)).toEqual([]);
    expect(await runtime.ingest(input)).toMatchObject({ ok: true, value: { proofs: 1 } });
    expect(ids(rig, 'u')).toEqual(['u1']);
    expect(heard).toEqual([proofOf(1)]);
    expect(gapsOf(rig)).toEqual([]);
  } finally {
    rig.db.raw.close();
  }
});
