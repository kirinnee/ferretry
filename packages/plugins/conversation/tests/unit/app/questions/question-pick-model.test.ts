import { describe, expect, test } from 'bun:test';
import { formLabelFor, pendingCardId } from '../../../../app/questions/question-pick-model.ts';

const pending = (toolUseId: string) => ({
  toolUseId,
  questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No  thanks' }] }, { question: 'When?' }],
});
const call = (callId: string, firstQuestion = 'Ship  it?', resolved = false) => ({ callId, firstQuestion, resolved });

describe('which card is the pending question', () => {
  test('a question with its own tool-use id is the card of that call, whatever the transcript holds', () => {
    expect(pendingCardId(pending('toolu_1'), [])).toBe('toolu_1');
  });

  test('a pane question is the NEWEST call, only while it is open and its first words are the same', () => {
    const pane = pending('pane:abc:1');
    expect(pendingCardId(pane, [call('toolu_old'), call('toolu_new')])).toBe('toolu_new');
    expect(pendingCardId(pane, [call('toolu_new'), call('toolu_other', 'Another?')])).toBeUndefined();
    expect(pendingCardId(pane, [call('toolu_new'), call('toolu_newest', 'Ship it?', true)])).toBeUndefined();
    expect(pendingCardId(pane, [])).toBeUndefined();
  });
});

describe('the choice a card may pick', () => {
  test('is the form’s OWN label when the words agree whatever the spacing, and nothing otherwise', () => {
    expect(formLabelFor(pending('t'), 0, 'Ship it?', 'No thanks')).toBe('No  thanks');
    expect(formLabelFor(pending('t'), 0, 'Ship it today?', 'Yes')).toBeUndefined();
    expect(formLabelFor(pending('t'), 0, 'Ship it?', 'Maybe')).toBeUndefined();
    expect(formLabelFor(pending('t'), 5, 'Ship it?', 'Yes')).toBeUndefined();
  });
});
