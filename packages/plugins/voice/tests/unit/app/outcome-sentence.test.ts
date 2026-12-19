import { describe, expect, test } from 'bun:test';
import { outcomeSentence } from '../../../app/lib/voice-mode/outcome-sentence.ts';

describe('the sentence for how a turn ended', () => {
  test.each(['backchannel', 'stop_word', 'echo'])('a turn dropped on purpose (%s) says nothing', code => {
    expect(outcomeSentence({ turn: 1, outcome: 'dropped', code })).toBeNull();
  });

  test('a turn with no words still says so', () => {
    expect(outcomeSentence({ turn: 1, outcome: 'dropped', code: 'no_words' })).toBe('No words that time.');
  });
});
