/**
 * E10 fix 6 (PR 3498 r6): CLOSURE IS EXACT.
 *  - a verdict may address only a need that is OPEN in the ledger now: a closed id, a note, a duplicate and an unknown id are refused
 *    with a sentence naming the open needs;
 *  - addressing a need closes that finding and exactly the findings the dampener STORED as merged into it (`need_view`, written with
 *    the dampener's own grouping); a key is never matched at close time (r6 opus: a closed id re-expanded onto a later re-raise;
 *    r6 opus2: a reach-blocked or demoted note at the same place closed a need nobody addressed).
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_ROUNDS, type Finding } from '../../contract/index.ts';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { needsLedger } from '../../daemon/lib/rounds/assess.ts';
import { HEAD_A, HEAD_B, HEAD_C, facts } from '../support/rounds-facts.ts';
import { NEED, review, rig, toReviewing, type Rig } from '../support/rounds-rig.ts';

const HEAD_D = 'd'.repeat(40);
const greenOn = (sha: string) => ({ kind: 'read' as const, checks: [{ name: 'lint', sha, status: 'pass' as const }] });
const AT = { ...NEED, file: 'src/a.ts', line: 10 };

/** The reviewer's own route, over the rig's store: who may speak is the real rule. */
const verbs = (r: Rig) =>
  new RoundsService({
    nowMs: () => Date.now(),
    store: r.rounds,
    authority: new RoundAuthority({
      roleOf: r.rounds.roleOf.bind(r.rounds),
      parentOf: async () => 'fy-lead',
      issueOf: async () => undefined,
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

describe('r6 opus: an address names an OPEN need, never a closed one', () => {
  /** Visit 1 raises fnd-1; visit 2 resolves it; visit 3 (a revert) raises fnd-2 at the same place; visit 4 is green on D. */
  const fourVisits = async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1, iss-1, visit 1
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.checks = { kind: 'read', checks: [] }; // CI pending: the round does not pass on B
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1); // visit 2
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-1'))).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    r.fakes.head = { ok: true, value: HEAD_C }; // C reverts the fix
    await r.ticks(1); // visit 3
    await review(r, reviewer, 1, HEAD_C, 'blocked', [{ ...AT, issue: 'iss-1', text: 'regressed on C' }]); // fnd-2
    r.fakes.head = { ok: true, value: HEAD_D };
    r.fakes.checks = greenOn(HEAD_D);
    await r.ticks(1); // visit 4: the wake lists fnd-2 only
    return { r, reviewer };
  };

  test('the reviewer’s old id is refused with the open needs named; fnd-2 stays open until its OWN id is addressed', async () => {
    const { r, reviewer } = await fourVisits();
    const wake = r.fakes.sent.find(each => each.ferret === reviewer && each.message.includes(`moved to ${HEAD_D}`));
    expect(wake?.message).toContain('fnd-2');
    // the old id, already closed on visit 2, says nothing about fnd-2
    expect(await say(r, reviewer, HEAD_D, resolved('fnd-1'))).toEqual({
      status: 422,
      message: 'fnd-1 is already closed; open needs: fnd-2',
    });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active'); // the regression was never re-checked
    expect(r.fakes.moved).toEqual([]);
    // its own id closes it, and then the run passes
    expect(await say(r, reviewer, HEAD_D, resolved('fnd-2'))).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1', 'fnd-2']));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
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

describe('r6 opus2: a note the dampener never merged closes nothing, and is refused', () => {
  test('P6a reach-blocked: a note at the need’s place (outside the diff, no reach path) is not an open need', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1: an in-diff NEED
    await raise(r, reviewer, HEAD_A, [
      { ...AT, issue: 'iss-1', text: 'note: reached from elsewhere', outsideDiff: true }, // fnd-2: a NOTE, its own group
    ]);
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.checks = greenOn(HEAD_B);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-2'))).toEqual({
      status: 422,
      message: 'fnd-2 is not an open need of F12 (it is a note, a ruled need or not yet read); open needs: fnd-1',
    });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set());
    // even a verdict that got past the route (the store is the last word) closes only what it names, never the sibling by key
    await review(r, reviewer, 1, HEAD_B, 'ready', [], resolved('fnd-2'));
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-2']));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.moved).toEqual([]);
  });

  test('a performance note that names no ranked parameter is not an open need, and closes no performance need at its place', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ performance: { params: ['latency'], mode: 'absolute' } });
    });
    const reviewer = await toReviewing(r, HEAD_A);
    const perf = { ...AT, lens: 'performance' };
    await review(r, reviewer, 1, HEAD_A, 'blocked', [{ ...perf, text: 'the write path doubles latency' }]); // fnd-1: cites latency
    await raise(r, reviewer, HEAD_A, [{ ...perf, issue: 'iss-1', text: 'this looks slow' }]); // fnd-2: demoted to a note
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.checks = greenOn(HEAD_B);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    const refused = await say(r, reviewer, HEAD_B, resolved('fnd-2'));
    expect(refused.status).toBe(422);
    expect(refused.message).toContain('fnd-2 is not an open need of F12');
    expect(refused.message).toContain('open needs: fnd-1');
    await review(r, reviewer, 1, HEAD_B, 'ready', [], resolved('fnd-2'));
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-2']));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
  });

  test('an unknown id is refused', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    expect((await say(r, reviewer, HEAD_B, resolved('fnd-9'))).message).toBe('fnd-9 is not a finding of F12');
  });
});

describe('closing follows the stored merge links and nothing else', () => {
  test('a duplicate the dampener merged is closed with its need; its own id is refused, naming the need', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1
    await raise(r, reviewer, HEAD_A, [
      { ...AT, issue: 'iss-1', text: 'the same place again' }, // fnd-2: merged into fnd-1
      { ...AT, issue: 'iss-1', line: 11, text: 'another line' }, // fnd-3: another place, its own need
    ]);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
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

  test('a duplicate raised AFTER the dampener last read the ledger is not closed with its twin', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [AT]); // fnd-1, visit 1
    r.fakes.required = { kind: 'required', names: ['lint'] };
    r.fakes.checks = { kind: 'read', checks: [] };
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1); // visit 2: the view lists fnd-1 alone
    await raise(r, reviewer, HEAD_B, [{ ...AT, issue: 'iss-1', text: 'seen again on B' }]); // fnd-2, visit 2
    expect(await say(r, reviewer, HEAD_B, resolved('fnd-1'))).toEqual({ status: 200, message: '' });
    expect(await r.rounds.closedNeeds('F12')).toEqual(new Set(['fnd-1']));
    r.fakes.checks = greenOn(HEAD_B);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    expect((await r.rounds.needView('F12')).open).toEqual(new Set(['fnd-2']));
  });
});

describe('the open-needs view the runner keeps', () => {
  const found = (over: Partial<Finding>): Finding => ({
    id: 'fnd-1',
    issue: 'iss-1',
    reviewer: 'fy-r',
    lens: 'rules',
    severity: 'high',
    text: 'a blank name writes a row',
    evidence: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
    outsideDiff: false,
    file: 'src/a.ts',
    line: 10,
    ...over,
  });
  const view = (findings: readonly Finding[], closed: readonly string[] = [], rankedParams?: readonly string[]) =>
    needsLedger({
      rules: DEFAULT_ROUNDS,
      rounds: [{ n: 1, findings, missed: false }],
      rulings: [],
      rankedParams,
      closed: new Set(closed),
    }).view;

  test('each open need once, and each finding merged into one; a note, a demoted need and a closed need have no row', () => {
    const lead = found({ id: 'fnd-1' });
    const twin = found({ id: 'fnd-2', text: 'again' });
    const note = found({ id: 'fnd-3', outsideDiff: true, text: 'note' });
    const slow = found({ id: 'fnd-4', lens: 'performance', text: 'looks slow', file: 'src/p.ts' });
    expect(view([lead, twin, note, slow], [], ['latency'])).toEqual([
      { id: 'fnd-1', mergedInto: null },
      { id: 'fnd-2', mergedInto: 'fnd-1' },
    ]);
    // two notes at one place are merged too, but no need is open there: no row
    const noteTwin = found({ id: 'fnd-5', outsideDiff: true, text: 'note again', file: 'src/n.ts' });
    const noteLead = found({ id: 'fnd-6', outsideDiff: true, text: 'note', file: 'src/n.ts' });
    expect(view([noteLead, noteTwin])).toEqual([]);
    // the lead closed: its twin is the open need now, with no link to anything
    expect(view([lead, twin], ['fnd-1'])).toEqual([{ id: 'fnd-2', mergedInto: null }]);
    // a finding merged into a need that is not open (closed) leaves no link behind
    expect(view([lead, twin], ['fnd-1', 'fnd-2'])).toEqual([]);
  });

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
