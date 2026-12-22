/**
 * The no-passkey fact is a COMPILE-TIME one: proved on real compiles of the contract (`Bun.build` with and without the
 * define), which start a process: `tests/integration/host/test-build-skips-passkey.test.ts`. Here: what a run answers.
 */
import { describe, expect, test } from 'bun:test';
import { TRY_INSTANCE, tryInstanceBuild } from '../../../contract/try-instance.ts';

describe('the no-passkey fact', () => {
  test('this test run (no define) is an ordinary build that asks the passkey', () => {
    expect(TRY_INSTANCE).toBe(false);
  });

  test('only the compiled value true counts; a string, a number or nothing does not', () => {
    expect(tryInstanceBuild(true)).toBe(true);
    for (const other of [undefined, false, 'true', '1', 1, null, {}]) expect(tryInstanceBuild(other)).toBe(false);
  });
});
