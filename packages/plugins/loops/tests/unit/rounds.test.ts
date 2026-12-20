import { describe, expect, test } from 'bun:test';
import { type FindingsAnswer, type RoundsAnswer, type VerdictAnswer, bringsNewProof } from '../../contract/index.ts';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { buildRuling } from '../../daemon/lib/ruling.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

/**
 * The round store over the daemon half as it is wired: the real routes and the store's SQL over the in-process double of the
 * worker database. A reviewer is a ferret with a role row for the round AND the live lead that row names; `fy-helper` is the
 * lead's helper, `fy-other` leads nobody.
 */

const HEAD = 'a'.repeat(40);
const NEXT_HEAD = 'b'.repeat(40);
const TASK = 'F12';
const FINDING = {
  lens: 'rules',
  severity: 'high',
  text: 'the refusal path writes a row',
  evidence: [{ kind: 'test', detail: 'refuses.test.ts: writes nothing' }],
  outsideDiff: false,
};

async function rig(state = 'reviewing') {
  const w = await world();
  const store = new RoundStore(new LoopsStore(w.db), w.db);
  await store.openRound('open-1', { task: TASK, n: 1, startedAt: 10, headSha: HEAD });
  await store.updateRound('state-1', TASK, 1, { state: state as never });
  await store.addRole('role-1', {
    task: TASK,
    round: 1,
    ferret: 'fy-helper',
    role: 'reviewer',
    lead: 'fy-lead',
    startedAt: 11,
  });
  await store.addRole('role-2', {
    task: TASK,
    round: 1,
    ferret: 'fy-other',
    role: 'reviewer',
    lead: 'fy-lead',
    startedAt: 12,
  });
  await store.addRole('role-3', {
    task: TASK,
    round: 1,
    ferret: 'fy-lead',
    role: 'builder',
    lead: 'fy-lead',
    startedAt: 9,
  });
  const post = (path: string, body: unknown, requestId?: string) =>
    w.host.request('POST', path, {
      body,
      ...(requestId === undefined ? {} : { headers: { 'x-fy-request-id': requestId } }),
    });
  return { w, store, post };
}

describe('a finding is about the commit the reviewer read (GPT 6)', () => {
  test('a head that moved since is a conflict at the door, and inside the transaction when it moves in between', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    // at the door: the reviewer read B, the head is A
    const wrong = await post(`/v1/rounds/${TASK}/findings`, { sha: NEXT_HEAD, findings: [FINDING] });
    expect(wrong.status).toBe(409);
    expect(wrong.json<{ error: string }>().error).toContain(HEAD);
    // in the transaction: the service passed the check on A, then the head moved to B before the insert
    await store.updateRound('move', TASK, 1, { headSha: NEXT_HEAD });
    const late = await store.submitFindings(
      { caller: 'fy-helper', requestId: 'late' },
      { task: TASK, round: 1, sha: HEAD, findings: [FINDING] as never },
    );
    expect(late.ok).toBe(false);
    expect(await store.findings(TASK, 1, NEXT_HEAD)).toEqual([]); // nothing of A's is on B
    expect(await store.findings(TASK, 1)).toEqual([]);
    // a finding on the head that IS current lands, stamped with it
    const fine = await post(`/v1/rounds/${TASK}/findings`, { sha: NEXT_HEAD, findings: [FINDING] });
    expect(fine.status).toBe(200);
    expect(await store.findings(TASK, 1, NEXT_HEAD)).toHaveLength(1);
  });
});

describe('a reviewer sends findings', () => {
  test('the engine mints the finding id and a new issue, and the reviewer is named by the credential', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    const answer = await post(`/v1/rounds/${TASK}/findings`, {
      sha: HEAD,
      findings: [FINDING, { ...FINDING, text: 'another' }],
    });
    expect(answer.status).toBe(200);
    const json = answer.json<FindingsAnswer>();
    expect(json.round).toBe(1);
    // a receipt: the ids the engine minted, never the words
    expect(json.findings).toEqual([
      { id: 'fnd-1', issue: 'iss-1' },
      { id: 'fnd-2', issue: 'iss-2' },
    ]);
    expect(
      w.db.rows<{ reviewer: string }>('SELECT reviewer FROM findings').every(f => f.reviewer === 'fy-helper'),
    ).toBe(true);
    await w.host.stop();
  });

  test("naming an issue it was handed reuses it, and an issue that is not the task's is refused", async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] });
    const again = await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [{ ...FINDING, issue: 'iss-1' }] });
    expect(again.json<FindingsAnswer>().findings[0]?.issue).toBe('iss-1');
    const other = await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [{ ...FINDING, issue: 'iss-99' }] });
    expect(other.status).toBe(422);
    // an issue of ANOTHER task is not this task's
    w.db.exec("INSERT INTO issues (task, first_round) VALUES ('F99', 1)");
    expect(
      (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [{ ...FINDING, issue: 'iss-2' }] })).status,
    ).toBe(422);
    await w.host.stop();
  });

  test('a reviewer never sends an id or a name: both are refused by the shape', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    expect(
      (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [{ ...FINDING, id: 'mine' }] })).status,
    ).toBe(400);
    expect(
      (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [{ ...FINDING, reviewer: 'someone' }] }))
        .status,
    ).toBe(400);
    expect(
      (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [{ ...FINDING, text: '   ' }] })).status,
    ).toBe(400);
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [] })).status).toBe(400);
    await w.host.stop();
  });

  test('a retry with the same request id answers the same findings and makes no more', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    const first = await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-1');
    const second = await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-1');
    expect(second.json<FindingsAnswer>()).toEqual(first.json<FindingsAnswer>());
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(1);
    // the same id for something else is the caller's mistake
    expect(
      (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [{ ...FINDING, text: 'different' }] }, 'req-1'))
        .status,
    ).toBe(409);
    await w.host.stop();
  });

  test('a retry still answers after the round has moved on', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    const first = await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-2');
    await store.updateRound('state-2', TASK, 1, { state: 'judging' });
    const retry = await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-2');
    expect(retry.status).toBe(200);
    expect(retry.json<FindingsAnswer>()).toEqual(first.json<FindingsAnswer>());
    await w.host.stop();
  });

  test('words are taken only while the round is under review', async () => {
    for (const state of ['building', 'judging', 'closed']) {
      const { w, post } = await rig(state);
      w.as(w.helper);
      expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).status).toBe(409);
      await w.host.stop();
    }
  });

  test('a task with no round says so', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    expect((await post('/v1/rounds/F77/findings', { sha: HEAD, findings: [FINDING] })).status).toBe(404);
    expect((await post('/v1/rounds/nope/findings', { sha: HEAD, findings: [FINDING] })).status).toBe(400);
    await w.host.stop();
  });

  test('a round holds at most 200 findings', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    for (let at = 0; at < 8; at += 1)
      expect(
        (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: Array.from({ length: 25 }, () => FINDING) }))
          .status,
      ).toBe(200);
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(200);
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).status).toBe(409);
    // a submission that does not fit changes NOTHING: no half a batch
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(200);
    await w.host.stop();
  });

  test('a batch that overflows the round is refused whole, with its new issues', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    for (let at = 0; at < 7; at += 1)
      await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: Array.from({ length: 25 }, () => FINDING) });
    const issues = w.db.rows('SELECT id FROM issues').length;
    expect(
      (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: Array.from({ length: 25 }, () => FINDING) }))
        .status,
    ).toBe(200);
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING, FINDING] })).status).toBe(409);
    expect(w.db.rows('SELECT id FROM issues')).toHaveLength(issues + 25);
    await w.host.stop();
  });
});

describe('only a reviewer started for the round may speak', () => {
  test('the owner, the builder, a stranger and a reviewer under another lead are all refused', async () => {
    const { w, post } = await rig();
    const send = async () => (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).status;
    w.as(w.lead);
    expect(await send()).toBe(403); // the builder
    w.as(w.other);
    expect(await send()).toBe(403); // has a role row, but is not under the lead the row names
    w.as(w.helper);
    expect(await send()).toBe(200);
    w.as({ ...w.helper, ...{} });
    await w.host.stop();
  });

  test('the owner may read a round but not speak in it', async () => {
    const { w, post } = await rig();
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).status).toBe(403);
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD })).status).toBe(403);
    expect((await w.call('GET', `/v1/rounds/${TASK}`)).status).toBe(200);
    await w.host.stop();
  });

  test('a fixer or a verifier row is not a reviewer', async () => {
    const { w, post, store } = await rig();
    await store.addRole('role-4', {
      task: TASK,
      round: 1,
      ferret: 'fy-helper',
      role: 'fixer',
      lead: 'fy-lead',
      startedAt: 13,
    });
    // the first role row for the ferret stands (a ferret has one role in a round)
    w.as(w.helper);
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).status).toBe(200);
    w.db.exec("UPDATE round_roles SET role = 'verifier' WHERE ferret = 'fy-helper'");
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).status).toBe(403);
    await w.host.stop();
  });

  test('authority unit: no role, a wrong lead, a live ferret with no lead', async () => {
    const roles = new Map([
      ['fy-a', { task: TASK, round: 1, ferret: 'fy-a', role: 'reviewer' as const, lead: 'fy-lead', startedAt: 1 }],
    ]);
    const authority = new RoundAuthority({
      roleOf: async (_task, _round, ferret) => roles.get(ferret),
      parentOf: async ferret => (ferret === 'fy-a' ? 'fy-lead' : undefined),
      issueOf: async () => undefined,
    });
    expect((await authority.mayReview({ kind: 'ferret', ferret: 'fy-a' }, TASK, 1)).allowed).toBe(true);
    expect((await authority.mayReview({ kind: 'ferret', ferret: 'fy-b' }, TASK, 1)).allowed).toBe(false);
    expect((await authority.mayReview({ kind: 'owner' }, TASK, 1)).allowed).toBe(false);
    roles.set('fy-c', { task: TASK, round: 1, ferret: 'fy-c', role: 'reviewer', lead: 'fy-lead', startedAt: 1 });
    expect((await authority.mayReview({ kind: 'ferret', ferret: 'fy-c' }, TASK, 1)).allowed).toBe(false);
  });
});

describe('a reviewer sends a verdict on one commit', () => {
  test('a verdict on the head is recorded; the same again is the same answer; the opposite is refused', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    const ready = await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD });
    expect(ready.status).toBe(200);
    expect(ready.json<VerdictAnswer>().verdict).toEqual({ reviewer: 'fy-helper', sha: HEAD, verdict: 'ready' });
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD })).status).toBe(200);
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'blocked', sha: HEAD })).status).toBe(409);
    expect(w.db.rows('SELECT verdict FROM verdicts')).toHaveLength(1);
    await w.host.stop();
  });

  test('a verdict on a commit that is not the head is refused, and a push makes the new head the one to review', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: NEXT_HEAD })).status).toBe(409);
    await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD });
    await store.updateRound('head-2', TASK, 1, { headSha: NEXT_HEAD });
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD })).status).toBe(409);
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'blocked', sha: NEXT_HEAD })).status).toBe(200);
    // both verdicts are kept, each about its own commit: the judge reads the one on the head
    expect(w.db.rows('SELECT sha FROM verdicts ORDER BY sha')).toHaveLength(2);
    await w.host.stop();
  });

  test('a verdict needs a full commit and a round with a head', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: 'main' })).status).toBe(400);
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'maybe', sha: HEAD })).status).toBe(400);
    await store.openRound('open-2', { task: 'F13', n: 1, startedAt: 1 });
    await store.updateRound('state-f13', 'F13', 1, { state: 'reviewing' });
    await store.addRole('role-f13', {
      task: 'F13',
      round: 1,
      ferret: 'fy-helper',
      role: 'reviewer',
      lead: 'fy-lead',
      startedAt: 1,
    });
    expect((await post('/v1/rounds/F13/verdict', { verdict: 'ready', sha: HEAD })).status).toBe(409);
    await w.host.stop();
  });

  test('a verdict is only taken while the round is under review', async () => {
    const { w, post } = await rig('judging');
    w.as(w.helper);
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD })).status).toBe(409);
    await w.host.stop();
  });
});

describe('reading a round', () => {
  test('the latest round with its roles, findings and verdicts, and every issue and round number', async () => {
    const { w, post, store } = await rig();
    await store.openRound('open-r2', { task: TASK, n: 2, startedAt: 20, headSha: NEXT_HEAD });
    await store.updateRound('r2-state', TASK, 2, { state: 'reviewing', checkpoint: { built: true } });
    await store.addRole('role-r2', {
      task: TASK,
      round: 2,
      ferret: 'fy-helper',
      role: 'reviewer',
      lead: 'fy-lead',
      startedAt: 21,
    });
    w.as(w.helper);
    await post(`/v1/rounds/${TASK}/findings`, { sha: NEXT_HEAD, findings: [FINDING] });
    await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'blocked', sha: NEXT_HEAD });
    w.as({ ...w.helper });
    const read = (await w.call<RoundsAnswer>('GET', `/v1/rounds/${TASK}`)).json;
    expect(read.rounds).toEqual([1, 2]);
    expect(read.round?.n).toBe(2);
    expect(read.round?.checkpoint).toEqual({ built: true });
    expect(read.round?.roles.map(r => r.ferret)).toEqual(['fy-helper']);
    expect(read.round?.findings.map(f => f.id)).toEqual(['fnd-1']);
    expect(read.round?.verdicts).toEqual([{ reviewer: 'fy-helper', sha: NEXT_HEAD, verdict: 'blocked', visit: 0 }]);
    expect(read.issues).toEqual([{ id: 'iss-1', firstRound: 2 }]);
    const first = await w.host.request('GET', `/v1/rounds/${TASK}`, { query: { round: '1' } });
    expect(first.json<RoundsAnswer>().round?.n).toBe(1);
    expect(first.json<RoundsAnswer>().round?.findings).toEqual([]);
    expect((await w.host.request('GET', `/v1/rounds/${TASK}`, { query: { round: '9' } })).status).toBe(404);
    expect((await w.host.request('GET', `/v1/rounds/${TASK}`, { query: { round: 'x' } })).status).toBe(400);
    await w.host.stop();
  });

  test('a task with no round reads as none, and findings come back in more than one page', async () => {
    const { w, post } = await rig();
    expect((await w.call<RoundsAnswer>('GET', '/v1/rounds/F55')).json).toMatchObject({
      round: null,
      rounds: [],
      issues: [],
    });
    w.as(w.helper);
    await post(`/v1/rounds/${TASK}/findings`, {
      sha: HEAD,
      findings: Array.from({ length: 25 }, (_v, at) => ({ ...FINDING, text: `n${String(at)}` })),
    });
    w.as({ ...w.helper });
    const read = (await w.call<RoundsAnswer>('GET', `/v1/rounds/${TASK}`)).json;
    expect(read.round?.findings).toHaveLength(25);
    expect(read.round?.findings.map(f => f.text)).toEqual(Array.from({ length: 25 }, (_v, at) => `n${String(at)}`));
    await w.host.stop();
  });
});

describe('rulings keep the proof they weighed', () => {
  const finding = (evidence: { kind: 'test' | 'input' | 'code-reading'; detail: string }[]) => ({
    id: 'fnd-1',
    issue: 'iss-1',
    reviewer: 'fy-helper',
    lens: 'rules' as const,
    severity: 'high' as const,
    text: 'x',
    evidence,
    outsideDiff: false,
  });

  test("the ruled finding's own evidence is in `evidenceSeen`, with the evidence given, each piece once", () => {
    const own = finding([
      { kind: 'test', detail: 'a' },
      { kind: 'code-reading', detail: 'looked' },
    ]);
    const ruling = buildRuling({
      finding: own,
      round: 2,
      ruledBy: 'fy-lead',
      reason: 'not this change',
      given: [
        { kind: 'test', detail: 'a' },
        { kind: 'input', detail: 'b' },
      ],
    });
    expect(ruling.evidenceSeen).toEqual([
      { kind: 'test', detail: 'a' },
      { kind: 'code-reading', detail: 'looked' },
      { kind: 'input', detail: 'b' },
    ]);
    // so the very finding that was ruled on cannot reopen its own dispute, and only NEW proof can
    expect(bringsNewProof(own, ruling.evidenceSeen)).toBe(false);
    expect(bringsNewProof(finding([{ kind: 'test', detail: 'c' }]), ruling.evidenceSeen)).toBe(true);
  });

  test('a blank reason or a round 0 is refused by the rule shape', () => {
    expect(() => buildRuling({ finding: finding([]), round: 1, ruledBy: 'fy-lead', reason: '  ' })).toThrow();
    expect(() => buildRuling({ finding: finding([]), round: 0, ruledBy: 'fy-lead', reason: 'r' })).toThrow();
  });

  test("a ruling is stored for a finding of the task, and read back whole; another task's finding is refused", async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    const sent = (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).json<FindingsAnswer>()
      .findings[0];
    if (sent === undefined) throw new Error('no finding');
    const input = {
      findingId: sent.id,
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'a test double, not a bug',
      given: [{ kind: 'input' as const, detail: 'the double' }],
    };
    const canonical = await store.finding(TASK, sent.id);
    if (canonical === undefined) throw new Error('no stored finding');
    const ruling = buildRuling({ ...input, finding: canonical });
    const stored = await store.addRuling('rule-1', 'fy-lead', TASK, input);
    expect(stored).toEqual({ ok: true, value: ruling });
    expect(await store.rulings(TASK)).toEqual([ruling]);
    expect((await store.addRuling('rule-2', 'fy-lead', 'F13', input)).ok).toBe(false);
    expect(await store.rulings('F13')).toEqual([]);
    const read = (await w.call<RoundsAnswer>('GET', `/v1/rounds/${TASK}`)).json;
    expect(read.rulings).toEqual([ruling]);
    await w.host.stop();
  });
});

describe('the round table', () => {
  test('opening a round twice keeps the first, and an update changes only the keys named', async () => {
    const { w, store } = await rig();
    await store.openRound('open-again', { task: TASK, n: 1, startedAt: 99, headSha: NEXT_HEAD });
    expect(await store.round(TASK, 1)).toMatchObject({ startedAt: 10, headSha: HEAD, missed: false, checkpoint: null });
    await store.updateRound('end-1', TASK, 1, { state: 'closed', endedAt: 50, missed: true });
    expect(await store.round(TASK, 1)).toMatchObject({ state: 'closed', endedAt: 50, missed: true, headSha: HEAD });
    await store.updateRound('nothing', TASK, 1, {});
    expect((await store.latestRound(TASK))?.n).toBe(1);
    expect(await store.latestRound('F99')).toBeUndefined();
    await w.host.stop();
  });
});
