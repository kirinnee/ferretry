import { describe, expect, test } from 'bun:test';
import { NeedSentBack, needRepeatsTitle } from '../../../../daemon/lib/topics/need-title.ts';

/** Point of Kirin's 3:52 PM order, number 4: an ask equal or nearly equal to the title is no ask. Made-up words. */
describe('an ask that only says the title again', () => {
  const TITLE = 'Pick the colour of the new gate';
  test('equal, a start of it, or nearly the same words repeat it', () => {
    for (const need of [
      'Pick the colour of the new gate',
      'Pick the colour of the new gate.',
      'Pick the gate colour',
      'pick the colour',
      'Colour of the new gate',
    ])
      expect(needRepeatsTitle(TITLE, need), need).toBe(true);
  });
  test('an ask that says more than the title does not', () => {
    for (const need of [
      'Green or grey, the painter comes on Monday.',
      'Tell me which of the two samples you like, and if the hedge should match.',
      'not-needed',
    ])
      expect(needRepeatsTitle(TITLE, need), need).toBe(false);
  });
  test('sent back once per key, then through', () => {
    const back = new NeedSentBack(2);
    expect([back.first('a'), back.first('a'), back.first('b'), back.first('c'), back.first('a')]).toEqual([
      true,
      false,
      true,
      true,
      true,
    ]);
  });
});
