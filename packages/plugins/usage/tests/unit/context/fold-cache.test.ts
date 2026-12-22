import { expect, test } from 'bun:test';
import { MemoryFoldCache, FOLD_CACHE_LIMITS, estimatedFoldBytes } from '../../../daemon/lib/context/fold-cache.ts';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';

test('the memory LRU caps count, touches reads, and never evicts an active reader', async () => {
  // Arrange
  const subject = new MemoryFoldCache();
  const release = subject.pin('0');
  for (let i = 0; i < FOLD_CACHE_LIMITS.count; i++) await subject.write(String(i), emptyFold());
  await subject.read('1');
  // Act
  expect(await subject.write('new', emptyFold())).toBe(true);
  // Assert
  expect(await subject.read('0')).toBeDefined();
  expect(await subject.read('1')).toBeDefined();
  expect(await subject.read('2')).toBeUndefined();
  release();
  subject.remove('0');
  subject.remove('missing');
  expect(await subject.read('0')).toBeUndefined();
});

test('the byte cap evicts before admission and refuses an oversized fold', async () => {
  // Arrange
  const subject = new MemoryFoldCache();
  const fold = { ...emptyFold(), lastSettings: 'x'.repeat(200_000) };
  expect(estimatedFoldBytes(fold)).toBeGreaterThan(800_000);
  // Act
  for (let i = 0; i < 200; i++) await subject.write(String(i), { ...fold });
  // Assert
  expect(await subject.read('0')).toBeUndefined();
  expect(await subject.read('199')).toBeDefined();
  expect(await subject.write('large', { ...fold, lastSettings: 'x'.repeat(FOLD_CACHE_LIMITS.perFold) })).toBe(false);
  expect(await subject.read('large')).toBeUndefined();
});

test('all pinned entries refuse another admission instead of evicting a reader', async () => {
  // Arrange
  const subject = new MemoryFoldCache();
  for (let i = 0; i < FOLD_CACHE_LIMITS.count; i++) {
    await subject.write(String(i), emptyFold());
    subject.pin(String(i));
  }
  // Act / Assert
  expect(await subject.write('new', emptyFold())).toBe(false);
  expect(await subject.read('0')).toBeDefined();
  expect(await subject.write('0', emptyFold())).toBe(true);
});
