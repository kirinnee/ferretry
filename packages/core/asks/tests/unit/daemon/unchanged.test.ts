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
  it('takes both words for the recommendation: the compare’s and the item file’s', () => {
    should(stillTrueProblem(['recommendation'], ['recommendation'], true)).be.undefined();
    should(stillTrueProblem(['recommendation'], ['recommended'], true)).be.undefined();
    should(stillTrueProblem(['recommendation', 'premise'], ['recommended'], true)).containEql('--still-true premise');
  });
  it('says which of the three it was and what to type: empty before, empty now, or changed', () => {
    const was = { premise: 'Why', options: [{ label: 'A' }] };
    const empty = stillTrueProblem([], ['context'], true, 'fy', 'A1', { stored: was, written: { premise: 'Why' } });
    should(empty).containEql('context was empty before').and.containEql('take it out of --still-true');
    const gone = stillTrueProblem([], ['options'], true, 'fy', 'A1', { stored: was, written: { premise: 'Why' } });
    should(gone).containEql('options is empty in your file').and.containEql('write it');
    const moved = stillTrueProblem([], ['options'], true, 'fy', 'A1', {
      stored: was,
      written: { premise: 'Why', options: [{ label: 'B' }] },
    });
    should(moved).containEql('options changed in your file').and.containEql('take it out of --still-true');
    const tab = stillTrueProblem([], ['tab:plan'], true, 'fy', 'A1', {
      stored: { tabs: [{ name: 'plan', body: 'a' }] },
      written: { tabs: [{ name: 'plan', body: 'b' }] },
    });
    should(tab).containEql('tab:plan changed in your file');
    should(tab).containEql('nothing is saved yet');
    should(empty).containEql('nothing is saved yet');
    should(gone).containEql('nothing is saved yet');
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
