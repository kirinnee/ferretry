import { expect, test } from 'bun:test';
import { projectSettingsLoosens } from '../../contract/index.ts';

/**
 * A rise of the merge setting waits for the owner, but it ALLOWS NOTHING by itself: every merge still needs the judge and a yes or a
 * topic grant (`always` is only shown). The sentence used to say "ferrets gain permission to merge", which a yes would then be taken for.
 */
test('a rise of the merge setting says it allows no merge by itself', () => {
  for (const [before, after] of [
    ['never', 'ask'],
    ['ask', 'always'],
  ] as const) {
    const said = projectSettingsLoosens({ consent: { merge: before } }, { consent: { merge: after } });
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('allows no merge by itself');
    expect(said[0]).not.toContain('gain permission');
  }
  expect(projectSettingsLoosens({ consent: { merge: 'always' } }, { consent: { merge: 'ask' } })).toEqual([]);
});
