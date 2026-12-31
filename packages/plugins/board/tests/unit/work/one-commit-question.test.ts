import { describe, it } from 'bun:test';
import should from 'should';
import { COMMIT_NEED, commitOffer } from '../../../daemon/lib/work/not-committed.ts';
import {
  anotherChangeWord,
  askedOn,
  askedOnLine,
  asksCommit,
  nameOfChange,
  needCovering,
  questionOn,
} from '../../../daemon/lib/work/one-commit-question.ts';

const choice = (ids: readonly string[] = ['commit-it', 'leave-it']) =>
  ({ type: 'choice', options: ids.map(id => ({ id, label: id })) }) as never;

describe('what else the question about the commit covers', () => {
  it('should be read back as it was written', () => {
    for (const names of [[], ['Footer year'], ['Footer year', 'Blog page now fast, and more']]) {
      const need = needCovering(names);
      should(questionOn({ now: `The hours are bigger.\n\n${need}`, action: choice() })).eql({ need, names });
    }
  });
  it('should be none of the program’s when the ferret asks in its own words, or something else', () => {
    should(questionOn({ now: 'It is built.\n\nShall I commit it?', action: choice() })).be.undefined();
    should(questionOn({ now: `${COMMIT_NEED} Or both?`, action: choice() })).be.undefined();
    should(questionOn({ now: COMMIT_NEED, action: choice(['red', 'blue']) })).be.undefined();
    should(questionOn({ now: COMMIT_NEED, action: { type: 'got-it' } as never })).be.undefined();
    should(questionOn({ now: '', action: choice() })).be.undefined();
  });
  it('should name a change by its item, short and in one line', () => {
    should(nameOfChange('Blog page now fast.')).equal('Blog page now fast');
    should(nameOfChange('Hours;\n bigger')).equal('Hours, bigger');
    should(nameOfChange('word '.repeat(30))).have.length(60);
  });
  it('should say on the press that it is for all of them', () => {
    should(commitOffer().options[0]?.detail).equal('Its ferret commits this change.');
    should(commitOffer(needCovering(['Footer year'])).options.map(option => option.detail)).eql([
      'Its ferret commits this change and the others named above.',
      'They stay in the folder as they are.',
    ]);
  });
});

describe('a question about a commit, in whose words it may be', () => {
  const item = (label: string, now: string, ids?: readonly string[]) =>
    ({
      ...{ id: 'A6', by: 'nova', title: 'Hours', now, tasks: ['F1'] },
      action: {
        type: 'choice',
        options: (ids ?? ['commit-it', 'wait']).map((id, at) => ({ id, label: at === 0 ? label : id })),
      },
    }) as never;
  it('should be known by its choices', () => {
    should(asksCommit(item('Commit it', COMMIT_NEED))).be.true();
    should(asksCommit(item('Commit them all', 'Shall I?', ['yes', 'no']))).be.true();
    should(asksCommit(item('Red', 'Which colour?', ['red', 'blue']))).be.false();
    should(asksCommit({ action: { type: 'got-it' } as never })).be.false();
    should(asksCommit({ action: undefined })).be.false();
  });
  it('should tell the ferret where another change goes, and who names it there', () => {
    const begins =
      '^A6 asks the owner whether to commit. Another change they want now goes on an item of its own, as a Got it: ';
    should(anotherChangeWord(item('Commit it', COMMIT_NEED))).equal(`${begins}^A6 then asks for that one too.`);
    should(anotherChangeWord(item('Commit it', 'Shall I?'))).equal(
      `${begins}name it on ^A6 too, so one answer counts for all of them.`,
    );
  });
});

describe('the line on the item that is asked about elsewhere', () => {
  it('should be read back, and be no other line', () => {
    const line = askedOnLine('A8');
    should(line).equal('The change lies in the folder, not committed: ^A8 asks whether to commit it.');
    should(askedOn({ now: `${line}\n\nThe footer says 2026.` })).eql({ line, item: 'A8' });
    should(askedOn({ now: 'The footer says 2026.' })).be.undefined();
    should(askedOn({ now: '' })).be.undefined();
  });
});
