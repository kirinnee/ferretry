import { describe, expect, test } from 'bun:test';
import { type Result, err, ok } from '@ferretry/std';
import type { RawRow } from '../../../contract/index.ts';
import type { IngestFailure } from '../../../daemon/lib/tail/runtime.ts';
import {
  CAP_ROWS,
  LOOK_MS,
  OVERLAP_MS,
  OVERLAP_ROWS,
  PAGE_ROWS,
  SAFETY_MS,
  createRowsTap,
  rowsFile,
  rowsSession,
  rowsTarget,
  type RowsSource,
} from '../../../tail/lib/rows-tap.ts';
import type { PollRead, PollRequest, Scan } from '../../../daemon/lib/tail-rows/read.ts';
import type { RowsFailure } from '../../../daemon/lib/tail-rows/serve.ts';
import { decodeReader, encodeReader, opaque } from '../../../tail/lib/rows-state.ts';

const LOST_ONE = {
  events: [],
  lost: { why: 'source-unreadable' },
  incident: 1,
  reader: encodeReader({ scan: {}, incident: 1, open: opaque(rowsTarget('db', 'ses_a')) }),
};
type Polled = Extract<PollRead, { ok: true }>;
const row = (id: string): RawRow => ({ table: 'message', columns: { id } });

/** A source the test drives: a version it moves, the rows each poll answers, and a failure it can switch on. */
function source(name: string, log: string[]) {
  const state = {
    version: 1,
    rows: [] as RawRow[],
    truncated: [] as boolean[],
    /** The position the next poll answers (what the forward read took last). */
    scan: {} as Scan,
    failure: undefined as RowsFailure | undefined,
    /** What the poll answers when it had to step over rows (see `PollRead.skipped`). */
    skipped: false,
    closed: 0,
    /** What a close answers: whether the thread that held the connection said it was let go. */
    released: true,
    /** The object the database is (what the host's fence proves); a poll that expects another is a replacement. */
    identity: 'obj:1',
  };
  const polls: PollRequest[] = [];
  const expects: (string | undefined)[] = [];
  const made: RowsSource = {
    version: async (): Promise<Result<number, RowsFailure>> =>
      state.failure === undefined ? ok(state.version) : err(state.failure),
    poll: async (request, expect) => {
      polls.push(request);
      expects.push(expect);
      log.push(`poll ${name}`);
      if (state.failure !== undefined) return err(state.failure);
      if (expect !== undefined && expect !== state.identity) return err('replaced');
      return ok({
        ok: true,
        rows: state.rows,
        truncated: state.truncated.shift() ?? false,
        scan: state.scan,
        ...(state.skipped ? { skipped: true as const } : {}),
        identity: state.identity,
      } satisfies Polled & { identity: string });
    },
    close: async () => {
      log.push(`close ${name}`);
      state.closed += 1;
      return state.released;
    },
  };
  /** How many times the version was asked for (a look does it once). */
  const asked = { versions: 0 };
  const lookedAt = made.version;
  made.version = async () => {
    asked.versions += 1;
    return lookedAt();
  };
  return { state, polls, expects, made, asked };
}

function rig(
  options: {
    open?: readonly string[];
    ingest?: () => Result<unknown, IngestFailure>;
    saved?: string;
    file?: string;
    /** The highest incident the runtime has taken (it keeps it beside the reader's string). */
    high?: { epoch: number; incident: number } | null;
  } = {},
) {
  let saved: string | undefined = options.saved;
  // `null`: the checkpoint holds NO mark (a reader string an earlier build wrote).
  let high: { epoch: number; incident: number } | undefined =
    options.high === null ? undefined : (options.high ?? { epoch: 0, incident: 0 });
  const log: string[] = [];
  const sources = new Map<string, ReturnType<typeof source>>();
  let now = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const ingests: {
    events: readonly unknown[];
    cursor?: string;
    lost?: unknown;
    reader?: string;
    incident?: number;
    epoch?: number;
    durable?: true;
  }[] = [];
  let held: string | undefined = 'held-cursor';
  const planned: (string | undefined)[] = [];
  let ingested = 0;
  const tap = createRowsTap({
    target: rowsTarget(options.file ?? 'db', 'ses_a'),
    open: target => {
      log.push(`open ${target}`);
      const made = source(target, log);
      sources.set(target, made);
      return made.made;
    },
    session: rowsSession,
    half: {
      plan: cursor => {
        planned.push(cursor);
        return { openMessages: options.open ?? [] };
      },
      events: rows => rows.map(r => r.columns.id),
    },
    runtime: {
      cursor: () => held,
      reader: () => saved,
      incidents: () => high,
      ingest: async input => {
        const reader = (input.input as { reader?: string }).reader;
        log.push((input.input as { lost?: unknown }).lost === undefined ? 'ingest' : 'ingest lost');
        ingests.push({
          events: (input.input as { events: readonly unknown[] }).events,
          ...(reader === undefined ? {} : { reader }),
          ...((input.input as { incident?: number }).incident === undefined
            ? {}
            : { incident: (input.input as { incident?: number }).incident }),
          ...((input.input as { epoch?: number }).epoch === undefined
            ? {}
            : { epoch: (input.input as { epoch?: number }).epoch }),
          ...((input.input as { lost?: unknown }).lost === undefined
            ? {}
            : { lost: (input.input as { lost?: unknown }).lost }),
          ...((input.input as { durable?: true }).durable === undefined ? {} : { durable: true as const }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        });
        const result = options.ingest?.() ?? ok({});
        if (result.ok) {
          held = input.cursor ?? 'after-ingest';
          const said = input.input as { incident?: number; epoch?: number };
          if (said.incident !== undefined) high = { epoch: said.epoch ?? 0, incident: said.incident };
          if (reader !== undefined) saved = reader;
        }
        return result as never;
      },
    },
    clock: {
      nowMs: () => now,
      after: (delay, fn) => {
        const timer = { at: now + Number(delay), fn, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
    },
    onIngest: () => {
      ingested += 1;
    },
  });
  const advance = async (ms: number): Promise<void> => {
    now += ms;
    for (const timer of timers.filter(t => t.live && t.at <= now)) {
      timer.live = false;
      timer.fn();
    }
    await tap.settled();
  };
  const first = (): ReturnType<typeof source> =>
    sources.get(rowsTarget(options.file ?? 'db', 'ses_a')) as ReturnType<typeof source>;
  return { tap, log, sources, first, advance, ingests, planned, ingested: () => ingested };
}

describe('the rows tap', () => {
  test('a reader switch drains rows or records the unread suffix before retiring', async () => {
    const r = rig();
    r.first().state.rows = [row('last-row')];
    expect(await r.tap.retire()).toBe(true);
    expect(r.ingests[0]?.events).toEqual(['last-row']);
    r.first().state.failure = 'unreadable';
    expect(await r.tap.retire()).toBe(true);
    expect(r.ingests.filter(input => input.lost !== undefined)).toHaveLength(1);
    r.tap.stop();
    expect(await r.tap.retire()).toBe(false);
  });

  test('a reader switch stays on the old rows when neither the read nor its gap can commit', async () => {
    const r = rig({ ingest: () => err({ kind: 'masks-unavailable' } as IngestFailure) });
    r.first().state.failure = 'unreadable';
    expect(await r.tap.retire()).toBe(false);
    r.tap.stop();
  });
  test('the first look reads, hands the plugin’s events to the tail and says so', async () => {
    const r = rig();
    r.first().state.rows = [row('m1'), row('m2')];
    r.tap.poke();
    await r.tap.settled();
    expect(r.first().polls).toEqual([
      {
        session: 'ses_a',
        scan: {},
        overlapMs: OVERLAP_MS,
        overlapRows: OVERLAP_ROWS,
        openMessages: [],
        pageRows: PAGE_ROWS,
        capRows: CAP_ROWS,
      },
    ]);
    expect(r.ingests).toEqual([
      {
        events: ['m1', 'm2'],
        reader: encodeReader({ scan: {}, incident: 0, db: 'obj:1', session: 'ses_a' }),
      },
    ]);
    expect(r.ingested()).toBe(1);
    expect(r.tap.state()).toBe('idle');
    expect(r.planned[0]).toBe('held-cursor');
  });

  test('a look that finds the data_version where it was reads nothing; a commit moves it and the next look reads', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    await r.advance(LOOK_MS);
    await r.advance(LOOK_MS);
    expect(r.first().polls).toHaveLength(1);
    r.first().state.version = 2;
    await r.advance(LOOK_MS);
    expect(r.first().polls).toHaveLength(2);
  });

  test('a message the translator keeps open is read at every look, though nothing moved', async () => {
    const r = rig({ open: ['m1'] });
    r.tap.poke();
    await r.tap.settled();
    await r.advance(LOOK_MS);
    await r.advance(LOOK_MS);
    expect(r.first().polls).toHaveLength(3);
    expect(r.first().polls.at(-1)?.openMessages).toEqual(['m1']);
  });

  test('a read is made at least every safety interval, whatever data_version said', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    for (let waited = 0; waited < SAFETY_MS - LOOK_MS; waited += LOOK_MS) await r.advance(LOOK_MS);
    expect(r.first().polls).toHaveLength(1);
    await r.advance(LOOK_MS);
    expect(r.first().polls).toHaveLength(2);
  });

  test('a truncated read goes on at once, from what was delivered, up to a bound per look', async () => {
    const r = rig();
    r.first().state.truncated = [true, true, false];
    r.tap.poke();
    await r.tap.settled();
    expect(r.first().polls).toHaveLength(3);
    const endless = rig();
    endless.first().state.truncated = Array.from({ length: 20 }, () => true);
    endless.tap.poke();
    await endless.tap.settled();
    expect(endless.first().polls).toHaveLength(8);
  });

  test('a burst of pokes is one more look, never a queue', async () => {
    const r = rig();
    r.tap.poke();
    for (let index = 0; index < 20; index += 1) r.tap.poke();
    await r.tap.settled();
    expect(r.first().polls.length).toBeLessThanOrEqual(1);
    expect(r.log.filter(line => line.startsWith('poll'))).toHaveLength(1);
  });
});

describe('where the read of the tables goes on from is the tap’s own position', () => {
  test('the position a poll answered is saved WITH the ingest, and the next poll is asked from it', async () => {
    const r = rig();
    r.first().state.scan = { messages: [5000, 'm9'], parts: [4000, 'm9', 1] };
    r.first().state.version = 1;
    r.tap.poke();
    await r.tap.settled();
    expect(decodeReader(r.ingests[0]?.reader).scan).toEqual({ messages: [5000, 'm9'], parts: [4000, 'm9', 1] });
    r.first().state.scan = { messages: [6000, 'm12'], parts: [4000, 'm9', 1] };
    r.first().state.version = 2;
    await r.advance(LOOK_MS);
    expect(r.first().polls[1]?.scan).toEqual({ messages: [5000, 'm9'], parts: [4000, 'm9', 1] });
    expect(decodeReader(r.ingests[1]?.reader).scan.messages).toEqual([6000, 'm12']);
  });

  test('an ingest the tail did not take leaves the position where it was: the same rows are read again', async () => {
    let down = true;
    const r = rig({ ingest: () => (down ? err({ kind: 'masks-unavailable' }) : ok({})) });
    r.first().state.scan = { messages: [5000, 'm9'] };
    r.tap.poke();
    await r.tap.settled();
    expect(r.tap.state()).toBe('waiting');
    down = false;
    r.first().state.scan = { messages: [5000, 'm9'] };
    await r.advance(LOOK_MS);
    expect(r.first().polls.map(poll => poll.scan)).toEqual([{}, {}]);
    expect(decodeReader(r.ingests.at(-1)?.reader).scan).toEqual({ messages: [5000, 'm9'] });
  });

  test('it is kept apart from the translator: the plan is asked with the translator’s cursor, the poll with the position', async () => {
    const r = rig();
    r.first().state.scan = { messages: [1, 'a'] };
    r.tap.poke();
    await r.tap.settled();
    expect(r.planned[0]).toBe('held-cursor');
    expect(r.ingests[0]?.cursor).toBeUndefined();
    expect(r.first().polls[0]?.scan).toEqual({});
  });

  test('a truncated read goes on from the position it delivered, not from the start', async () => {
    const r = rig();
    r.first().state.truncated = [true, false];
    r.first().state.scan = { messages: [5000, 'm9'] };
    r.tap.poke();
    await r.tap.settled();
    expect(r.first().polls.map(poll => poll.scan)).toEqual([{}, { messages: [5000, 'm9'] }]);
  });

  test('a replaced database, or a read of another session, starts from the first row', async () => {
    const r = rig();
    r.first().state.scan = { messages: [5000, 'm9'] };
    r.tap.poke();
    await r.tap.settled();
    r.first().state.failure = 'replaced';
    await r.advance(LOOK_MS);
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    expect(r.first().polls.at(-1)?.scan).toEqual({});
  });
});

describe('the position belongs to ONE database and ONE session', () => {
  const saved = (extra: object = {}) =>
    encodeReader({
      scan: { messages: [9000, 'm9'] },
      incident: 0,
      db: 'obj:1',
      session: 'ses_a',
      ...extra,
    });

  test('a read that works saves the object it read and the session it asked for', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    expect(decodeReader(r.ingests[0]?.reader)).toMatchObject({ db: 'obj:1', session: 'ses_a' });
  });

  test('the next poll expects the object the last read was of', async () => {
    const r = rig({ saved: saved() });
    r.tap.poke();
    await r.tap.settled();
    expect(r.first().expects).toEqual(['obj:1']);
    expect(r.first().polls[0]?.scan).toEqual({ messages: [9000, 'm9'] });
  });

  test('a database that is another object now: a gap row (source-rotated, cursor and position cleared), then the NEW one from its first row', async () => {
    const r = rig({ saved: saved() });
    r.first().state.identity = 'obj:2';
    r.tap.poke();
    await r.tap.settled();
    const lost = r.ingests.find(ingest => ingest.lost !== undefined);
    expect(lost).toMatchObject({ events: [], lost: { why: 'source-unreadable' }, cursor: '', incident: 1 });
    expect(decodeReader(lost?.reader)).toEqual({ scan: {}, incident: 1, session: 'ses_a' });
    // The old position is never used on the new database.
    expect(r.first().polls.map(poll => poll.scan)).toEqual([{ messages: [9000, 'm9'] }, {}]);
    expect(decodeReader(r.ingests.at(-1)?.reader)).toMatchObject({ db: 'obj:2', session: 'ses_a' });
    expect(r.first().expects.at(-1)).toBeUndefined();
  });

  test('the same database but another session (a restart that bound a new one): the same gap row and a read from the start of the new session', async () => {
    const r = rig({ saved: saved({ session: 'ses_old' }) });
    r.tap.poke();
    await r.tap.settled();
    const lost = r.ingests.find(ingest => ingest.lost !== undefined);
    expect(lost).toMatchObject({ cursor: '', incident: 1 });
    expect(r.first().polls.map(poll => poll.scan)).toEqual([{}]);
    expect(r.first().polls[0]?.session).toBe('ses_a');
    expect(decodeReader(r.ingests.at(-1)?.reader)).toMatchObject({ db: 'obj:1', session: 'ses_a' });
  });

  test('a second rotation is a second gap row (its incident is the next number)', async () => {
    const r = rig({ saved: saved() });
    r.first().state.identity = 'obj:2';
    r.tap.poke();
    await r.tap.settled();
    r.first().state.identity = 'obj:3';
    r.first().state.version = 2;
    await r.advance(LOOK_MS);
    expect(r.ingests.filter(ingest => ingest.lost !== undefined).map(ingest => ingest.incident)).toEqual([1, 2]);
  });

  test('a log that does not take the rotation marker keeps the old position unused: the next look says it again, and never reads on', async () => {
    let down = true;
    const r = rig({ saved: saved(), ingest: () => (down ? err({ kind: 'masks-unavailable' }) : ok({})) });
    r.first().state.identity = 'obj:2';
    r.tap.poke();
    await r.tap.settled();
    expect(r.ingests.filter(ingest => ingest.lost === undefined)).toEqual([]);
    down = false;
    await r.advance(LOOK_MS);
    expect(r.ingests.at(-1)?.lost).toBeUndefined();
    expect(r.ingests.filter(ingest => ingest.lost !== undefined)).toHaveLength(2);
  });

  test('a first read (no saved position) is no rotation: no gap row', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    expect(r.ingests.filter(ingest => ingest.lost !== undefined)).toEqual([]);
  });
});

describe('every incident has a number of its own', () => {
  const incidents = (r: ReturnType<typeof rig>) =>
    r.ingests.filter(ingest => ingest.lost !== undefined).map(ingest => ingest.incident);

  test('fail, recover with an empty poll, fail again: two incidents, numbered 1 and 2', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(incidents(r)).toEqual([1]);
    // It recovers with a poll that finds no row at all.
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    expect(r.tap.state()).toBe('idle');
    r.first().state.failure = 'unreadable';
    r.first().state.version = 2;
    await r.advance(LOOK_MS);
    expect(incidents(r)).toEqual([1, 2]);
    expect(r.ingests.at(-1)?.reader).toBe(
      encodeReader({ scan: {}, incident: 2, open: opaque(rowsTarget('db', 'ses_a')), db: 'obj:1', session: 'ses_a' }),
    );
  });

  test('the same incident is said once, and the number is kept in the saved state, not in memory', async () => {
    const r = rig({ saved: encodeReader({ scan: {}, incident: 7, open: opaque(rowsTarget('db', 'ses_a')) }) });
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    await r.advance(LOOK_MS);
    // A restarted tap that finds its incident still open says nothing again.
    expect(incidents(r)).toEqual([]);
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    expect(decodeReader(r.ingests.at(-1)?.reader)).toMatchObject({ incident: 7 });
    r.first().state.failure = 'unreadable';
    r.first().state.version = 3;
    await r.advance(LOOK_MS);
    expect(incidents(r)).toEqual([8]);
  });

  test('a rotation is an incident too, and the number never goes back', async () => {
    const r = rig({ saved: encodeReader({ scan: { messages: [1, 'a'] }, incident: 4 }) });
    r.tap.poke();
    await r.tap.settled();
    r.first().state.failure = 'replaced';
    await r.advance(LOOK_MS);
    r.first().state.failure = 'unreadable';
    await r.advance(LOOK_MS);
    expect(incidents(r)).toEqual([5, 6]);
  });
});

describe('what goes wrong is a state, then it recovers', () => {
  const cases: readonly [RowsFailure, string][] = [
    ['missing', 'missing'],
    ['busy', 'waiting'],
    ['timeout', 'waiting'],
    ['unreadable', 'stuck'],
  ];
  for (const [failure, expected] of cases) {
    test(`${failure} says ${expected}, reads nothing, and the next look reads once the file answers`, async () => {
      const r = rig();
      r.first().state.failure = failure;
      r.tap.poke();
      await r.tap.settled();
      expect(r.tap.state()).toBe(expected as never);
      // Only a database that cannot be read for good is said in the log; the others write nothing.
      expect(r.ingests).toEqual(failure === 'unreadable' ? [LOST_ONE] : []);
      r.first().state.failure = undefined;
      await r.advance(LOOK_MS);
      expect(r.tap.state()).toBe('idle');
      expect(r.ingests).toHaveLength(failure === 'unreadable' ? 2 : 1);
    });
  }

  test('a poll that fails after the version answered is the same state', async () => {
    const r = rig();
    const original = r.first().made.poll;
    r.first().made.poll = async (request, expect) => {
      await original(request, expect);
      return err('busy');
    };
    r.tap.poke();
    await r.tap.settled();
    expect(r.tap.state()).toBe('waiting');
  });

  test('a replaced database starts the translator afresh: one gap row clears the cursor, and the next read plans from nothing', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    r.first().state.failure = 'replaced';
    await r.advance(LOOK_MS);
    expect(r.tap.state()).toBe('waiting');
    const lost = r.ingests.filter(ingest => ingest.lost !== undefined);
    expect(lost).toHaveLength(1);
    expect(lost[0]?.cursor).toBe('');
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    expect(r.planned.at(-1)).toBe('');
    expect(r.ingests.at(-1)?.cursor).toBeUndefined();
    expect(r.tap.state()).toBe('idle');
  });

  test('a replacement noticed by the poll itself is handled the same way', async () => {
    const r = rig();
    const original = r.first().made.poll;
    let replaced = true;
    r.first().made.poll = async (request, expect) => {
      if (replaced) {
        replaced = false;
        return err('replaced');
      }
      return original(request, expect);
    };
    r.tap.poke();
    await r.tap.settled();
    expect(r.ingests.find(ingest => ingest.lost !== undefined)?.cursor).toBe('');
    // The new source is read in the same look, from its first row.
    expect(r.ingests.at(-1)?.lost).toBeUndefined();
  });

  test('a translator that refuses is stuck; a log that is down is waiting', async () => {
    let failure: IngestFailure = { kind: 'translator', message: 'refused' };
    const r = rig({ ingest: () => err(failure) });
    r.tap.poke();
    await r.tap.settled();
    expect(r.tap.state()).toBe('stuck');
    failure = { kind: 'masks-unavailable' };
    await r.advance(LOOK_MS);
    expect(r.tap.state()).toBe('waiting');
    expect(r.ingested()).toBe(0);
  });

  test('a source that throws is a state, not the end of the host', async () => {
    const r = rig();
    r.first().made.version = async () => {
      throw new Error('worker gone');
    };
    r.tap.poke();
    await r.tap.settled();
    expect(r.tap.state()).toBe('waiting');
  });
});

describe('a database that cannot be read is said in the log, once per incident', () => {
  const lostOf = (r: ReturnType<typeof rig>) => r.ingests.filter(ingest => ingest.lost !== undefined);

  test('the first look that fails for good writes one lost marker; the looks after it write nothing more', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    for (let look = 0; look < 5; look += 1) await r.advance(LOOK_MS);
    expect(lostOf(r)).toEqual([LOST_ONE]);
    expect(r.ingested()).toBe(1);
    expect(r.tap.state()).toBe('stuck');
  });

  test('a read that works again ends the incident: the next one is said again', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    expect(r.tap.state()).toBe('idle');
    r.first().state.failure = 'unreadable';
    r.first().state.version = 2;
    await r.advance(LOOK_MS);
    expect(lostOf(r)).toHaveLength(2);
  });

  test('a busy, missing or timed-out database is not an incident: nothing is written', async () => {
    const r = rig();
    for (const failure of ['busy', 'missing', 'timeout'] as const) {
      r.first().state.failure = failure;
      await r.advance(LOOK_MS);
    }
    expect(r.ingests).toEqual([]);
  });

  test('a poll that is unreadable after the version answered, and a drain that meets it, say it too', async () => {
    const r = rig();
    const original = r.first().made.poll;
    r.first().made.poll = async (request, expect) => {
      await original(request, expect);
      return err('unreadable');
    };
    expect(await r.tap.drain()).toBe(false);
    expect(lostOf(r)).toHaveLength(1);
    const other = rig();
    other.first().state.failure = 'unreadable';
    expect(await other.tap.drain()).toBe(false);
    expect(lostOf(other)).toHaveLength(1);
  });

  test('a log that does not take the marker is tried again at the next look', async () => {
    let down = true;
    const r = rig({ ingest: () => (down ? err({ kind: 'masks-unavailable' }) : ok({})) });
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(r.ingested()).toBe(0);
    down = false;
    await r.advance(LOOK_MS);
    expect(r.ingested()).toBe(1);
  });
});

describe('following another session, draining, stopping', () => {
  test('follow to the same target changes nothing; to another it drains the old, closes it, opens the new and reads it fresh', async () => {
    const r = rig();
    r.first().state.rows = [row('old')];
    r.tap.poke();
    await r.tap.settled();
    expect(await r.tap.follow(rowsTarget('db', 'ses_a'))).toBe(true);
    expect(r.log.filter(line => line.startsWith('open'))).toHaveLength(1);
    const old = r.first();
    expect(await r.tap.follow(rowsTarget('db', 'ses_b'))).toBe(true);
    expect(old.state.closed).toBe(1);
    const next = r.sources.get(rowsTarget('db', 'ses_b')) as ReturnType<typeof source>;
    await r.tap.settled();
    expect(next.polls[0]?.session).toBe('ses_b');
    // The first read of the new session starts the translator afresh; the one after it goes on from there.
    expect(r.ingests.at(-1)).toEqual({
      events: [],
      cursor: '',
      reader: encodeReader({ scan: {}, incident: 0, db: 'obj:1', session: 'ses_b' }),
    });
    next.state.rows = [row('new')];
    next.state.version = 9;
    await r.advance(LOOK_MS);
    expect(r.ingests.at(-1)).toEqual({
      events: ['new'],
      reader: encodeReader({ scan: {}, incident: 0, db: 'obj:1', session: 'ses_b' }),
    });
  });

  test('drain reads to the end: true only when whole, false when the read failed or there is no file to read', async () => {
    const r = rig();
    r.first().state.truncated = [true, false];
    expect(await r.tap.drain()).toBe(true);
    expect(r.first().polls).toHaveLength(2);
    r.first().state.failure = 'busy';
    expect(await r.tap.drain()).toBe(false);
    r.first().state.failure = 'missing';
    expect(await r.tap.drain()).toBe(false);
    const endless = rig();
    endless.first().state.truncated = Array.from({ length: 20 }, () => true);
    expect(await endless.tap.drain()).toBe(false);
  });

  test('drain answers false when the source throws', async () => {
    const r = rig();
    r.first().made.version = async () => {
      throw new Error('worker gone');
    };
    expect(await r.tap.drain()).toBe(false);
  });

  test('stop lets go of the file once and the tap looks no more', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    r.tap.stop();
    await r.tap.settled();
    r.tap.poke();
    await r.advance(LOOK_MS * 3);
    expect(r.first().state.closed).toBe(1);
    expect(r.first().polls).toHaveLength(1);
  });

  test('stop while a look is running closes the file after the look ends', async () => {
    const r = rig();
    r.tap.poke();
    r.tap.stop();
    await r.tap.settled();
    await Promise.resolve();
    expect(r.first().state.closed).toBe(1);
  });
});

describe('stopping is settled when the file is let go', () => {
  test('settled waits for the close of the database, and a stop that cannot close says nothing and still settles', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    let release: () => void = () => undefined;
    r.first().made.close = () =>
      new Promise<boolean>(resolve => {
        release = () => resolve(true);
      });
    r.tap.stop();
    let settled = false;
    const waiting = r.tap.settled().then(() => {
      settled = true;
    });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    release();
    await waiting;
    expect(settled).toBe(true);
  });

  test('a stop during a look closes after the look and settles after the close', async () => {
    const r = rig();
    let release: () => void = () => undefined;
    r.first().made.close = () =>
      new Promise<boolean>(resolve => {
        release = () => resolve(true);
      });
    r.tap.poke();
    r.tap.stop();
    let settled = false;
    const waiting = r.tap.settled().then(() => {
      settled = true;
    });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    release();
    await waiting;
  });

  test('a close that fails is still a close: settled does not throw', async () => {
    const r = rig();
    r.first().made.close = async () => {
      throw new Error('worker gone');
    };
    r.tap.stop();
    await r.tap.settled();
    expect(r.tap.unreleased?.()).toBe(true);
  });

  test('a close the thread could not confirm is reported by the tap, a confirmed one is not', async () => {
    const clean = rig();
    clean.tap.poke();
    await clean.tap.settled();
    clean.tap.stop();
    await clean.tap.settled();
    expect(clean.tap.unreleased?.()).toBe(false);
    const stuck = rig();
    stuck.tap.poke();
    await stuck.tap.settled();
    stuck.first().state.released = false;
    stuck.tap.stop();
    await stuck.tap.settled();
    expect(stuck.tap.unreleased?.()).toBe(true);
  });

  test('a switch to another session whose old connection could not be confirmed let go says so, and still switches', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    r.first().state.released = false;
    expect(await r.tap.follow(rowsTarget('db', 'ses_b'))).toBe(true);
    expect(r.tap.unreleased?.()).toBe(true);
  });
});

describe('switching to another session never abandons the old one without a word', () => {
  const at = (log: readonly string[], prefix: string): number => log.findIndex(line => line.startsWith(prefix));

  test('an old source that could not be read to its end: a gap row is committed BEFORE it is let go, then the new one is read', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    r.first().state.failure = 'busy';
    expect(await r.tap.follow(rowsTarget('db', 'ses_b'))).toBe(true);
    const lost = at(r.log, 'ingest lost');
    expect(lost).toBeGreaterThan(-1);
    expect(lost).toBeLessThan(at(r.log, 'close'));
    expect(at(r.log, 'close')).toBeLessThan(r.log.lastIndexOf('open ses_b\ndb'));
    expect(r.ingests.find(ingest => ingest.lost !== undefined)).toMatchObject({ events: [], incident: 1 });
    // The gap row is one incident of its own: the new source's first read is not part of it.
    expect(decodeReader(r.ingests.find(ingest => ingest.lost !== undefined)?.reader).open).toBeUndefined();
  });

  test('a clean drain says nothing: no gap row', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    expect(await r.tap.follow(rowsTarget('db', 'ses_b'))).toBe(true);
    expect(r.ingests.filter(ingest => ingest.lost !== undefined)).toEqual([]);
  });

  test('when the gap row cannot be committed the old source is KEPT: nothing is closed or opened, and the switch is refused', async () => {
    let down = false;
    const r = rig({ ingest: () => (down ? err({ kind: 'masks-unavailable' }) : ok({})) });
    r.tap.poke();
    await r.tap.settled();
    down = true;
    r.first().state.failure = 'timeout';
    expect(await r.tap.follow(rowsTarget('db', 'ses_b'))).toBe(false);
    expect(r.first().state.closed).toBe(0);
    expect(r.log.filter(line => line.startsWith('open'))).toHaveLength(1);
    // It still reads the old one, and the next try, when the log answers, switches.
    down = false;
    r.first().state.failure = undefined;
    r.first().state.version = 5;
    await r.advance(LOOK_MS);
    expect(r.first().polls.length).toBeGreaterThan(1);
    r.first().state.failure = 'timeout';
    expect(await r.tap.follow(rowsTarget('db', 'ses_b'))).toBe(true);
    expect(r.first().state.closed).toBe(1);
  });

  test('a missing database is a gap, never "drained": drain says false and a switch writes the row', async () => {
    const r = rig();
    r.first().state.failure = 'missing';
    expect(await r.tap.drain()).toBe(false);
    expect(await r.tap.follow(rowsTarget('db', 'ses_b'))).toBe(true);
    expect(r.ingests.filter(ingest => ingest.lost !== undefined)).toHaveLength(1);
  });

  test('background looks are parked while the switch is made', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    const before = r.first().asked.versions;
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const looked = r.first().made.version;
    r.first().made.version = async () => {
      r.first().asked.versions += 1;
      await gate;
      return looked();
    };
    const following = r.tap.follow(rowsTarget('db', 'ses_b'));
    for (let look = 0; look < 3; look += 1) await r.advance(LOOK_MS);
    r.tap.poke();
    // Only the drain's own look has asked: no timer and no poke started another.
    expect(r.first().asked.versions - before).toBeLessThanOrEqual(2);
    release();
    expect(await following).toBe(true);
    // And the new source is read again afterwards.
    const next = r.sources.get(rowsTarget('db', 'ses_b')) as ReturnType<typeof source>;
    await r.advance(LOOK_MS);
    expect(next.polls.length).toBeGreaterThan(0);
  });
});

describe('what the tap is told it follows', () => {
  test('a target holds the session and the file, whatever the file is called', () => {
    const target = rowsTarget('/home/a b/data/x.db', 'ses_1');
    expect(rowsSession(target)).toBe('ses_1');
    expect(rowsFile(target)).toBe('/home/a b/data/x.db');
    expect(rowsFile(rowsTarget('/odd\nname.db', 'ses_1'))).toBe('/odd\nname.db');
  });
});

describe('an open incident belongs to its own target (N4)', () => {
  const lostOf = (r: ReturnType<typeof rig>) => r.ingests.filter(ingest => ingest.lost !== undefined);
  const at = (name: string) => rowsTarget('db', name);

  test('A unreadable, then B missing, then C: the switch away from B says B’s own gap, A’s incident does not cover it', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toHaveLength(1);
    // A's gap was said: leaving A needs no second one.
    expect(await r.tap.follow(at('ses_b'))).toBe(true);
    expect(lostOf(r)).toHaveLength(1);
    const b = r.sources.get(at('ses_b'));
    if (b !== undefined) b.state.failure = 'missing';
    r.tap.poke();
    await r.tap.settled();
    // B is missing and its drain fails: whatever it held is abandoned, so ITS gap is said before it is let go.
    expect(await r.tap.follow(at('ses_c'))).toBe(true);
    expect(lostOf(r)).toHaveLength(2);
    expect(b?.state.closed).toBe(1);
    // The row of an abandoned drain is its own incident: the number went up, and C starts with none open.
    expect(lostOf(r)[1]).toMatchObject({ incident: 2 });
    expect(decodeReader(lostOf(r)[1]?.reader).open).toBeUndefined();
  });

  test('A unreadable, then B unreadable too: B’s own incident is said, once', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(await r.tap.follow(at('ses_b'))).toBe(true);
    const b = r.sources.get(at('ses_b'));
    if (b !== undefined) b.state.failure = 'unreadable';
    for (let look = 0; look < 4; look += 1) await r.advance(LOOK_MS);
    expect(lostOf(r)).toHaveLength(2);
    expect(decodeReader(lostOf(r)[1]?.reader).open).toBe(opaque(at('ses_b')));
  });

  test('a read that works clears the incident of its own target', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(decodeReader(lostOf(r)[0]?.reader).open).toBe(opaque(at('ses_a')));
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    expect(decodeReader(r.ingests.at(-1)?.reader).open).toBeUndefined();
  });
});

describe('the recovery from an open incident is checkpointed before it is acknowledged (N6)', () => {
  test('the read that ends an open incident asks to be durable, so a restart before the coalesced save restores "cleared"', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    const recovery = r.ingests.at(-1);
    expect(recovery?.lost).toBeUndefined();
    expect(recovery?.durable).toBe(true);
    expect(decodeReader(recovery?.reader).open).toBeUndefined();
  });

  test('an ordinary read, with no incident open, is not forced to disk: it keeps waiting for company', async () => {
    const r = rig();
    r.first().state.rows = [row('m1')];
    r.tap.poke();
    await r.tap.settled();
    r.first().state.version = 2;
    await r.advance(LOOK_MS);
    expect(r.ingests.every(ingest => ingest.durable === undefined)).toBe(true);
  });

  test('a log that does not take the durable recovery leaves the incident open: the next look reads again and asks again', async () => {
    let down = false;
    const r = rig({ ingest: () => (down ? err({ kind: 'masks-unavailable' }) : ok({})) });
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    r.first().state.failure = undefined;
    down = true;
    await r.advance(LOOK_MS);
    expect(r.tap.state()).toBe('waiting');
    down = false;
    await r.advance(LOOK_MS);
    expect(r.ingests.filter(ingest => ingest.durable === true)).toHaveLength(2);
    expect(r.tap.state()).toBe('idle');
  });
});

describe('a checkpoint the reader does not recognise is a rotation, never an empty reader (N3/N8, round 3)', () => {
  const lostOf = (r: ReturnType<typeof rig>) => r.ingests.filter(ingest => ingest.lost !== undefined);

  test.each([
    ['not json', 'not json', 1],
    ['an earlier shape', JSON.stringify({ v: 1, o: 'ses_a\ndb', i: 2, m: [1, 'm1'] }), 3],
    ['a field too long', JSON.stringify({ v: 1, i: 1, s: 'x'.repeat(5_000) }), 2],
  ])(
    '%s: one gap row (source-rotated), the cursor cleared, and the source read from its first row',
    async (_name, saved, incident) => {
      const r = rig({ saved });
      r.first().state.rows = [row('m1')];
      r.tap.poke();
      await r.tap.settled();
      expect(lostOf(r)).toHaveLength(1);
      // The number goes on from the raw one when it can be read, and from the clock (at least 1) when it cannot.
      expect(lostOf(r)[0]).toMatchObject({ events: [], lost: { why: 'source-unreadable' }, cursor: '', incident });
      expect(r.first().polls.map(poll => poll.scan)).toEqual([{}]);
      // What it saved after is a state it reads back: no second rotation at the next change.
      expect(decodeReader(r.ingests.at(-1)?.reader).unrecognised).toBeUndefined();
      r.first().state.version = 2;
      await r.advance(LOOK_MS);
      expect(lostOf(r)).toHaveLength(1);
    },
  );

  test('a log that does not take the rotation keeps reading nothing: the checkpoint is still unrecognised, so the next look says it again', async () => {
    let down = true;
    const r = rig({ saved: 'not json', ingest: () => (down ? err({ kind: 'masks-unavailable' }) : ok({})) });
    r.tap.poke();
    await r.tap.settled();
    expect(r.ingests.filter(ingest => ingest.lost === undefined)).toEqual([]);
    expect(r.first().polls).toEqual([]);
    down = false;
    await r.advance(LOOK_MS);
    expect(lostOf(r)).toHaveLength(2);
    expect(r.first().polls).toHaveLength(1);
  });

  test('R4-1b: a checkpoint with a readable incident number rotates to the NEXT number, never back to 1', async () => {
    const r = rig({ saved: JSON.stringify({ v: 1, i: 7, x: 'unknown key' }) });
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r).map(ingest => ingest.incident)).toEqual([8]);
    expect(decodeReader(r.ingests.at(-1)?.reader).incident).toBe(8);
  });

  test('R4-1b: a checkpoint with no readable incident number rotates to the clock, so it still only goes up', async () => {
    const r = rig({ saved: 'not json' });
    await r.advance(LOOK_MS);
    expect(lostOf(r).map(ingest => ingest.incident)).toEqual([LOOK_MS]);
    expect(decodeReader(r.ingests.at(-1)?.reader).incident).toBe(LOOK_MS);
  });

  test('R4-2: the first look on an unrecognised checkpoint that fails unreadable rotates: cursor cleared, a clean state with the incident open', async () => {
    const r = rig({ saved: JSON.stringify({ v: 1, i: 3, x: 'unknown key' }) });
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toHaveLength(1);
    expect(lostOf(r)[0]).toMatchObject({ lost: { why: 'source-unreadable' }, cursor: '', incident: 4 });
    const saved = decodeReader(r.ingests.at(-1)?.reader);
    expect(saved.unrecognised).toBeUndefined();
    expect(saved.open).toBe(opaque(rowsTarget('db', 'ses_a')));
    expect(saved.session).toBe('ses_a');
    // The incident is open, so the looks after say nothing more.
    r.first().state.version = 2;
    await r.advance(LOOK_MS);
    expect(lostOf(r)).toHaveLength(1);
  });

  test('R4-2: a recognised checkpoint that fails unreadable is not rotated: the cursor stays', async () => {
    const r = rig({ saved: encodeReader({ scan: {}, incident: 2, session: 'ses_a' }) });
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toHaveLength(1);
    expect(lostOf(r)[0]?.cursor).toBeUndefined();
  });

  test('no checkpoint at all is a first read and says nothing', async () => {
    const r = rig();
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toEqual([]);
  });
});

describe('the incident marker is an opaque, bounded id of its target (N4/N9, round 3)', () => {
  const lostOf = (r: ReturnType<typeof rig>) => r.ingests.filter(ingest => ingest.lost !== undefined);

  test('the saved state holds the sha256 of the target, never the database path, even when the proof was refused', async () => {
    const file = '/home/someone/.local/state/opencode/agent-homes/x/opencode.db';
    for (const failure of ['unreadable', 'replaced'] as const) {
      const r = rig({ file, saved: encodeReader({ scan: {}, incident: 0, db: 'obj:0', session: 'ses_a' }) });
      r.first().state.failure = failure;
      r.tap.poke();
      await r.tap.settled();
      expect(r.ingests.length).toBeGreaterThan(0);
      for (const ingest of r.ingests) {
        expect(ingest.reader ?? '').not.toContain('someone');
        expect(ingest.reader ?? '').not.toContain('opencode.db');
      }
      if (failure === 'unreadable') {
        expect(decodeReader(lostOf(r)[0]?.reader).open).toBe(opaque(rowsTarget(file, 'ses_a')));
      }
    }
  });

  test('a long accepted target (> 1,024 chars) keeps its scan and its incident, and its incident is said once', async () => {
    const file = `/${'long-folder/'.repeat(120)}opencode.db`;
    expect(rowsTarget(file, 'ses_a').length).toBeGreaterThan(1_024);
    const saved = encodeReader({ scan: { messages: [9000, 'm9'] }, incident: 4, db: 'obj:1', session: 'ses_a' });
    const r = rig({ file, saved });
    r.first().state.failure = 'unreadable';
    for (let look = 0; look < 3; look += 1) await r.advance(LOOK_MS);
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toHaveLength(1);
    const state = decodeReader(lostOf(r)[0]?.reader);
    expect(state.unrecognised).toBeUndefined();
    expect(state).toMatchObject({ scan: { messages: [9000, 'm9'] }, incident: 5, db: 'obj:1', session: 'ses_a' });
    // It recovers: the read goes on from the same position.
    r.first().state.failure = undefined;
    await r.advance(LOOK_MS);
    expect(r.first().polls.at(-1)?.scan).toEqual({ messages: [9000, 'm9'] });
  });
});

describe('the marker is cleared durably whenever the saved state held one (N6/N11, round 3)', () => {
  const at = (name: string) => rowsTarget('db', name);

  test('after a switch the new target’s first good read clears the old target’s marker durably', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(decodeReader(r.ingests.at(-1)?.reader).open).toBe(opaque(at('ses_a')));
    expect(await r.tap.follow(at('ses_b'))).toBe(true);
    await r.tap.settled();
    const recovery = r.ingests.at(-1);
    expect(recovery?.lost).toBeUndefined();
    expect(decodeReader(recovery?.reader).open).toBeUndefined();
    expect(recovery?.durable).toBe(true);
  });

  test('a target that failed (not good) before its first read after the switch still clears it durably at the first good one', async () => {
    const r = rig();
    r.first().state.failure = 'unreadable';
    r.tap.poke();
    await r.tap.settled();
    expect(await r.tap.follow(at('ses_b'))).toBe(true);
    const b = r.sources.get(at('ses_b'));
    if (b !== undefined) b.state.failure = 'busy' as never;
    await r.advance(LOOK_MS);
    if (b !== undefined) b.state.failure = undefined;
    await r.advance(LOOK_MS);
    const reads = r.ingests.filter(ingest => ingest.lost === undefined);
    expect(reads.at(-1)?.durable).toBe(true);
    expect(decodeReader(reads.at(-1)?.reader).open).toBeUndefined();
  });
});

describe('rows the poll had to skip are said first, and the numbers only go up (round 5)', () => {
  const lostOf = (r: ReturnType<typeof rig>) => r.ingests.filter(ingest => ingest.lost !== undefined);

  test('a poll that skipped rows: ONE gap row is committed BEFORE the position that skips them is saved, and that position keeps the gap’s number', async () => {
    const r = rig({
      saved: encodeReader({ scan: { messages: [5, 'm5'] }, incident: 2, db: 'obj:1', session: 'ses_a' }),
    });
    r.first().state.rows = [row('m6')];
    r.first().state.scan = { messages: [101, -Number.MAX_VALUE] };
    r.first().state.skipped = true;
    r.tap.poke();
    await r.tap.settled();
    expect(r.log.filter(line => line.startsWith('ingest'))).toEqual(['ingest lost', 'ingest']);
    expect(lostOf(r)).toHaveLength(1);
    expect(lostOf(r)[0]).toMatchObject({ incident: 3 });
    const saved = decodeReader(r.ingests.at(-1)?.reader);
    expect(saved).toMatchObject({ scan: { messages: [101, -Number.MAX_VALUE] }, incident: 3 });
    expect(saved.unrecognised).toBeUndefined();
  });

  test('a gap row the tail does not take leaves the position where it was: the rows are read again and the skip is said again', async () => {
    let attempts = 0;
    const r = rig({
      ingest: () => (attempts++ === 0 ? err({ kind: 'masks-unavailable' } as IngestFailure) : ok({})),
      saved: encodeReader({ scan: { messages: [5, 'm5'] }, incident: 0, db: 'obj:1', session: 'ses_a' }),
    });
    r.first().state.scan = { messages: [101, -Number.MAX_VALUE] };
    r.first().state.skipped = true;
    r.tap.poke();
    await r.tap.settled();
    expect(r.ingests.filter(ingest => ingest.lost === undefined)).toHaveLength(0);
    expect(r.tap.state()).toBe('waiting');
  });

  test('a poll that skipped nothing says nothing extra', async () => {
    const r = rig({
      saved: encodeReader({ scan: { messages: [5, 'm5'] }, incident: 2, db: 'obj:1', session: 'ses_a' }),
    });
    r.first().state.rows = [row('m6')];
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toHaveLength(0);
  });

  test('a checkpoint that lost its incident number: the rotation is above the runtime’s high-water mark even when the clock repeats or went back', async () => {
    // The clock is 0 (it never moved), so the old fallback would have said incident 1 again, an earlier row's id.
    const r = rig({ saved: 'garbage', high: { epoch: 0, incident: 4 } });
    r.first().state.rows = [row('m1')];
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)[0]).toMatchObject({ incident: 5 });
    expect(decodeReader(lostOf(r)[0]?.reader)).toMatchObject({ incident: 5 });
  });

  test('a high-water mark at the maximum starts a new epoch (incident 1, epoch 1): a number the decoder reads and a gap id that is new', async () => {
    const r = rig({ saved: 'garbage', high: { epoch: 0, incident: Number.MAX_SAFE_INTEGER } });
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)[0]).toMatchObject({ incident: 1, epoch: 1 });
    const text = lostOf(r)[0]?.reader;
    expect(decodeReader(text).unrecognised).toBeUndefined();
    expect(decodeReader(text)).toMatchObject({ incident: 1, epoch: 1 });
  });
});

describe('round 6: the serialized state is bounded, and a checkpoint with no mark is never built on', () => {
  const lostOf = (r: ReturnType<typeof rig>) => r.ingests.filter(ingest => ingest.lost !== undefined);
  // 400 characters each, every one JSON-escaped to six: two positions that each pass the per-key rules and weigh 4,833 together.
  const heavy = '\u0001'.repeat(400);

  test('BLOCKER 2: two positions that pass the per-key rules but weigh too much together are saved as a state the runtime accepts, with ONE gap row, and the next poll is not stalled', async () => {
    const r = rig({
      saved: encodeReader({ scan: { messages: [5, 'm5'] }, incident: 0, db: 'obj:1', session: 'ses_a' }),
    });
    r.first().state.rows = [row('m6')];
    r.first().state.scan = { messages: [10, heavy], parts: [10, heavy, 0] };
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toHaveLength(1);
    const saved = r.ingests.at(-1)?.reader ?? '';
    // The runtime refuses a reader string past 4,096 characters: nothing it is given is longer, so it is never refused.
    for (const ingest of r.ingests) expect((ingest.reader ?? '').length).toBeLessThanOrEqual(4096);
    // The larger position went to its time alone; the other one fits and is kept.
    const scan = decodeReader(saved).scan;
    expect([scan.messages?.length, scan.parts?.length].filter(length => length === 1)).toHaveLength(1);
    expect(decodeReader(saved).unrecognised).toBeUndefined();
    expect(r.tap.state()).toBe('idle');
  });

  test('BLOCKER 3: a reader string with no high-water mark (an earlier build) is unrecognised: ONE rotation gap in a NEW epoch, never incident 1 of epoch 0 again', async () => {
    const r = rig({
      saved: encodeReader({ scan: { messages: [5, 'm5'] }, incident: 7, db: 'obj:1', session: 'ses_a' }),
      high: null,
    });
    r.first().state.rows = [row('m1')];
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)).toHaveLength(1);
    // The clock is 0, so the epoch is the first one above every epoch it could name; incident 1 of THAT epoch is a gap id of its own.
    expect(lostOf(r)[0]).toMatchObject({ epoch: 1, incident: 1 });
    expect(lostOf(r)[0]?.cursor).toBe('');
    // The rows are then read from the source’s first row, on the new epoch’s state.
    expect(decodeReader(r.ingests.at(-1)?.reader)).toMatchObject({ epoch: 1, incident: 1 });
    expect(r.first().polls.at(0)?.scan).toEqual({});
  });

  test('BLOCKER 3: an unmarked checkpoint does not escape through a fresh read (a switch): it is rotated first', async () => {
    const r = rig({ saved: encodeReader({ scan: {}, incident: 7 }), high: null });
    r.tap.poke();
    await r.tap.settled();
    expect(lostOf(r)[0]).toMatchObject({ epoch: 1, incident: 1 });
  });
});

describe('round 7: a number is never reused, and a refused batch never adds the same gap twice', () => {
  const lostOf = (r: ReturnType<typeof rig>) => r.ingests.filter(ingest => ingest.lost !== undefined);
  const heavy = '\u0001'.repeat(400);

  test('BLOCKER 1: a rotation, then the high-water mark lost and a different unreadable target at the same clock: the second gap id is NOT the first', async () => {
    const first = rig({ saved: encodeReader({ scan: {}, incident: 7 }), high: null });
    first.tap.poke();
    await first.tap.settled();
    const rotated = lostOf(first)[0];
    expect(rotated).toMatchObject({ epoch: 1, incident: 1 });
    // The reader string the first rotation left is kept; ONLY the runtime's mark is gone; the clock did not move.
    const second = rig({ saved: rotated?.reader, high: null, file: 'db2' });
    second.first().state.failure = 'unreadable';
    second.tap.poke();
    await second.tap.settled();
    const again = lostOf(second)[0];
    expect(again).toBeDefined();
    const above = (again?.epoch ?? 0) > 1 || ((again?.epoch ?? 0) === 1 && (again?.incident ?? 0) > 1);
    expect(above).toBe(true);
  });

  test('BLOCKER 1: the same when the kept reader string is one this reader cannot read but still names its epoch and incident', async () => {
    const second = rig({ saved: JSON.stringify({ v: 2, e: 5, i: 3 }), high: null });
    second.first().state.failure = 'unreadable';
    second.tap.poke();
    await second.tap.settled();
    const again = lostOf(second)[0];
    expect((again?.epoch ?? 0) > 5).toBe(true);
  });

  test('BLOCKER 2: a batch the runtime refused is retried without a second gap row for the same skip, and the rows go in on the retry', async () => {
    let calls = 0;
    const r = rig({
      saved: encodeReader({ scan: { messages: [5, 'm5'] }, incident: 0, db: 'obj:1', session: 'ses_a' }),
      // The first ingest (the gap row) is taken; the rows' ingest is refused once; then everything is taken.
      ingest: () => (++calls === 2 ? err({ kind: 'translator', message: 'the translator cursor is unsafe' }) : ok({})),
    });
    r.first().state.rows = [row('m6')];
    r.first().state.scan = { messages: [10, heavy], parts: [10, heavy, 0] };
    r.tap.poke();
    await r.tap.settled();
    expect(r.tap.state()).toBe('stuck');
    expect(lostOf(r)).toHaveLength(1);
    await r.advance(LOOK_MS);
    // The retry took the rows and did not say the skip again.
    expect(lostOf(r)).toHaveLength(1);
    expect(
      r.ingests.filter(ingest => ingest.lost === undefined && (ingest.events as unknown[]).length === 1),
    ).toHaveLength(2);
    expect(r.tap.state()).toBe('idle');
    expect(decodeReader(r.ingests.at(-1)?.reader).unrecognised).toBeUndefined();
  });
});
