import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import type { SendProof } from '../../../../contract/index.ts';
import { createTailRuntime } from '../../../../daemon/lib/tail/runtime.ts';
import { subject, user, proofOf, ids } from './receipt-support.ts';

test('a changed conflicting row keeps its original proof and body; a refused gap cannot save the checkpoint', async () => {
  let text = 'say 1';
  const rig = subject(() => ({ records: [{ ...user(1), text }], proofs: [proofOf(1)] }));
  const append = rig.deps.log.append;
  let refuseGap = false;
  let throwGap = false;
  rig.deps.log.append = (entry, group) => {
    if (throwGap && entry.recordId.startsWith('gap:')) throw new Error('gap write failed');
    return refuseGap && entry.recordId.startsWith('gap:')
      ? Promise.resolve(err({ kind: 'failed', message: 'gap unavailable' }))
      : append(entry, group);
  };
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  const input = { input: { source: 'protocol' as const, events: [] } };
  try {
    rig.lose.checkpoints = 1;
    expect((await runtime.ingest(input)).ok).toBe(false);
    text = 'a longer replacement';
    refuseGap = true;
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect(runtime.cursor('protocol')).toBeUndefined();
    expect(heard).toEqual([]);
    refuseGap = false;
    throwGap = true;
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect(heard).toEqual([]);
    throwGap = false;
    rig.lose.checkpoints = 1;
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect(ids(rig, 'gap:')).toHaveLength(1);
    expect(await runtime.ingest(input)).toMatchObject({ ok: true, value: { gaps: 1, proofs: 1 } });
    expect(heard).toEqual([proofOf(1)]);
    expect(ids(rig, 'gap:')).toHaveLength(1);
    expect(ids(rig, 'u')).toEqual(['u1']);
  } finally {
    rig.db.raw.close();
  }
});

test('an empty retry cannot checkpoint while a committed gap head is unknown', async () => {
  let gap = true;
  const rig = subject(() => ({ gaps: gap ? [{ reason: 'too-large' as const }] : [] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const fresh = (reader: string) => ({ input: { source: 'protocol' as const, events: [], reader }, cursor: '' });
  try {
    rig.lose.replies = 1;
    rig.lose.heads = 2;
    expect((await runtime.ingest(fresh('B'))).ok).toBe(false);
    gap = false;
    expect((await runtime.ingest(fresh('B'))).ok).toBe(false);
    expect(runtime.reader('protocol')).toBeUndefined();
    expect((await runtime.ingest(fresh('B'))).ok).toBe(true);
    gap = true;
    expect((await runtime.ingest(fresh('C'))).ok).toBe(true);
    expect(ids(rig, 'gap:')).toHaveLength(2);
  } finally {
    rig.db.raw.close();
  }
});
