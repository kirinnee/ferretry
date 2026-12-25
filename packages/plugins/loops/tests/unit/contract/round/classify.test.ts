import { describe, test } from 'bun:test';
import should from 'should';
import {
  classify as classifyWith,
  classifyWithReason as reasonWith,
  DEFAULT_ROUNDS,
  EvidenceSchema,
  FindingSchema,
} from '../../../../contract/index.ts';
import { ev, finding } from './support.ts';

const classify = (f: Parameters<typeof classifyWith>[0]) => classifyWith(f, DEFAULT_ROUNDS);
const classifyWithReason = (f: Parameters<typeof reasonWith>[0]) => reasonWith(f, DEFAULT_ROUNDS);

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

  test('blank evidence is refused at the boundary and counts for nothing in code', () => {
    should(EvidenceSchema.safeParse({ kind: 'test', detail: '   ' }).success).be.false();
    should(classify({ ...finding({ id: 'f' }), evidence: [{ kind: 'test', detail: '  ' }] })).equal('note');
  });
});
