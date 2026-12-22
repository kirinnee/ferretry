/** Real SQLite: a line the log cannot store becomes ONE gap in its place, and the ferret goes on (never a retry for ever). */
import { expect, test } from 'bun:test';
import type { UnifiedRecord } from '../../../contract/index.ts';
import { createTailRuntime } from '../../../daemon/lib/tail/runtime.ts';
import { ids, subject, user } from '../../unit/daemon/tail/receipt-support.ts';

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
