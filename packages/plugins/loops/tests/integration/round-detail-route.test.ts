import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { RoundDetailSchema } from '../../contract/index.ts';
import { ownerStanding, world } from '../support/world.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { RoundDetailService } from '../../daemon/lib/rounds/detail-service.ts';
import { Ledger } from '../../daemon/lib/rounds/ledger.ts';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { Fakes } from '../support/rounds-rig.ts';
import { HEAD_A, facts } from '../support/rounds-facts.ts';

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

/** The step back an earlier build recorded is a row beside the rounds, read back by the detail route. */
test('nobody can answer a design review over the route any more, and the detail still shows the step back an earlier build recorded', async () => {
  const w = await world();
  try {
    w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, config, started_at) VALUES ('F12', 'unfiled', 'fy-lead', 'active', ?, 1)",
      [JSON.stringify({ folder: '/work/lead', runtimes: { builder: 'b', reviewers: ['r'] } })],
    );
    w.db.exec(
      "INSERT INTO rounds (task, n, state, head_sha, started_at, visit, checkpoint) VALUES ('F12', 3, 'designing', ?, 1, 1, ?)",
      [HEAD_A, JSON.stringify({ head: HEAD_A, at: 1, visit: 1, commands: [] })],
    );
    w.db.exec(
      "INSERT INTO round_roles (task, round, ferret, role, lead, started_at, slot, visit) VALUES ('F12', 3, 'fy-helper', 'design-reviewer', 'fy-lead', 1, 'design', 1)",
    );
    w.db.exec(
      "INSERT INTO round_designs (task, generation, round, head_sha, visit, started_at) VALUES ('F12', 1, 3, ?, 1, 1)",
      [HEAD_A],
    );
    // The route is gone with the step: nobody can answer a design review, whoever asks (an app or a tool from before the update gets the same plain not-found).
    const answer = { decision: 'redesign', invariant: 'one owner per row', why: 'three rounds, three doors' };
    for (const who of [w.other, w.helper, ownerStanding()]) {
      w.as(who);
      expect((await w.call('POST', '/v1/rounds/F12/design', answer)).status).toBe(404);
    }
    expect(w.db.rows('SELECT decision FROM round_designs')).toEqual([{ decision: null }]);
    // What an earlier build recorded stays readable: the row is written by hand, as that build wrote it.
    w.db.exec(
      "UPDATE round_designs SET ferret = 'fy-helper', decision = 'redesign', invariant = 'one owner per row', why = 'three rounds, three doors', answered_at = 2",
    );
    w.as(ownerStanding());
    // The card's panel reads it through the detail service over the same rows (the route itself needs the Board running).
    const store = new LoopsStore(w.db);
    const fakes = new Fakes();
    fakes.task = facts();
    fakes.head = ok(HEAD_A);
    const service = new RoundDetailService({
      runs: new RunStore(store, w.db),
      rounds: new RoundStore(store, w.db),
      ledger: new Ledger(store, w.db),
      board: fakes.board,
      ci: fakes.ci,
      git: fakes.git,
      ferrets: fakes.ferrets,
      limits: fakes.limits,
      nowMs: () => 10,
      watch: async () => {
        throw new ApiError(404, 'no watch', 'not-found');
      },
      ask: async () => null,
    });
    // A push after the answer, before the runner has seen it: the unapplied decision is not shown.
    fakes.head = ok('d'.repeat(40));
    expect(RoundDetailSchema.parse(await service.show('F12')).stepBack).toBeNull();
    fakes.head = ok(HEAD_A);
    const detail = RoundDetailSchema.parse(await service.show('F12'));
    expect(detail.round).toMatchObject({ n: 3, state: 'designing' });
    expect(detail.stepBack).toEqual({
      afterRound: 3,
      decision: 'redesign',
      invariant: 'one owner per row',
      why: 'three rounds, three doors',
    });
  } finally {
    await w.host.stop();
  }
});
