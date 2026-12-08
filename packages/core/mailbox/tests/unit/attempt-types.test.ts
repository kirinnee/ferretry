/** Type-level tests for the attempt ledger rows (CORE-0): compiled by `tsc --noEmit`, never run. */
import { test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { Attempt, AttemptState } from '../../contract/attempt.ts';

declare const at: Instant;

export const offered: Attempt = { sendId: 's1', attempt: 1, generation: 1, state: 'offered', at };
export const states: AttemptState[] = ['offered', 'claimed'];
// @ts-expect-error `unconfirmed` is a ledger fate, never an attempt row (a claimed row BECOMES it on restart)
export const fate: AttemptState = 'unconfirmed';
// @ts-expect-error an attempt names its generation
export const noGeneration: Attempt = { sendId: 's1', attempt: 1, state: 'claimed', at };

// The assertions above are compile-time (`tsc`); this keeps the file a test the runner lists.
test('the contract shapes compile', () => {});
