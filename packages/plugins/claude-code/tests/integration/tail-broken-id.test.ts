/**
 * A transcript line whose id holds a lone surrogate (hobart's find next to PR 4052), read by the REAL Claude translator and
 * the real Tail runtime over real SQLite: one row, one proof carrying the original key, an ordinary ferret on the same writer
 * goes on, two broken ids are two rows, and a restart adds nothing.
 */
import { expect, test } from 'bun:test';
import type { SendProof } from '@ferretry/core-ferrets/contract';
import { createTailRuntime } from '../../../../core/ferrets/daemon/lib/tail/runtime.ts';
import { BROKEN_ID_PREFIX } from '../../../../core/ferrets/daemon/lib/tail/record-id.ts';
import { createTailLogWriter } from '../../../../core/ferrets/daemon/lib/tail-log/writer.ts';
import { literalMasker } from '../../../../core/ferrets/tests/unit/daemon/tail/masking.ts';
import { clock, ferret, logRows, sqliteDouble } from '../../../../core/ferrets/tests/unit/daemon/tail-log/support.ts';
import { createClaudeTranslator } from '../../tail/lib/translator.ts';
import { bytesOf, line } from '../unit/tail/support.ts';

const user = (uuid: string, words: string) =>
  line('user', { uuid, message: { role: 'user', content: words }, timestamp: '2026-12-02T09:00:00.000Z' });

const rig = () => {
  const db = sqliteDouble();
  const time = clock();
  const limits = { events: 1, bytes: 1 << 20, delayMs: 100 };
  let writer = createTailLogWriter({ db, clock: time, limits });
  const log = {
    head: ((...args) => writer.head(...args)) as typeof writer.head,
    append: ((...args) => writer.append(...args)) as typeof writer.append,
    checkpoint: ((...args) => writer.checkpoint(...args)) as typeof writer.checkpoint,
  };
  const runtime = (name: string, boot: string) => {
    const heard: SendProof[] = [];
    const made = createTailRuntime<never>({
      ferret: ferret(name),
      boot,
      clock: time,
      log,
      masker: literalMasker(),
      channel: { deliver: async () => ({ result: 'refused' as const, reason: 'invented' }) },
      translator: createClaudeTranslator(),
    });
    made.onProof(proof => heard.push(proof));
    return { made, heard };
  };
  const transcript = (...lines: Record<string, unknown>[]) => ({
    input: { source: 'transcript' as const, bytes: bytesOf(...lines), from: 0, file: '/demo/a.jsonl' },
  });
  return {
    db,
    runtime,
    transcript,
    restart: async () => {
      await writer.stop();
      writer = createTailLogWriter({ db, clock: time, limits });
    },
  };
};
const rowsOf = (db: ReturnType<typeof sqliteDouble>, name: string): string[] =>
  logRows(db)
    .filter(row => row.ferret === name)
    .map(row => row.record_id);

test('one broken id: one row, one proof with the ORIGINAL key, and an ordinary ferret on the same writer goes on', async () => {
  const { db, runtime, transcript } = rig();
  try {
    const broken = 'id-\ud800';
    const oak = runtime('oak', 'first');
    expect(await oak.made.ingest(transcript(user(broken, 'hello')))).toMatchObject({
      ok: true,
      value: { stored: 1, proofs: 1 },
    });
    expect(rowsOf(db, 'oak')).toHaveLength(1);
    expect(rowsOf(db, 'oak')[0]?.startsWith(BROKEN_ID_PREFIX)).toBe(true);
    expect(oak.heard).toHaveLength(1);
    expect(oak.heard[0]?.key).toBe(broken);
    expect(oak.heard[0]?.recordId.isWellFormed()).toBe(true);
    expect(db.raw.query('SELECT count(*) AS n FROM tail_pending').get()).toEqual({ n: 0 });

    const elm = runtime('elm', 'first');
    expect(await elm.made.ingest(transcript(user('plain-1', 'hi')))).toMatchObject({
      ok: true,
      value: { stored: 1, proofs: 1 },
    });
    expect(rowsOf(db, 'elm')).toEqual(['plain-1']);
  } finally {
    db.raw.close();
  }
});

test('two different broken ids are two rows, and a well-formed id is stored byte for byte', async () => {
  const { db, runtime, transcript } = rig();
  try {
    const oak = runtime('oak', 'first');
    const result = await oak.made.ingest(
      transcript(user('id-\ud800', 'a'), user('id-\udc00', 'b'), user('id-\u{1f332}', 'c')),
    );
    expect(result).toMatchObject({ ok: true, value: { stored: 3, proofs: 3 } });
    const ids = rowsOf(db, 'oak');
    expect(new Set(ids).size).toBe(3);
    expect(ids).toContain('id-\u{1f332}');
    expect(oak.heard.map(proof => proof.key).sort()).toEqual(['id-\ud800', 'id-\udc00', 'id-\u{1f332}'].sort());
  } finally {
    db.raw.close();
  }
});

test('after a restart the same broken line adds no row and no second proof', async () => {
  const { db, runtime, transcript, restart } = rig();
  try {
    const lines = [user('id-\ud800', 'hello'), user('id-\udc00', 'again')];
    const first = runtime('oak', 'first');
    expect((await first.made.ingest(transcript(...lines))).ok).toBe(true);
    expect(first.heard).toHaveLength(2);
    await restart();
    const second = runtime('oak', 'second');
    expect(await second.made.ingest(transcript(...lines))).toMatchObject({
      ok: true,
      value: { stored: 0, duplicates: 2, proofs: 0 },
    });
    expect(second.heard).toEqual([]);
    expect(rowsOf(db, 'oak')).toHaveLength(2);
  } finally {
    db.raw.close();
  }
});
