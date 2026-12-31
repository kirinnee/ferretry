import { describe, expect, test } from 'bun:test';
import { HEAD_0, HEAD_A, HEAD_B, HEAD_C, SPEC, digestOf, facts } from '../support/rounds-facts.ts';
import { CONFIG, NEED, review, rig, toReviewing } from '../support/rounds-rig.ts';

const green = (head: string) => ({
  kind: 'read' as const,
  checks: [{ name: 'lint', sha: head, status: 'pass' as const }],
});
const toLead = (r: Awaited<ReturnType<typeof rig>>): string[] =>
  r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);

describe('a restarted run is a new run, never a replay of the old one (R1: 5 / O1)', () => {
  test('a run that tripped on missed rounds, started again, ends again with ONE note and ONE wake', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.advance(91 * 60_000);
    await r.ticks(3);
    r.fakes.advance(91 * 60_000);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('tripped');
    const notes = r.fakes.notes.length;
    const wakes = toLead(r).length;
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: CONFIG,
      at: r.fakes.now,
    });
    expect((await r.run())?.generation).toBe(2);
    // the new generation reads none of the old one's rounds: it opens a round of its own and misses two of its own
    await r.ticks(2);
    r.fakes.advance(91 * 60_000);
    await r.ticks(3);
    r.fakes.advance(91 * 60_000);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('tripped');
    expect((await r.round(3))?.generation).toBe(2);
    expect(r.fakes.notes.length - notes).toBeGreaterThanOrEqual(1);
    expect(toLead(r).length - wakes).toBe(1);
    expect(r.fakes.sent.map(each => each.sendId)).toContain('round:F12:g2:4:trip');
    expect(r.fakes.warnings).toEqual([]);
  });

  test('a run that passed, started again, passes again under its own request ids (run-end in passed too)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: CONFIG,
      at: r.fakes.now,
    });
    // the second run reads nothing of the first one's rounds: it opens round 2 and builds it (a builder, not a fixer)
    await r.ticks(1);
    await r.ticks(1);
    r.fakes.end(r.fakes.ferretOf(2, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.checks = green(HEAD_B);
    await r.ticks(2);
    await review(r, r.fakes.ferretOf(2, 'reviewer-0'), 2, HEAD_B, 'ready');
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
    expect((await r.run())?.reason).toBe(`passed on ${HEAD_B}`);
    expect(toLead(r).filter(message => message.includes('Rounds passed')).length).toBe(2);
    expect(r.fakes.sent.map(each => each.sendId)).toContain('round:F12:g2:2:pass');
  });

  test('a stop racing a restart does not end the new run', async () => {
    const r = await rig();
    await r.ticks(2);
    const old = (await r.run()) as NonNullable<Awaited<ReturnType<typeof r.run>>>;
    await r.service().stop({ kind: 'owner' }, 'F12', { reason: 'enough' });
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: CONFIG,
      at: r.fakes.now,
    });
    // the old run's step, still holding its row, tries to end it again
    await r.runner.stopRun(old, 'late');
    expect((await r.run())?.state).toBe('active');
    expect((await r.run())?.generation).toBe(2);
  });
});

describe('the lead is told once PER checkpoint, not once per round (R1: 6 / O2)', () => {
  test('an outage on A, a push, and another outage on B: both reach the lead', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'unknown', why: 'rate limited' };
    await r.ticks(2);
    expect(toLead(r).join('\n')).toContain('rate limited');
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(2); // judging -> reviewing, re-checkpointed on B
    await review(r, reviewer, 1, HEAD_B, 'ready');
    r.fakes.checks = { kind: 'unknown', why: 'github 502' };
    await r.ticks(3);
    expect(r.fakes.notes.join('\n')).toContain('github 502');
    expect(toLead(r).join('\n')).toContain('github 502');
    expect(toLead(r).filter(message => message.includes('rate limited')).length).toBe(1);
  });

  test('"a required check still has no result" after a push is told again too', async () => {
    const r = await rig();
    r.fakes.roleMs = 3 * 60 * 60_000; // a reviewer's clock runs from its own start: let it outlive two checks windows
    r.fakes.required = { kind: 'required', names: ['lint'] };
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1);
    r.fakes.advance(31 * 60_000);
    await r.ticks(2);
    const first = toLead(r).filter(message => message.includes('still has no result'));
    expect(first.length).toBe(1);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(2);
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(1);
    r.fakes.advance(31 * 60_000);
    await r.ticks(3);
    expect(toLead(r).filter(message => message.includes('still has no result')).length).toBe(2);
  });

  test('a line the lead’s inbox refused is sent again under the SAME id, and is never recorded as delivered', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'unknown', why: 'rate limited' };
    r.fakes.wakeRefusals = 2;
    await r.ticks(2); // judging; the line is noted, the wake refused
    expect(r.fakes.notes.filter(note => note.includes('rate limited')).length).toBe(1);
    expect(toLead(r)).toEqual([]);
    await r.ticks(1); // refused again
    expect(toLead(r)).toEqual([]);
    await r.ticks(1); // taken
    expect(toLead(r).length).toBe(1);
    expect(r.fakes.sent[0]?.sendId).toMatch(/^round:F12:g1:1:v1:wait:[0-9a-f]{16}$/u);
    await r.ticks(3);
    expect(toLead(r).length).toBe(1);
    expect(r.fakes.notes.filter(note => note.includes('rate limited')).length).toBe(1);
  });

  test('a lead that keeps refusing the line is tried every tick, never recorded as delivered, and told once it takes it', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'unknown', why: 'rate limited' };
    r.fakes.wakeRefusals = 1000;
    await r.ticks(20);
    expect(1000 - r.fakes.wakeRefusals).toBeGreaterThanOrEqual(15);
    expect(toLead(r)).toEqual([]);
    expect(r.fakes.notes.filter(note => note.includes('rate limited')).length).toBe(1);
    r.fakes.wakeRefusals = 0;
    await r.ticks(1);
    expect(toLead(r).length).toBe(1);
    await r.ticks(3);
    expect(toLead(r).length).toBe(1);
  });

  test('a line nobody takes for a day is given up on, and the row says why', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'unknown', why: 'rate limited' };
    r.fakes.wakeRefusals = 1000;
    await r.ticks(3);
    r.fakes.advance(25 * 60 * 60_000);
    await r.ticks(1);
    const rows = await r.ledger.outboxOf('F12');
    expect(rows.find(row => row.kind.startsWith('wait:'))?.voided).toContain('within a day');
  });

  test('what is owed to a lead that has ENDED is not struck out after a day; it stays owed while the lead is ended', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'unknown', why: 'rate limited' };
    r.fakes.wakeRefusals = 1000;
    await r.ticks(3);
    // Right after a start the lead is not known yet: nothing is struck out then, whatever the age.
    r.fakes.leads.delete('fy-lead');
    r.fakes.rosterComplete = false;
    r.fakes.advance(25 * 60 * 60_000);
    await r.ticks(1);
    expect((await r.ledger.outboxOf('F12')).find(row => row.kind.startsWith('wait:'))?.voided ?? null).toBeNull();
    r.fakes.leads.add('fy-lead');
    r.fakes.rosterComplete = true;
    r.fakes.standings.set('fy-lead', 'ended');
    await r.ticks(1);
    const rows = await r.ledger.outboxOf('F12');
    expect(rows.find(row => row.kind.startsWith('wait:'))?.voided ?? null).toBeNull();
    await r.ticks(3);
    const later = await r.ledger.outboxOf('F12');
    expect(later.find(row => row.kind.startsWith('wait:'))?.voided ?? null).toBeNull();
  });

  test('every distinct outage is told once, each under its own send id', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    for (let n = 1; n <= 21; n += 1) {
      r.fakes.checks = { kind: 'unknown', why: `outage ${String(n)}` };
      await r.ticks(n === 1 ? 2 : 1);
    }
    const said = toLead(r);
    expect(said.length).toBe(21);
    expect(said.at(-1)).toContain('outage 21');
    expect(new Set(r.fakes.sent.map(each => each.sendId)).size).toBe(21);
    // the same outage again is not told again
    await r.ticks(2);
    expect(toLead(r).length).toBe(21);
  });
});

describe('an unreadable head is never an unchanged one (R1: 3 / O3, GPT 1)', () => {
  test('judging: a head that cannot be read at the judge tick waits and tells the lead once; it never passes', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    r.fakes.head = { ok: false, error: 'index.lock exists' };
    await r.ticks(4);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.passes).toEqual([]);
    expect(toLead(r).filter(message => message.includes('cannot be read')).length).toBe(1);
    expect(r.fakes.warnings.some(warning => warning.includes('index.lock exists'))).toBe(true);
    // readable again, unchanged: the round is judged and passes
    r.fakes.head = { ok: true, value: HEAD_A };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('passed');
  });

  test('reviewing: a head that cannot be read neither judges nor starts reviewers, and tells the lead once', async () => {
    const r = await rig(CONFIG, f => {
      f.head = { ok: true, value: HEAD_0 };
    });
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.head = { ok: false, error: 'index.lock exists' };
    await r.ticks(4);
    expect((await round(r))?.state).toBe('reviewing');
    expect(toLead(r).filter(message => message.includes('cannot be read')).length).toBe(1);
    r.fakes.head = { ok: true, value: HEAD_A };
    await r.ticks(2);
    expect((await round(r))?.state).toBe('judging');
  });

  test('judging: a head that moved while the checks were read is not judged (the head after must be the head before)', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    // the CI read for A returns while the head moves to B
    const reads = r.fakes.ci.checksOn;
    r.fakes.ci.checksOn = async (...args) => {
      const answer = await reads(...args);
      r.fakes.head = { ok: true, value: HEAD_B };
      return answer;
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.passes).toEqual([]);
    r.fakes.ci.checksOn = reads;
    await r.ticks(1); // the next tick finds the head moved and re-checkpoints it
    expect((await round(r))?.headSha).toBe(HEAD_B);
    expect((await round(r))?.state).toBe('reviewing');
  });

  test('judging: a head that cannot be read AFTER the checks is waited on, not judged', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1);
    const reads = r.fakes.ci.checksOn;
    r.fakes.ci.checksOn = async (...args) => {
      const answer = await reads(...args);
      r.fakes.head = { ok: false, error: 'gone' };
      return answer;
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.passes).toEqual([]);
  });
});

const round = async (r: Awaited<ReturnType<typeof rig>>) => await r.round();

/** The round's checkpoint as the shape a test reads it in; a round with none is a failed test, not an `undefined`. */
const checkpointOf = <T>(found: Awaited<ReturnType<Awaited<ReturnType<typeof rig>>['round']>>): T => {
  if (found === undefined) throw new Error('the round is not there');
  return found.checkpoint as T;
};

describe('a head visited twice is two visits (R1: G2)', () => {
  test('A, then B, then A again, moves on and passes', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging on A
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1); // back to reviewing, on B
    expect((await round(r))?.headSha).toBe(HEAD_B);
    r.fakes.head = { ok: true, value: HEAD_A }; // reverted
    await r.ticks(1);
    expect((await round(r))?.headSha).toBe(HEAD_A);
    expect((await round(r))?.state).toBe('reviewing');
    expect(checkpointOf<{ visit: number }>(await round(r)).visit).toBe(3);
    r.fakes.checks = green(HEAD_A);
    await r.ticks(2); // the first visit's READY on A is about an earlier visit of the same commit: it does not stand
    expect((await r.run())?.state).toBe('active');
    expect((await round(r))?.state).toBe('reviewing');
    await review(r, reviewer, 1, HEAD_A, 'ready'); // the woken reviewer speaks again on this visit
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
  });

  test('A, B, C, then B again: the second B checkpoint is its own write, and the round ends on B', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    for (const head of [HEAD_B, HEAD_C, HEAD_B]) {
      r.fakes.head = { ok: true, value: head };
      await r.ticks(1);
      expect((await round(r))?.headSha).toBe(head);
    }
    expect(checkpointOf<{ visit: number }>(await round(r)).visit).toBe(4);
    await review(r, reviewer, 1, HEAD_B, 'ready');
    r.fakes.checks = green(HEAD_B);
    await r.ticks(2);
    expect(r.fakes.passes).toEqual([{ task: 'F12', sha: HEAD_B }]);
  });

  test('the reviewer is told again each time the head moves, including back to a head it already saw', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    for (const head of [HEAD_B, HEAD_A]) {
      r.fakes.head = { ok: true, value: head };
      await r.ticks(1);
    }
    expect(r.fakes.sent.filter(each => each.ferret === reviewer).length).toBe(2);
  });
});

describe('a late result never lands over a stop (R1: G3)', () => {
  test('a stop while a checkpoint command is running: the round stays closed and the run stopped', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_A };
    let release: () => void = () => undefined;
    r.fakes.commandGate = new Promise(resolve => {
      release = resolve;
    });
    const step = r.ticks(1); // the checkpoint's command is held open
    await new Promise(resolve => setTimeout(resolve, 5));
    await r.service().stop({ kind: 'owner' }, 'F12', { reason: 'enough' });
    expect((await round(r))?.state).toBe('closed');
    release();
    await step;
    expect((await round(r))?.state).toBe('closed');
    // nothing the late checkpoint did was kept; the head the builder started from lives in its intent
    expect((await round(r))?.headSha).toBeNull();
    expect((await r.ledger.starts('F12', 1))[0]?.baseSha).toBe(HEAD_0);
    expect((await r.run())?.state).toBe('stopped');
    // a new run does not pick up the abandoned checkpoint: it opens round 2
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: CONFIG,
      at: r.fakes.now,
    });
    await r.ticks(1);
    expect((await round(r))?.n).toBe(2);
  });

  test('a stop while the CI read is out: the pass is dropped, nobody is told, the task is not moved', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    const reads = r.fakes.ci.checksOn;
    r.fakes.ci.checksOn = async (...args) => {
      const answer = await reads(...args);
      await r.service().stop({ kind: 'owner' }, 'F12', { reason: 'enough' });
      return answer;
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.passes).toEqual([]);
    expect(toLead(r).some(message => message.includes('Rounds passed'))).toBe(false);
  });

  test('a stop while a reviewer was starting: the ferret that nothing records is stopped', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_A };
    await r.ticks(1); // reviewing
    const start = r.fakes.ferrets.start;
    r.fakes.ferrets.start = async request => {
      const started = await start(request);
      await r.service().stop({ kind: 'owner' }, 'F12', {});
      return started;
    };
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'reviewer-0'));
    expect(await r.rounds.roles('F12', 1)).toHaveLength(1);
  });

  test('a stop closes the round it finds, and a closed round is never written again', async () => {
    const r = await rig();
    await r.ticks(2);
    await r.service().stop({ kind: 'owner' }, 'F12', {});
    const before = await round(r);
    expect(before?.state).toBe('closed');
    // a step of the old run that read the round before the stop
    const epoch = { task: 'F12', generation: 1, n: 1, rev: (before?.rev ?? 0) - 1, spec: before?.specDigest ?? '' };
    expect(await r.ledger.step(epoch, 'late', { state: 'reviewing' }, 1)).toBe(false);
    expect(await r.ledger.step({ ...epoch, rev: before?.rev ?? 0 }, 'late-2', { state: 'reviewing' }, 1)).toBe(false);
    expect((await round(r))?.state).toBe('closed');
  });
});

describe('the judge counts the current head only (R1: G4)', () => {
  test('BLOCKED with a need on A, then READY on B that addresses it: the round passes on B', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [NEED]);
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.checks = green(HEAD_B);
    await r.ticks(1); // the push is seen while reviewing
    expect((await round(r))?.headSha).toBe(HEAD_B);
    // the reviewer was told what was raised on the old commit, as data to re-check
    const moved = r.fakes.sent.find(each => each.ferret === reviewer && each.message.includes(HEAD_B));
    expect(moved?.message).toContain('a blank name writes a row');
    expect(moved?.message).toContain('Address EACH by its finding id');
    expect(moved?.message).toContain('fnd-1');
    await review(r, reviewer, 1, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'resolved' }]);
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.passes).toEqual([{ task: 'F12', sha: HEAD_B }]);
  });

  test('a need raised on the head being judged still blocks it', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    r.fakes.checks = green(HEAD_A);
    await r.ticks(2);
    expect((await r.run())?.state).toBe('active');
    expect((await r.round(1))?.state).toBe('closed');
  });

  test('a need from an older head of a round reaches the next fixer too: the ledger keeps it open', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [NEED]);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(1);
    await review(r, reviewer, 1, HEAD_B, 'blocked', [{ ...NEED, issue: undefined, text: 'a different problem' }]);
    r.fakes.checks = green(HEAD_B);
    await r.ticks(3);
    const prompt = r.fakes.started.find(each => each.requestId === 'round:F12:2:fixer')?.prompt ?? '';
    expect(prompt).toContain('a different problem');
    expect(prompt).toContain('a blank name writes a row');
    expect(prompt).toContain('fnd-1');
    expect(prompt).toContain('fnd-2');
    expect((await r.rounds.findings('F12', 1)).length).toBe(2);
    expect((await r.rounds.findings('F12', 1, HEAD_A)).length).toBe(1);
  });
});

describe('the ceilings count every live role (R1: G7)', () => {
  test('a reviewer still live after its round closed holds the only slot: the fixer waits for it', async () => {
    const r = await rig(CONFIG, f => {
      f.ceiling = { machine: 2, project: 2 };
    });
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.ceiling = { machine: 1, project: 1 };
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    await review(r, reviewer, 1, HEAD_A, 'blocked', [NEED]);
    r.fakes.checks = green(HEAD_A);
    await r.ticks(2); // judged: another round
    expect((await r.round(1))?.state).toBe('closed');
    await r.ticks(4);
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:2:fixer')).toBe(false);
    r.fakes.end(reviewer);
    await r.ticks(1);
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:2:fixer')).toBe(true);
  });

  test('another task’s live role counts against the machine and its project, and an ended one is marked once', async () => {
    const r = await rig(CONFIG, f => {
      f.ceiling = { machine: 2, project: 1 };
    });
    await r.w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F99', 'unfiled', 'fy-lead', 'active', NULL, ?, 1)",
      [JSON.stringify(CONFIG)],
    );
    await r.rounds.openRound('o99', { task: 'F99', n: 1, startedAt: 1, specDigest: digestOf(SPEC) });
    await r.rounds.addRole('r99', {
      task: 'F99',
      round: 1,
      ferret: 'fy-99',
      role: 'builder',
      lead: 'fy-lead',
      startedAt: 1,
    });
    r.fakes.standings.set('fy-99', 'live');
    await r.ticks(4);
    expect(r.fakes.started).toEqual([]); // the project's one slot is F99's
    r.fakes.standings.set('fy-99', 'ended');
    await r.ticks(1);
    expect(r.fakes.started.length).toBe(1);
    expect((await r.rounds.unendedRoles()).map(role => role.ferret)).toEqual([r.fakes.ferretOf(1, 'builder')]);
  });
});

describe('a round is only built when the head moved from where its worker started (R1: G8)', () => {
  test('a builder that leaves the head where it found it misses the round, and the lead can read why', async () => {
    const r = await rig(CONFIG, f => {
      f.head = { ok: true, value: HEAD_A };
    });
    await r.ticks(2);
    expect((await r.ledger.starts('F12', 1))[0]?.baseSha).toBe(HEAD_A); // the baseline, saved with the intent before the worker started
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.checks = green(HEAD_A);
    await r.ticks(1);
    expect((await round(r))?.missed).toBe(true);
    expect(r.fakes.notes.join('\n')).toContain('left no new commit');
    expect(r.fakes.ran).toEqual([]);
  });

  test('after missed rounds, the next worker is still measured from the head it started from', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.end(r.fakes.ferretOf(1, 'builder')); // head still HEAD_0: missed
    await r.ticks(2); // missed, then round 2 opens
    r.fakes.head = { ok: true, value: HEAD_A }; // the lead pushed between the rounds
    await r.ticks(1);
    expect((await r.ledger.starts('F12', 2))[0]?.baseSha).toBe(HEAD_A);
    expect(r.fakes.started.at(-1)?.requestId).toBe('round:F12:2:builder'); // nothing reached review yet: still a builder
    r.fakes.end(r.fakes.ferretOf(2, 'builder')); // and it changed nothing
    await r.ticks(1);
    expect((await r.round(2))?.missed).toBe(true);
  });

  test('a head that cannot be read when a worker would start starts nothing, and says so in the log', async () => {
    const r = await rig(CONFIG, f => {
      f.head = { ok: false, error: 'no repository' };
    });
    await r.ticks(3);
    expect(r.fakes.started).toEqual([]);
    expect(r.fakes.warnings.some(warning => warning.includes('no repository'))).toBe(true);
  });

  test('a head that cannot be read when the worker ends misses the round', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: false, error: 'no repository' };
    await r.ticks(1);
    expect((await r.round())?.missed).toBe(true);
  });
});

describe('every reviewer has its own lenses (R1: G9)', () => {
  test('two reviewers split the lenses: together all of them, never the same one twice', async () => {
    const r = await rig(
      {
        ...CONFIG,
        runtimes: { builder: 'claude-build', reviewers: ['codex-review', 'opus-review'] },
      },
      f => {
        f.task = facts({ size: 'medium', risk: 'high', reviewTags: ['security', 'data'] });
      },
    );
    await toReviewing(r, HEAD_A);
    await r.ticks(1);
    const prompts = r.fakes.started.filter(each => each.requestId.includes('reviewer')).map(each => each.prompt);
    expect(prompts.length).toBe(2);
    const lensesOf = (prompt: string): string[] =>
      (/do not repeat theirs\): ([a-z, -]+)\./u.exec(prompt)?.[1] ?? '').split(', ').filter(Boolean);
    const [first, second] = [lensesOf(prompts[0] as string), lensesOf(prompts[1] as string)];
    expect(first.filter(lens => second.includes(lens))).toEqual([]);
    expect([...first, ...second].sort()).toEqual(['data', 'edge-cases', 'rules', 'security', 'spec-fit']);
    expect(prompts[0]).toContain('the other reviewer has the others');
  });
});

describe('check names live in two namespaces (R1: G11)', () => {
  test('a CI check named like a local command is a different check, and the round is judged', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = {
      kind: 'read',
      checks: [
        { name: 'lint', sha: HEAD_A, status: 'pass' },
        { name: 'run: bun test packages/x', sha: HEAD_A, status: 'pass' },
        { name: 'local:bun test packages/x', sha: HEAD_A, status: 'fail' },
      ],
    };
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.warnings.filter(warning => warning.includes('failed'))).toEqual([]);
  });
});

describe('a note that cannot be written is dropped with the run (coverage of the fences)', () => {
  test('a stop while branch protection is being read drops the note about it', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    r.fakes.checks = green(HEAD_A);
    r.fakes.ci.required = async () => {
      await r.service().stop({ kind: 'owner' }, 'F12', {});
      return { kind: 'unreadable', why: '403' };
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('stopped');
    expect(toLead(r)).toEqual([]);
  });
});

describe('the round store says which unended role belongs to a round that has closed (E6h item 1)', () => {
  test('a role of an ended round reads open 0, a role of the open round open 1', async () => {
    const r = await rig(CONFIG, () => undefined);
    await r.w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F98', 'unfiled', 'fy-lead', 'active', NULL, ?, 1)",
      [JSON.stringify(CONFIG)],
    );
    await r.rounds.openRound('o98a', { task: 'F98', n: 1, startedAt: 1, specDigest: digestOf(SPEC) });
    await r.rounds.openRound('o98b', { task: 'F98', n: 2, startedAt: 2, specDigest: digestOf(SPEC) });
    for (const [round, ferret] of [
      [1, 'fy-r1'],
      [2, 'fy-r2'],
    ] as const)
      await r.rounds.addRole(`a98-${String(round)}`, {
        task: 'F98',
        round,
        ferret,
        role: 'reviewer',
        lead: 'fy-lead',
        startedAt: round,
      });
    await r.rounds.updateRound('c98', 'F98', 1, { endedAt: 5 } as never);
    const open = new Map((await r.rounds.unendedRoles()).map(role => [role.ferret, role.open]));
    expect(open.get('fy-r1')).toBe(0);
    expect(open.get('fy-r2')).toBe(1);
  });
});
