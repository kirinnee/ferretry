import { expect, test } from 'bun:test';
import { ObjectFeed, skipStale } from '../../../host/sync/lib/feed.ts';
import {
  SYNC_CATCH_UP_MAX_CHANGES,
  SYNC_CATCH_UP_MAX_BYTES,
  SYNC_FRAME_MAX_BYTES,
  SYNC_MAX_PENDING_CHANGES,
} from '../../../host/sync/lib/limits.ts';
import { streamDataRecord } from '../../../host/session/wire/records.ts';
import { FakeSource, append, text } from './support.ts';

function follow(source: FakeSource): {
  feed: ObjectFeed;
  frames: Record<string, unknown>[];
  guarded: boolean[];
  ended: { count: number };
} {
  const frames: Record<string, unknown>[] = [];
  const guarded: boolean[] = [];
  const ended = { count: 0 };
  const feed = new ObjectFeed(
    'thing:a',
    source,
    (frame, isGuarded) => {
      frames.push(JSON.parse(frame.text));
      guarded.push(isGuarded);
    },
    () => {
      ended.count += 1;
    },
  );
  return { feed, frames, guarded, ended };
}
const kinds = (frames: Record<string, unknown>[]): unknown[] => frames.map(frame => frame.t);

test('from none: one reset with the state at the head, then live changes in order', () => {
  // Arrange
  const source = new FakeSource();
  source.push(append('a'));
  const { feed, frames } = follow(source);
  // Act
  feed.start('none');
  source.push(append('b'));
  // Assert
  expect(frames[0]).toEqual({
    t: 'sync-reset',
    object: 'thing:a',
    version: { epoch: 1, seq: 1 },
    snapshot: { count: 1 },
    more: false,
  });
  expect(frames[1]).toMatchObject({ t: 'sync-change', version: { epoch: 1, seq: 2 } });
  expect(frames).toHaveLength(2);
});

test('a device already at the head gets one idle at that version and then live changes', () => {
  const source = new FakeSource();
  source.push(append('a'));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 1 });
  source.push(append('b'));
  expect(frames[0]).toEqual({ t: 'sync-idle', object: 'thing:a', version: { epoch: 1, seq: 1 } });
  expect(kinds(frames)).toEqual(['sync-idle', 'sync-change']);
});

test('resume after a drop: only what is newer, in order, then idle at the last version sent', () => {
  const source = new FakeSource();
  for (const item of ['a', 'b', 'c', 'd']) source.push(append(item));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 2 });
  expect(frames).toEqual([
    {
      t: 'sync-change',
      object: 'thing:a',
      version: { epoch: 1, seq: 4 },
      change: { op: 'append', items: ['c', 'd'] },
    },
    { t: 'sync-idle', object: 'thing:a', version: { epoch: 1, seq: 4 } },
  ]);
  // What comes after it is a change of its own, in line.
  source.push(append('e'));
  expect(frames.at(-1)).toMatchObject({ version: { epoch: 1, seq: 5 }, change: { op: 'append', items: ['e'] } });
});

test('a hundred missed rows are one message, and nothing but rows in a row is joined', () => {
  const source = new FakeSource();
  for (let n = 1; n <= 100; n += 1) source.push(append(`${n}`));
  source.push({ op: 'gap', reason: 'too-large' });
  source.push(append('101'));
  source.push(append('102'));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 0 });
  expect(
    frames.map(({ t, version, change }) => [t, (version as { seq: number }).seq, (change as { op?: string })?.op]),
  ).toEqual([
    ['sync-change', 100, 'append'],
    ['sync-change', 101, 'gap'],
    ['sync-change', 103, 'append'],
    ['sync-idle', 103, undefined],
  ]);
  const items = frames.flatMap(({ change }) => (change as { items?: string[] } | undefined)?.items ?? []);
  expect(items).toEqual(Array.from({ length: 102 }, (_, at) => `${at + 1}`));
  // What the source holds is as it was.
  expect(source.log.every(({ change }) => change.op !== 'append' || change.items.length === 1)).toBe(true);
});

test('rows that do not fit one message go as several, each as full as it may be, and none is lost', () => {
  const source = new FakeSource();
  // Nothing but quotes: escaped twice on the way, so each takes about four times its letters.
  for (let n = 0; n < 9; n += 1) source.push(append(`${n}${'"'.repeat(4_000)}`));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 0 });
  const changes = frames.filter(frame => frame.t === 'sync-change');
  expect(changes.length).toBeGreaterThan(1);
  expect(changes.length).toBeLessThan(9);
  expect(changes.flatMap(({ change }) => (change as { items: string[] }).items.map(item => item[0]))).toEqual([
    ...'012345678',
  ]);
  for (const change of changes) expect(streamDataRecord(JSON.stringify(change))).not.toBeNull();
});

test('skip-stale: a run of text changes is sent as its last one; other changes stay', () => {
  const source = new FakeSource();
  source.push(append('a'));
  source.push(text('he'));
  source.push(text('hell'));
  source.push(text('hello'));
  source.push(append('b'));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 0 });
  expect(frames.filter(frame => frame.t === 'sync-change').map(frame => frame.version)).toEqual([
    { epoch: 1, seq: 1 },
    { epoch: 1, seq: 4 },
    { epoch: 1, seq: 5 },
  ]);
  expect(skipStale([])).toEqual([]);
});

test('too far behind gets one reset, never a replay of thousands', () => {
  const source = new FakeSource();
  for (let n = 0; n <= SYNC_CATCH_UP_MAX_CHANGES; n += 1) source.push(append(`${n}`));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 0 });
  expect(kinds(frames)).toEqual(['sync-reset']);
  expect(frames[0]).toMatchObject({ version: { epoch: 1, seq: SYNC_CATCH_UP_MAX_CHANGES + 1 } });
});

test('a catch-up over the byte budget is a reset', () => {
  const source = new FakeSource();
  const big = 'x'.repeat(SYNC_FRAME_MAX_BYTES - 1024);
  for (let n = 0; n < Math.ceil(SYNC_CATCH_UP_MAX_BYTES / (SYNC_FRAME_MAX_BYTES - 1024)) + 1; n += 1)
    source.push(append(big));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 0 });
  expect(kinds(frames)).toEqual(['sync-reset']);
});

test('a single change too big for one frame turns the catch-up into a reset', () => {
  const source = new FakeSource();
  source.push(append('x'.repeat(SYNC_FRAME_MAX_BYTES)));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 0 });
  expect(kinds(frames)).toEqual(['sync-reset']);
});

test('another epoch, a version ahead of the head, or a floor the source no longer keeps: one reset each', () => {
  for (const from of [
    { epoch: 0, seq: 1 },
    { epoch: 1, seq: 9 },
    { epoch: 1, seq: 0 },
  ]) {
    const source = new FakeSource();
    source.floor = 1;
    source.push(append('a'));
    source.push(append('b'));
    const { feed, frames } = follow(source);
    feed.start(from);
    expect(kinds(frames)).toEqual(['sync-reset']);
  }
});

test('a source answer that does not line up (a hole, another epoch, nothing) is a reset, not a guess', () => {
  const answers = [
    [{ version: { epoch: 1, seq: 3 }, change: append('c') }],
    [{ version: { epoch: 2, seq: 2 }, change: append('c') }],
    [],
  ];
  for (const answer of answers) {
    const source = new FakeSource();
    source.push(append('a'));
    source.push(append('b'));
    source.overrides.since = () => answer;
    const { feed, frames } = follow(source);
    feed.start({ epoch: 1, seq: 1 });
    expect(kinds(frames)).toEqual(['sync-reset']);
  }
});

test('a change that arrives while the catch-up runs is held, then delivered once and in order', () => {
  const source = new FakeSource();
  source.push(append('a'));
  source.push(append('b'));
  const { feed, frames } = follow(source);
  source.overrides.since = () => {
    const older = source.log.filter(record => record.version.seq > 1);
    source.overrides.since = undefined;
    source.push(append('c'));
    return older;
  };
  feed.start({ epoch: 1, seq: 1 });
  expect(frames.map(frame => [frame.t, (frame.version as { seq: number }).seq])).toEqual([
    ['sync-change', 2],
    ['sync-idle', 2],
    ['sync-change', 3],
  ]);
});

test('a change the reset already covers is dropped, not repeated', () => {
  const source = new FakeSource();
  source.push(append('a'));
  const { feed, frames } = follow(source);
  source.midResume = () => {
    source.midResume = undefined;
    source.push(append('b'));
  };
  feed.start('none');
  expect(kinds(frames)).toEqual(['sync-reset']);
  expect(frames[0]).toMatchObject({ version: { epoch: 1, seq: 2 } });
});

test('a live change at or under what was sent is dropped (exactly once by version)', () => {
  const source = new FakeSource();
  const first = source.push(append('a'));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 1 });
  for (const listener of source.listeners) listener(first);
  expect(kinds(frames)).toEqual(['sync-idle']);
});

test('a live hole, another epoch, or a change too big for a frame is a reset, never a silent gap', () => {
  const source = new FakeSource();
  source.push(append('a'));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 1 });
  source.quietly(append('b'));
  source.push(append('c'));
  expect(kinds(frames)).toEqual(['sync-idle', 'sync-reset']);
  source.epoch = 2;
  source.log.length = 0;
  source.push(append('d'));
  expect(kinds(frames)).toEqual(['sync-idle', 'sync-reset', 'sync-reset']);
  source.push(append('x'.repeat(SYNC_FRAME_MAX_BYTES)));
  expect(kinds(frames)).toEqual(['sync-idle', 'sync-reset', 'sync-reset', 'sync-reset']);
});

test('an object that does not exist, or a source that throws, ends the subscription with gone', () => {
  const missing = new FakeSource();
  missing.exists = false;
  const a = follow(missing);
  a.feed.start('none');
  expect(a.frames).toEqual([{ t: 'sync-gone', object: 'thing:a' }]);
  expect(a.guarded).toEqual([false]);
  expect(a.feed.ended).toBe(true);

  for (const break_ of ['follow', 'head', 'since', 'snapshot'] as const) {
    const source = new FakeSource();
    source.push(append('a'));
    source.push(append('b'));
    source.overrides[break_] = () => {
      throw new Error('boom');
    };
    const { feed, frames } = follow(source);
    feed.start(break_ === 'since' ? { epoch: 1, seq: 1 } : 'none');
    expect(frames).toEqual([{ t: 'sync-gone', object: 'thing:a' }]);
    expect(feed.ended).toBe(true);
  }
});

test('a snapshot the source cannot give, or one that does not fit a frame, ends with gone', () => {
  const none = new FakeSource();
  none.overrides.snapshot = () => undefined;
  const a = follow(none);
  a.feed.start('none');
  expect(kinds(a.frames)).toEqual(['sync-gone']);

  const huge = new FakeSource();
  huge.overrides.snapshot = () => ({
    version: { epoch: 1, seq: 0 },
    page: 'x'.repeat(SYNC_FRAME_MAX_BYTES),
    more: false,
  });
  const b = follow(huge);
  b.feed.start('none');
  expect(kinds(b.frames)).toEqual(['sync-gone']);
});

test('a live reset whose snapshot throws ends with gone', () => {
  const source = new FakeSource();
  source.push(append('a'));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 1 });
  source.overrides.snapshot = () => {
    throw new Error('boom');
  };
  source.quietly(append('b'));
  source.push(append('c'));
  expect(kinds(frames)).toEqual(['sync-idle', 'sync-gone']);
});

test('end says gone once; stop says nothing; nothing is delivered afterwards', () => {
  const source = new FakeSource();
  source.push(append('a'));
  const one = follow(source);
  one.feed.start({ epoch: 1, seq: 1 });
  one.feed.end();
  one.feed.end();
  source.push(append('b'));
  expect(kinds(one.frames)).toEqual(['sync-idle', 'sync-gone']);
  expect(source.listeners.size).toBe(0);

  const two = follow(source);
  two.feed.start({ epoch: 1, seq: 2 });
  two.feed.stop();
  source.push(append('c'));
  expect(kinds(two.frames)).toEqual(['sync-idle']);
  expect(source.listeners.size).toBe(0);
});

test('a change that arrives after the feed ended during its own catch-up is ignored', () => {
  const source = new FakeSource();
  source.push(append('a'));
  const { feed, frames } = follow(source);
  source.midResume = () => {
    source.midResume = undefined;
    feed.stop();
    source.push(append('b'));
  };
  feed.start('none');
  expect(frames).toEqual([]);
  expect(source.listeners.size).toBe(0);
});

test('a feed that ends itself tells its owner once; a stop or a caller-asked stop does not', () => {
  const source = new FakeSource();
  source.exists = false;
  const gone = follow(source);
  gone.feed.start('none');
  gone.feed.end();
  expect(kinds(gone.frames)).toEqual(['sync-gone']);
  expect(gone.ended.count).toBe(1);
  const stopped = follow(new FakeSource());
  stopped.feed.start('none');
  stopped.feed.stop();
  expect(stopped.ended.count).toBe(0);
});

test('live changes held during the catch-up are capped: past the cap a reset supersedes them', () => {
  const source = new FakeSource();
  const stale = { epoch: 1, seq: 0 };
  let flooded = false;
  // The source's page is older than every held change, so each held change would otherwise follow it.
  source.overrides.snapshot = () => {
    if (!flooded) {
      flooded = true;
      for (let n = 0; n <= SYNC_MAX_PENDING_CHANGES; n += 1) source.push(append(`${n}`));
    }
    return { version: stale, page: 'old', more: false };
  };
  const { feed, frames } = follow(source);
  feed.start('none');
  expect(kinds(frames)).toEqual(['sync-reset', 'sync-reset']);
});

test('a catch-up is budgeted in carried bytes: frames that fit as JSON but not as records are one reset', () => {
  const source = new FakeSource();
  for (let n = 0; n < 31; n += 1) source.push(append('"'.repeat(16_000)));
  const { feed, frames } = follow(source);
  feed.start({ epoch: 1, seq: 0 });
  expect(kinds(frames)).toEqual(['sync-reset']);
});

test('a live change that fits as JSON but not as a record becomes a reset', () => {
  const source = new FakeSource();
  const { feed, frames } = follow(source);
  feed.start('none');
  source.push(append('"'.repeat(20_000)));
  expect(kinds(frames)).toEqual(['sync-reset', 'sync-reset']);
});
