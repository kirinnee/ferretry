/**
 * R2 (M-1): a profile's derived scope (`profileScope`, `layersScope`) folds a base reached by many paths once, so a
 * 20-deep diamond (2^20 paths) is answered at once. What the fold answers is tests/unit/lib/account-scope-memo.test.ts,
 * on a 4-deep one; this file holds only the time.
 */
import { describe, it } from 'bun:test';
import { callProblems, timeCallsSync } from '@ferretry/std/testing/gaps';
import should from 'should';
import { layersScope, profileScope } from '../../../daemon/lib/account/scope.ts';
import { catalogueOf, diamond } from '../../support/scope-diamond.ts';

/** The deadline: a pure fold answers in milliseconds; walking every path is minutes. */
const DEADLINE_MS = 1000;

describe('R2 the scope fold answers a 20-deep diamond at once', () => {
  it('R2 should fold a draft that edits the diamond’s bottom to name its top (a loop cut under every path) inside the deadline', () => {
    // a0 reaches the Claude leaf; every path of a0 ends back at b20, which is on the chain, so a fold that remembers
    // nothing below a cut walks all 2^20 of them.
    const { durations, last: actual } = timeCallsSync(() =>
      layersScope(catalogueOf(diamond(20)), ['profile/a0', 'mcp/cx'], 'b20'),
    );

    should(actual).deepEqual({
      kind: 'mixed',
      layers: [
        { harness: 'claude', layer: 'profile/a0' },
        { harness: 'codex', layer: 'mcp/cx' },
      ],
    });
    should(callProblems(durations, DEADLINE_MS)).deepEqual([]);
  });

  it('R2 should fold a 20-deep diamond (2^20 paths) inside the deadline, keeping a Claude leaf at the bottom', () => {
    const { durations, last: actual } = timeCallsSync(() => profileScope(catalogueOf(diamond(20)), 'a0'));

    should(actual).deepEqual({ kind: 'scoped', scope: 'claude' });
    should(callProblems(durations, DEADLINE_MS)).deepEqual([]);
  });
});
