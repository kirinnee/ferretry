import { describe, test } from 'bun:test';
import should from 'should';
import {
  classify,
  classifyWithReason,
  EvidenceSchema,
  FindingSchema,
  isSmallNote,
  smallNotesOf,
} from '../../../../contract/index.ts';
import { ev, finding } from './support.ts';

describe('classify', () => {
  for (const kind of ['test', 'input', 'goal', 'rule'] as const) {
    test(`${kind} evidence makes a need`, () => {
      should(classify(finding({ id: 'f', evidence: [ev(kind, 'x')] }))).equal('need');
    });
  }

  test('code reading alone goes to the verifier', () => {
    should(classify(finding({ id: 'f', evidence: [ev('code-reading', 'line 4 looks off')] }))).equal('verify');
  });

  test('no evidence is a note', () => {
    should(classify(finding({ id: 'f', evidence: [] }))).equal('note');
  });

  test('proof wins over code reading when both are present', () => {
    should(classify(finding({ id: 'f', evidence: [ev('code-reading', 'a'), ev('input', 'b')] }))).equal('need');
  });

  test('ONE reviewer is enough: a lone need still blocks while a co-reviewer says READY', () => {
    // There is no agreement rule and no reviewer argument at all: the class cannot depend on who else was happy.
    const lone = finding({ id: 'lone', reviewer: 'sol' });
    should(classify(lone)).equal('need');
    should(classifyWithReason(lone).reason).match(/test/u);
  });

  test('an outside-diff finding with a reach path is a need', () => {
    const f = finding({
      id: 'o',
      file: 'src/barge-confirm.ts',
      outsideDiff: true,
      reachPath: 'the new call in speak.ts now reaches it',
    });
    should(classify(f)).equal('need');
  });

  test('an outside-diff finding without a reach path is a note, even with proof', () => {
    should(classify(finding({ id: 'o', outsideDiff: true }))).equal('note');
  });

  test('an outside-diff code-reading finding with a reach path still goes to the verifier', () => {
    should(
      classify(finding({ id: 'o', outsideDiff: true, reachPath: 'via speak.ts', evidence: [ev('code-reading', 'x')] })),
    ).equal('verify');
  });

  test('a finding with no file is judged on its evidence alone', () => {
    const { file: _file, line: _line, ...rest } = finding({ id: 'n' });
    should(classify(FindingSchema.parse({ ...rest, outsideDiff: false }))).equal('need');
  });

  describe('a small note: a finding weighed low does not block', () => {
    const SMALL = 'small: written down, does not block';

    test('low with a failing test is a note: no verifier, no need', () => {
      const f = finding({ id: 'l', severity: 'low', evidence: [ev('test', 'x')] });
      should(classify(f)).equal('note');
      should(classifyWithReason(f).reason).equal(SMALL);
      should(isSmallNote(f)).be.true();
    });

    test('low by reading alone is a note, so no verifier is started for it', () => {
      should(classify(finding({ id: 'l', severity: 'low', evidence: [ev('code-reading', 'x')] }))).equal('note');
    });

    test('low with goal evidence still counts: a goal of the plan is missed at any weight', () => {
      should(classify(finding({ id: 'l', severity: 'low', evidence: [ev('goal', 'the spec says X')] }))).equal('need');
    });

    for (const lens of ['security', 'data'] as const) {
      test(`low under the lens ${lens} is not taken on the word "low": proof counts, reading is tried out`, () => {
        should(classify(finding({ id: 'l', severity: 'low', lens, evidence: [ev('test', 'x')] }))).equal('need');
        should(classify(finding({ id: 'l', severity: 'low', lens, evidence: [ev('code-reading', 'x')] }))).equal(
          'verify',
        );
      });
    }

    test('medium by reading is tried out first; medium with a test is a need (as today)', () => {
      should(classify(finding({ id: 'm', severity: 'medium', evidence: [ev('code-reading', 'x')] }))).equal('verify');
      should(classify(finding({ id: 'm', severity: 'medium', evidence: [ev('test', 'x')] }))).equal('need');
      should(isSmallNote(finding({ id: 'm', severity: 'medium' }))).be.false();
    });

    test('an outside-diff low note keeps its own reason, not the small one', () => {
      const f = finding({ id: 'o', severity: 'low', outsideDiff: true });
      should(classify(f)).equal('note');
      should(isSmallNote(f)).be.false();
    });
  });

  describe('the small notes of a whole run', () => {
    const small = (id: string, issue: string) => finding({ id, issue, severity: 'low', evidence: [ev('test', id)] });

    test('a note of round 1 is still listed after a pass in round 2, the same issue once, and none that became a need', () => {
      const rounds = [
        { notes: [small('a', 'I-a'), small('b', 'I-b')], needs: [] },
        { notes: [small('a2', 'I-a')], needs: [finding({ id: 'n', issue: 'I-b' })] },
      ];
      should(smallNotesOf(rounds).map(f => f.id)).eql(['a2']);
    });
  });

  test('blank evidence is refused at the boundary and counts for nothing in code', () => {
    should(EvidenceSchema.safeParse({ kind: 'test', detail: '   ' }).success).be.false();
    should(classify({ ...finding({ id: 'f' }), evidence: [{ kind: 'test', detail: '  ' }] })).equal('note');
  });
});
