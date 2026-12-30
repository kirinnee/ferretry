import { describe, expect, test } from 'bun:test';
import { BEHIND_BOX_SENTENCE, outcomeSentence } from '../../../app/lib/voice-mode/outcome-sentence.ts';
import { BEHIND_BOX_CODE } from '../../../contract/index.ts';

describe('the sentence for how a turn ended', () => {
  test.each(['backchannel', 'stop_word', 'echo', 'other_speaker', 'speaker_unsure'])(
    'a turn dropped on purpose or with its words shown as a chip (%s) says nothing',
    code => {
      expect(outcomeSentence({ turn: 1, outcome: 'dropped', code })).toBeNull();
    },
  );

  test('a turn with no words still says so', () => {
    expect(outcomeSentence({ turn: 1, outcome: 'dropped', code: 'no_words' })).toBe('No words that time.');
  });

  test('a message that waits behind text in the ferret’s box says so; any other sent one says nothing', () => {
    expect(outcomeSentence({ turn: 1, outcome: 'sent', sendId: 'a-1', code: BEHIND_BOX_CODE })).toBe(
      BEHIND_BOX_SENTENCE,
    );
    expect(outcomeSentence({ turn: 1, outcome: 'sent', sendId: 'a-1' })).toBeNull();
  });
});
