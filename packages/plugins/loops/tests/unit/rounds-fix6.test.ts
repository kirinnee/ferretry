/**
 * CLOSURE IS EXACT.
 *  - a verdict may address only a need that is OPEN in the ledger now: a closed id, a note, a duplicate and an unknown id are refused
 *    with a sentence naming the open needs;
 *  - addressing a need closes that finding and exactly the findings STORED as merged into it (`need_view`); a key is never matched at
 *    close time, or an old id would close a later case, and a note at the same place would close a need nobody addressed.
 */
import { describe, expect, test } from 'bun:test';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { HEAD_A, HEAD_B, HEAD_C } from '../support/rounds-facts.ts';
import { NEED, review, rig, toReviewing, visitWith, type Rig } from '../support/rounds-rig.ts';

const HEAD_D = 'd'.repeat(40);
const AT = { ...NEED, file: 'src/a.ts', line: 10 };

/** The reviewer's own route, over the rig's store: who may speak is the real rule. */
const verbs = (r: Rig) =>
  new RoundsService({
    store: r.rounds,
    authority: new RoundAuthority({
      roleOf: r.rounds.roleOf.bind(r.rounds),
      parentOf: async () => 'fy-lead',
    }),
  });

type Addresses = readonly { finding: string; outcome: 'resolved' | 'not-reproduced' }[];
let counter = 0;
/** A verdict on `head` that addresses `addresses`, through the service: what answered, or the refusal (status and sentence). */
const say = async (r: Rig, reviewer: string, head: string, addresses: Addresses) => {
  counter += 1;
  try {
    await verbs(r).submitVerdict({ kind: 'ferret', ferret: reviewer }, `fix6-${String(counter)}`, 'F12', {
      verdict: 'ready',
      sha: head,
      addresses: [...addresses],
    });
    return { status: 200, message: '' };
  } catch (error) {
    const refusal = error as { status: number; message: string };
    return { status: refusal.status, message: refusal.message };
  }
};
const raise = async (r: Rig, reviewer: string, head: string, findings: readonly object[]) => {
  counter += 1;
  const sent = await r.rounds.submitFindings(
    { caller: reviewer, requestId: `fix6-raise-${String(counter)}` },
    { task: 'F12', round: 1, sha: head, findings: findings as never },
  );
  expect(sent.ok).toBe(true);
};
const resolved = (...ids: string[]): Addresses => ids.map(finding => ({ finding, outcome: 'resolved' }));

describe('an address names an OPEN need, never a closed one', () => {
  /** Visit 1 raises fnd-1; visit 2 resolves it; visit 3 (a revert) raises fnd-2 at the same place; visit 4 is on D. */
  const fourVisits = async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1, iss-1, visit 1
    await visitWith(r, HEAD_B, ['fnd-1']); // visit 2
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-1'))).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    await visitWith(r, HEAD_C, []); // visit 3
    await review(r, reviewer, 1, HEAD_C, 'blocked', [{ ...AT, issue: 'iss-1', text: 'regressed on C' }]); // fnd-2
    await visitWith(r, HEAD_D, ['fnd-2']); // visit 4
    return { r, reviewer };
  };

  test('the reviewer’s old id is refused with the open needs named; fnd-2 stays open until its OWN id is addressed', async () => {
    const { r, reviewer } = await fourVisits();
    // the old id, already closed on visit 2, says nothing about fnd-2
    expect(await say(r, reviewer, HEAD_D, resolved('fnd-1'))).toEqual({
      status: 422,
      message: 'fnd-1 is already closed; open needs: fnd-2',
    });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    expect(await say(r, reviewer, HEAD_D, resolved('fnd-2'))).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1', 'fnd-2']));
  });

  test('the same visit saying it again is a no-op success; an id closed on an EARLIER visit is refused with "none" open', async () => {
    const { r, reviewer } = await fourVisits();
    expect(await say(r, reviewer, HEAD_D, resolved('fnd-2'))).toEqual({ status: 200, message: '' });
    expect(await say(r, reviewer, HEAD_D, resolved('fnd-2'))).toEqual({ status: 200, message: '' }); // closed on THIS visit
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1', 'fnd-2']));
    // fnd-1 was closed on visit 2, not this visit (4): still refused, and nothing is re-expanded onto a later case
    expect(await say(r, reviewer, HEAD_D, resolved('fnd-1'))).toEqual({
      status: 422,
      message: 'fnd-1 is already closed; open needs: none',
    });
  });
});

describe('what nobody weighed as a need closes nothing, and is refused', () => {
  test('a note at the need’s place is not an open need; even past the route it closes only what it names', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1
    await raise(r, reviewer, HEAD_A, [{ ...AT, issue: 'iss-1', text: 'reached from elsewhere', outsideDiff: true }]);
    await visitWith(r, HEAD_B, ['fnd-1']);
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-2'))).toEqual({
      status: 422,
      message: 'fnd-2 is not an open need of F12 (it is a note, a ruled need or not yet read); open needs: fnd-1',
    });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set());
    await review(r, reviewer, 1, HEAD_B, 'ready', [], resolved('fnd-2'));
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-2']));
  });

  test('an unknown id is refused', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1
    await visitWith(r, HEAD_B, ['fnd-1']);
    expect((await say(r, reviewer, HEAD_B, resolved('fnd-9'))).message).toBe('fnd-9 is not a finding of F12');
  });
});

describe('closing follows the stored merge links and nothing else', () => {
  test('a duplicate that was merged is closed with its need; its own id is refused, naming the need', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1
    await raise(r, reviewer, HEAD_A, [
      { ...AT, issue: 'iss-1', text: 'the same place again' }, // fnd-2: merged into fnd-1
      { ...AT, issue: 'iss-1', line: 11, text: 'another line' }, // fnd-3: another place, its own need
    ]);
    await visitWith(r, HEAD_B, ['fnd-1', 'fnd-3'], { 'fnd-2': 'fnd-1' });
    expect(await r.rounds.needView('F12')).toEqual({
      open: new Set(['fnd-1', 'fnd-3']),
      mergedInto: new Map([['fnd-2', 'fnd-1']]),
    });
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-2'))).toEqual({
      status: 422,
      message: 'fnd-2 was merged into fnd-1: address fnd-1; open needs: fnd-1, fnd-3',
    });
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-1'))).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1', 'fnd-2']));
  });

  test('a duplicate raised AFTER the needs were noted is not closed with its twin', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1, visit 1
    await visitWith(r, HEAD_B, ['fnd-1']); // visit 2
    await raise(r, reviewer, HEAD_B, [{ ...AT, issue: 'iss-1', text: 'seen again on B' }]); // fnd-2, visit 2
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-1'))).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
  });
});

describe('the view of the open needs', () => {
  test('the view is read to its end (more rows than one page)', async () => {
    const r = await rig();
    r.w.db.exec(
      `INSERT INTO need_view (task, finding_id, merged_into)
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 501)
         SELECT 'F12', 'fnd-' || (i + 1000), CASE WHEN i = 501 THEN 'fnd-1001' END FROM n`,
    );
    const read = await r.rounds.needView('F12');
    expect(read.open.size).toBe(500);
    expect(read.mergedInto).toEqual(new Map([['fnd-1501', 'fnd-1001']]));
    expect((await r.rounds.needView('F99')).open.size).toBe(0);
  });

  test('a new view REPLACES the last one (A, B, A lands), and only while the run is active at its generation', async () => {
    const r = await rig();
    const run = { task: 'F12', generation: 1 };
    const rows = () =>
      r.w.db.rows<{ finding_id: string; merged_into: string | null }>(
        'SELECT finding_id, merged_into FROM need_view ORDER BY finding_id',
      );
    const a = [
      { id: 'fnd-1', mergedInto: null },
      { id: 'fnd-2', mergedInto: 'fnd-1' },
    ];
    const b = [{ id: 'fnd-3', mergedInto: null }];
    await r.ledger.noteNeeds(run, a);
    expect(rows()).toEqual([
      { finding_id: 'fnd-1', merged_into: null },
      { finding_id: 'fnd-2', merged_into: 'fnd-1' },
    ]);
    await r.ledger.noteNeeds(run, b);
    expect(rows()).toEqual([{ finding_id: 'fnd-3', merged_into: null }]);
    await r.ledger.noteNeeds(run, a);
    expect(rows().map(row => row.finding_id)).toEqual(['fnd-1', 'fnd-2']);
    await r.ledger.noteNeeds({ task: 'F12', generation: 99 }, b); // not the active generation: nothing lands
    await r.ledger.noteNeeds({ task: 'F99', generation: 1 }, b);
    expect(rows().map(row => row.finding_id)).toEqual(['fnd-1', 'fnd-2']);
    await r.ledger.noteNeeds(run, []);
    expect(rows()).toEqual([]);
  });
});
