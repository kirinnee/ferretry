/**
 * E10 fix 4 (PR 3498 r4): VISIT BINDING and THE NEEDS LEDGER.
 *  - a verdict and a finding store the VISIT of the round they were recorded on; a verdict counts for its own visit only, so a head
 *    that comes back (A, B, A) is a new visit and an old READY never counts again (r4 O1 P1, P2);
 *  - a need is open from the moment it is recorded until a LATER visit's verdict addresses it by finding id: not a head move, not a
 *    round boundary, not a re-staffed seat closes it; the judge reads the ledger and every fixer and reviewer is handed it (P2b);
 *  - a woken reviewer is timed from when the move was DECIDED, after the checkpoint commands ran (r4 O2 Q1a, Q1b).
 */
import { describe, expect, test } from 'bun:test';
import type { Finding } from '../../contract/index.ts';
import {
  fixerPrompt,
  headMovedLine,
  needsBlock,
  reviewerNeeds,
  reviewerPrompt,
} from '../../daemon/lib/rounds/prompts.ts';
import { HEAD_A, HEAD_B, HEAD_C, SPEC, facts } from '../support/rounds-facts.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { NEED, review, rig, toReviewing } from '../support/rounds-rig.ts';
import { world } from '../support/world.ts';

const min = (n: number): number => n * 60_000;
const greenOn = (sha: string) => ({ kind: 'read' as const, checks: [{ name: 'lint', sha, status: 'pass' as const }] });

/**
 * READY on A, CI on A pending, the head goes to B where the reviewer raises a NEED and blocks, then the lead reverts to A (CI on A
 * is green). `ended` says the reviewer finished after its verdict on B.
 */
const revertedToA = async (ended: boolean) => {
  const r = await rig();
  const reviewer = await toReviewing(r, HEAD_A);
  await review(r, reviewer, 1, HEAD_A, 'ready');
  r.fakes.required = { kind: 'required', names: ['lint'] };
  r.fakes.checks = { kind: 'read', checks: [] };
  await r.ticks(1); // judging, waiting on CI
  r.fakes.head = { ok: true, value: HEAD_B };
  await r.ticks(1); // the move to B: the live reviewer is woken
  await review(r, reviewer, 1, HEAD_B, 'blocked', [NEED]);
  if (ended) r.fakes.end(reviewer);
  r.fakes.head = { ok: true, value: HEAD_A };
  r.fakes.checks = greenOn(HEAD_A);
  return { r, reviewer };
};

describe('P1: a live reviewer, A then B (a need) then back to A', () => {
  test('its old READY on A (given before the need existed) does not count: the round does not pass', async () => {
    const { r, reviewer } = await revertedToA(false);
    await r.ticks(4);
    expect((await r.run())?.state).toBe('active');
    expect((await r.round(1))?.state).toBe('reviewing');
    // the woken reviewer is told the need in full, by id, and what to do about it
    const wake = r.fakes.sent.filter(each => each.ferret === reviewer && each.message.includes(`moved to ${HEAD_A}`));
    expect(wake.length).toBe(1);
    expect(wake[0]?.message).toContain('fnd-1');
    expect(wake[0]?.message).toContain(NEED.text);
    expect(wake[0]?.message).toContain('--not-reproduced');
  });

  test('its READY on A that does NOT address the need is not enough: the round moves on with the need open', async () => {
    const { r, reviewer } = await revertedToA(false);
    await r.ticks(2);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).not.toBe('passed');
    expect((await r.round(1))?.state).toBe('closed');
  });

  test('a need addressed on a LATER visit closes it, and the run passes', async () => {
    const { r, reviewer } = await revertedToA(false);
    await r.ticks(2);
    await review(r, reviewer, 1, HEAD_A, 'ready', [], [{ finding: 'fnd-1', outcome: 'not-reproduced' }]);
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.passes).toEqual([{ task: 'F12', sha: HEAD_A }]);
  });
});

describe('P2 and P2b: the reviewer ended after its verdict on B', () => {
  test('a fresh reviewer for the new visit is handed the need; a READY that does not address it keeps the round open', async () => {
    const { r } = await revertedToA(true);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    const fresh = r.fakes.started.find(each => each.requestId === 'round:F12:1:reviewer-0:v3');
    expect(fresh?.prompt).toContain('fnd-1');
    expect(fresh?.prompt).toContain(NEED.text);
    expect(fresh?.prompt).toContain('evidence test: blank.test.ts: writes a row');
    expect(fresh?.prompt).toContain('Address EACH by its finding id');
    await review(r, r.fakes.ferretOf(1, 'reviewer-0:v3'), 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).not.toBe('passed');
    expect((await r.round(1))?.state).toBe('closed');
  });

  test('round 2’s fixer and round 2’s reviewer are handed the need, and it never disappears across the round boundary', async () => {
    const { r } = await revertedToA(true);
    await r.ticks(3);
    await review(r, r.fakes.ferretOf(1, 'reviewer-0:v3'), 1, HEAD_A, 'ready');
    await r.ticks(4);
    const fixer = r.fakes.started.find(each => each.requestId === 'round:F12:2:fixer');
    expect(fixer?.prompt).toContain('fnd-1');
    expect(fixer?.prompt).toContain(NEED.text);
    expect(fixer?.prompt).not.toContain('redone without open needs');
    r.fakes.end(r.fakes.ferretOf(2, 'fixer'));
    r.fakes.head = { ok: true, value: HEAD_C };
    r.fakes.checks = greenOn(HEAD_C);
    await r.ticks(3);
    const second = r.fakes.started.find(each => each.requestId === 'round:F12:2:reviewer-0');
    expect(second?.prompt).toContain('fnd-1');
    expect(second?.prompt).toContain(NEED.text);
    // READY on C that says nothing about the need does not pass, however clean the commit
    await review(r, r.fakes.ferretOf(2, 'reviewer-0'), 2, HEAD_C, 'ready');
    await r.ticks(4);
    expect((await r.run())?.state).not.toBe('passed');
  });

  test('...and the same READY on C that addresses it by id passes the run', async () => {
    const { r } = await revertedToA(true);
    await r.ticks(3);
    await review(r, r.fakes.ferretOf(1, 'reviewer-0:v3'), 1, HEAD_A, 'ready');
    await r.ticks(4);
    r.fakes.end(r.fakes.ferretOf(2, 'fixer'));
    r.fakes.head = { ok: true, value: HEAD_C };
    r.fakes.checks = greenOn(HEAD_C);
    await r.ticks(3);
    await review(
      r,
      r.fakes.ferretOf(2, 'reviewer-0'),
      2,
      HEAD_C,
      'ready',
      [],
      [{ finding: 'fnd-1', outcome: 'resolved' }],
    );
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.passes).toEqual([{ task: 'F12', sha: HEAD_C }]);
  });
});

describe('what closes a need, and what does not', () => {
  test('a finding and a verdict store the visit they were recorded on', async () => {
    const { r } = await revertedToA(false);
    await r.ticks(2);
    expect(r.w.db.rows<{ visit: number }>('SELECT visit FROM findings')).toEqual([{ visit: 2 }]);
    expect(r.w.db.rows<{ visit: number; sha: string }>('SELECT visit, sha FROM verdicts ORDER BY sha')).toEqual([
      { visit: 1, sha: HEAD_A },
      { visit: 2, sha: HEAD_B },
    ]);
  });

  test('on a new visit a reviewer may speak again on a commit it already judged; on the same visit its word is final', async () => {
    const { r, reviewer } = await revertedToA(false);
    await r.ticks(2); // the move back to A: visit 3
    await review(r, reviewer, 1, HEAD_A, 'blocked');
    expect(
      r.w.db.rows<{ verdict: string; visit: number }>(
        "SELECT verdict, visit FROM verdicts WHERE sha = '" + HEAD_A + "'",
      ),
    ).toEqual([{ verdict: 'blocked', visit: 3 }]);
    const again = await r.rounds.recordVerdict(
      { caller: reviewer, requestId: 'flip' },
      { task: 'F12', round: 1, verdict: { reviewer, sha: HEAD_A, verdict: 'ready' } },
    );
    expect(again.ok).toBe(false);
  });

  test('addressing a need closes ONLY that finding: another case of the same issue stays open until its own id is addressed (r5 R1)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    // visit 1 on A: the first case, then the NEXT case of the same problem in another file (--issue iss-1)
    await review(r, reviewer, 1, HEAD_A, 'blocked', [{ ...NEED, file: 'src/a.ts', line: 10 }]); // fnd-1, iss-1
    const second = await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'second-case' },
      {
        task: 'F12',
        round: 1,
        sha: HEAD_A,
        findings: [
          { ...NEED, issue: 'iss-1', file: 'src/b.ts', line: 99, text: 'the same blank-name write in b.ts' },
        ] as never,
      },
    );
    expect(second.ok).toBe(true); // fnd-2, iss-1
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.checks = greenOn(HEAD_B);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1); // visit 2: the reviewer is woken and handed BOTH needs by id
    const wake = r.fakes.sent.find(each => each.ferret === reviewer && each.message.includes(`moved to ${HEAD_B}`));
    expect(wake?.message).toContain('fnd-1');
    expect(wake?.message).toContain('fnd-2');
    // it re-checks a.ts only and addresses fnd-1; it says nothing about fnd-2
    await review(r, reviewer, 1, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'resolved' }]);
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.passes).toEqual([]);
    // round 2's fixer is handed fnd-2 (open, by its own id) and not fnd-1 (addressed); a verdict that addresses fnd-2 closes it
    const fixer = r.fakes.started.find(each => each.requestId === 'round:F12:2:fixer');
    expect(fixer?.prompt).toContain('fnd-2');
    expect(fixer?.prompt).not.toContain('fnd-1');
    r.fakes.end(r.fakes.ferretOf(2, 'fixer'));
    r.fakes.head = { ok: true, value: HEAD_C };
    r.fakes.checks = greenOn(HEAD_C);
    await r.ticks(3);
    await review(
      r,
      r.fakes.ferretOf(2, 'reviewer-0'),
      2,
      HEAD_C,
      'ready',
      [],
      [{ finding: 'fnd-2', outcome: 'resolved' }],
    );
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1', 'fnd-2']));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('addressing a need closes the duplicates the dampener merged into it (same issue, same place, same lens), and nothing else', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    const at = (text: string, over: object = {}) => ({ ...NEED, file: 'src/a.ts', line: 10, text, ...over });
    await review(r, reviewer, 1, HEAD_A, 'blocked', [at('first reading')]); // fnd-1, iss-1
    const more = await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'more' },
      {
        task: 'F12',
        round: 1,
        sha: HEAD_A,
        findings: [
          at('the same place again', { issue: 'iss-1' }), // fnd-2: a duplicate of fnd-1
          at('another line', { issue: 'iss-1', line: 11 }), // fnd-3: the same issue, another place
          at('another lens', { issue: 'iss-1', lens: 'edge-cases' }), // fnd-4: the same issue and place, another lens
        ] as never,
      },
    );
    expect(more.ok).toBe(true);
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.checks = greenOn(HEAD_B);
    await r.ticks(1);
    // the need is addressed by its own id (a duplicate's id is not a need: the route refuses it); the dampener's stored link closes fnd-2 with it
    await review(r, reviewer, 1, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'not-reproduced' }]);
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1', 'fnd-2']));
    expect(
      r.w.db.rows<{ finding_id: string; outcome: string }>(
        'SELECT finding_id, outcome FROM need_closures ORDER BY finding_id',
      ),
    ).toEqual([
      { finding_id: 'fnd-1', outcome: 'not-reproduced' },
      { finding_id: 'fnd-2', outcome: 'not-reproduced' },
    ]);
  });

  test('a finding that is not the task’s closes nothing, and an explicit word beats the merge', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    const at = (text: string) => ({ ...NEED, file: 'src/a.ts', line: 10, text });
    await review(r, reviewer, 1, HEAD_A, 'blocked', [at('first reading')]); // fnd-1
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'dup' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [{ ...at('again'), issue: 'iss-1' }] as never },
    ); // fnd-2, a duplicate of fnd-1
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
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
    expect(
      r.w.db.rows<{ finding_id: string; outcome: string }>(
        'SELECT finding_id, outcome FROM need_closures ORDER BY finding_id',
      ),
    ).toEqual([
      { finding_id: 'fnd-1', outcome: 'resolved' },
      { finding_id: 'fnd-2', outcome: 'not-reproduced' },
    ]);
  });

  test('a need raised in a MISSED round is still open: the next fixer is handed it', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    const raised = await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'raise' },
      { task: 'F12', round: 1, sha: HEAD_A, findings: [NEED] as never },
    );
    expect(raised.ok).toBe(true); // it raised a need, then never sent a verdict
    r.fakes.advance(min(31));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
    await r.ticks(3);
    const fixer = r.fakes.started.find(each => each.requestId === 'round:F12:2:fixer');
    expect(fixer?.prompt).toContain('fnd-1');
    expect(fixer?.prompt).toContain(NEED.text);
  });
});

describe('a woken reviewer is timed from when the move was decided (r4 O2: Q1a, Q1b)', () => {
  test('a 10-minute checkpoint on the new head does not eat the woken reviewer’s limit (Q1a)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.advance(min(2));
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.commandTakes = min(10);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1); // the move: the checkpoint runs 10 minutes, then the wake is stored
    const wokenAt = r.fakes.now;
    expect(r.fakes.sent.some(each => each.ferret === reviewer && each.message.includes(`moved to ${HEAD_B}`))).toBe(
      true,
    );
    const checkpoint = (await r.round(1))?.checkpoint as { at: number };
    expect(checkpoint.at).toBe(wokenAt); // stamped after the commands, when the move was decided
    const row = r.w.db.rows<{ created_at: number }>("SELECT created_at FROM round_outbox WHERE kind LIKE 'moved:%'");
    expect(row[0]?.created_at).toBe(wokenAt);
    r.fakes.commandTakes = 0;
    r.fakes.advance(min(21));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(false);
    r.fakes.advance(min(10));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true); // it does get a limit, from the wake
  });

  test('three 10-minute commands: the woken reviewer is not missed on the very next tick (Q1b)', async () => {
    const spec = SPEC.replace(
      '- run: bun test packages/x (proves G1)',
      '- run: bun test packages/x (proves G1)\n- run: bun test packages/y (proves G1)\n- run: bun test packages/z (proves G1)',
    );
    const r = await rig(undefined, f => {
      f.task = facts({ specMarkdown: spec });
    });
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.commandTakes = min(10);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.commandTakes = 0;
    r.fakes.advance(15_000);
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(false);
  });

  test('the commands never eat the CI grace either: the checkpoint is stamped after them', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.commandTakes = min(10);
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.checks = { kind: 'read', checks: [] };
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.commandTakes = 0;
    await review(r, reviewer, 1, HEAD_B, 'ready');
    r.fakes.advance(min(2));
    await r.ticks(2); // judging: CI has no result yet, 2 minutes after the checkpoint, within its grace
    expect((await r.round(1))?.state).toBe('judging');
    expect((await r.run())?.state).toBe('active');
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

// ── what every role is handed ──────────────────────────────────────────────────────────────────────────────────────────────

describe('the prompts carry the ledger’s open needs in full, by id', () => {
  const need = (over: Partial<Finding> = {}): Finding => ({
    id: 'fnd-7',
    issue: 'iss-3',
    reviewer: 'fy-r',
    lens: 'rules',
    severity: 'high',
    text: 'the full words of the need',
    evidence: [
      { kind: 'test', detail: 'a.test.ts: no row' },
      { kind: 'input', detail: '{"a":1}' },
    ],
    outsideDiff: false,
    file: 'src/a.ts',
    line: 40,
    ...over,
  });
  const base = {
    task: 'F12',
    n: 2,
    head: HEAD_C,
    lenses: ['rules' as const],
    reviewers: 1,
    performance: null,
    openIssues: [],
  };

  test('a fixer is handed every open need (id, issue, place, words, every piece of evidence) and told to address each', () => {
    const prompt = fixerPrompt('F12', 2, [
      need(),
      need({ id: 'fnd-8', issue: 'iss-4', file: undefined, line: undefined }),
    ]);
    expect(prompt).toContain('Address EACH by its finding id');
    expect(prompt).toContain('- fnd-7 (issue iss-3, high) at src/a.ts:40: the full words of the need');
    expect(prompt).toContain('evidence test: a.test.ts: no row');
    expect(prompt).toContain('evidence input: {"a":1}');
    expect(prompt).toContain('- fnd-8 (issue iss-4, high): the full words of the need');
    expect(fixerPrompt('F12', 2, [])).toContain('redone without open needs');
    expect(prompt).not.toContain('redone without open needs');
    expect(fixerPrompt('F12', 2, [need({ line: undefined })])).toContain('at src/a.ts: the full words');
  });

  test('the reviewer prompt names the three weights and says what a low finding does', () => {
    const text = reviewerPrompt(base);
    expect(text).toContain('high = data lost');
    expect(text).toContain('medium = a wrong result or a broken rule somebody can meet');
    expect(text).toContain('low = wording, a comment, an input nobody gives');
    expect(text).toContain('If you are not sure between two, take the higher');
    expect(text).toContain('A failing test or a wrong result for an input somebody can meet is at least medium');
    expect(text).toContain('does not block');
    expect(text).toContain('goes under `--lens data` or `--lens security`, also when that lens is not one of yours');
    expect(text).toContain('If only small notes are left, your verdict is `--ready`');
  });

  test('every reviewer prompt, fresh or woken, carries them with the verdict flags; none when nothing is open', () => {
    const open = [need()];
    for (const text of [reviewerPrompt({ ...base, needs: open }), headMovedLine('F12', HEAD_C, open)]) {
      expect(text).toContain('Address EACH by its finding id');
      expect(text).toContain('--resolved <ids>');
      expect(text).toContain('--not-reproduced <ids>');
      expect(text).toContain('fnd-7');
      expect(text).toContain('the full words of the need');
      expect(text).toContain('stays OPEN');
    }
    expect(reviewerNeeds(HEAD_C, [])).toBe('');
    expect(reviewerPrompt(base)).not.toContain('OPEN NEEDS');
    expect(headMovedLine('F12', HEAD_C)).not.toContain('OPEN NEEDS');
    expect(headMovedLine('F12', HEAD_C)).toContain('a new visit');
  });

  test('a ledger too long for a prompt names the rest by id alone, never silently drops one', () => {
    const long = Array.from({ length: 80 }, (_, index) =>
      need({
        id: `fnd-${String(index + 1)}`,
        text: 'x'.repeat(2000),
        evidence: [{ kind: 'test', detail: 'y'.repeat(2000) }],
      }),
    );
    const block = needsBlock('Needs:', long);
    for (const each of long) expect(block).toContain(each.id + ' (issue');
    expect(block).toContain('too long to quote here: read it with `fy round show <task>`');
    expect(block.length).toBeLessThan(130_000);
    expect(needsBlock('Needs:', [need()])).not.toContain('too long');
  });
});
