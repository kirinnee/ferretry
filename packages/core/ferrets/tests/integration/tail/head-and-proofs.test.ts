/**
 * Train 17 round 6 of PR 4052, over a REAL SQLite log: a committed batch whose reply was lost must leave the runtime's head
 * current (an incident anchors on it), and a send proof the runtime owes must be told, never lost: not on a refused checkpoint with
 * more rows than any buffer holds, not on a rebuilt runtime, not on a batch the store answers `replayed`.
 */
import { expect, test } from 'bun:test';
import type { DbResult, Mutation, MutationAnswer } from '@ferretry/kernel/worker-db';
import { err } from '@ferretry/std';
import type { SendProof, TranslatorInput, TranslatorOutput, UnifiedRecord } from '../../../contract/index.ts';
import { createTailRuntime } from '../../../daemon/lib/tail/runtime.ts';
import { createTailLogWriter } from '../../../daemon/lib/tail-log/writer.ts';
import { clock, ferret, logRows, sqliteDouble } from '../../unit/daemon/tail-log/support.ts';
import { literalMasker } from '../../unit/daemon/tail/masking.ts';

const subject = (output: (input: TranslatorInput<never>) => Partial<TranslatorOutput>) => {
  const db = sqliteDouble();
  const time = clock();
  /** The next `n` batches that carry a row are COMMITTED, and then their reply is lost (a timeout): the writer retries, and is told `replayed`. */
  const lose = { replies: 0, checkpoints: 0, heads: 0 };
  const lossy = {
    read: (async (sql, params) => {
      if (lose.heads > 0 && sql.startsWith('SELECT epoch, v')) {
        lose.heads -= 1;
        return err({ kind: 'timeout' });
      }
      return db.read(sql, params);
    }) as typeof db.read,
    mutate: async (mutation: Mutation): Promise<DbResult<MutationAnswer>> => {
      const answer = await db.mutate(mutation);
      if (
        lose.replies > 0 &&
        mutation.request.requestId.startsWith('tail-') &&
        !mutation.request.requestId.includes('checkpoint')
      ) {
        lose.replies -= 1;
        // The commit is real; only this ONE answer is lost (the receipt answers the retry `replayed`).
        return err({ kind: 'timeout' });
      }
      return answer;
    },
  };
  const writer = createTailLogWriter({
    db: lossy,
    clock: { after: time.after, sleep: async () => undefined },
    limits: { events: 1, bytes: 1 << 20, delayMs: 100 },
  });
  const log = {
    head: writer.head,
    append: writer.append,
    checkpoint: async (saved: Parameters<typeof writer.checkpoint>[0]) => {
      if (lose.checkpoints <= 0) return writer.checkpoint(saved);
      lose.checkpoints -= 1;
      return err<{ kind: 'failed'; message: string }>({ kind: 'failed', message: 'disk' });
    },
  };
  const deps = {
    ferret: ferret('oak'),
    boot: 'first',
    clock: time,
    log,
    masker: literalMasker(),
    channel: { deliver: async () => ({ result: 'refused' as const, reason: 'invented' }) },
    translator: {
      harness: 'invented',
      translate: (input: TranslatorInput<never>): TranslatorOutput => ({
        records: [],
        registers: [],
        gaps: [],
        proofs: [],
        cursor: 'position',
        consumed: 1,
        ...output(input),
      }),
    },
  };
  return { db, lose, deps };
};

const user = (n: number): UnifiedRecord => ({ recordId: `u${n}`, kind: 'user', text: `say ${n}` });
const proofOf = (n: number): SendProof => ({ key: `k${n}`, recordId: `u${n}`, via: 'transcript' });
const ids = (rig: ReturnType<typeof subject>, prefix: string): string[] =>
  logRows(rig.db)
    .map(row => row.record_id)
    .filter(id => id.startsWith(prefix));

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
