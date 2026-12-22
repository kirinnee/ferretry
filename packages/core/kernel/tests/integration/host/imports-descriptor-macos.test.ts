/**
 * The macOS sweep of the R-0198 descriptor walk: a host with no `/proc/self/fd`, the C calls loaded as stand-ins. The
 * Linux sweep and the single cases are imports-descriptor.test.ts; the helpers are imports-descriptor-support.ts.
 */
import { afterEach, describe, test } from 'bun:test';
import { VERBS, cleanUp, expectNothingOutside, sweep } from './imports-descriptor-support.ts';

afterEach(cleanUp);

describe('R-0198 imports reaches its scoped folder by descriptor: a folder swapped for a link inside ONE call', () => {
  for (const host of ['macOS'] as const) {
    for (const which of ['c', 'b', 'a'] as const) {
      for (const verb of VERBS) {
        test(`R-0198 ${host}: ${verb} with the ${which === 'c' ? 'scoped folder' : which === 'b' ? "scoped folder's parent" : 'first folder below the anchor'} swapped at any step answers nothing outside`, async () => {
          const { dry, seen } = await sweep(host, verb, which);
          expectNothingOutside(dry, seen);
        }, 120_000);
      }
    }
  }
});
