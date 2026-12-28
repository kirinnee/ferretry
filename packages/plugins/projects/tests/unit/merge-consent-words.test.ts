import { expect, test } from 'bun:test';
import { projectSettingsLoosens } from '../../contract/index.ts';

/**
 * A rise of the merge setting waits for the owner, but it ALLOWS NOTHING by itself: git-accounts' resolver still asks for each merge after
 * the judge unless a topic grant covers it (git-accounts merge-consent.test.ts: 'the project setting `always` allows nothing by itself: the
 * lead is still asked'). The sentence used to say "ferrets gain permission to merge", which a yes would then be taken for.
 */
test('a rise of the merge setting says from what to what, and that each merge still needs its own approval', () => {
  for (const [before, after] of [
    ['never', 'ask'],
    ['ask', 'always'],
  ] as const) {
    const said = projectSettingsLoosens({ consent: { merge: before } }, { consent: { merge: after } });
    expect(said).toHaveLength(1);
    expect(said[0]).toBe(
      `merging pull requests of this project goes from ${before} to ${after}; each merge still needs its own approval`,
    );
    expect(said[0]).not.toContain('gain permission');
  }
  expect(projectSettingsLoosens({ consent: { merge: 'always' } }, { consent: { merge: 'ask' } })).toEqual([]);
});
