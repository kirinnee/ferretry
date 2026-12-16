import { describe, test } from 'bun:test';
import should from 'should';
import { dampen, type Ruling } from '../../../../contract/index.ts';
import { ev, finding } from './support.ts';

const none = { rulings: [], priorNeeds: [] } as const;

const ruling = (f = finding({ id: 'old' }), over: Partial<Ruling> = {}): Ruling => ({
  finding: f,
  round: 1,
  ruledBy: 'lead',
  reason: 'accepted trade-off',
  evidenceSeen: f.evidence,
  ...over,
});

describe('dampen: sorting', () => {
  test('splits findings into needs, notes and the verify queue', () => {
    const r = dampen({
      ...none,
      findings: [
        finding({ id: 'n', line: 1 }),
        finding({ id: 'v', line: 2, evidence: [ev('code-reading', 'x')] }),
        finding({ id: 'z', line: 3, evidence: [] }),
      ],
    });
    should(r.needs.map(f => f.id)).eql(['n']);
    should(r.verify.map(f => f.id)).eql(['v']);
    should(r.notes.map(f => f.id)).eql(['z']);
    should(r.dropped).eql([]);
  });

  test('an empty round is an empty result', () => {
    const r = dampen({ ...none, findings: [] });
    should(r).eql({ needs: [], notes: [], verify: [], dropped: [], reopened: [], severityAdjustments: [] });
  });

  test('a round-4 need counts exactly as a round-1 need: nothing here reads the round', () => {
    const early = finding({ id: 'r1', line: 5 });
    const late = finding({ id: 'r4', file: 'src/new.ts', line: 99 });
    const r = dampen({ findings: [late], rulings: [], priorNeeds: [early] });
    should(r.needs.map(f => f.id)).eql(['r4']);
  });
});

describe('dampen: dedupe', () => {
  test('the same file, line and lens is one finding; the strongest stays and keeps every evidence', () => {
    const a = finding({ id: 'a', reviewer: 'sol', severity: 'low', evidence: [ev('test', 't1')] });
    const b = finding({ id: 'b', reviewer: 'opus', severity: 'high', evidence: [ev('input', 'i1'), ev('test', 't1')] });
    const r = dampen({ ...none, findings: [a, b] });
    should(r.needs.map(f => f.id)).eql(['b']);
    should(r.needs[0]?.evidence.map(e => e.detail)).eql(['i1', 't1']);
    should(r.dropped).have.length(1);
    should(r.dropped[0]?.reason).equal('duplicate');
    should(r.dropped[0]?.finding.id).equal('a');
  });

  test('a duplicate that carries proof makes a code-reading original a need', () => {
    const a = finding({ id: 'a', evidence: [ev('code-reading', 'x')] });
    const b = finding({ id: 'b', evidence: [ev('test', 't')] });
    should(dampen({ ...none, findings: [a, b] }).needs.map(f => f.id)).eql(['b']);
  });

  test('a different lens or line is not a duplicate', () => {
    const r = dampen({
      ...none,
      findings: [finding({ id: 'a' }), finding({ id: 'b', lens: 'rules' }), finding({ id: 'c', line: 11 })],
    });
    should(r.needs).have.length(3);
  });

  test('two different findings with no line are not merged', () => {
    const r = dampen({
      ...none,
      findings: [finding({ id: 'a', text: 'first thing' }), finding({ id: 'b', text: 'second thing' })].map(
        ({ line: _l, ...f }) => f,
      ),
    });
    should(r.needs).have.length(2);
  });
});

describe('dampen: locked rulings', () => {
  test('a re-raise of a ruled dispute is dropped, with the ruling named', () => {
    const r = dampen({
      findings: [finding({ id: 'again', evidence: [ev('test', 'test for old')] })],
      rulings: [ruling()],
      priorNeeds: [],
    });
    should(r.needs).eql([]);
    should(r.dropped[0]?.reason).equal('locked-ruling');
    should(r.dropped[0]?.detail).match(/round 1 by lead/u);
  });

  test('a re-raise with only code reading does not reopen it', () => {
    const f = finding({ id: 'again', evidence: [ev('test', 'test for old'), ev('code-reading', 'still wrong')] });
    should(dampen({ findings: [f], rulings: [ruling()], priorNeeds: [] }).needs).eql([]);
  });

  test('a re-raise with NEW proof reopens it', () => {
    const f = finding({ id: 'again', evidence: [ev('input', 'exact input and wrong output')] });
    const r = dampen({ findings: [f], rulings: [ruling()], priorNeeds: [] });
    should(r.needs.map(x => x.id)).eql(['again']);
    should(r.reopened).eql(['again']);
    should(r.dropped).eql([]);
  });

  test('a ruling on a different problem leaves a finding alone', () => {
    const r = dampen({ findings: [finding({ id: 'x', file: 'src/other.ts' })], rulings: [ruling()], priorNeeds: [] });
    should(r.needs).have.length(1);
  });
});

describe('dampen: severity lock', () => {
  const prior = finding({ id: 'p', severity: 'medium', evidence: [ev('test', 't')] });
  const same = [ev('test', 't')];

  test('a rise without new proof is held at the locked severity and listed', () => {
    const r = dampen({
      findings: [finding({ id: 'again', severity: 'high', evidence: same })],
      rulings: [],
      priorNeeds: [prior],
    });
    should(r.needs[0]?.severity).equal('medium');
    should(r.severityAdjustments).eql([
      { findingId: 'again', from: 'medium', to: 'high', outcome: 'held', reason: 'a rise needs new proof' },
    ]);
  });

  test('a rise with new proof stands', () => {
    const f = finding({ id: 'again', severity: 'high', evidence: [ev('input', 'a new case')] });
    const r = dampen({ findings: [f], rulings: [], priorNeeds: [prior] });
    should(r.needs[0]?.severity).equal('high');
    should(r.severityAdjustments[0]?.outcome).equal('raised');
  });

  test('a drop is never silent: it is held and listed', () => {
    const r = dampen({
      findings: [finding({ id: 'again', severity: 'low', evidence: same })],
      rulings: [],
      priorNeeds: [prior],
    });
    should(r.needs[0]?.severity).equal('medium');
    should(r.severityAdjustments[0]?.outcome).equal('held');
  });

  test('the most recent earlier severity is the locked one', () => {
    const older = finding({ id: 'o', severity: 'low' });
    const r = dampen({
      findings: [finding({ id: 'again', severity: 'medium', evidence: same })],
      rulings: [],
      priorNeeds: [older, prior],
    });
    should(r.severityAdjustments).eql([]);
  });

  test('the same severity changes nothing', () => {
    should(
      dampen({ findings: [finding({ id: 'again', evidence: same })], rulings: [], priorNeeds: [prior] })
        .severityAdjustments,
    ).eql([]);
  });
});
