import { describe, expect, test } from 'bun:test';
import { ANSWER_ON_ITEM } from '@ferretry/core-asks/contract/v2';
import { restNudgeMessage } from '../../../daemon/lib/rest-nudge.ts';
import { discussionNudgeMessage } from '../../../daemon/lib/turn-nudge.ts';

/** The two nudges that start a ferret's turn teach "answer on the item" with the one shared sentence, never an `answer:` line alone. */
describe('the nudges say where the answer goes', () => {
  test('the resting-item nudge holds the shared sentence and not the old one', () => {
    const words = restNudgeMessage([{ id: 'A1', title: 'Pick a relay' } as never], 'fy');
    expect(words).toContain(ANSWER_ON_ITEM);
    expect(words).not.toContain('with an `answer:` line');
  });

  test('the discussed-item nudge holds the shared sentence and not the old one', () => {
    const words = discussionNudgeMessage(['A5'], 'fy');
    expect(words).toContain(ANSWER_ON_ITEM);
    expect(words).not.toContain('with an `answer:` line');
  });
});
