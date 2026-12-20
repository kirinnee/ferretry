import { expect, test } from 'bun:test';
import { ContextRetention, type RetentionStanding } from '../../../daemon/lib/context/retention.ts';

test('only gone removes a fold; unavailable, errors and archived-present preserve it', async () => {
  // Arrange: absence is a committed answer, not an exception or a missing live row.
  let standing: RetentionStanding = 'unavailable';
  let broken = false;
  const removed: string[] = [];
  const discarded: string[] = [];
  const subject = new ContextRetention({
    standing: async () => {
      if (broken) throw new Error('booting');
      return standing;
    },
    list: async () => ['fixture'],
    remove: async id => {
      removed.push(id);
    },
    discard: id => discarded.push(id),
    yieldToLoop: async () => undefined,
  });
  // Act / Assert: unknown never means deleted.
  expect(await subject.check('fixture')).toBe('unavailable');
  broken = true;
  expect(await subject.check('fixture')).toBe('unavailable');
  broken = false;
  standing = 'present';
  await subject.sweep();
  expect(removed).toEqual([]);
  standing = 'gone';
  await subject.sweep();
  expect(removed).toEqual(['fixture']);
  expect(discarded).toEqual(['fixture']);
});

test('a crash-orphan sweep is bounded, coalesced, abortable, and one refused deletion does not stop the others', async () => {
  // Arrange: emulate orphan files left after a crash between write and check.
  const names = Array.from({ length: 65 }, (_, n) => `orphan-${String(n)}`);
  let releases: (() => void) | undefined;
  const listing = new Promise<void>(resolve => {
    releases = resolve;
  });
  const removed: string[] = [];
  let listings = 0;
  let yields = 0;
  let broken = false;
  const subject = new ContextRetention({
    standing: async () => 'gone',
    list: async () => {
      listings += 1;
      await listing;
      if (broken) throw new Error('io');
      return names;
    },
    remove: async id => {
      removed.push(id);
      if (id === names[0]) throw new Error('refused');
    },
    discard: () => undefined,
    yieldToLoop: async () => {
      yields += 1;
    },
  });
  // Act: callers join a single sweep; after a crash it removes every proved-gone orphan.
  const first = subject.sweep();
  const second = subject.sweep();
  releases?.();
  await Promise.all([first, second]);
  // Assert: no file failure turns a sweep into a process-wide purge failure.
  expect(listings).toBe(1);
  expect(removed).toEqual(names);
  expect(yields).toBe(2);
  const stop = new AbortController();
  stop.abort();
  await subject.sweep(stop.signal);
  expect(removed).toHaveLength(65);
  broken = true;
  await subject.sweep();
  expect(removed).toHaveLength(65);
});
