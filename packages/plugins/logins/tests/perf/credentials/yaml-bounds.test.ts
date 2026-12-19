import { describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { parseModelCatalogText } from '../../../daemon/lib/catalog/catalog.ts';
import { parsePresetText } from '../../../daemon/lib/presets/catalog.ts';
import { HOSTILE } from '../../support/hostile-catalog-yaml.ts';

// The catalogue and preset readers refuse a hostile text promptly. The sentence is
// tests/unit/credentials/yaml-bounds.test.ts; this file holds only the time.

const FAST_MS = 2000;
/** The slowest shapes take ~100 ms a read, so each shape is read 11 times and judged by its p90. */
const CALLS = P90_CALLS;

describe('logins: the catalogue readers answer a hostile text promptly', () => {
  for (const [shape, { text }] of Object.entries(HOSTILE)) {
    test(`logins parseModelCatalogText, ${shape}`, () => {
      const hostile = text();
      const { durations } = timeCallsSync(() => parseModelCatalogText('hostile', hostile, 'file'), CALLS);
      console.info(describeCalls(durations, FAST_MS));
      expect(callProblems(durations, FAST_MS)).toEqual([]);
    });

    test(`logins parsePresetText, ${shape}`, () => {
      const hostile = text();
      const { durations } = timeCallsSync(() => parsePresetText('hostile', hostile, 'file'), CALLS);
      console.info(describeCalls(durations, FAST_MS));
      expect(callProblems(durations, FAST_MS)).toEqual([]);
    });
  }
});
