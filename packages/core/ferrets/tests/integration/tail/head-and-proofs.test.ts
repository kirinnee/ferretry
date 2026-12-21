/** Real SQLite regressions for receipt recovery, proof delivery and gap head fencing. */
import { expect, test } from 'bun:test';
import type { SendProof } from '../../../contract/index.ts';
import { createTailRuntime } from '../../../daemon/lib/tail/runtime.ts';
import { BATCH_LIMITS } from '../../../daemon/lib/tail-log/writer.ts';
import { until } from '../../unit/daemon/tail-log/support.ts';
import { subject, user, proofOf, ids } from '../../unit/daemon/tail/receipt-support.ts';

test('a rebuilt writer recovers an owed proof in a different batch and never emits it again after checkpoint', async () => {
  let rows = [1];
  const rig = subject(() => ({ records: rows.map(user), proofs: rows.map(proofOf) }), BATCH_LIMITS);
  const input = { input: { source: 'protocol' as const, events: [] } };
  const heard: SendProof[] = [];
  const first = createTailRuntime<never>(rig.deps);
  first.onProof(proof => heard.push(proof));
  try {
    rig.lose.checkpoints = 1;
    expect((await until(rig.time, first.ingest(input))).ok).toBe(false);
    expect(heard).toEqual([]);
    expect(ids(rig, 'u')).toEqual(['u1']);
    expect(rig.db.raw.query('SELECT record_id FROM tail_pending').all()).toEqual([{ record_id: 'u1' }]);

    await rig.restart();
    rows = [1, 2];
    const rebuilt = createTailRuntime<never>({ ...rig.deps, boot: 'second' });
    rebuilt.onProof(proof => heard.push(proof));
    expect(await until(rig.time, rebuilt.ingest(input))).toMatchObject({
      ok: true,
      value: { stored: 1, duplicates: 1, proofs: 2 },
    });
    expect(heard).toEqual([proofOf(1), proofOf(2)]);
    expect(ids(rig, 'u')).toEqual(['u1', 'u2']);
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });

    await rig.restart();
    rows = [1];
    const third = createTailRuntime<never>({ ...rig.deps, boot: 'third' });
    third.onProof(proof => heard.push(proof));
    expect(await until(rig.time, third.ingest(input))).toMatchObject({
      ok: true,
      value: { stored: 0, duplicates: 1, proofs: 0 },
    });
    expect(heard).toEqual([proofOf(1), proofOf(2)]);
  } finally {
    await rig.restart();
    rig.db.raw.close();
  }
});

test('a committed incident whose reply was lost leaves the head current: the next incident is a second gap row', async () => {
  const rig = subject(() => ({ gaps: [{ reason: 'source-rotated' as const }] }));
  const runtime = createTailRuntime<never>(rig.deps);
  rig.lose.replies = 1;
  const input = { input: { source: 'protocol' as const, events: [], incident: true as const } };
  expect((await runtime.ingest(input)).ok).toBe(true);
  expect(ids(rig, 'gap:')).toHaveLength(1);
  // No row of any other kind came between: the head is the only thing that tells the two incidents apart.
  expect((await runtime.ingest(input)).ok).toBe(true);
  expect(ids(rig, 'gap:')).toHaveLength(2);
  expect(new Set(ids(rig, 'gap:')).size).toBe(2);
  rig.db.raw.close();
});

test('257 user rows with proofs and a refused checkpoint: the retry tells all 257', async () => {
  const rows = Array.from({ length: 257 }, (_, n) => n);
  const rig = subject(() => ({ records: rows.map(user), proofs: rows.map(proofOf) }));
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  rig.lose.checkpoints = 1;
  const input = { input: { source: 'protocol' as const, events: [] } };
  expect((await runtime.ingest(input)).ok).toBe(false);
  expect(heard).toHaveLength(0);
  const second = await runtime.ingest(input);
  expect(second).toMatchObject({ ok: true, value: { proofs: 257 } });
  expect(new Set(heard.map(proof => proof.recordId)).size).toBe(257);
  rig.db.raw.close();
});

test('a runtime rebuilt after a refused checkpoint still tells the proof', async () => {
  const rig = subject(() => ({ records: [user(1)], proofs: [proofOf(1)] }));
  const input = { input: { source: 'protocol' as const, events: [] } };
  const first = createTailRuntime<never>(rig.deps);
  rig.lose.checkpoints = 1;
  expect((await first.ingest(input)).ok).toBe(false);
  const rebuilt = createTailRuntime<never>({ ...rig.deps, boot: 'second' });
  const heard: SendProof[] = [];
  rebuilt.onProof(proof => heard.push(proof));
  expect(await rebuilt.ingest(input)).toMatchObject({ ok: true, value: { stored: 0, duplicates: 1, proofs: 1 } });
  expect(heard).toEqual([proofOf(1)]);
  rig.db.raw.close();
});

test('a one-row append whose first reply timed out (replayed) still tells the proof', async () => {
  const rig = subject(() => ({ records: [user(1)], proofs: [proofOf(1)] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  rig.lose.replies = 1;
  expect(await runtime.ingest({ input: { source: 'protocol', events: [] } })).toMatchObject({
    ok: true,
    value: { proofs: 1 },
  });
  expect(heard).toEqual([proofOf(1)]);
  rig.db.raw.close();
});

test('two give-up gaps of the translator on clean session switches (A to B to C, each a fresh read) are two stored rows', async () => {
  // The OpenCode translator says its own `too-large` gap with NO incident marker, and a fresh read of a new session starts from
  // the cursor '': the gap's anchor must still differ between the two, or the log keeps the first row and drops the second.
  const rig = subject(() => ({ gaps: [{ reason: 'too-large' as const }] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const fresh = { input: { source: 'protocol' as const, events: [] }, cursor: '' };
  expect((await runtime.ingest(fresh)).ok).toBe(true);
  expect((await runtime.ingest(fresh)).ok).toBe(true);
  const said = ids(rig, 'gap:');
  expect(said).toHaveLength(2);
  expect(new Set(said).size).toBe(2);
  rig.db.raw.close();
});

test('a refused checkpoint followed by a conflicting receipt still tells the durable proof', async () => {
  let text = 'say 1';
  const rig = subject(() => ({ records: [{ ...user(1), text }], proofs: [proofOf(1)] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  const input = { input: { source: 'protocol' as const, events: [] } };
  rig.lose.checkpoints = 1;
  try {
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect(ids(rig, 'u')).toEqual(['u1']);
    expect(heard).toEqual([]);
    text = 'say it again';
    const retried = await runtime.ingest(input);
    expect(ids(rig, 'u')).toEqual(['u1']);
    expect(retried).toMatchObject({ ok: true, value: { stored: 1, duplicates: 1, gaps: 1 } });
    expect(ids(rig, 'gap:')).toHaveLength(1);
    expect(heard).toEqual([proofOf(1)]);
  } finally {
    rig.db.raw.close();
  }
});

test('re-reading a durable row after it is evicted from both runtime caches does not tell the proof twice', async () => {
  let rows = [0];
  const rig = subject(() => ({ records: rows.map(user), proofs: rows.map(proofOf) }));
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  const input = { input: { source: 'protocol' as const, events: [] } };
  try {
    expect((await runtime.ingest(input)).ok).toBe(true);
    for (let start = 1; start <= 4096; start += 256) {
      rows = Array.from({ length: 256 }, (_, n) => start + n);
      expect((await runtime.ingest(input)).ok).toBe(true);
    }
    rows = [0];
    const retried = await runtime.ingest(input);
    expect(retried).toMatchObject({ ok: true, value: { stored: 0, duplicates: 1 } });
    expect(ids(rig, 'u')).toHaveLength(4097);
    expect(heard.filter(proof => proof.recordId === 'u0')).toHaveLength(1);
  } finally {
    rig.db.raw.close();
  }
});

test('a refused replay head read cannot hide the next fresh session gap', async () => {
  let gap = true;
  const rig = subject(() => ({ gaps: gap ? [{ reason: 'too-large' as const }] : [] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const fresh = (reader: string) => ({ input: { source: 'protocol' as const, events: [], reader }, cursor: '' });
  try {
    rig.lose.replies = 1;
    rig.lose.heads = 1;
    expect((await runtime.ingest(fresh('session-B'))).ok).toBe(false);
    expect(ids(rig, 'gap:')).toHaveLength(1);
    gap = false;
    expect((await runtime.ingest(fresh('session-B'))).ok).toBe(true);
    gap = true;
    expect((await runtime.ingest(fresh('session-C'))).ok).toBe(true);
    expect(runtime.reader('protocol')).toBe('session-C');
    expect(ids(rig, 'gap:')).toHaveLength(2);
  } finally {
    rig.db.raw.close();
  }
});

test('a changed receipt keeps its ORIGINAL proof/body, appends the suffix, and announces one gap across failed checkpoints', async () => {
  let changed = false;
  const rig = subject(() => ({
    records: changed ? [{ ...user(1), text: 'a longer replacement' }, user(2)] : [user(1)],
    proofs: changed ? [{ ...proofOf(1), key: 'replacement-key' }, proofOf(2)] : [proofOf(1)],
  }));
  const runtime = createTailRuntime<never>(rig.deps);
  const heard: SendProof[] = [];
  runtime.onProof(proof => heard.push(proof));
  const input = { input: { source: 'protocol' as const, events: [] } };
  try {
    rig.lose.checkpoints = 1;
    expect((await runtime.ingest(input)).ok).toBe(false);
    changed = true;
    rig.lose.checkpoints = 1;
    expect((await runtime.ingest(input)).ok).toBe(false);
    expect(heard).toEqual([]);
    expect(ids(rig, 'u')).toEqual(['u1', 'u2']);
    expect(ids(rig, 'gap:')).toHaveLength(1);
    expect(await runtime.ingest(input)).toMatchObject({ ok: true, value: { proofs: 2, gaps: 1 } });
    expect(heard).toEqual([proofOf(1), proofOf(2)]);
    expect(ids(rig, 'gap:')).toHaveLength(1);
    const row = rig.db.raw.query("SELECT CAST(body AS TEXT) AS body FROM tail_log WHERE record_id = 'u1'").get() as {
      body: string;
    };
    expect(JSON.parse(row.body)).toMatchObject({ text: 'say 1', sent: { key: 'k1', via: 'transcript' } });
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(heard).toHaveLength(2);
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
  } finally {
    rig.db.raw.close();
  }
});

test('a completed insertion stays a duplicate after a runtime restart and a lost replay reply', async () => {
  const rig = subject(() => ({ records: [user(1)], proofs: [proofOf(1)] }));
  const input = { input: { source: 'protocol' as const, events: [] } };
  try {
    expect((await createTailRuntime<never>(rig.deps).ingest(input)).ok).toBe(true);
    rig.lose.replies = 1;
    const rebuilt = createTailRuntime<never>({ ...rig.deps, boot: 'second' });
    const heard: SendProof[] = [];
    rebuilt.onProof(proof => heard.push(proof));
    expect(await rebuilt.ingest(input)).toMatchObject({ ok: true, value: { proofs: 0, duplicates: 1 } });
    expect(heard).toEqual([]);
  } finally {
    rig.db.raw.close();
  }
});

test('an empty retry remains refused while the committed incident head is unreadable', async () => {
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

test('the next fresh incident recovers the committed head even without an intervening empty retry', async () => {
  const rig = subject(() => ({ gaps: [{ reason: 'too-large' as const }] }));
  const runtime = createTailRuntime<never>(rig.deps);
  const fresh = (reader: string) => ({ input: { source: 'protocol' as const, events: [], reader }, cursor: '' });
  try {
    rig.lose.replies = 1;
    rig.lose.heads = 1;
    expect((await runtime.ingest(fresh('B'))).ok).toBe(false);
    expect((await runtime.ingest(fresh('C'))).ok).toBe(true);
    expect(ids(rig, 'gap:')).toHaveLength(2);
  } finally {
    rig.db.raw.close();
  }
});

const loneKeys = [
  'id-\ud800',
  'id-\udc00',
  '\udbff\ud800-x',
  'a\udc00\ud800b',
  '\u{1f332}\ud800',
  '\udc00\u{1f332}',
  'astral-\u{1f332}',
];
for (const key of loneKeys) {
  test(`a proof key with a lone surrogate (${JSON.stringify(key)}) still checkpoints and emits exactly one proof`, async () => {
    const rig = subject(() => ({ records: [user(1)], proofs: [{ ...proofOf(1), key }] }));
    const runtime = createTailRuntime<never>(rig.deps);
    const heard: SendProof[] = [];
    runtime.onProof(proof => heard.push(proof));
    const input = { input: { source: 'protocol' as const, events: [] } };
    try {
      expect(await runtime.ingest(input)).toMatchObject({ ok: true, value: { stored: 1, proofs: 1 } });
      expect(heard).toEqual([{ ...proofOf(1), key }]);
      expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });
      expect((await runtime.ingest(input)).ok).toBe(true);
      expect(heard).toHaveLength(1);
    } finally {
      rig.db.raw.close();
    }
  });
}
