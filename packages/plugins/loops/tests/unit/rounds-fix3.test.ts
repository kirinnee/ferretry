/**
 * E10 fix 3 (PR 3498 r3): a push near the end of a reviewer's time, and what the round's older heads raised.
 *  - O2: a reviewer's time on a visit after the first runs from the LATER of its own start and the moment it was woken for that visit.
 *  - O3: a re-staffed reviewer's prompt and the wake to a live one carry the FULL findings from older heads; a need on an older head
 *    nobody re-checked keeps the round from passing.
 */
import { describe, expect, test } from 'bun:test';
import { classify, type Finding } from '../../contract/index.ts';
import { carriedBlock, headMovedLine, reviewerPrompt } from '../../daemon/lib/rounds/prompts.ts';
import { HEAD_A, HEAD_B, HEAD_C } from '../support/rounds-facts.ts';
import { NEED, review, rig, toReviewing } from '../support/rounds-rig.ts';

const min = (n: number): number => n * 60_000;

describe('O2: a reviewer woken for a new head gets a full limit on it', () => {
  test('READY at +29 min, a push, the woken reviewer is not missed two minutes later (probe 4)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.advance(min(29));
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.advance(min(2));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(false);
    expect(r.fakes.stopped).toEqual([]);
    // it does get a limit, not forever: 31 minutes after the move it is missed
    r.fakes.advance(min(29));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });

  test('no verdict yet, a rebase at +25 min: the woken reviewer has 30 minutes on the new head, not 5', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    r.fakes.advance(min(25));
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.advance(min(10));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(false);
    r.fakes.advance(min(21));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });

  test('a push right after a verdict, CI slow within its grace: the round is not missed (P2)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.required = { kind: 'required', names: ['lint'] };
    await r.ticks(1);
    r.fakes.advance(min(29));
    await r.ticks(1);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    r.fakes.advance(min(2));
    await r.ticks(1);
    expect((await r.round())?.missed).toBe(false);
  });

  test('a reviewer on the FIRST visit still times out from its own start', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    r.fakes.advance(min(31));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });
});

const staleScenario = async () => {
  const r = await rig();
  const reviewer = await toReviewing(r, HEAD_A);
  await review(r, reviewer, 1, HEAD_A, 'blocked', [NEED]);
  r.fakes.end(reviewer);
  r.fakes.checks = { kind: 'read', checks: [] };
  r.fakes.required = { kind: 'required', names: ['lint'] };
  await r.ticks(1);
  r.fakes.head = { ok: true, value: HEAD_B };
  await r.ticks(2);
  return { r, reviewer };
};

describe('O3: what the older heads raised is handed to whoever reviews the new one', () => {
  test('a re-staffed reviewer is told the need, with its evidence, and to re-check it (P1)', async () => {
    const { r } = await staleScenario();
    const fresh = r.fakes.started.find(each => each.requestId === 'round:F12:1:reviewer-0:v2');
    expect(fresh).toBeDefined();
    expect(fresh?.prompt).toContain(NEED.text);
    expect(fresh?.prompt).toContain('NEED');
    expect(fresh?.prompt).toContain('evidence test: blank.test.ts: writes a row');
    expect(fresh?.prompt).toContain(`Re-check EACH on ${HEAD_B}`);
  });

  test('the re-staffed reviewer that re-checked it (READY on B) lets the round pass (P1b)', async () => {
    const { r } = await staleScenario();
    const second = r.fakes.ferretOf(1, 'reviewer-0:v2');
    await review(r, second, 1, HEAD_B, 'ready');
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_B, status: 'pass' }] };
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('the wake to a LIVE reviewer carries the full text and the evidence, not a clipped line', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    const long = { ...NEED, text: `${'x'.repeat(900)} END-OF-TEXT` };
    await review(r, reviewer, 1, HEAD_A, 'blocked', [long]);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    const wake = r.fakes.sent.find(each => each.ferret === reviewer && each.message.includes(`moved to ${HEAD_B}`));
    expect(wake?.message).toContain('END-OF-TEXT');
    expect(wake?.message).toContain('evidence test: blank.test.ts: writes a row');
  });

  test('A, then B (a need), then back to A: the reviewer staffed for A is handed B’s need and must re-check it', async () => {
    const r = await rig();
    const first = await toReviewing(r, HEAD_A);
    await review(r, first, 1, HEAD_A, 'ready');
    r.fakes.end(first);
    r.fakes.checks = { kind: 'read', checks: [] };
    r.fakes.required = { kind: 'required', names: ['lint'] };
    await r.ticks(1); // judging, CI pending
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(2); // B: the ended reviewer is staffed again
    const second = r.fakes.ferretOf(1, 'reviewer-0:v2');
    await review(r, second, 1, HEAD_B, 'blocked', [NEED]);
    r.fakes.end(second);
    r.fakes.head = { ok: true, value: HEAD_A }; // reverted: the first reviewer's READY on A is about this commit again
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await r.ticks(3);
    const third = r.fakes.started.find(each => each.requestId === 'round:F12:1:reviewer-0:v3');
    expect(third?.prompt).toContain(NEED.text);
    expect((await r.run())?.state).not.toBe('passed');
    await review(r, r.fakes.ferretOf(1, 'reviewer-0:v3'), 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  const liveWoken = async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [NEED]);
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_B, status: 'pass' }] };
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1); // the move: the live reviewer is woken (a wake row is stored with it)
    return { r, reviewer };
  };

  test('a woken reviewer’s READY on the new head says the need was re-checked: the round passes', async () => {
    const { r, reviewer } = await liveWoken();
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a need nobody was told to re-check stays open whatever the verdicts say: the wake row is gone, the round does not pass', async () => {
    const { r, reviewer } = await liveWoken();
    r.w.db.exec("UPDATE round_outbox SET voided = 'gone' WHERE kind LIKE 'moved:%'");
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).not.toBe('passed');
  });

  test('...unless the lead ruled on that need: a ruling is the ruling’s to hold, never carried', async () => {
    const { r, reviewer } = await liveWoken();
    r.w.db.exec("UPDATE round_outbox SET voided = 'gone' WHERE kind LIKE 'moved:%'");
    const [raised] = await r.rounds.findings('F12', 1, HEAD_A);
    const ruled = await r.rounds.addRuling('rule-1', 'fy-lead', 'F12', {
      findingId: raised?.id ?? '',
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'fine as it is',
      given: [],
    });
    expect(ruled.ok).toBe(true);
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a need that a finding on the new head names again is the dampener’s, not carried', async () => {
    const { r } = await staleScenario();
    const second = r.fakes.ferretOf(1, 'reviewer-0:v2');
    await review(r, second, 1, HEAD_B, 'blocked', [{ ...NEED, issue: 'iss-1' }]);
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_B, status: 'pass' }] };
    await r.ticks(3);
    expect((await r.run())?.state).not.toBe('passed');
  });
});

const finding = (over: Partial<Finding> & { id: string; issue: string }): Finding => ({
  reviewer: 'fy-r',
  lens: 'rules',
  severity: 'high',
  text: 'a finding',
  evidence: [{ kind: 'test', detail: 'a.test.ts' }],
  outsideDiff: false,
  ...over,
});

describe('the carried block', () => {
  test('is empty with nothing carried, lists needs before notes, names file and line, and caps a long list', () => {
    expect(carriedBlock(HEAD_B, [])).toBe('');
    const note = finding({
      id: 'n',
      issue: 'iss-n',
      evidence: [{ kind: 'code-reading', detail: 'looks off' }],
      file: 'a.ts',
    });
    const need = finding({ id: 'm', issue: 'iss-m', file: 'b.ts', line: 7 });
    expect(classify(note)).not.toBe('need');
    const block = carriedBlock(HEAD_B, [note, need]);
    expect(block.indexOf('iss-m')).toBeLessThan(block.indexOf('iss-n'));
    expect(block).toContain('at b.ts:7');
    expect(block).toContain('at a.ts:');
    const many = Array.from({ length: 33 }, (_, i) => finding({ id: `f${String(i)}`, issue: `iss-${String(i)}` }));
    expect(carriedBlock(HEAD_B, many)).toContain('(and 3 more');
  });

  test('headMovedLine and reviewerPrompt both carry it; neither carries a block when nothing is carried', () => {
    const need = finding({ id: 'm', issue: 'iss-m', text: 'the full words' });
    expect(headMovedLine('F12', HEAD_C, [need])).toContain('the full words');
    expect(headMovedLine('F12', HEAD_C)).not.toContain('OLDER commit');
    const base = {
      task: 'F12',
      n: 1,
      head: HEAD_C,
      lenses: ['rules' as const],
      reviewers: 1,
      performance: null,
      openIssues: [],
    };
    expect(reviewerPrompt({ ...base, carried: [need] })).toContain('the full words');
    expect(reviewerPrompt(base)).not.toContain('OLDER commit');
  });
});
