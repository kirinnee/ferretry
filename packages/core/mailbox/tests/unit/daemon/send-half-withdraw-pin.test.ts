import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The outbox answers `withdrawn`, `claimed` or `not-held` (the tail send reads `not-held` as unknown). The existing send path
 * must keep behaving as before: it asks the outbox once, marks the channel broken ONLY for `claimed`, and treats every other
 * answer as "taken back", which is what `not-held` was before it had its own word.
 */
test('the send path reads a withdrawal only as "claimed or not", so a not-held answer behaves as withdrawn did', () => {
  const source = readFileSync(join(import.meta.dir, '../../../daemon/send-half.ts'), 'utf8');
  const uses = source.split('\n').filter(text => text.includes('claude.withdraw('));
  expect(uses).toHaveLength(1);
  expect(uses[0]).toContain("=== 'claimed'");
});
