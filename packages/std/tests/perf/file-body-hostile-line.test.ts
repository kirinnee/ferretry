/**
 * The file body net is linear on a hostile line: a 1 MiB line built to make a credential-key scan restart inside the value
 * it just read once held the daemon for ~14 s (`password=password=…`). Any ferret can write such a file and the Files view
 * opens it, so the whole net, over one mebibyte on one line, must answer well under a second for every shape.
 *
 * Fake only: the shapes are key words repeated, and hold no value.
 */
import { describe, expect, test } from 'bun:test';
import { fileSecretRanges } from '../../src/credential-words/index.ts';
import { callProblems, describeCalls, P90_CALLS, timeCallsSync } from '../../testing/gaps.ts';

const MIB = 1024 * 1024;
const BOUND_MS = 1000;
/** Scans take 20-300 ms, so each shape is scanned 11 times and judged by its p90. */
const CALLS = P90_CALLS;

describe('the file body net on one 1 MiB line', () => {
  for (const unit of [
    'password=',
    'password=(',
    'password=/',
    'token: password=',
    'password password ',
    'a=',
    'machine login password ',
    '-----BEGIN PRIVATE KEY-----',
  ])
    test(`finishes ${JSON.stringify(unit)} repeated well under a second`, () => {
      const text = unit.repeat(Math.ceil(MIB / unit.length)).slice(0, MIB);
      const { durations } = timeCallsSync(() => fileSecretRanges(text), CALLS);
      console.info(describeCalls(durations, BOUND_MS));
      expect(callProblems(durations, BOUND_MS)).toEqual([]);
    });
});
