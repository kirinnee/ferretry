import { describe, it } from 'bun:test';
import should from 'should';
import { askedAgain, changedAnything, stillTrueProblem, unchangedFields } from '../../../daemon/lib/unchanged.ts';

const stored = {
  premise: 'The disk is full.',
  context: 'It fills daily.',
  whereWeAre: 'Cleaning.',
  tabs: [{ name: 'Log', body: 'x' }],
};

describe('unchanged fields', () => {
  it('names the fields that are word for word the same (spaces do not count)', () => {
    should(unchangedFields(stored, { ...stored, premise: 'The  disk is   full.', context: 'New.' })).eql([
      'premise',
      'whereWeAre',
      'tab:Log',
    ]);
  });
  it('an empty field is never unchanged', () => {
    should(unchangedFields({ premise: '' }, { premise: '' })).eql([]);
  });
  it('options and form fields compare as one', () => {
    const options = [{ label: 'A' }, { label: 'B' }];
    should(unchangedFields({ options }, { options: [{ label: 'A' }, { label: 'B' }] })).eql(['options']);
    should(unchangedFields({ options }, { options: [{ label: 'A' }, { label: 'C' }] })).eql([]);
  });
  it('changedAnything sees a changed tab or field and nothing else', () => {
    should(changedAnything(stored, stored)).be.false();
    should(changedAnything(stored, { ...stored, tabs: [] })).be.true();
  });
});

describe('still true', () => {
  it('a write that changes something and leaves fields unsaid is refused, naming them and the flag', () => {
    const said = stillTrueProblem(['premise', 'context'], [], true, 'fy', 'A12');
    should(said).containEql('premise, context').and.containEql('--still-true premise,context');
  });
  it('named fields pass', () => {
    should(stillTrueProblem(['premise'], ['premise'], true)).be.undefined();
  });
  it('a write that changes nothing is not refused here', () => {
    should(stillTrueProblem(['premise'], [], false)).be.undefined();
  });
  it('never a blanket yes', () => {
    should(stillTrueProblem(['premise'], ['all'], true)).containEql('by name');
    should(stillTrueProblem(['premise'], ['*'], true)).containEql('by name');
  });
  it('a changed field cannot be called still true; an unknown name is named', () => {
    should(stillTrueProblem(['premise'], ['context'], true)).containEql('cannot be called still true');
    should(stillTrueProblem([], ['colour'], true)).containEql('not a field');
  });
  it('a first write names nothing: no unchanged fields, no claim, no problem', () => {
    should(stillTrueProblem([], [], true)).be.undefined();
  });
});

describe('asked again', () => {
  it('got it after got it is fine', () => {
    should(askedAgain({ type: 'got-it' }, { type: 'got-it' })).be.false();
  });
  it('the same choice with the same options is refused', () => {
    const round = { type: 'choice', question: 'Which?', options: ['a', 'b'] };
    should(askedAgain(round, { ...round })).be.true();
    should(askedAgain(round, { ...round, options: ['a', 'c'] })).be.false();
  });
});
