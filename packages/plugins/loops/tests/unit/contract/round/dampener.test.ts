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
    should(r).eql({
      needs: [],
      notes: [],
      verify: [],
      dropped: [],
      demoted: [],
      reopened: [],
      severityAdjustments: [],
    });
  });

  test('a round-4 need counts exactly as a round-1 need: nothing here reads the round', () => {
    const early = finding({ id: 'r1', line: 5 });
    const late = finding({ id: 'r4', file: 'src/new.ts', line: 99 });
    const r = dampen({ findings: [late], rulings: [], priorNeeds: [[early]] });
    should(r.needs.map(f => f.id)).eql(['r4']);
  });
});

describe('dampen: dedupe', () => {
  test('the same issue at the same file, line and lens is one finding; the strongest stays and keeps every evidence', () => {
    const a = finding({ id: 'a', issue: 'I', reviewer: 'sol', severity: 'low', evidence: [ev('test', 't1')] });
    const b = finding({
      id: 'b',
      issue: 'I',
      reviewer: 'opus',
      severity: 'high',
      evidence: [ev('input', 'i1'), ev('test', 't1')],
    });
    const r = dampen({ ...none, findings: [a, b] });
    should(r.needs.map(f => f.id)).eql(['b']);
    should(r.needs[0]?.evidence.map(e => e.detail)).eql(['i1', 't1']);
    should(r.dropped).have.length(1);
    should(r.dropped[0]?.reason).equal('duplicate');
    should(r.dropped[0]?.finding.id).equal('a');
  });

  test('a duplicate that carries proof makes a code-reading original a need', () => {
    const a = finding({ id: 'a', issue: 'I', evidence: [ev('code-reading', 'x')] });
    const b = finding({ id: 'b', issue: 'I', evidence: [ev('test', 't')] });
    should(dampen({ ...none, findings: [a, b] }).needs.map(f => f.id)).eql(['b']);
  });

  test('a different lens or line is not a duplicate', () => {
    const r = dampen({
      ...none,
      findings: [
        finding({ id: 'a', issue: 'I' }),
        finding({ id: 'b', issue: 'I', lens: 'rules' }),
        finding({ id: 'c', issue: 'I', line: 11 }),
      ],
    });
    should(r.needs).have.length(3);
  });

  test("two different issues at one place are two findings: neither borrows the other's proof", () => {
    const r = dampen({ ...none, findings: [finding({ id: 'a' }), finding({ id: 'b' })] });
    should(r.needs.map(f => f.id)).eql(['a', 'b']);
    should(r.dropped).eql([]);
  });

  test('two different findings with no line are not merged', () => {
    const r = dampen({
      ...none,
      findings: [
        finding({ id: 'a', issue: 'I', text: 'first thing' }),
        finding({ id: 'b', issue: 'I', text: 'second thing' }),
      ].map(({ line: _l, ...f }) => f),
    });
    should(r.needs).have.length(2);
  });

  test('a located finding and a file-level finding whose text is the line number are not duplicates', () => {
    const located = finding({
      id: 'loc',
      issue: 'I',
      lens: 'rules',
      file: 'ci.ts',
      line: 404,
      text: 'branch is wrong',
    });
    const { line: _l, ...rest } = finding({
      id: 'file',
      issue: 'I',
      lens: 'rules',
      file: 'ci.ts',
      text: '404',
      evidence: [ev('input', 'a different, concrete input')],
    });
    const r = dampen({ ...none, findings: [located, rest] });
    should(r.needs.map(f => f.id)).eql(['loc', 'file']);
    should(r.dropped).eql([]);
  });
});

describe('dampen: locked rulings', () => {
  test('a re-raise of a ruled issue is dropped, with the ruling named', () => {
    const r = dampen({
      findings: [finding({ id: 'again', issue: 'I-old', evidence: [ev('test', 'test for old')] })],
      rulings: [ruling()],
      priorNeeds: [],
    });
    should(r.needs).eql([]);
    should(r.dropped[0]?.reason).equal('locked-ruling');
    should(r.dropped[0]?.detail).match(/round 1 by lead/u);
  });

  test('a re-raise with only code reading does not reopen it', () => {
    const f = finding({
      id: 'again',
      issue: 'I-old',
      evidence: [ev('test', 'test for old'), ev('code-reading', 'still wrong')],
    });
    should(dampen({ findings: [f], rulings: [ruling()], priorNeeds: [] }).needs).eql([]);
  });

  test('a re-raise with NEW proof reopens it', () => {
    const f = finding({ id: 'again', issue: 'I-old', evidence: [ev('input', 'exact input and wrong output')] });
    const r = dampen({ findings: [f], rulings: [ruling()], priorNeeds: [] });
    should(r.needs.map(x => x.id)).eql(['again']);
    should(r.reopened).eql(['again']);
    should(r.dropped).eql([]);
  });

  test('a ruling on a different issue leaves a finding alone', () => {
    const r = dampen({ findings: [finding({ id: 'x', file: 'src/other.ts' })], rulings: [ruling()], priorNeeds: [] });
    should(r.needs).have.length(1);
  });

  test('a NEW issue on a ruled line, quoting the same requirement, is not dropped', () => {
    const old = finding({
      id: 'old',
      text: 'must reject empty input',
      evidence: [ev('goal', 'G1 rejects empty input')],
    });
    const fresh = finding({
      id: 'fresh',
      text: 'must reject empty input',
      evidence: [ev('input', '"" -> accepted')],
    });
    const r = dampen({ findings: [fresh], rulings: [ruling(old)], priorNeeds: [] });
    should(r.needs.map(f => f.id)).eql(['fresh']);
    should(r.dropped).eql([]);
  });

  test('proof that differs only in case is NEW proof: "admin" and "ADMIN" are different inputs', () => {
    const locked = finding({ id: 'old', evidence: [ev('input', '"admin" -> undefined, expected a match')] });
    const again = finding({
      id: 'again',
      issue: 'I-old',
      evidence: [ev('input', '"ADMIN" -> undefined, expected a match')],
    });
    const r = dampen({ findings: [again], rulings: [ruling(locked)], priorNeeds: [] });
    should(r.reopened).eql(['again']);
    should(r.needs.map(f => f.id)).eql(['again']);
  });

  test('proof that differs only in inner white space is NEW proof', () => {
    const locked = finding({ id: 'old', evidence: [ev('input', 'a b -> wrong')] });
    const again = finding({ id: 'again', issue: 'I-old', evidence: [ev('input', 'a  b -> wrong')] });
    should(dampen({ findings: [again], rulings: [ruling(locked)], priorNeeds: [] }).reopened).eql(['again']);
  });

  test('every earlier ruling counts: proof the FIRST ruling weighed does not reopen after a second ruling', () => {
    const a = ev('test', 'proof A');
    const b = ev('test', 'proof B');
    const first = ruling(finding({ id: 'old', evidence: [a] }), { round: 1, evidenceSeen: [a] });
    const second = ruling(finding({ id: 'old', evidence: [b] }), { round: 2, evidenceSeen: [b] });
    const againA = finding({ id: 'again', issue: 'I-old', evidence: [a] });
    const againB = finding({ id: 'again2', issue: 'I-old', evidence: [b] });
    const r = dampen({ findings: [againA], rulings: [first, second], priorNeeds: [] });
    should(r.reopened).eql([]);
    should(r.dropped[0]?.detail).match(/round 2/u);
    should(dampen({ findings: [againB], rulings: [first, second], priorNeeds: [] }).reopened).eql([]);
    should(dampen({ findings: [againA], rulings: [second, first], priorNeeds: [] }).reopened).eql([]);
  });

  test('an outside-diff note with no reach path cannot reopen a ruling held by a finding with a reach path', () => {
    const a = finding({
      id: 'a',
      outsideDiff: true,
      reachPath: 'the new call reaches it',
      evidence: [ev('test', 'old proof')],
    });
    // B is a different failure at the same file, line and lens, with new proof and NO reach path: alone it is a note.
    const b = finding({
      id: 'b',
      issue: 'I-b',
      outsideDiff: true,
      evidence: [ev('input', 'a different failure')],
    });
    const r = dampen({ findings: [a, b], rulings: [ruling(a)], priorNeeds: [] });
    should(r.needs).eql([]);
    should(r.reopened).eql([]);
    should(r.dropped.map(d => [d.finding.id, d.reason])).eql([['a', 'locked-ruling']]);
    should(r.notes.map(f => f.id)).eql(['b']);
  });

  test('a reach-blocked finding with the SAME issue still never lends its proof to a located one', () => {
    const a = finding({ id: 'a', outsideDiff: true, reachPath: 'via speak.ts', evidence: [ev('test', 'old proof')] });
    const b = finding({ id: 'b', issue: 'I-a', outsideDiff: true, evidence: [ev('input', 'new but unreached')] });
    const r = dampen({ findings: [a, b], rulings: [ruling(a)], priorNeeds: [] });
    should(r.reopened).eql([]);
    should(r.needs).eql([]);
  });
});

describe('dampen: severity lock', () => {
  const prior = finding({ id: 'p', severity: 'medium', evidence: [ev('test', 't')] });
  const same = [ev('test', 't')];

  test('a rise without new proof is held at the locked severity and listed', () => {
    const r = dampen({
      findings: [finding({ id: 'again', issue: 'I-p', severity: 'high', evidence: same })],
      rulings: [],
      priorNeeds: [[prior]],
    });
    should(r.needs[0]?.severity).equal('medium');
    should(r.severityAdjustments).eql([
      { findingId: 'again', from: 'medium', to: 'high', outcome: 'held', reason: 'a rise needs new proof' },
    ]);
  });

  test('a rise with new proof stands', () => {
    const f = finding({ id: 'again', issue: 'I-p', severity: 'high', evidence: [ev('input', 'a new case')] });
    const r = dampen({ findings: [f], rulings: [], priorNeeds: [[prior]] });
    should(r.needs[0]?.severity).equal('high');
    should(r.severityAdjustments[0]?.outcome).equal('raised');
  });

  test('a drop is never silent: it is held and listed', () => {
    const r = dampen({
      findings: [finding({ id: 'again', issue: 'I-p', severity: 'low', evidence: same })],
      rulings: [],
      priorNeeds: [[prior]],
    });
    should(r.needs[0]?.severity).equal('medium');
    should(r.severityAdjustments[0]?.outcome).equal('held');
  });

  test('the most recent earlier severity is the locked one', () => {
    const older = finding({ id: 'o', issue: 'I-p', severity: 'low' });
    const r = dampen({
      findings: [finding({ id: 'again', issue: 'I-p', severity: 'medium', evidence: same })],
      rulings: [],
      priorNeeds: [[older], [prior]],
    });
    should(r.severityAdjustments).eql([]);
  });

  test('the same severity changes nothing', () => {
    should(
      dampen({ findings: [finding({ id: 'again', issue: 'I-p', evidence: same })], rulings: [], priorNeeds: [[prior]] })
        .severityAdjustments,
    ).eql([]);
  });

  test('proof an EARLIER round saw is not new: low snapshots [A, B] and a rise carrying A is held', () => {
    const a = ev('test', 'proof A');
    const b = ev('test', 'proof B');
    const r1 = finding({ id: 'r1', issue: 'I', severity: 'low', evidence: [a] });
    const r2 = finding({ id: 'r2', issue: 'I', severity: 'low', evidence: [b] });
    const high = finding({ id: 'r3', issue: 'I', severity: 'high', evidence: [a] });
    const r = dampen({ findings: [high], rulings: [], priorNeeds: [[r1], [r2]] });
    should(r.needs[0]?.severity).equal('low');
    should(r.severityAdjustments[0]?.outcome).equal('held');
  });

  test('a different issue at the same place does not inherit the locked severity', () => {
    const r = dampen({
      findings: [finding({ id: 'other', severity: 'high', evidence: same })],
      rulings: [],
      priorNeeds: [[prior]],
    });
    should(r.needs[0]?.severity).equal('high');
    should(r.severityAdjustments).eql([]);
  });
});

describe("dampen: performance findings cite the spec's ranked parameters", () => {
  const perf = (id: string, text: string, detail = 'a benchmark ran') =>
    finding({ id, lens: 'performance', line: id.length, text, evidence: [ev('test', detail)] });

  test('a performance finding that names no ranked parameter is a note', () => {
    const r = dampen({ ...none, rankedParams: ['latency', 'throughput'], findings: [perf('p1', 'this is slow')] });
    should(r.needs).eql([]);
    should(r.notes.map(f => f.id)).eql(['p1']);
  });

  test('naming one in the text or the evidence keeps it a need, whatever the case', () => {
    const r = dampen({
      ...none,
      rankedParams: ['latency', 'throughput'],
      findings: [perf('p1', 'LATENCY goes up 40 ms'), perf('p22', 'this is slow', 'p99 throughput fell')],
    });
    should(r.needs.map(f => f.id)).eql(['p1', 'p22']);
  });

  test('other lenses are not held to it, and a card with no ranked list holds nothing to it', () => {
    should(dampen({ ...none, rankedParams: ['latency'], findings: [finding({ id: 'e' })] }).needs).have.length(1);
    should(dampen({ ...none, findings: [perf('p1', 'this is slow')] }).needs).have.length(1);
  });
});

describe('dampen: performance citation is per finding, before any grouping (r2 blocker 2)', () => {
  const ranked = { ...none, rankedParams: ['RAM'] };
  const perf = (id: string, text: string, proof: string, over: Partial<Parameters<typeof finding>[0]> = {}) =>
    finding({ id, issue: 'I-ram', lens: 'performance', line: 7, text, evidence: [ev('input', proof)], ...over });
  const cited = perf('low', 'RAM usage rises', 'RSS rises from 90 to 150 MiB', { severity: 'medium' });
  const uncited = perf('high', 'larger change', 'expected under 10, got 15', { severity: 'high' });

  test('an uncited high duplicate cannot erase the cited low need that shares its place', () => {
    for (const findings of [
      [cited, uncited],
      [uncited, cited],
    ]) {
      const r = dampen({ ...ranked, findings });
      should(r.needs.map(f => f.id)).eql(['low']);
      should(r.needs[0]?.evidence.map(e => e.detail)).eql(['RSS rises from 90 to 150 MiB']);
      should(r.notes.map(f => f.id)).eql(['high']);
      should(r.demoted.map(d => d.finding.id)).eql(['high']);
      should(r.demoted[0]?.reason).match(/ranked parameters \(RAM\)/u);
      should(r.dropped).eql([]);
    }
  });

  test('a code-reading duplicate that mentions the parameter does not promote an uncited proved finding', () => {
    const reading = perf('read', 'looks heavy', 'unused', {
      severity: 'medium',
      evidence: [ev('code-reading', 'RAM may be involved')],
    });
    const r = dampen({ ...ranked, findings: [uncited, reading] });
    should(r.needs).eql([]);
    should(r.notes.map(f => f.id)).eql(['high']);
    should(r.verify.map(f => f.id)).eql(['read']);
  });

  test('the parameter must be a whole word: "program" does not cite RAM', () => {
    const r = dampen({
      ...ranked,
      findings: [perf('p', 'the program returns the wrong value', 'program(2) gives 3, expected 4')],
    });
    should(r.needs).eql([]);
    should(r.demoted.map(d => d.finding.id)).eql(['p']);
    should(dampen({ ...none, rankedParams: ['io'], findings: [perf('q', 'the ratio is wrong', 'ratio 2')] }).needs).eql(
      [],
    );
    should(
      dampen({ ...none, rankedParams: ['I/O'], findings: [perf('s', 'I/O blocks', 'read 3s')] }).needs,
    ).have.length(1);
  });

  test('a locked low ruling does not make an uncited high both reopened and a note', () => {
    const r = dampen({
      findings: [cited, uncited],
      rulings: [ruling(cited, { evidenceSeen: cited.evidence })],
      priorNeeds: [],
      rankedParams: ['RAM'],
    });
    should(r.reopened).eql([]);
    should(r.needs).eql([]);
    should(r.notes.map(f => f.id)).eql(['high']);
    should(r.dropped.map(d => d.reason)).eql(['locked-ruling']);
  });
});

describe('dampen: one resolved severity per issue per round, whatever the order (r2 blocker 3)', () => {
  const A = ev('test', 'proof A');
  const B = ev('test', 'proof B');
  const r1 = finding({ id: 'r1', issue: 'X', severity: 'low', line: 10, evidence: [A] });
  const highB = finding({ id: 'hb', issue: 'X', severity: 'high', line: 11, evidence: [B] });
  const lowA = finding({ id: 'la', issue: 'X', severity: 'low', line: 12, evidence: [A] });

  test('round 3 keeps high whichever order round 2 was saved in', () => {
    for (const round2 of [
      [highB, lowA],
      [lowA, highB],
    ]) {
      const second = dampen({ findings: round2, rulings: [], priorNeeds: [[r1]] });
      should(second.needs.map(f => f.severity)).eql(['high', 'high']);
      for (const saved of [second.needs, [...second.needs].reverse()]) {
        const third = dampen({
          findings: [finding({ id: 'again', issue: 'X', severity: 'high', line: 11, evidence: [B] })],
          rulings: [],
          priorNeeds: [[r1], saved],
        });
        should(third.needs.map(f => f.severity)).eql(['high']);
        should(third.severityAdjustments).eql([]);
      }
    }
  });

  test('a same-location low duplicate carrying new proof cannot authorise a high that has only old proof', () => {
    const highOld = finding({ id: 'ho', issue: 'X', severity: 'high', line: 10, evidence: [A] });
    const lowNew = finding({ id: 'ln', issue: 'X', severity: 'low', line: 10, evidence: [B] });
    for (const findings of [
      [highOld, lowNew],
      [lowNew, highOld],
    ]) {
      const r = dampen({ findings, rulings: [], priorNeeds: [[r1]] });
      should(r.needs).have.length(1);
      should(r.needs[0]?.severity).equal('low');
      should(r.needs[0]?.evidence.map(e => e.detail).sort()).eql(['proof A', 'proof B']);
      should(r.severityAdjustments.map(a => [a.outcome, a.from, a.to])).eql([['held', 'low', 'high']]);
    }
  });

  test('two proposals that each carry old proof, at two places, are both held and every location stays', () => {
    const r = dampen({
      findings: [
        finding({ id: 'a', issue: 'X', severity: 'high', line: 11, evidence: [A] }),
        finding({ id: 'b', issue: 'X', severity: 'medium', line: 12, evidence: [A] }),
      ],
      rulings: [],
      priorNeeds: [[r1]],
    });
    should(r.needs.map(f => [f.line, f.severity])).eql([
      [11, 'low'],
      [12, 'low'],
    ]);
  });
});

describe('dampen: small notes', () => {
  test('a round of low findings alone has no need and no verifier: all are notes', () => {
    const low = finding({ id: 'a', severity: 'low', evidence: [ev('test', 't')] });
    const reading = finding({ id: 'b', severity: 'low', line: 11, evidence: [ev('code-reading', 'r')] });
    const r = dampen({ ...none, findings: [low, reading] });
    should(r.needs).eql([]);
    should(r.verify).eql([]);
    should(r.notes.map(f => f.id).sort()).eql(['a', 'b']);
  });

  test('low plus a goal is a need; a lost-data bug called low under the data lens still makes a round', () => {
    const goal = finding({ id: 'g', severity: 'low', evidence: [ev('goal', 'quoted goal')] });
    const data = finding({ id: 'd', severity: 'low', lens: 'data', line: 12, evidence: [ev('test', 'row lost')] });
    const r = dampen({ ...none, findings: [goal, data] });
    should(r.needs.map(f => f.id).sort()).eql(['d', 'g']);
  });

  test('medium by reading goes to a verifier as today', () => {
    const r = dampen({
      ...none,
      findings: [finding({ id: 'm', severity: 'medium', evidence: [ev('code-reading', 'r')] })],
    });
    should(r.verify.map(f => f.id)).eql(['m']);
  });

  test('a low raised to medium by new proof on the same issue and place is a need', () => {
    const low = finding({ id: 'l', issue: 'I', severity: 'low', evidence: [ev('code-reading', 'r')] });
    const raised = finding({ id: 'r', issue: 'I', severity: 'medium', evidence: [ev('test', 'new proof')] });
    const r = dampen({ ...none, findings: [low, raised] });
    should(r.needs.map(f => f.id)).eql(['r']);
    should(r.needs[0]?.severity).equal('medium');
  });

  test('an issue that was a need in an earlier round is judged as before when it comes back called low', () => {
    const before = finding({ id: 'p', issue: 'I-p', severity: 'medium', evidence: [ev('test', 'old')] });
    const back = finding({ id: 'q', issue: 'I-p', severity: 'low', evidence: [ev('test', 'again')] });
    const r = dampen({ rulings: [], priorNeeds: [[before]], findings: [back] });
    should(r.needs.map(f => f.id)).eql(['q']);
    should(r.notes).eql([]);
  });
});
