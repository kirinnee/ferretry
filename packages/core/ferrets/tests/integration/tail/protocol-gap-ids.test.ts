/**
 * The rows tap's gap ids over a REAL SQLite log (round 5 of PR 4052): a lost checkpoint entry must never make a second
 * unreadable incident reuse the first one's gap id (the log keeps the first content of an id, so a reused id is a silent loss).
 */
import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import type { TranslatorInput } from '../../../contract/index.ts';
import { createTailRuntime } from '../../../daemon/lib/tail/runtime.ts';
import { createTailLogReader } from '../../../daemon/lib/tail-log/reader.ts';
import { createTailLogWriter } from '../../../daemon/lib/tail-log/writer.ts';
import { createRowsTap, rowsSession, rowsTarget, type RowsSource } from '../../../tail/lib/rows-tap.ts';
import { clock, ferret, logRows, sqliteDouble } from '../../unit/daemon/tail-log/support.ts';
import { literalMasker } from '../../unit/daemon/tail/masking.ts';

const subject = () => {
  const db = sqliteDouble();
  const time = clock();
  const writer = createTailLogWriter({ db, clock: time, limits: { events: 1, bytes: 1 << 20, delayMs: 100 } });
  const deps = {
    ferret: ferret('oak'),
    boot: 'first',
    clock: time,
    log: writer,
    masker: literalMasker(),
    channel: { deliver: async () => ({ result: 'refused' as const, reason: 'invented' }) },
    translator: {
      harness: 'invented',
      translate: ({ input }: TranslatorInput<never>) => ({
        records: [],
        registers: [],
        gaps: [],
        proofs: [],
        cursor: input.source === 'protocol' ? 'position' : '',
        consumed: 0,
      }),
    },
  };
  return { db, time, deps, reader: createTailLogReader(db) };
};

/** A database that can never be read: every look is an unreadable one. */
const unreadable: RowsSource = {
  version: async () => err('unreadable'),
  poll: async () => err('unreadable'),
  close: async () => true,
};

/** One look of a tap on `file` (session `ses`) through `runtime`, then the tap is let go. */
async function look(runtime: ReturnType<typeof createTailRuntime<never>>, file: string, at: number): Promise<void> {
  const tap = createRowsTap({
    target: rowsTarget(file, 'ses_a'),
    open: () => unreadable,
    half: { plan: () => ({ openMessages: [] }), events: () => [] },
    session: rowsSession,
    runtime,
    clock: { nowMs: () => at, after: () => () => undefined },
    onIngest: () => undefined,
  });
  tap.poke();
  await tap.settled();
  tap.stop();
  await tap.settled();
}

/** The checkpoint a restart finds, with the protocol source's entry (its cursor, reader string and mark) LOST. */
async function lostEntry(
  rig: ReturnType<typeof subject>,
): Promise<{ cursor: string; head: { epoch: number; seq: number } }> {
  const head = await rig.reader.head(ferret('oak'));
  if (!head.ok || head.value === undefined) throw new Error('missing checkpoint');
  const held = JSON.parse(head.value.cursors) as { sources?: Record<string, unknown> };
  const { protocol: _lost, ...rest } = held.sources ?? {};
  return { cursor: JSON.stringify({ ...held, sources: rest }), head: head.value.version };
}

const gaps = (rig: ReturnType<typeof subject>): string[] =>
  logRows(rig.db)
    .map(row => row.record_id)
    .filter(id => id.startsWith('gap:'));

for (const [name, later] of [
  ['at the same clock', 5_000],
  ['at a later clock', 9_000],
] as const) {
  test(`one checkpoint entry lost, then a second unreadable incident ${name}: two distinct gap rows, never a reused id`, async () => {
    const rig = subject();
    const first = createTailRuntime<never>(rig.deps);
    await look(first, 'db-a', 5_000);
    expect(gaps(rig)).toHaveLength(1);
    // The whole `protocol` entry of the checkpoint is gone (its reader string, its mark, its cursor); the rows and the head are not.
    const { cursor, head } = await lostEntry(rig);
    const restarted = createTailRuntime<never>({ ...rig.deps, boot: 'second', cursor, head });
    expect(restarted.reader('protocol')).toBeUndefined();
    await look(restarted, 'db-b', later);
    const said = gaps(rig);
    expect(said).toHaveLength(2);
    expect(new Set(said).size).toBe(2);
    rig.db.raw.close();
  });
}

test('three incidents across two lost entries are three distinct gap rows', async () => {
  const rig = subject();
  let runtime = createTailRuntime<never>(rig.deps);
  await look(runtime, 'db-a', 5_000);
  for (const file of ['db-b', 'db-c']) {
    const { cursor, head } = await lostEntry(rig);
    runtime = createTailRuntime<never>({ ...rig.deps, boot: file, cursor, head });
    await look(runtime, file, 5_000);
  }
  expect(new Set(gaps(rig)).size).toBe(3);
  rig.db.raw.close();
});
