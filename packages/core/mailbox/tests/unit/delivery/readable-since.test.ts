import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { readableSince } from '../../../contract/index.ts';

const START = 1_800_000_000_000;

test('a whole read proves absence for every send, a cut one only from where it starts, a failed one for none', () => {
  const cut = { readable: false, readableFrom: instantFromEpochMs(START), inputs: [] };
  expect(readableSince({ readable: true, inputs: [] }, 0)).toBe(true);
  expect(readableSince(cut, START)).toBe(true);
  expect(readableSince(cut, START - 1)).toBe(false);
  expect(readableSince({ readable: false, inputs: [] }, START)).toBe(false);
  expect(readableSince(cut, Number.NaN)).toBe(false);
});
