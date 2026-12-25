import { describe, test } from 'bun:test';
import should from 'should';
import {
  BreakerInputSchema,
  breakerLimitsOf,
  DEFAULT_ROUNDS,
  evaluateBreaker,
  evaluateStepBack,
  judge,
  JudgeInputSchema,
  stepBackBrief,
  stepBackLine,
  type Finding,
  type NeedMarks,
} from '../../../../contract/index.ts';
import { finding, sha } from './support.ts';

/** A need in `file` (or in no file), on its own issue unless one is named. */
const need = (id: string, file: string | undefined, issue?: string): Finding => {
  const base = finding({ id, ...(issue === undefined ? {} : { issue }) });
  const { file: _drop, ...rest } = base;
  return file === undefined ? rest : { ...rest, file };
};

const a = need('a', 'src/a.ts');
const b = need('b', 'src/b.ts');
const c = need('c', 'src/c.ts');

/** What the rule reads of the open needs: each issue and each file once. */
const marks = (needs: readonly Finding[]): NeedMarks => ({
  issues: [...new Set(needs.map(each => each.issue))],
  files: [...new Set(needs.flatMap(each => (each.file === undefined ? [] : [each.file])))],
});
const rule = (previous: readonly (readonly Finding[])[], current: readonly Finding[], fired = false) =>
  evaluateStepBack({
    at: DEFAULT_ROUNDS.redesignCheckAt,
    changes: previous.length,
    before: previous.length === 0 ? undefined : marks(previous[previous.length - 1] ?? []),
    current: marks(current),
    fired,
  });

describe('evaluateStepBack: when the 3rd CHANGES verdict is in different code paths', () => {
  /** `previous` and `current` are the OPEN-NEEDS snapshots of the judgements before this one and of this one. */
  const table: readonly {
    readonly name: string;
    readonly previous: readonly (readonly Finding[])[];
    readonly current: readonly Finding[];
    readonly fired?: boolean;
    readonly newFiles: readonly string[] | null;
  }[] = [
    {
      name: 'round 3 with all-new issues in a new file fires',
      previous: [[a], [b]],
      current: [c],
      newFiles: ['src/c.ts'],
    },
    {
      name: 'a later round fires too when the first three did not',
      previous: [[a], [a], [b]],
      current: [c],
      newFiles: ['src/c.ts'],
    },
    {
      name: 'new issues that name several new files list them sorted',
      previous: [[a], [b]],
      current: [need('z', 'src/z.ts'), need('y', 'src/y.ts')],
      newFiles: ['src/y.ts', 'src/z.ts'],
    },
    {
      name: 'a file-less need beside a new-file need still fires on the file',
      previous: [[a], [b]],
      current: [need('f', undefined), c],
      newFiles: ['src/c.ts'],
    },
    { name: 'only two judgements: not the 3rd CHANGES verdict', previous: [[a]], current: [b], newFiles: null },
    { name: 'no earlier judgement at all', previous: [], current: [a], newFiles: null },
    {
      name: 'round 3 repeats an issue still open from round 2: the breaker owns repeats',
      previous: [[a], [b]],
      current: [need('b3', 'src/c.ts', 'I-b')],
      newFiles: null,
    },
    {
      name: 'round 3 reuses ONE id AND brings new needs in new files: the repeated issue means the same path is still open',
      previous: [[a], [b]],
      current: [need('b3', 'src/b.ts', 'I-b'), c, need('d', 'src/d.ts')],
      newFiles: null,
    },
    {
      name: 'an issue carried open across several rounds keeps the rule quiet when a newer issue comes and one resolves (A stays, B closes, C is new)',
      previous: [[a], [a, b]],
      current: [a, c],
      newFiles: null,
    },
    {
      name: 'a carried issue still open from round 1 keeps it quiet however many new ones come',
      previous: [[a], [a, b]],
      current: [a, c, need('d', 'src/d.ts')],
      newFiles: null,
    },
    {
      name: 'the older issue was resolved too: everything open is new, so it fires',
      previous: [[a], [a, b]],
      current: [c],
      newFiles: ['src/c.ts'],
    },
    {
      name: 'all-new issues but only the files round 2 already named',
      previous: [[a], [b]],
      current: [need('b2', 'src/b.ts')],
      newFiles: null,
    },
    {
      name: 'all-new issues with file-less needs only are no evidence',
      previous: [[a], [b]],
      current: [need('f', undefined)],
      newFiles: null,
    },
    { name: 'nothing open names nothing', previous: [[a], [b]], current: [], newFiles: null },
    {
      name: 'the rule already fired in this run: never twice',
      previous: [[a], [b]],
      current: [c],
      fired: true,
      newFiles: null,
    },
    {
      name: 'a file that only round 1 named is new compared with the round BEFORE',
      previous: [[a], [b]],
      current: [need('a3', 'src/a.ts')],
      newFiles: ['src/a.ts'],
    },
  ];
  for (const row of table)
    test(row.name, () => {
      const out = rule(row.previous, row.current, row.fired ?? false);
      if (row.newFiles === null) should(out).be.null();
      else should(out?.newFiles).eql(row.newFiles);
    });

  test('it is pure and total: the same snapshots always answer the same way', () => {
    should(rule([[a], [b]], [c])).eql(rule([[a], [b]], [c]));
    should(DEFAULT_ROUNDS.redesignCheckAt).equal(3);
  });
});

describe('the step back beside the breaker and the judge', () => {
  const HEAD = sha('b');
  const ready = (over: Record<string, unknown> = {}) =>
    JudgeInputSchema.parse({
      headSha: HEAD,
      requiredChecks: ['unit'],
      openNeeds: [c],
      checks: [{ name: 'unit', sha: HEAD, status: 'pass' }],
      goals: [{ id: 'G1', provedOn: HEAD }],
      expectedReviewers: ['sol'],
      verdicts: [{ reviewer: 'sol', sha: HEAD, verdict: 'blocked' }],
      pendingReviewers: [],
      trip: null,
      ...over,
    });
  const trip = evaluateBreaker(
    BreakerInputSchema.parse({
      rounds: [[a], [a], [a]],
      missedRounds: 0,
      nowMs: 0,
      ...breakerLimitsOf(DEFAULT_ROUNDS),
    }),
  );

  test('a CHANGES verdict with the step back fires is a step-back, not another round', () => {
    const out = judge(ready({ stepBack: true }));
    should(out.outcome).equal('step-back');
    if (out.outcome === 'step-back') should(out.reasons.join(' ')).match(/open need/u);
  });

  test('without the step back it is another round, as before', () => {
    should(judge(ready()).outcome).equal('another-round');
    should(judge(ready({ stepBack: false })).outcome).equal('another-round');
  });

  test('the breaker wins: a trip beside a firing step back is a stop', () => {
    should(trip).not.be.null();
    should(judge(ready({ stepBack: true, trip })).outcome).equal('stop');
  });

  test('a pass wins over a step back: finished work is never stepped back from', () => {
    const passing = ready({
      stepBack: true,
      openNeeds: [],
      verdicts: [{ reviewer: 'sol', sha: HEAD, verdict: 'ready' }],
    });
    should(judge(passing)).eql({ outcome: 'pass' });
  });
});

describe('what the fixer and the card are told', () => {
  test('the brief names the decision first and the invariant after it', () => {
    should(stepBackBrief({ decision: 'patch', invariant: 'every write is validated' })).equal(
      'patch: keep the approach, enforce every write is validated',
    );
    should(stepBackBrief({ decision: 'redesign', invariant: 'one owner per row' })).equal(
      'redesign: rebuild around one owner per row',
    );
  });

  test('the card line is the owner’s sentence', () => {
    should(stepBackLine(3, { decision: 'redesign', invariant: 'one owner per row' })).equal(
      'Stepped back after round 3: redesign, invariant: one owner per row',
    );
  });
});
