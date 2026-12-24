import { describe, expect, test } from 'bun:test';
import type { ApiError } from '@ferretry/kernel/contract';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { HEAD_A, HEAD_B, facts } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const green = (r: Rig, sha: string): void => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha, status: 'pass' }] };
};
const LEAD = { kind: 'ferret' as const, ferret: 'fy-lead' };
const NEW_PROOF = { kind: 'test' as const, detail: 'new.test.ts fails' };
const CODE_READING = { ...NEED, evidence: [{ kind: 'code-reading', detail: 'looks off' }] };

const verbs = (r: Rig) =>
  new RoundsService({
    nowMs: () => Date.now(),
    store: r.rounds,
    authority: new RoundAuthority({
      roleOf: (task, round, ferret) => r.rounds.roleOf(task, round, ferret),
      parentOf: async () => 'fy-lead',
      issueOf: (task, finding) => r.rounds.findingIssue(task, finding),
    }),
  });

/** A rig whose reviewer raised iss-1 on HEAD_A and whose lead then ruled it ("scope"). */
const ruled = async () => {
  const r = await rig();
  green(r, HEAD_A);
  const reviewer = await toReviewing(r, HEAD_A);
  await r.rounds.submitFindings(
    { caller: reviewer, requestId: 'f-a' },
    { task: 'F12', round: 1, sha: HEAD_A, findings: [NEED] as never },
  );
  await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
  return { r, reviewer };
};
const raise = async (r: Rig, reviewer: string, sha: string, id: string, evidence: readonly object[]) =>
  await r.rounds.submitFindings(
    { caller: reviewer, requestId: id },
    { task: 'F12', round: 1, sha, findings: [{ ...NEED, issue: 'iss-1', text: id, evidence }] as never },
  );

describe('a ruling holds an issue until PROOF no ruling has weighed arrives (one owner: the dampener’s bringsNewProof)', () => {
  test('an issue that holds two findings with different proof is ruled on whole: both proofs were weighed', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'f-a' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [NEED] as never },
    );
    await raise(r, reviewer, HEAD_A, 'f-b', [{ kind: 'input', detail: 'name="  " -> row written' }]);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    const ruling = await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'out of scope' });
    expect(ruling.evidenceSeen.map(each => each.kind).sort()).toEqual(['input', 'test']);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('the same proof raised again stays held: the round passes', async () => {
    const { r, reviewer } = await ruled();
    await raise(r, reviewer, HEAD_A, 'f-b', NEED.evidence);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('new proof on the ruled issue re-opens it in the same round: the round does not pass', async () => {
    const { r, reviewer } = await ruled();
    await raise(r, reviewer, HEAD_A, 'f-b', [NEW_PROOF]);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    await r.ticks(1);
    expect((await r.round(1))?.state).toBe('closed');
  });

  test('a re-raise with a new test after a head move (visit 2) re-opens it too', async () => {
    const { r, reviewer } = await ruled();
    r.fakes.head = { ok: true, value: HEAD_B };
    green(r, HEAD_B);
    await r.ticks(1); // the head moved: visit 2
    expect((await r.round())?.visit).toBe(2);
    await raise(r, reviewer, HEAD_B, 'f-b', [NEW_PROOF]);
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
  });

  test('the same proof after a head move stays held', async () => {
    const { r, reviewer } = await ruled();
    r.fakes.head = { ok: true, value: HEAD_B };
    green(r, HEAD_B);
    await r.ticks(1);
    await raise(r, reviewer, HEAD_B, 'f-b', NEED.evidence);
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a verifier’s proof that lands AFTER the lead ruled the issue re-opens it', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [CODE_READING]);
    await r.ticks(1); // the verifier starts
    await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    const verifier = r.fakes.ferretOf(1, 'verify-fnd-1');
    await verbs(r).submitFindings({ kind: 'ferret', ferret: verifier }, 'v-1', 'F12', {
      sha: HEAD_A,
      findings: [{ ...NEED, issue: 'iss-1', evidence: [NEW_PROOF] }] as never,
    });
    r.fakes.end(verifier);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
  });
});

describe('the verify queue, round 1 fixes', () => {
  test('a finding that lands in the judging tick is verified, not judged as a note', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1);
    expect((await r.round())?.state).toBe('judging');
    // The finding lands after the round was counted clear (the store takes words only while reviewing, so open the round for the write).
    await r.w.db.exec("UPDATE rounds SET state = 'reviewing' WHERE task = 'F12' AND n = 1");
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'late' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [CODE_READING] as never },
    );
    await r.w.db.exec("UPDATE rounds SET state = 'judging' WHERE task = 'F12' AND n = 1");
    await r.ticks(1);
    expect((await r.round())?.state).toBe('reviewing');
    expect(r.fakes.notes.join(' ')).toContain('verification is not finished: verifier:fnd-1');
    await r.ticks(1);
    expect(r.fakes.started.at(-1)?.requestId).toBe('round:F12:1:verify-fnd-1');
    r.fakes.end(r.fakes.ferretOf(1, 'verify-fnd-1'));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a head move stops the verifiers of the old visit', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [CODE_READING]);
    await r.ticks(1);
    const verifier = r.fakes.ferretOf(1, 'verify-fnd-1');
    r.fakes.head = { ok: true, value: HEAD_B };
    green(r, HEAD_B);
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(verifier);
  });

  test('the end of the run stops a live verifier too', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [CODE_READING]);
    await r.ticks(1);
    const verifier = r.fakes.ferretOf(1, 'verify-fnd-1');
    await r.service().stop(LEAD, 'F12', {});
    expect(r.fakes.stopped).toContain(verifier);
  });

  test('a verifier’s finding with no test or input is refused (no chain of verifiers)', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [CODE_READING]);
    await r.ticks(1);
    const verifier = { kind: 'ferret' as const, ferret: r.fakes.ferretOf(1, 'verify-fnd-1') };
    const refused = await verbs(r)
      .submitFindings(verifier, 'v-1', 'F12', {
        sha: HEAD_A,
        findings: [{ ...NEED, issue: 'iss-1', evidence: CODE_READING.evidence }] as never,
      })
      .then(
        () => undefined,
        error => error as ApiError,
      );
    expect(refused?.status).toBe(403);
    expect(refused?.message).toContain('only with proof');
  });
});

describe('a deadline that passes before any round opens', () => {
  test('says "before its first round", never "after round 0"', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ deadlineMs: 1 });
    });
    await r.ticks(2);
    expect((await r.run())?.state).toBe('tripped');
    const asked = [...r.fakes.asked.values()][0];
    expect(asked?.title).toBe('F12 stopped before its first round');
    expect(r.fakes.sent.at(-1)?.message).toContain('Rounds stopped before its first round:');
    expect(JSON.stringify([...r.fakes.asked.values()])).not.toContain('round 0');
  });
});
