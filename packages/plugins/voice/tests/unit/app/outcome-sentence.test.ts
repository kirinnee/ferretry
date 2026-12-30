import { describe, expect, test } from 'bun:test';
import { outcomeSentence } from '../../../app/lib/voice-mode/outcome-sentence.ts';

describe('the sentence for how a turn ended', () => {
  test.each(['backchannel', 'stop_word', 'echo', 'other_speaker', 'speaker_unsure'])(
    'a turn dropped on purpose or with its words shown as a chip (%s) says nothing',
    code => {
      expect(outcomeSentence({ turn: 1, outcome: 'dropped', code })).toBeNull();
    },
  );

  test('a turn with no words still says so', () => {
    expect(outcomeSentence({ turn: 1, outcome: 'dropped', code: 'no_words' })).toBe(
      'I did not catch that. Say it again.',
    );
  });
});
