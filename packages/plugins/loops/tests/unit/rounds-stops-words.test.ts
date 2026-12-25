import { expect, test } from 'bun:test';
import { ROUNDS_STOPS } from '@ferretry/plugin-board/contract';
import { DEFAULT_ROUND_CAP, MISSED_ROUNDS_LIMIT } from '../../contract/index.ts';

test('the sentence Board shows beside a plan names the limits Loops really stops at', () => {
  expect(ROUNDS_STOPS).toContain(
    `stop after ${String(DEFAULT_ROUND_CAP)} rounds, or after ${String(MISSED_ROUNDS_LIMIT)} that did not finish`,
  );
});
