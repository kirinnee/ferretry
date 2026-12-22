import { describe, expect, test } from 'bun:test';
import { refuseTryBoot, tryBootRefusalFor } from '../../../host/try-boot.ts';

/**
 * An ordinary build never looks at its environment for a try boot (`TRY_INSTANCE` is a compile-time `false`). What a try
 * build does with the define compiled in is proved on REAL compiles of the boot guard, which need a bundler and a child
 * process: `tests/integration/host/try-boot.test.ts`. The sentences themselves are `../contract/try-instance.test.ts`.
 */
describe('an ordinary build (no define)', () => {
  test('never refuses, whatever its environment says', () => {
    expect(tryBootRefusalFor({}, 7457)).toBeUndefined();
    expect(tryBootRefusalFor({ FY_TRY_SLOT: '9' }, 80)).toBeUndefined();
    expect(refuseTryBoot({}, 7457, 'fyd', () => expect.unreachable())).toBeUndefined();
  });
});
