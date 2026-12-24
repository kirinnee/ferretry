import { describe, it } from 'bun:test';
import should from 'should';
import { decidedLine, finishedOf, finishedWords, withFinished } from '../../../daemon/lib/finished.ts';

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
  it('the fact lives in the version row JSON, not in the words', () => {
    const row = JSON.stringify(withFinished({ why: 'Finished: x' }, false));
    should(finishedOf(row)).eql({ answered: false });
    should(finishedOf(JSON.stringify({ why: 'Finished: typed by a ferret' }))).be.undefined();
  });
  it('a row of today, a broken text and a wrong shape carry no fact', () => {
    should(finishedOf(undefined)).be.undefined();
    should(finishedOf('not json')).be.undefined();
    should(finishedOf(JSON.stringify({ finished: { answered: 'yes' } }))).be.undefined();
  });
  it('no decision, no line', () => {
    should(decidedLine(undefined, () => undefined)).be.undefined();
    should(decidedLine({ effect: 'dismiss' }, () => undefined)).be.undefined();
  });
});
