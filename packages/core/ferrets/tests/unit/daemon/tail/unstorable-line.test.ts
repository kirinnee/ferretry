/** Over the unit tier's in-memory SQLite: a line the log cannot store becomes ONE gap in its place, and the ferret goes on (never a retry for ever). */
import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import type { UnifiedRecord } from '../../../../contract/index.ts';
import { LANE_LIMITS } from '../../../../daemon/lib/tail/lanes.ts';
import { createTailRuntime } from '../../../../daemon/lib/tail/runtime.ts';
import { ids, subject, user } from './receipt-support.ts';

const poisoned: UnifiedRecord = { ...user(9), text: 'POISON' };

test('an unstorable line is ONE gap row, the next ordinary line is stored, and a restart adds neither a row nor a second gap', async () => {
  let records: UnifiedRecord[] = [poisoned];
  const rig = subject(() => ({ records, proofs: [] }));
  rig.lose.poison = 'POISON';
  const input = { input: { source: 'protocol' as const, events: [] } };
  try {
    const first = await createTailRuntime<never>(rig.deps).ingest(input);
    expect(first).toMatchObject({ ok: true, value: { stored: 1, gaps: 1 } });
    expect(ids(rig, 'u')).toEqual([]);
    expect(ids(rig, 'gap:')).toHaveLength(1);

    records = [user(2)];
    expect(await createTailRuntime<never>({ ...rig.deps, boot: 'second' }).ingest(input)).toMatchObject({
      ok: true,
      value: { stored: 1 },
    });
    expect(ids(rig, 'u')).toEqual(['u2']);

    await rig.restart();
    records = [poisoned, user(2)];
    const again = await createTailRuntime<never>({ ...rig.deps, boot: 'third' }).ingest(input);
    expect(again).toMatchObject({ ok: true, value: { stored: 0, duplicates: 2, gaps: 1 } });
    expect(ids(rig, 'gap:')).toHaveLength(1);
    expect(ids(rig, 'u')).toEqual(['u2']);
  } finally {
    rig.db.raw.close();
  }
});

test('an unstorable line does not hold back its neighbours of the same input', async () => {
  const rig = subject(() => ({ records: [user(1), poisoned, user(3)], proofs: [] }));
  rig.lose.poison = 'POISON';
  const input = { input: { source: 'protocol' as const, events: [] } };
  try {
    expect(await createTailRuntime<never>(rig.deps).ingest(input)).toMatchObject({ ok: true, value: { gaps: 1 } });
    expect(ids(rig, 'u')).toEqual(['u1', 'u3']);
    expect(ids(rig, 'gap:')).toHaveLength(1);
  } finally {
    rig.db.raw.close();
  }
});

test('the gap in an unstorable line’s place is refused, throws, or outlives the deadline: no progress is saved, and the next try stores ONE gap', async () => {
  const rig = subject(() => ({ records: [poisoned], proofs: [] }));
  rig.lose.poison = 'POISON';
  const append = rig.deps.log.append;
  let gap: 'refused' | 'throws' | 'late' | 'stored' = 'refused';
  rig.deps.log.append = async (entry, group) => {
    if (!entry.recordId.startsWith('gap:') || gap === 'stored') return append(entry, group);
    if (gap === 'throws') throw new Error('gap write failed');
    if (gap === 'refused') return err({ kind: 'failed', message: 'gap unavailable' });
    // The row is really stored, but its answer comes after the ingest is over.
    const answer = await append(entry, group);
    await rig.time.advance(LANE_LIMITS.translate.deadlineMs);
    return answer;
  };
  const runtime = createTailRuntime<never>(rig.deps);
  const input = { input: { source: 'protocol' as const, events: [] } };
  try {
    for (const how of ['refused', 'throws'] as const) {
      gap = how;
      expect(await runtime.ingest(input)).toMatchObject({ ok: false, error: { kind: 'log' } });
      expect(ids(rig, 'gap:')).toEqual([]);
      expect(runtime.cursor('protocol')).toBeUndefined();
    }
    gap = 'late';
    expect(await runtime.ingest(input)).toEqual({ ok: false, error: { kind: 'timeout', lane: 'translate' } });
    expect(runtime.cursor('protocol')).toBeUndefined();
    gap = 'stored';
    expect(await runtime.ingest(input)).toMatchObject({ ok: true, value: { stored: 0, duplicates: 1, gaps: 1 } });
    expect(ids(rig, 'gap:')).toHaveLength(1);
    expect(runtime.cursor('protocol')).toBe('position');
  } finally {
    rig.db.raw.close();
  }
});
