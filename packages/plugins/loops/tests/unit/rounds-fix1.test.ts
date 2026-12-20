import { describe, expect, test } from 'bun:test';
import {
  type Finding,
  type FindingsAnswer,
  type RoundsAnswer,
  type VerdictAnswer,
  bringsNewProof,
} from '../../contract/index.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

/**
 * Review round 1 of the round store (3478): request-id replay by the stored digest, the guarded finding insert, a ruling built
 * from the stored finding, reads and receipts that fit the worker's limits, and an issue list with no silent end. The worker's
 * 256 KiB page cap is enforced by the test double with the worker's own measure (JSON bytes of the rows).
 */

const HEAD = 'a'.repeat(40);
const TASK = 'F12';
const FINDING = {
  lens: 'rules',
  severity: 'high',
  text: 'the refusal path writes a row',
  evidence: [{ kind: 'test', detail: 'refuses.test.ts: writes nothing' }],
  outsideDiff: false,
};

async function rig(roles: readonly (readonly [string, number])[] = [['fy-helper', 1]]) {
  const w = await world();
  const store = new RoundStore(new LoopsStore(w.db), w.db);
  await store.openRound('open-1', { task: TASK, n: 1, startedAt: 10, headSha: HEAD });
  await store.updateRound('state-1', TASK, 1, { state: 'reviewing' });
  for (const [ferret, round] of roles)
    await store.addRole(`role-${ferret}-${String(round)}`, {
      task: TASK,
      round,
      ferret,
      role: 'reviewer',
      lead: 'fy-lead',
      startedAt: 11,
    });
  const post = (path: string, body: unknown, requestId?: string) =>
    w.host.request('POST', path, {
      body,
      ...(requestId === undefined ? {} : { headers: { 'x-fy-request-id': requestId } }),
    });
  const get = async (path = `/v1/rounds/${TASK}`) => await w.host.request('GET', path);
  return { w, store, post, get };
}

describe('a request id is the caller’s one request: replay goes by the stored digest', () => {
  test('the same id with the same words but another severity or evidence is a 409, not the old answer', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-c')).status).toBe(200);
    const severity = await post(
      `/v1/rounds/${TASK}/findings`,
      { sha: HEAD, findings: [{ ...FINDING, severity: 'low' }] },
      'req-c',
    );
    expect(severity.status).toBe(409);
    const evidence = await post(
      `/v1/rounds/${TASK}/findings`,
      { sha: HEAD, findings: [{ ...FINDING, evidence: [] }] },
      'req-c',
    );
    expect(evidence.status).toBe(409);
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(1);
    await w.host.stop();
  });

  test('the same id and body on ANOTHER task is a 409 and writes nothing there', async () => {
    const { w, post, store } = await rig();
    for (const task of ['F13']) {
      await store.openRound(`open-${task}`, { task, n: 1, startedAt: 1, headSha: HEAD });
      await store.updateRound(`state-${task}`, task, 1, { state: 'reviewing' });
      await store.addRole(`role-${task}`, {
        task,
        round: 1,
        ferret: 'fy-helper',
        role: 'reviewer',
        lead: 'fy-lead',
        startedAt: 1,
      });
    }
    w.as(w.helper);
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-b')).status).toBe(200);
    expect((await post('/v1/rounds/F13/findings', { sha: HEAD, findings: [FINDING] }, 'req-b')).status).toBe(409);
    expect(w.db.rows("SELECT id FROM findings WHERE task = 'F13'")).toHaveLength(0);
    await w.host.stop();
  });

  test('a verdict sent under a finding’s request id (and the reverse) is a 409', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-x');
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD }, 'req-x')).status).toBe(409);
    await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD }, 'req-v');
    expect((await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] }, 'req-v')).status).toBe(409);
    expect(w.db.rows('SELECT sha FROM verdicts')).toHaveLength(1);
    await w.host.stop();
  });

  test('an exact retry of a verdict after the round enters judging answers the original, not a 409', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    const first = await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD }, 'req-j');
    await store.updateRound('judging', TASK, 1, { state: 'judging' });
    const retry = await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD }, 'req-j');
    expect(retry.status).toBe(200);
    expect(retry.json<VerdictAnswer>()).toEqual(first.json<VerdictAnswer>());
    // a NEW request for the same words is still refused by the state
    expect((await post(`/v1/rounds/${TASK}/verdict`, { verdict: 'ready', sha: HEAD }, 'req-j2')).status).toBe(409);
    await w.host.stop();
  });

  test('an exact retry of findings after a newer round started without this reviewer answers the ORIGINAL round', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    const first = await post(
      `/v1/rounds/${TASK}/findings`,
      { sha: HEAD, findings: [FINDING, { ...FINDING, text: 'two' }] },
      'req-n',
    );
    await store.updateRound('closed-1', TASK, 1, { state: 'closed' });
    await store.openRound('open-2', { task: TASK, n: 2, startedAt: 20, headSha: 'b'.repeat(40) });
    const retry = await post(
      `/v1/rounds/${TASK}/findings`,
      { sha: HEAD, findings: [FINDING, { ...FINDING, text: 'two' }] },
      'req-n',
    );
    expect(retry.status).toBe(200);
    expect(retry.json<FindingsAnswer>().round).toBe(1);
    expect(retry.json<FindingsAnswer>()).toEqual(first.json<FindingsAnswer>());
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(2);
    await w.host.stop();
  });
});

describe('a submission cannot add words once the review has ended', () => {
  const submit = (store: RoundStore, issue?: string) =>
    store.submitFindings(
      { caller: 'fy-helper', requestId: 'late' },
      {
        task: TASK,
        round: 1,
        sha: HEAD,
        findings: [
          { ...FINDING, ...(issue === undefined ? {} : { issue }) } as never,
          { ...FINDING, text: 'b' } as never,
        ],
      },
    );

  test('the insert that the service let through is refused by the database when the round is judging, with its new issues', async () => {
    const { w, store } = await rig();
    // The service saw "reviewing"; the round moved to judging before the insert ran.
    await store.updateRound('judging', TASK, 1, { state: 'judging' });
    expect((await submit(store)).ok).toBe(false);
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(0);
    expect(w.db.rows('SELECT id FROM issues')).toHaveLength(0);
    await w.host.stop();
  });

  test('so is a submission against an existing issue, and one against a round that is no longer the latest', async () => {
    const { w, store } = await rig();
    w.db.exec("INSERT INTO issues (task, first_round) VALUES ('F12', 1)");
    await store.updateRound('judging', TASK, 1, { state: 'judging' });
    expect((await submit(store, 'iss-1')).ok).toBe(false);
    await store.updateRound('back', TASK, 1, { state: 'reviewing' });
    await store.openRound('open-2', { task: TASK, n: 2, startedAt: 20 });
    expect((await submit(store, 'iss-1')).ok).toBe(false);
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(0);
    expect(w.db.rows('SELECT id FROM issues')).toHaveLength(1);
    await w.host.stop();
  });
});

describe('a ruling is built from the stored finding', () => {
  test('an empty `given` still weighs the finding’s own evidence, so its own proof cannot reopen the dispute', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    const sent = (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] })).json<FindingsAnswer>()
      .findings[0];
    const stored = await store.finding(TASK, sent?.id ?? '');
    if (stored === undefined) throw new Error('not stored');
    const ruled = await store.addRuling('r-1', 'fy-lead', TASK, {
      findingId: stored.id,
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'fine',
      given: [],
    });
    expect(ruled.ok).toBe(true);
    const [ruling] = await store.rulings(TASK);
    expect(ruling?.evidenceSeen).toEqual(stored.evidence);
    expect(ruling?.finding).toEqual(stored);
    expect(bringsNewProof(stored, ruling?.evidenceSeen ?? [])).toBe(false);
    await w.host.stop();
  });

  test('an id that is not this task’s finding is refused, and nothing a caller holds can change the stored finding or issue', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] });
    expect(
      (await store.addRuling('r-2', 'fy-lead', TASK, { findingId: 'fnd-77', round: 1, ruledBy: 'l', reason: 'x' })).ok,
    ).toBe(false);
    expect(
      (await store.addRuling('r-3', 'fy-lead', 'F13', { findingId: 'fnd-1', round: 1, ruledBy: 'l', reason: 'x' })).ok,
    ).toBe(false);
    expect(w.db.rows('SELECT seq FROM rulings')).toHaveLength(0);
    // the row says what the stored finding says
    await store.addRuling('r-4', 'fy-lead', TASK, { findingId: 'fnd-1', round: 1, ruledBy: 'l', reason: 'x' });
    expect(w.db.rows<{ issue: string; finding_id: string }>('SELECT issue, finding_id FROM rulings')).toEqual([
      { issue: 'iss-1', finding_id: 'fnd-1' },
    ]);
    await w.host.stop();
  });

  test('a ruling’s words are bounded so its row always fits one read', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [FINDING] });
    const big = (n: number) => 'x'.repeat(n);
    const too = (given: number, reason: number) =>
      store.addRuling(`r-${String(given)}-${String(reason)}`, 'fy-lead', TASK, {
        findingId: 'fnd-1',
        round: 1,
        ruledBy: 'l',
        reason: big(reason),
        given: Array.from({ length: given }, (_v, at) => ({ kind: 'input' as const, detail: `d${String(at)}` })),
      });
    await expect(too(6, 10)).rejects.toThrow();
    await expect(too(1, 2001)).rejects.toThrow();
    await w.host.stop();
  });
});

/** A round read to its end: the route answers a page of each long list and a cursor for the rest (review round 2). */
const readAll = async (w: Awaited<ReturnType<typeof rig>>['w']) => {
  const findings: Finding[] = [];
  const rulings: RoundsAnswer['rulings'] = [];
  let query: Record<string, string> = {};
  for (;;) {
    const read = await w.host.request('GET', `/v1/rounds/${TASK}`, { query });
    expect(read.status).toBe(200);
    const page = read.json<RoundsAnswer>();
    findings.push(...(page.round?.findings ?? []));
    rulings.push(...page.rulings);
    if (page.more.findings === null && page.more.rulings === null) return { findings, rulings };
    query = {
      round: '1',
      findingsAfter: page.more.findings ?? 'end',
      rulingsAfter: page.more.rulings ?? 'end',
    };
  }
};

/** Control characters are refused at the boundary, so the dearest escape a word may hold is a quote (1 byte, 2 in JSON). */
const CTRL = '"';
const worst = (char: string, tag: string) => ({
  lens: 'rules',
  severity: 'high',
  text: char.repeat(2000),
  file: char.repeat(500),
  evidence: Array.from({ length: 5 }, (_v, at) => ({
    kind: 'test',
    detail: `${tag}${String(at)}${char.repeat(1990)}`,
  })),
  outsideDiff: true,
  reachPath: char.repeat(1000),
});

describe('what is written can be read back, and a write answers ids', () => {
  test('25 findings of the largest allowed size are one write whose receipt is ids only', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    const batch = Array.from({ length: 25 }, (_v, at) => ({
      ...FINDING,
      text: `${'t'.repeat(1990)}${String(at).padStart(10, '0')}`,
      evidence: Array.from({ length: 5 }, (_w, e) => ({
        kind: 'test',
        detail: `${'e'.repeat(1990)}${String(e)}${String(at).padStart(9, '0')}`,
      })),
    }));
    const written = await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: batch }, 'big');
    expect(written.status).toBe(200);
    expect(written.json<FindingsAnswer>().findings).toHaveLength(25);
    expect(JSON.stringify(written.json()).length).toBeLessThan(2_000);
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(25);
    // and the exact retry is answered from the ids, with no bodies
    expect(
      (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: batch }, 'big')).json<FindingsAnswer>()
        .findings,
    ).toHaveLength(25);
    expect((await (await rig()).get()).status).toBe(200);
    const read = await w.host.request('GET', `/v1/rounds/${TASK}`);
    expect(read.status).toBe(200);
    expect(read.json<RoundsAnswer>().round?.findings).toHaveLength(25);
    await w.host.stop();
  });

  test('findings of wide characters and of the most expensive escapes are all readable by following the cursors', async () => {
    const { w, post } = await rig();
    w.as(w.helper);
    for (let at = 0; at < 14; at += 1)
      expect(
        (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [worst('界', `w${String(at)}`)] })).status,
      ).toBe(200);
    for (let at = 0; at < 12; at += 1)
      expect(
        (await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [worst(CTRL, `c${String(at)}`)] })).status,
      ).toBe(200);
    const { findings } = await readAll(w);
    expect(findings).toHaveLength(26);
    expect(findings.map(f => f.id)).toEqual(Array.from({ length: 26 }, (_v, at) => `fnd-${String(at + 1)}`));
    await w.host.stop();
  });

  test('rulings that carry the most evidence are all readable, each with its finding', async () => {
    const { w, post, store } = await rig();
    w.as(w.helper);
    for (let at = 0; at < 6; at += 1)
      await post(`/v1/rounds/${TASK}/findings`, { sha: HEAD, findings: [worst(CTRL, `f${String(at)}`)] });
    for (let at = 0; at < 6; at += 1) {
      const ruled = await store.addRuling(`rule-${String(at)}`, 'fy-lead', TASK, {
        findingId: `fnd-${String(at + 1)}`,
        round: 1,
        ruledBy: 'fy-lead',
        reason: CTRL.repeat(2000),
        given: Array.from({ length: 5 }, (_v, e) => ({
          kind: 'input' as const,
          detail: `g${String(at)}${String(e)}${CTRL.repeat(1990)}`,
        })),
      });
      expect(ruled.ok).toBe(true);
    }
    expect(await store.rulings(TASK)).toHaveLength(6);
    expect((await readAll(w)).rulings.map(r => r.finding.id)).toEqual([
      'fnd-1',
      'fnd-2',
      'fnd-3',
      'fnd-4',
      'fnd-5',
      'fnd-6',
    ]);
    await w.host.stop();
  });
});

describe('a list the reader treats as complete is read to its end', () => {
  const seedIssues = (w: Awaited<ReturnType<typeof rig>>['w'], count: number) => {
    for (let at = 0; at < count; at += 1) w.db.exec("INSERT INTO issues (task, first_round) VALUES ('F12', 1)");
  };

  test.each([500, 501, 1203])('%i issues all come back, the last one included', async count => {
    const { w, get } = await rig();
    seedIssues(w, count);
    const issues = (await get()).json<RoundsAnswer>().issues;
    expect(issues).toHaveLength(count);
    expect(issues.at(-1)?.id).toBe(`iss-${String(count)}`);
    await w.host.stop();
  });

  test('more than 64 roles, 500 verdicts and 1000 rounds are not cut short', async () => {
    const { w, store, get } = await rig();
    for (let at = 0; at < 70; at += 1)
      w.db.exec(
        "INSERT INTO round_roles (task, round, ferret, role, lead, started_at) VALUES ('F12', 1, ?, 'reviewer', 'fy-lead', ?)",
        [`fy-r${String(at).padStart(3, '0')}`, at],
      );
    for (let at = 0; at < 501; at += 1)
      w.db.exec("INSERT INTO verdicts (task, round, reviewer, sha, verdict) VALUES ('F12', 1, ?, ?, 'ready')", [
        `fy-v${String(at).padStart(4, '0')}`,
        HEAD,
      ]);
    for (let n = 2; n <= 1002; n += 1)
      w.db.exec("INSERT INTO rounds (task, n, state, started_at) VALUES ('F12', ?, 'closed', 1)", [n]);
    expect(await store.roles(TASK, 1)).toHaveLength(71);
    expect(await store.verdicts(TASK, 1)).toHaveLength(501);
    expect(await store.roundNumbers(TASK)).toHaveLength(1002);
    expect((await get(`/v1/rounds/${TASK}`)).status).toBe(200);
    await w.host.stop();
  });
});
