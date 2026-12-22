import { expect, test } from 'bun:test';
import { MAX_STATE_TAIL_BYTES } from '@ferretry/kernel/contract';
import { ACCEPT_LIVE, COMPACT_AT, FILE_MAX } from '../../../daemon/adapters/attempt-store.ts';

test('the attempt file bounds keep their order under what a reader accepts', () => {
  // A new send needs room below the rewrite point, a rewrite below the append limit, and the limit below the read limit.
  expect(ACCEPT_LIVE).toBeLessThan(COMPACT_AT);
  expect(COMPACT_AT).toBeLessThan(FILE_MAX);
  expect(FILE_MAX).toBeLessThan(MAX_STATE_TAIL_BYTES);
});
