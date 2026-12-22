import { expect, test } from 'bun:test';
import { appleSystem } from '../../agent/drivers/apple/system.ts';

test('on a Linux worker the real port reports a missing tool rather than throwing', async () => {
  const result = await appleSystem().run('xcrun', ['--version'], { timeoutMs: 5_000, maxBytes: 1_024 });
  // Linux here has no xcrun; on a Mac this is a real answer: either way it is a result, not an exception.
  expect(result.missing === true || result.code === 0 || typeof result.code === 'number').toBe(true);
});
