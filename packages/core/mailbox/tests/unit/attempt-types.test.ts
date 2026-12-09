/** Type-level tests for the attempt ledger rows (CORE-0): the assertions are compile-time (`tsc --noEmit`). */
import { expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { Attempt, AttemptState } from '../../contract/attempt.ts';

export function attemptTypeChecks(at: Instant): void {
  ({ sendId: 's1', attempt: 1, generation: 1, state: 'offered', at }) satisfies Attempt;
  ['offered', 'claimed'] as const satisfies readonly AttemptState[];
  // @ts-expect-error `unconfirmed` is a ledger fate, never an attempt row (a claimed row BECOMES it on restart)
  'unconfirmed' satisfies AttemptState;
  // @ts-expect-error an attempt names its generation
  ({ sendId: 's1', attempt: 1, state: 'claimed', at }) satisfies Attempt;
}

test('the attempt row shapes compile (checked by tsc, not at run time)', () => {
  expect(typeof attemptTypeChecks).toBe('function');
});
