import { expect, test } from 'bun:test';
import { RoundDetailSchema } from '../../contract/index.ts';
import { world } from '../support/world.ts';
import { HEAD_A } from '../support/rounds-facts.ts';

/** The registered read traverses the real routing/auth boundary and SQLite-backed Loops store. */
test('GET round detail reads current verdicts and never writes while both cursors are drained', async () => {
  const w = await world();
  try {
    w.db.exec(
      "INSERT INTO rounds (task, n, state, head_sha, started_at, visit, checkpoint) VALUES ('F12', 1, 'reviewing', ?, 1, 3, ?)",
      [HEAD_A, JSON.stringify({ head: HEAD_A, at: 1, visit: 3, commands: [] })],
    );
    w.db.exec(
      "INSERT INTO verdicts (task, round, reviewer, sha, verdict, visit) VALUES ('F12', 1, 'old', ?, 'ready', 1)",
      [HEAD_A],
    );
    const before = w.db.rows('SELECT * FROM rounds');
    const read = await w.call('GET', '/v1/rounds/F12/detail');
    expect(read.status).toBe(200);
    const detail = RoundDetailSchema.parse(read.json);
    expect(detail.round).toMatchObject({ n: 1, visit: 3 });
    expect(detail.verdicts).toEqual([]);
    expect(detail.watch).toBeNull();
    expect(w.db.rows('SELECT * FROM rounds')).toEqual(before);
    expect(w.db.rows('SELECT * FROM round_runs')).toEqual([]);
    expect((await w.call('GET', '/v1/rounds/invalid/detail')).status).toBe(400);
  } finally {
    await w.host.stop();
  }
});

/** A design review of the loop before this one was written long ago; the same read still shows what it said. */
test('an old design review is read back by the detail route, and nobody can answer one any more', async () => {
  const w = await world(undefined, { board: { card: async () => undefined } });
  try {
    w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, config, started_at) VALUES ('F12', 'unfiled', 'fy-lead', 'stopped', ?, 1)",
      [JSON.stringify({ folder: '/work/lead', runtimes: { builder: 'b', reviewers: ['r'] } })],
    );
    w.db.exec("INSERT INTO rounds (task, n, state, head_sha, started_at, visit) VALUES ('F12', 3, 'closed', ?, 1, 1)", [
      HEAD_A,
    ]);
    w.db.exec(
      "INSERT INTO round_designs (task, generation, round, head_sha, visit, started_at, ferret, decision, invariant, why, answered_at) VALUES ('F12', 1, 3, ?, 1, 1, 'fy-helper', 'redesign', 'one owner per row', 'three doors', 5)",
      [HEAD_A],
    );
    const detail = RoundDetailSchema.parse((await w.call('GET', '/v1/rounds/F12/detail')).json);
    expect(detail.stepBack).toEqual({
      afterRound: 3,
      decision: 'redesign',
      invariant: 'one owner per row',
      why: 'three doors',
    });
    w.as(w.helper);
    const answer = { decision: 'patch', invariant: 'x', why: 'y' };
    expect((await w.call('POST', '/v1/rounds/F12/design', answer)).status).toBe(404);
  } finally {
    await w.host.stop();
  }
});
