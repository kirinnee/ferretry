/**
 * `fy round rule`: the lead or the owner says that a disputed need does not block. The ruling weighs the proof of every open finding of its
 * issue; only proof no ruling has weighed opens the issue again (which need still stands is `rebuild/needs.ts`).
 */
import { describe, expect, test } from 'bun:test';
import type { ApiError } from '@ferretry/kernel/contract';
import { err } from '@ferretry/std';
import { type Finding, bringsNewProof } from '../../contract/index.ts';
import { EVIDENCE_SEEN_BUDGET, buildRuling } from '../../daemon/lib/ruling.ts';
import { RunsService, type RunsServiceDeps } from '../../daemon/lib/rounds/runs-service.ts';
import { LoopsStoreError } from '../../daemon/lib/store.ts';
import { HEAD_A, HEAD_B } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toHead, toReviewing } from '../support/rounds-rig.ts';
import { world } from '../support/world.ts';

const LEAD = { kind: 'ferret' as const, ferret: 'fy-lead' };
const raise = async (r: Rig, reviewer: string, sha: string, id: string, findings: readonly object[]): Promise<void> => {
  const sent = await r.rounds.submitFindings(
    { caller: reviewer, requestId: id },
    { task: 'F12', round: 1, sha, findings: findings as never },
  );
  if (!sent.ok) throw new Error(`refused: ${sent.error}`);
};
/** A round whose reviewer raised iss-1 (fnd-1). */
const needed = async () => {
  const r = await rig();
  const reviewer = await toReviewing(r, HEAD_A);
  await raise(r, reviewer, HEAD_A, 'first', [NEED]);
  return { r, reviewer };
};

describe('fy round rule', () => {
  const status = async (work: Promise<unknown>): Promise<number | undefined> =>
    await work.then(
      () => undefined,
      error => (error as ApiError).status,
    );

  test('the lead rules a disputed need, and the loop looks at once', async () => {
    const { r } = await needed();
    const kicks: string[] = [];
    const ruling = await r.service(kicks).rule(LEAD, 'rule-1', 'F12', {
      issue: 'iss-1',
      reason: 'out of scope for this task',
      given: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
    });
    expect(ruling).toMatchObject({ round: 1, ruledBy: 'fy-lead', reason: 'out of scope for this task' });
    expect(ruling.finding.issue).toBe('iss-1');
    expect(await r.rounds.rulings('F12')).toHaveLength(1);
    expect(kicks).toHaveLength(1);
  });

  test('the owner may rule too; a helper or another ferret never', async () => {
    const { r } = await needed();
    expect(
      await status(
        r.service().rule({ kind: 'ferret', ferret: 'fy-other' }, 'x', 'F12', { issue: 'iss-1', reason: 'r' }),
      ),
    ).toBe(403);
    expect((await r.service().rule({ kind: 'owner' }, 'y', 'F12', { issue: 'iss-1', reason: 'r' })).ruledBy).toBe(
      'owner',
    );
  });

  test('an unknown task, issue or a reused request id is refused in a sentence', async () => {
    const { r } = await needed();
    const lead = { kind: 'ferret' as const, ferret: 'fy-lead' };
    expect(await status(r.service().rule(lead, 'a', 'F99', { issue: 'iss-1', reason: 'r' }))).toBe(404);
    expect(await status(r.service().rule(lead, 'b', 'F12', { issue: 'iss-8', reason: 'r' }))).toBe(404);
    await r.service().rule(lead, 'same', 'F12', { issue: 'iss-1', reason: 'first' });
    expect(await status(r.service().rule(lead, 'same', 'F12', { issue: 'iss-1', reason: 'second' }))).toBe(409);
  });

  test('a store that refuses, fails or has no round is told as it is', async () => {
    const { r } = await needed();
    const lead = { kind: 'ferret' as const, ferret: 'fy-lead' };
    const service = (stub: Partial<RunsServiceDeps['rounds']>) =>
      new RunsService({
        runs: r.runs,
        stopRun: async () => {},
        rounds: {
          addRuling: r.rounds.addRuling.bind(r.rounds),
          latestFindingOf: r.rounds.latestFindingOf.bind(r.rounds),
          latestRoundMeta: r.rounds.latestRoundMeta.bind(r.rounds),
          ...stub,
        },
        kick: () => undefined,
      });
    expect(
      await status(
        service({ addRuling: async () => err('stale') }).rule(lead, 'a', 'F12', { issue: 'iss-1', reason: 'r' }),
      ),
    ).toBe(409);
    expect(
      await status(
        service({ latestRoundMeta: async () => undefined }).rule(lead, 'b', 'F12', { issue: 'iss-1', reason: 'r' }),
      ),
    ).toBe(404);
    const broken = service({
      addRuling: async () => {
        throw new Error('the disk is gone');
      },
    });
    await expect(broken.rule(lead, 'c', 'F12', { issue: 'iss-1', reason: 'r' })).rejects.toThrow('the disk is gone');
    const conflict = service({
      addRuling: async () => {
        throw new LoopsStoreError({ kind: 'conflict' } as never);
      },
    });
    expect(await status(conflict.rule(lead, 'd', 'F12', { issue: 'iss-1', reason: 'r' }))).toBe(409);
  });
});


describe('the rule route', () => {
  test('a ruling on a task with no rounds is a 404 and a bad body a 400, before anything is written', async () => {
    const w = await world();
    const ask = async (body: object) => (await w.host.request('POST', '/v1/rounds/F12/rule', { body })).status;
    expect(await ask({ issue: 'iss-1', reason: 'r' })).toBe(404);
    expect(await ask({ issue: 'iss-1', reason: 'r', extra: 1 })).toBe(400);
    expect(await ask({ issue: 'iss-1' })).toBe(400);
    await w.host.stop();
  });
});

describe('the proof a ruling weighs', () => {
  test('an issue that holds two findings with different proof is ruled on whole; the same proof stays held and new proof does not', async () => {
    const { r, reviewer } = await needed();
    const other = { ...NEED, issue: 'iss-1', evidence: [{ kind: 'input', detail: 'name="  " -> row written' }] };
    await raise(r, reviewer, HEAD_A, 'second', [other]);
    const { evidenceSeen } = await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    expect(evidenceSeen.map(each => each.kind).sort()).toEqual(['input', 'test']);
    const again = (evidence: Finding['evidence']): Finding => finding('again', evidence as never);
    expect(bringsNewProof(again(NEED.evidence as never), evidenceSeen)).toBe(false);
    expect(bringsNewProof(again([{ kind: 'test', detail: 'new.test.ts fails' }]), evidenceSeen)).toBe(true);
  });

  test('a finding that was fixed is not weighed: the same test, red again later, is new proof', async () => {
    const { r, reviewer } = await needed();
    await toHead(r, HEAD_B);
    await raise(r, reviewer, HEAD_B, 'other', [
      { ...NEED, issue: 'iss-1', text: 'other dispute', evidence: [{ kind: 'test', detail: 'other.test.ts' }] },
    ]);
    await review(r, reviewer, 1, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'resolved' }]);
    const ruling = await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    expect(ruling.evidenceSeen).toEqual([{ kind: 'test', detail: 'other.test.ts' }]);
  });

  test('200 findings of about 12 KB on one issue: the ruling stays under its bound, says what it left out, and every read of it works', async () => {
    const { r, reviewer } = await needed();
    for (let from = 0; from < 199; from += 25)
      await raise(
        r,
        reviewer,
        HEAD_A,
        `big-${String(from)}`,
        Array.from({ length: Math.min(25, 199 - from) }, (_, k) => ({
          ...NEED,
          issue: 'iss-1',
          text: `case ${String(from + k)}`,
          evidence: Array.from({ length: 5 }, (_each, j) => piece(from + k, j, 1200)),
        })),
      );
    const ruling = await r.service().rule(LEAD, 'rule-1', 'F12', { issue: 'iss-1', reason: 'scope' });
    expect(weight(ruling.evidenceSeen)).toBeLessThanOrEqual(EVIDENCE_SEEN_BUDGET);
    expect(ruling.evidenceSeen.at(-1)?.detail).toMatch(/^\d+ more not copied$/);
    expect(await r.rounds.rulings('F12')).toEqual([ruling]);
    expect((await r.rounds.rulingsPage('F12', 0)).rows).toEqual([ruling]);
    // What was left out is not seen: it opens the issue again. The newest was copied, and stays held.
    expect(bringsNewProof(finding('old', [piece(0, 0, 1200)]), ruling.evidenceSeen)).toBe(true);
    expect(bringsNewProof(finding('new', [piece(198, 4, 1200)]), ruling.evidenceSeen)).toBe(false);
  });
});

/** A piece of `chars` two-byte characters, distinct per (i, j). */
const piece = (i: number, j: number, chars: number, kind: 'test' | 'code-reading' = 'test') => ({
  kind,
  detail: `${String(i)}-${String(j)}-${'é'.repeat(chars)}`,
});

const finding = (id: string, evidence: readonly { kind: 'test' | 'code-reading'; detail: string }[]): Finding => ({
  id,
  issue: 'iss-1',
  reviewer: 'fy-helper',
  lens: 'rules',
  severity: 'high',
  text: id,
  evidence: [...evidence],
  outsideDiff: false,
});

const weight = (list: readonly object[]): number => Buffer.byteLength(JSON.stringify(list));

describe('buildRuling: the sibling proof it copies is bounded', () => {
  const own = finding('own', [
    { kind: 'test', detail: 'own proof' },
    { kind: 'code-reading', detail: 'own reading' },
  ]);

  test('everything that fits is copied: own, given, then the siblings’ PROOF newest first; no marker', () => {
    const ruling = buildRuling({
      finding: own,
      siblings: [
        finding('a', [
          { kind: 'test', detail: 'a1' },
          { kind: 'code-reading', detail: 'a reading' },
        ]),
        finding('b', [{ kind: 'input', detail: 'b1' } as never, { kind: 'test', detail: 'own proof' }]),
      ],
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'scope',
      given: [{ kind: 'rule', detail: 'given' }],
    });
    expect(ruling.evidenceSeen.map(each => each.detail)).toEqual(['own proof', 'own reading', 'given', 'b1', 'a1']);
  });

  test('past the budget the newest proof is copied, the rest is left out, and ONE marker says how many', () => {
    const siblings = Array.from({ length: 10 }, (_, i) =>
      finding(`s${String(i)}`, [piece(i, 0, 2000), piece(i, 1, 2000)]),
    );
    const ruling = buildRuling({ finding: own, siblings, round: 1, ruledBy: 'fy-lead', reason: 'scope' });
    const seen = ruling.evidenceSeen;
    expect(weight(seen)).toBeLessThanOrEqual(EVIDENCE_SEEN_BUDGET);
    const copied = seen.filter(each => each.detail.includes('é'));
    expect(copied.length).toBeGreaterThan(0);
    expect(copied.length).toBeLessThan(20);
    // newest first: the last sibling's last piece is in, the first sibling's first piece is out
    expect(seen).toContainEqual(piece(9, 1, 2000));
    expect(seen).not.toContainEqual(piece(0, 0, 2000));
    expect(seen.at(-1)).toEqual({ kind: 'code-reading', detail: `${String(20 - copied.length)} more not copied` });
    expect(seen.filter(each => each.detail.endsWith('more not copied'))).toHaveLength(1);
  });

  test('the ruling’s own pieces and the given ones are always kept, even when they alone fill the budget', () => {
    const heavy = finding(
      'heavy',
      [0, 1, 2, 3, 4].map(j => piece(0, j, 1900)),
    );
    const given = [0, 1, 2, 3, 4].map(j => piece(1, j, 1900));
    const ruling = buildRuling({
      finding: heavy,
      siblings: [finding('s', [piece(2, 0, 10)])],
      round: 1,
      ruledBy: 'fy-lead',
      reason: 'scope',
      given,
    });
    expect(ruling.evidenceSeen.slice(0, 10)).toEqual([...heavy.evidence, ...given]);
  });
});

