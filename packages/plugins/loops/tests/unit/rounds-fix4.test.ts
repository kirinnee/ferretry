import { describe, expect, test } from 'bun:test';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

/**
 * Review round 4 of the round store (3478): the lines the coverage gate named. A list of exactly one sizing page (500 rows) is
 * followed to its empty end, a round with 500 roles is read whole, and a stored request whose result is not JSON is a conflict.
 */

const TASK = 'F12';
const FULL = 500;
const JSON_OF_FINDING = JSON.stringify({
  lens: 'rules',
  severity: 'high',
  text: 'a row',
  evidence: [{ kind: 'test', detail: 'a.test.ts' }],
  outsideDiff: false,
});

async function rig() {
  const w = await world();
  const store = new RoundStore(new LoopsStore(w.db), w.db);
  return { w, store };
}

describe('a list that fills a whole sizing page is read to its empty end', () => {
  test('500 findings and 500 rulings come back whole, by the full read and by one cursor page', async () => {
    const { w, store } = await rig();
    for (let at = 1; at <= FULL; at += 1) {
      w.db.exec(
        "INSERT INTO findings (task, round, issue, reviewer, lens, write_id, json) VALUES (?, 1, 'iss-1', 'fy-helper', 'rules', ?, ?)",
        [TASK, `w-${String(at)}`, JSON_OF_FINDING],
      );
      w.db.exec(
        "INSERT INTO rulings (task, issue, round, ruled_by, reason, finding_id, evidence_seen) VALUES (?, 'iss-1', 1, 'fy-lead', 'fine', ?, '[]')",
        [TASK, `fnd-${String(at)}`],
      );
    }
    expect(await store.findings(TASK, 1)).toHaveLength(FULL);
    expect(await store.rulings(TASK)).toHaveLength(FULL);
    const findings = await store.findingsPage(TASK, 1, 0);
    expect(findings.rows).toHaveLength(FULL);
    expect(findings.next).toBeNull();
    const rulings = await store.rulingsPage(TASK, 0);
    expect(rulings.rows).toHaveLength(FULL);
    expect(rulings.next).toBeNull();
    await w.host.stop();
  });

  test('500 roles in one round are all read, in the order they were started', async () => {
    const { w, store } = await rig();
    for (let at = 0; at < FULL; at += 1)
      w.db.exec(
        "INSERT INTO round_roles (task, round, ferret, role, lead, started_at) VALUES (?, 1, ?, 'reviewer', 'fy-lead', ?)",
        [TASK, `fy-r${String(at).padStart(3, '0')}`, FULL - at],
      );
    const roles = await store.roles(TASK, 1);
    expect(roles).toHaveLength(FULL);
    expect(roles[0]?.ferret).toBe(`fy-r${String(FULL - 1)}`);
    await w.host.stop();
  });
});

describe('a stored request whose result is not JSON', () => {
  test('is a conflict, not a crash', async () => {
    const { w, store } = await rig();
    w.db.exec(
      "INSERT INTO requests (caller, request_id, digest, result, version, at) VALUES ('fy-helper', 'bad', 'd', 'not json {', 1, 1)",
    );
    await expect(store.replayOf('fy-helper', 'bad', { op: 'x' })).rejects.toMatchObject({
      failure: { kind: 'conflict' },
    });
    await w.host.stop();
  });
});
