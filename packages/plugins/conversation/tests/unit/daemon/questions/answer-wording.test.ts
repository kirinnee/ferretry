import { describe, it } from 'bun:test';
import should from 'should';
import {
  answerPaused,
  BOXES_BESIDE_WORDS,
  NOTHING_TYPED_SEND_AGAIN,
  wordsTooLong,
  isQuestionScopedRequestId,
  OTHER_WORDS_STAND,
  wordsLeftOnForm,
} from '../../../../daemon/questions/lib/answer-wording.ts';

describe('answer wording', () => {
  it('recognises the one-id-per-question shape an app built before answer digests mints', () => {
    should(isQuestionScopedRequestId('question:daemon-a:session-1:toolu_01')).be.true();
  });

  it.each([
    ['the current one-id-per-answer shape', 'question:daemon-a:session-1:toolu_01:0123456789abcdef0123456789abcdef'],
    ['a CLI or API caller id', 'answer-1'],
    ['a different prefix', 'answer:daemon-a:session-1:toolu_01'],
  ])('does not mistake %s for a stale app', (_name, requestId) => {
    should(isQuestionScopedRequestId(requestId)).be.false();
  });
});

describe('what a person is told when words were typed on the form, by case', () => {
  it.each([
    [
      'enter',
      'Your answer is typed in the question, but not sent. Open the Console tab, check it, and press Enter to send it, or change it there.',
    ],
    [
      'submit',
      'Your answer is typed in the question, but not sent. Open the Console tab, check it, and go to Submit and press Enter to send it, or change it there.',
    ],
    ['form', 'Your answer is typed in the question, but not sent. Open the Console tab and finish the form there.'],
    [
      'differs',
      'The question shows other words than yours, so nothing was sent. Open the Console tab, look at them and correct them before you send.',
    ],
    ['maybe-sent', 'Your answer may have been sent. Look in the Console tab before you answer again.'],
  ] as const)('says the right thing for %s', (how, sentence) => {
    should(wordsLeftOnForm(how)).equal(sentence);
  });

  it('never offers Enter beside other words, nor "not sent" after an Enter', () => {
    should(wordsLeftOnForm('differs')).not.match(/press Enter/u);
    should(wordsLeftOnForm('maybe-sent')).not.match(/not sent/u);
  });

  it('says nothing was typed after a refused paste, and how many letters go in a small window', () => {
    should(NOTHING_TYPED_SEND_AGAIN).equal('Nothing was typed and the question is still open. Send your answer again.');
    should(wordsTooLong(10)).equal(
      'Your answer is too long for this ferret’s small window, so nothing was typed. Type it in the Console tab.',
    );
    should(wordsTooLong(780)).equal(
      'Your answer is too long for this ferret’s small window, so nothing was typed. Shorten it to about 780 letters, or type it in the Console tab.',
    );
  });

  it('has a sentence of its own for other words already standing, and for boxes beside the words', () => {
    should(OTHER_WORDS_STAND).match(/already holds other words, so this answer was not typed/u);
    should(BOXES_BESIDE_WORDS).match(/leave only the words ticked/u);
  });
});

describe('paused answer wording', () => {
  it('names the question a drive stopped at and how many are answered', () => {
    should(answerPaused({ stoppedAt: 2, answered: [true, true, false, false] })).equal(
      'Stopped at question 3 of 4 (2 of 4 answered). Nothing was sent yet and the form is still open: resume to answer the rest, or finish it in the Console tab.',
    );
  });
});
