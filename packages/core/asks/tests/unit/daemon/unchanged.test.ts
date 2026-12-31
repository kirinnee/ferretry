import { describe, it } from 'bun:test';
import should from 'should';
import { askedAgain, unchangedFields, unchangedLine } from '../../../daemon/lib/unchanged.ts';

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
});

describe('the line under a write that left parts as they were', () => {
  it('names them and asks for nothing', () => {
    should(unchangedLine(['premise', 'context'], [], true)).equal(
      'Left as before: premise, context. If that is not true any more, write it again.',
    );
  });
  it('a part that was named as still true is not told, under either word for the pick', () => {
    should(unchangedLine(['premise', 'context'], ['premise'], true)).startWith('Left as before: context.');
    should(unchangedLine(['recommendation'], ['recommended'], true)).be.undefined();
    should(unchangedLine(['recommendation'], ['recommendation'], true)).be.undefined();
  });
  it('a write that changed nothing, or left nothing, says nothing; a name nobody knows is no trouble', () => {
    should(unchangedLine(['premise'], [], false)).be.undefined();
    should(unchangedLine([], ['all', 'colour'], true)).be.undefined();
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
