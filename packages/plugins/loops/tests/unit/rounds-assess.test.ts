import { describe, expect, test } from 'bun:test';
import type { Finding, Ruling } from '../../contract/index.ts';
import {
  dampenRounds,
  needsLedger,
  performanceOf,
  reviewPlanOf,
  type RoundFindings,
} from '../../daemon/lib/rounds/assess.ts';
import { facts } from '../support/rounds-facts.ts';

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'fnd-1',
  issue: 'iss-1',
  reviewer: 'fy-r1',
  lens: 'rules',
  severity: 'high',
  text: 'a blank name writes a row',
  evidence: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
  outsideDiff: false,
  ...over,
});

describe('who reviews', () => {
  test('risk outranks size: a small low-risk task gets one reviewer, a medium one two', () => {
    const one = reviewPlanOf(facts());
    const two = reviewPlanOf(facts({ size: 'medium' }));
    const risky = reviewPlanOf(facts({ risk: 'high' }));
    expect(one.ok && one.value.reviewers).toBe(1);
    expect(two.ok && two.value.reviewers).toBe(2);
    expect(risky.ok && risky.value.reviewers).toBe(2);
  });

  test('the triage tags widen the lenses, and a ranked performance parameter adds the performance lens', () => {
    const plan = reviewPlanOf(
      facts({ reviewTags: ['security'], performance: { params: ['latency'], mode: 'absolute' } }),
    );
    expect(plan.ok && plan.value.lenses).toEqual(['spec-fit', 'rules', 'edge-cases', 'security', 'performance']);
    expect(plan.ok && plan.value.performance?.ranked).toEqual(['latency']);
  });

  test('a blank ranked parameter is refused, not guessed at', () => {
    expect(performanceOf(facts({ performance: { params: ['  '], mode: 'felt' } })).ok).toBe(false);
    expect(reviewPlanOf(facts({ performance: { params: [''], mode: 'felt' } })).ok).toBe(false);
  });

  test('a task with no triage record is refused', () => {
    expect(reviewPlanOf(facts({ size: undefined })).ok).toBe(false);
  });
});

describe('the findings the dampener leaves', () => {
  test('a missed round holds no needs and is not a round', () => {
    const rounds = dampenRounds(
      [
        { n: 1, findings: [finding()], missed: false },
        { n: 2, findings: [], missed: true },
        { n: 3, findings: [finding({ id: 'fnd-9' })], missed: false },
      ],
      [],
      undefined,
    );
    expect(rounds.map(round => round.n)).toEqual([1, 3]);
  });

  test('findings are dampened in id order whatever order they arrived in', () => {
    const a = finding({ id: 'fnd-2', file: 'x.ts', line: 4, evidence: [{ kind: 'test', detail: 'one' }] });
    const b = finding({
      id: 'fnd-1',
      file: 'x.ts',
      line: 4,
      evidence: [{ kind: 'test', detail: 'two' }],
      reviewer: 'fy-r2',
    });
    const forward = dampenRounds([{ n: 1, findings: [a, b], missed: false }], [], undefined);
    const backward = dampenRounds([{ n: 1, findings: [b, a], missed: false }], [], undefined);
    expect(forward).toEqual(backward);
  });

  test('a ruling made before a round applies to it; one made in the last round applies at once', () => {
    const ruling = {
      finding: finding(),
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'not a bug',
      evidenceSeen: finding().evidence,
    };
    const second = dampenRounds(
      [
        { n: 1, findings: [finding()], missed: false },
        { n: 2, findings: [finding({ id: 'fnd-2' })], missed: false },
      ],
      [ruling],
      undefined,
    );
    expect(second[1]?.needs).toEqual([]);
    expect(second[0]?.needs.length).toBe(1);
    const same = dampenRounds([{ n: 1, findings: [finding()], missed: false }], [ruling], undefined);
    expect(same[0]?.needs).toEqual([]);
  });
});

describe('the needs ledger', () => {
  const none = new Set<string>();
  const ledger = (
    rounds: readonly RoundFindings[],
    closed: ReadonlySet<string> = none,
    rulings: readonly Ruling[] = [],
  ) => needsLedger({ rounds, rulings, rankedParams: undefined, closed });

  test('an issue that was a need and was closed comes back called low with a failing test: it is open again, not lost', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1', severity: 'medium' })], missed: false },
      { n: 2, findings: [finding({ id: 'fnd-2', issue: 'iss-1', severity: 'low' })], missed: false },
    ];
    expect(ledger(rounds, new Set(['fnd-1'])).open.map(need => need.id)).toEqual(['fnd-2']);
  });

  test('the same issue called low that never was a need is a small note, not open', () => {
    const rounds = [{ n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1', severity: 'low' })], missed: false }];
    const result = ledger(rounds);
    expect(result.open).toEqual([]);
    expect(result.rounds[0]?.notes.map(note => note.id)).toEqual(['fnd-1']);
  });

  test('a need is open whatever round, head or visit raised it, until a verdict addressed it', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1' })], missed: false },
      { n: 2, findings: [finding({ id: 'fnd-2', issue: 'iss-2', text: 'another' })], missed: false },
      { n: 3, findings: [], missed: false },
    ];
    expect(ledger(rounds).open.map(need => need.id)).toEqual(['fnd-1', 'fnd-2']);
    expect(ledger(rounds, new Set(['fnd-1'])).open.map(need => need.id)).toEqual(['fnd-2']);
    expect(ledger(rounds, new Set(['fnd-1', 'fnd-2'])).open).toEqual([]);
  });

  test('closures decide only what is open: the next case of a resolved one is open, by its own id', () => {
    const rounds = [1, 2, 3].map(n => ({
      n,
      findings: [finding({ id: `fnd-${String(n)}`, text: `case ${String(n)} of the same problem` })],
      missed: false,
    }));
    expect(ledger(rounds, new Set(['fnd-1', 'fnd-2'])).open.map(need => need.id)).toEqual(['fnd-3']);
  });

  test('a note is never in the ledger, and a missed round’s needs still are', () => {
    const note = finding({ id: 'fnd-5', issue: 'iss-5', evidence: [{ kind: 'code-reading', detail: 'looks off' }] });
    const rounds = [
      { n: 1, findings: [finding(), note], missed: true },
      { n: 2, findings: [], missed: false },
    ];
    expect(ledger(rounds).open.map(need => need.id)).toEqual(['fnd-1']);
  });

  test('the last round’s needs ARE the ledger, an earlier round keeps its own', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1', issue: 'iss-1' })], missed: false },
      { n: 2, findings: [], missed: false },
    ];
    const read = ledger(rounds);
    expect(read.rounds.map(round => round.needs.map(need => need.id))).toEqual([['fnd-1'], ['fnd-1']]);
    expect(ledger([]).rounds).toEqual([]);
    expect(ledger([]).open).toEqual([]);
  });

  test('a ruling made in the round of a need, or after it, holds it; a need raised after the ruling is the dampener’s', () => {
    const ruling = {
      finding: finding(),
      round: 2,
      ruledBy: 'fy-lead',
      reason: 'fine',
      evidenceSeen: finding().evidence,
    };
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1' })], missed: false },
      { n: 2, findings: [finding({ id: 'fnd-2' })], missed: false },
      { n: 3, findings: [finding({ id: 'fnd-3', evidence: [{ kind: 'input', detail: 'new proof' }] })], missed: false },
    ];
    // rounds 1 and 2 are held by the ruling of round 2; round 3 brought new proof, so it is open again
    expect(ledger(rounds, none, [ruling]).open.map(need => need.id)).toEqual(['fnd-3']);
  });

  test('two reviewers’ copies of one problem are one need', () => {
    const rounds = [
      { n: 1, findings: [finding({ id: 'fnd-1' }), finding({ id: 'fnd-2', reviewer: 'fy-r2' })], missed: false },
    ];
    expect(ledger(rounds).open.map(need => need.id)).toEqual(['fnd-1']);
  });
});
