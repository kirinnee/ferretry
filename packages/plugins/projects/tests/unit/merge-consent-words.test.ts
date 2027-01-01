import { expect, test } from 'bun:test';
import { projectSettingsLoosens } from '../../contract/index.ts';

/**
 * A rise of the merge setting waits for the owner; the sentence says from what to what and never "ferrets gain permission to merge".
 */
test('a rise of the merge setting says from what to what', () => {
  for (const [before, after] of [
    ['never', 'ask'],
    ['ask', 'always'],
  ] as const) {
    const said = projectSettingsLoosens({ consent: { merge: before } }, { consent: { merge: after } });
    expect(said).toHaveLength(1);
    expect(said[0]).toBe(`merging pull requests of this project goes from ${before} to ${after}`);
    expect(said[0]).not.toContain('gain permission');
  }
  expect(projectSettingsLoosens({ consent: { merge: 'always' } }, { consent: { merge: 'ask' } })).toEqual([]);
  // Nothing written reads as always: asking first is a tightening, and taking "ask first" away is a rise.
  expect(projectSettingsLoosens(undefined, { consent: { merge: 'ask' } })).toEqual([]);
  expect(projectSettingsLoosens({ consent: { merge: 'ask' } }, undefined)).toHaveLength(1);
});
