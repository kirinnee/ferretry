/**
 * THE ROWS OF A ROUND, and who may change them:
 *  - a verdict and a finding store the VISIT they were recorded on; a verdict counts for its own visit only, so a commit that comes back
 *    (A, B, A) is a new visit and an old READY never counts again;
 *  - a need is closed by its own finding id, on a LATER visit, and takes the findings merged into it along;
 *  - every step is written only while the round is where it was read (task, generation, round, rev, spec) and its run goes on.
 */
import { describe, expect, test } from 'bun:test';
import { HEAD_0, HEAD_A, HEAD_B, SPEC, digestOf } from '../support/rounds-facts.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import {
  CONFIG,
  NEED,
  type Rig,
  openRound,
  review,
  rig,
  toHead,
  toReviewing,
  visitWith,
} from '../support/rounds-rig.ts';
import { world } from '../support/world.ts';

describe('what closes a need, and what does not', () => {
  const AT = { ...NEED, file: 'src/a.ts', line: 10 };
  const more = async (r: Rig, reviewer: string, findings: readonly object[]): Promise<void> => {
    const sent = await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'more' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: findings as never },
    );
    expect(sent.ok).toBe(true);
  };
  const closures = (r: Rig) =>
    r.w.db.rows<{ finding_id: string; outcome: string }>(
      'SELECT finding_id, outcome FROM need_closures ORDER BY finding_id',
    );

  test('a finding and a verdict store the visit they were recorded on', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await toHead(r, HEAD_B);
    await review(r, reviewer, 1, HEAD_B, 'blocked', [NEED]);
    expect(r.w.db.rows<{ visit: number }>('SELECT visit FROM findings')).toEqual([{ visit: 2 }]);
    expect(r.w.db.rows<{ visit: number; sha: string }>('SELECT visit, sha FROM verdicts ORDER BY sha')).toEqual([
      { visit: 1, sha: HEAD_A },
      { visit: 2, sha: HEAD_B },
    ]);
  });

  test('on a new visit a reviewer may speak again on a commit it already judged; on the same visit its word is final', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await toHead(r, HEAD_B);
    await toHead(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked');
    expect(r.w.db.rows<{ verdict: string; visit: number }>('SELECT verdict, visit FROM verdicts')).toEqual([
      { verdict: 'blocked', visit: 3 },
    ]);
    const again = await r.rounds.recordVerdict(
      { caller: reviewer, requestId: 'flip' },
      { task: 'F12', round: 1, verdict: { reviewer, sha: HEAD_A, verdict: 'ready' } },
    );
    expect(again.ok).toBe(false);
  });

  test('addressing a need closes ONLY that finding: another case of the same issue stays open until its own id is addressed', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]);
    await more(r, reviewer, [{ ...AT, issue: 'iss-1', file: 'src/b.ts', text: 'the same write in b.ts' }]);
    await visitWith(r, HEAD_B, ['fnd-1', 'fnd-2']);
    await review(r, reviewer, 1, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'resolved' }]);
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
  });

  test('addressing a need closes the findings merged into it, and nothing else', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]);
    await more(r, reviewer, [
      { ...AT, issue: 'iss-1', text: 'the same place again' },
      { ...AT, issue: 'iss-1', text: 'another line', line: 11 },
    ]);
    await visitWith(r, HEAD_B, ['fnd-1', 'fnd-3'], { 'fnd-2': 'fnd-1' });
    await review(r, reviewer, 1, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'not-reproduced' }]);
    expect(closures(r)).toEqual([
      { finding_id: 'fnd-1', outcome: 'not-reproduced' },
      { finding_id: 'fnd-2', outcome: 'not-reproduced' },
    ]);
  });

  test('a finding that is not the task’s closes nothing, and an explicit word beats the merge', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]);
    await more(r, reviewer, [{ ...AT, issue: 'iss-1', text: 'again' }]);
    await visitWith(r, HEAD_B, ['fnd-1'], { 'fnd-2': 'fnd-1' });
    await review(
      r,
      reviewer,
      1,
      HEAD_B,
      'ready',
      [],
      [
        { finding: 'fnd-9', outcome: 'resolved' },
        { finding: 'fnd-1', outcome: 'resolved' },
        { finding: 'fnd-2', outcome: 'not-reproduced' },
      ],
    );
    expect(closures(r)).toEqual([
      { finding_id: 'fnd-1', outcome: 'resolved' },
      { finding_id: 'fnd-2', outcome: 'not-reproduced' },
    ]);
  });
});

// ── addressing a need over the reviewer's own route ────────────────────────────────────────────────────────────────────────

describe('a verdict addresses open needs by finding id (the route and the store)', () => {
  const TASK = 'F12';
  const FINDING = {
    lens: 'rules',
    severity: 'high',
    text: 'the refusal path writes a row',
    evidence: [{ kind: 'test', detail: 'refuses.test.ts: writes nothing' }],
    outsideDiff: false,
  };
  const reviewing = async () => {
    const w = await world();
    const store = new RoundStore(new LoopsStore(w.db), w.db);
    await store.openRound('open-1', { task: TASK, n: 1, startedAt: 10, headSha: HEAD_A });
    await store.updateRound('state-1', TASK, 1, { state: 'reviewing', visit: 1 });
    await store.addRole('role-1', {
      task: TASK,
      round: 1,
      ferret: 'fy-helper',
      role: 'reviewer',
      lead: 'fy-lead',
      startedAt: 11,
    });
    const post = (path: string, body: unknown, requestId?: string) =>
      w.host.request('POST', path, {
        body,
        ...(requestId === undefined ? {} : { headers: { 'x-fy-request-id': requestId } }),
      });
    w.as(w.helper);
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD_A, findings: [FINDING] })).status).toBe(200);
    // the runner has read the ledger: fnd-1 is an open need (what the dampener's grouping said)
    w.db.exec("INSERT INTO need_view (task, finding_id, merged_into) VALUES (?, 'fnd-1', NULL)", [TASK]);
    return { w, store, post };
  };
  const addresses = [{ finding: 'fnd-1', outcome: 'resolved' }];

  test('a finding raised on THIS visit is not addressed on it; a later visit may', async () => {
    const { w, store, post } = await reviewing();
    const same = await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD_A, addresses });
    expect(same.status).toBe(422);
    expect(same.json<{ error: string }>().error).toContain('a need is addressed on a later visit');
    expect(await store.closedNeeds(TASK)).toEqual(new Set());
    await store.updateRound('visit-2', TASK, 1, { visit: 2 });
    const later = await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD_A, addresses });
    expect(later.status).toBe(200);
    expect(await store.closedNeeds(TASK)).toEqual(new Set(['fnd-1']));
    expect(await store.findingPlace(TASK, 'fnd-1')).toEqual({ round: 1, visit: 1 });
    expect(w.db.rows('SELECT outcome, visit, reviewer FROM need_closures')).toEqual([
      { outcome: 'resolved', visit: 2, reviewer: 'fy-helper' },
    ]);
    await w.host.stop();
  });

  test('a finding that is not this task’s is refused, and a malformed id or outcome is a 400', async () => {
    const { w, post } = await reviewing();
    const unknown = await post(`/v1/rounds/${TASK}/verdict`, {
      verdict: 'ready',
      sha: HEAD_A,
      addresses: [{ finding: 'fnd-99', outcome: 'resolved' }],
    });
    expect(unknown.status).toBe(422);
    expect(unknown.json<{ error: string }>().error).toContain('fnd-99 is not a finding of F12');
    for (const bad of [
      { finding: 'iss-1', outcome: 'resolved' },
      { finding: 'fnd-1', outcome: 'fixed' },
      { finding: 'fnd-1' },
    ])
      expect(
        (await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD_A, addresses: [bad] })).status,
      ).toBe(400);
    await w.host.stop();
  });

  test('a retry of the same request answers the first; the same id with other addresses is a conflict', async () => {
    const { w, store, post } = await reviewing();
    await store.updateRound('visit-2', TASK, 1, { visit: 2 });
    const body = { verdict: 'ready', sha: HEAD_A, addresses };
    expect((await post(`/v1/rounds/${TASK}/verdict`, body, 'same')).status).toBe(200);
    expect((await post(`/v1/rounds/${TASK}/verdict`, body, 'same')).status).toBe(200);
    const other = await post(
      `/v1/rounds/${TASK}/verdict`,
      { ...body, addresses: [{ finding: 'fnd-1', outcome: 'not-reproduced' }] },
      'same',
    );
    expect(other.status).toBe(409);
    expect(w.db.rows('SELECT finding_id FROM need_closures')).toEqual([{ finding_id: 'fnd-1' }]);
    await w.host.stop();
  });

  test('the ledger’s closed set is read to its end, and a finding of another task has no place', async () => {
    const { w, store } = await reviewing();
    for (let at = 1; at <= 501; at += 1)
      w.db.exec(
        "INSERT INTO need_closures (task, finding_id, round, visit, reviewer, sha, outcome) VALUES (?, ?, 1, 2, 'r', 'x', 'resolved')",
        [TASK, `fnd-${String(at + 1000)}`],
      );
    expect((await store.closedNeeds(TASK)).size).toBe(501);
    expect((await store.closedNeeds('F99')).size).toBe(0);
    expect(await store.findingPlace('F99', 'fnd-1')).toBeUndefined();
    await w.host.stop();
  });
});

describe('the ledger’s guard, in the transaction', () => {
  const epochOf = async (r: Rig) => {
    const round = await r.round();
    return { task: 'F12', generation: 1, n: round?.n ?? 0, rev: round?.rev ?? 0, spec: round?.specDigest ?? '' };
  };

  test('holds says yes only for the live identity: its rev, its generation, its spec and an active run', async () => {
    const r = await rig();
    await openRound(r);
    const epoch = await epochOf(r);
    expect(await r.ledger.holds(epoch)).toBe(true);
    expect(await r.ledger.holds({ ...epoch, rev: epoch.rev + 1 })).toBe(false);
    expect(await r.ledger.holds({ ...epoch, generation: 2 })).toBe(false);
    expect(await r.ledger.holds({ ...epoch, spec: 'another' })).toBe(false);
    await r.end();
    expect(await r.ledger.holds(epoch)).toBe(false);
  });

  test('a decision that is not the run’s to make stores nothing: no end, no close, no outbox row', async () => {
    const r = await rig();
    await openRound(r);
    const epoch = await epochOf(r);
    const told = {
      round: 1,
      visit: 0,
      kind: 'pass',
      terminal: true,
      recipient: 'fy-lead',
      message: { type: 'pass' as const, sha: HEAD_A, spec: epoch.spec, unverified: 0, pr: null },
    };
    const outcome = { state: 'passed' as const, reason: 'x', at: 1 };
    // the identity moved (a rev that is not the round's): refused whole
    expect(await r.ledger.decide({ task: 'F12', generation: 1 }, { ...epoch, rev: 9 }, outcome, [told])).toBe(false);
    expect((await r.run())?.state).toBe('active');
    expect(await r.ledger.outboxOf('F12')).toEqual([]);
    // another generation's run is not this one
    expect(await r.ledger.decide({ task: 'F12', generation: 2 }, undefined, outcome, [told])).toBe(false);
    // the right identity decides once; the same decision again is a replay and is not ours
    expect(await r.ledger.decide({ task: 'F12', generation: 1 }, epoch, outcome, [told])).toBe(true);
    expect(await r.ledger.decide({ task: 'F12', generation: 1 }, epoch, outcome, [told])).toBe(false);
    expect((await r.round())?.state).toBe('closed');
    expect(await r.ledger.outboxOf('F12')).toHaveLength(1);
  });

  test('advance closes this round and opens the next in one transaction, only for the live identity', async () => {
    const r = await rig();
    await openRound(r);
    const epoch = await epochOf(r);
    expect(await r.ledger.advance({ ...epoch, rev: 7 }, 5)).toBe(false);
    expect(await r.rounds.round('F12', 2)).toBeUndefined();
    expect(await r.ledger.advance(epoch, 5)).toBe(true);
    expect((await r.round(1))?.state).toBe('closed');
    expect((await r.round(2))?.specDigest).toBe(epoch.spec);
  });

  test('a launch that lands after the round closed is refused whole, so the caller stops the ferret', async () => {
    const r = await rig();
    await openRound(r);
    const epoch = await epochOf(r);
    const intent = {
      slot: 'worker',
      visit: 1,
      role: 'builder' as const,
      requestId: 'round:F12:1:builder',
      runtime: 'claude-build',
      title: 't',
      prompt: 'p',
      baseSha: HEAD_0,
    };
    expect(await r.ledger.intend({ ...epoch, rev: 4 }, intent, 1)).toBe(false);
    expect(await r.ledger.intend(epoch, intent, 1)).toBe(true);
    await r.end();
    const saved = (await r.seats.seats('F12', 1))[0];
    if (saved === undefined) throw new Error('the intent was not saved');
    expect(await r.ledger.launched(saved, 'fy-late', 'fy-lead', 2)).toBe(false);
    expect(await r.rounds.roles('F12', 1)).toEqual([]);
  });
});

describe('the round store says which unended role belongs to a round that has closed (E6h item 1)', () => {
  test('a role of an ended round reads open 0, a role of the open round open 1', async () => {
    const r = await rig();
    await r.w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F98', 'unfiled', 'fy-lead', 'active', NULL, ?, 1)",
      [JSON.stringify(CONFIG)],
    );
    await r.rounds.openRound('o98a', { task: 'F98', n: 1, startedAt: 1, specDigest: digestOf(SPEC) });
    await r.rounds.openRound('o98b', { task: 'F98', n: 2, startedAt: 2, specDigest: digestOf(SPEC) });
    for (const [round, ferret] of [
      [1, 'fy-r1'],
      [2, 'fy-r2'],
    ] as const)
      await r.rounds.addRole(`a98-${String(round)}`, {
        task: 'F98',
        round,
        ferret,
        role: 'reviewer',
        lead: 'fy-lead',
        startedAt: round,
      });
    await r.rounds.updateRound('c98', 'F98', 1, { endedAt: 5 } as never);
    const open = new Map((await r.rounds.unendedRoles()).map(role => [role.ferret, role.open]));
    expect(open.get('fy-r1')).toBe(0);
    expect(open.get('fy-r2')).toBe(1);
  });
});
