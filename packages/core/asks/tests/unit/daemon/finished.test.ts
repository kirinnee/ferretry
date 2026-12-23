import { describe, it } from 'bun:test';
import should from 'should';
import { decidedLine, finishedWords, isFinishedWords } from '../../../daemon/lib/finished.ts';

describe('finished items', () => {
  it('an answered one says the result and what he decided', () => {
    const words = finishedWords({
      result: 'The server runs at home.',
      question: 'Where?',
      decided: decidedLine({ effect: 'choose', choice: 'o1' }, c => (c === 'o1' ? 'Home server' : undefined)),
      answered: true,
    });
    should(words).equal('Finished: The server runs at home.\n\nYou chose Home server.');
  });
  it('a question he never answered says so first and is never read as answered', () => {
    const words = finishedWords({
      result: 'Not needed now.',
      question: 'Which plan?',
      decided: undefined,
      answered: false,
    });
    should(words.split('\n')[0]).equal('You did not answer this: Which plan?');
    should(words).not.containEql('You chose');
  });
  it('the mark: both leads, nothing else', () => {
    should(isFinishedWords('Finished: x')).be.true();
    should(isFinishedWords('You did not answer this: q')).be.true();
    should(isFinishedWords('Pick a plan')).be.false();
    should(isFinishedWords(undefined)).be.false();
  });
  it('no decision, no line', () => {
    should(decidedLine(undefined, () => undefined)).be.undefined();
    should(decidedLine({ effect: 'dismiss' }, () => undefined)).be.undefined();
  });
});
