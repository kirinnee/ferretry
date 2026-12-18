/** The assertions are compile-time, in `tests/types/tail.types.ts` (checked by tsc); this keeps the file in the unit run. */
import { expect, test } from 'bun:test';
import { tailV2TypeChecks } from '../types/tail.types.ts';

test('the tail v2 contract shapes compile (checked by tsc, not at run time)', () => {
  expect(typeof tailV2TypeChecks).toBe('function');
});
