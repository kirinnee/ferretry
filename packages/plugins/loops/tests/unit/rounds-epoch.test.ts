/**
 * Review round 2 (GPT 1-12, Opus 1): one test per named case, over the epoch fence (one identity, one guard), the outbox
 * (decide, then tell) and the pinned snapshot. Each of these failed before the fix.
 */
import { describe, expect, test } from 'bun:test';
import { HEAD_0, HEAD_A, HEAD_B, SPEC, facts } from '../support/rounds-facts.ts';
import { CONFIG, review, rig, toReviewing, type Rig } from '../support/rounds-rig.ts';

const green = (head: string) => ({
  kind: 'read' as const,
  checks: [{ name: 'lint', sha: head, status: 'pass' as const }],
});
const toLead = (r: Rig): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
const TWO = { ...CONFIG, runtimes: { builder: 'claude-build', reviewers: ['codex-review', 'opus-review'] } };
const HIGH = { size: 'medium' as const, risk: 'high' as const };

describe('GPT 1: a local check runs on the commit it is about', () => {
  test('the head moves while a command runs: the result is about the head it was started on, and the new head is checkpointed on its own', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_A };
    let release: () => void = () => undefined;
    r.fakes.commandGate = new Promise(resolve => {
      release = resolve;
    });
    const step = r.ticks(1);
    await new Promise(resolve => setTimeout(resolve, 5));
    r.fakes.head = { ok: true, value: HEAD_B }; // a branch switch while the command is running
    release();
    await step;
    expect(r.fakes.snapshots).toEqual([HEAD_A]); // the command saw a checkout of A, whatever the folder did
    const first = (await r.round())?.checkpoint as { commands: { sha: string }[] };
    expect(first.commands.map(command => command.sha)).toEqual([HEAD_A]);
    r.fakes.commandGate = undefined;
    await r.ticks(1); // the head is B now: a visit of its own, with its own snapshot
    expect(r.fakes.snapshots).toEqual([HEAD_A, HEAD_B]);
    expect(r.fakes.closed).toBe(2);
  });

  test('a local result about another commit is not a result on the head: the round is not passed on it', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    const round = await r.round();
    const checkpoint = round?.checkpoint as { commands: object[] };
    await r.rounds.updateRound('plant', 'F12', 1, {
      checkpoint: { ...checkpoint, commands: checkpoint.commands.map(command => ({ ...command, sha: HEAD_B })) },
    });
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.moved).toEqual([]);
  });

  test('a commit that cannot be checked out fails the command checks with the reason, and the round goes on', async () => {
    const r = await rig();
    r.fakes.snapshotRefusal = 'fatal: bad object';
    await toReviewing(r, HEAD_A);
    const checkpoint = (await r.round())?.checkpoint as { commands: { status: string; tail: string }[] };
    expect(checkpoint.commands[0]?.status).toBe('fail');
    expect(checkpoint.commands[0]?.tail).toContain('bad object');
  });
});

describe('GPT 2: a revoked or re-versioned spec voids the pass, the checkpoint and the verdicts', () => {
  const toJudging = async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    return { r, reviewer };
  };

  test('approval revoked while the CI read is pending: nothing is moved, nobody is told it passed, the run stops', async () => {
    const { r } = await toJudging();
    const reads = r.fakes.ci.checksOn;
    r.fakes.ci.checksOn = async (...args) => {
      const answer = await reads(...args);
      r.fakes.task = facts({ specApproved: false });
      return answer;
    };
    await r.ticks(1);
    expect(r.fakes.moved).toEqual([]);
    expect(toLead(r).some(message => message.includes('Rounds passed'))).toBe(false);
    await r.ticks(1);
    expect((await r.run())?.state).toBe('stopped');
    expect((await r.run())?.reason).toContain('no approval');
  });

  test('G1 reworded under the same id and command: the old checkpoint and verdict cannot pass the new spec', async () => {
    const { r } = await toJudging();
    r.fakes.task = facts({
      specMarkdown: SPEC.replace('a blank name writes no row', 'a blank name is refused with a 422'),
    });
    await r.ticks(2);
    expect((await r.run())?.state).toBe('stopped');
    expect((await r.run())?.reason).toContain('spec changed');
    expect(r.fakes.moved).toEqual([]);
    expect(toLead(r).some(message => message.includes('Rounds passed'))).toBe(false);
  });

  test('the same swap during the CI read is refused at the decision too', async () => {
    const { r } = await toJudging();
    const reads = r.fakes.ci.checksOn;
    r.fakes.ci.checksOn = async (...args) => {
      const answer = await reads(...args);
      r.fakes.task = facts({ specMarkdown: SPEC.replace('a blank name writes no row', 'something else') });
      return answer;
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.moved).toEqual([]);
  });

  test('a spec that changes after the pass was stored is told as NOT moved: the Board is never asked', async () => {
    const { r } = await toJudging();
    const decide = r.ledger.decide.bind(r.ledger);
    r.ledger.decide = async (...args) => {
      const stored = await decide(...args);
      r.fakes.task = facts({ specMarkdown: SPEC.replace('lint is clean', 'lint is spotless') });
      return stored;
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.moved).toEqual([]);
    expect(toLead(r).join('\n')).toContain('NOT moved to built (the approved spec changed after the rounds passed)');
  });
});

describe('GPT 3: a stop fences every effect, not only the row writes', () => {
  test('stop while the start gate is pending, then the gate opens: no builder is launched', async () => {
    const r = await rig();
    await r.ticks(1); // opens the round
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      open = resolve;
    });
    r.fakes.limits.gate = async () => {
      await gate;
      return { open: true };
    };
    const step = r.ticks(1);
    await new Promise(resolve => setTimeout(resolve, 5));
    await r.service().stop({ kind: 'owner' }, 'F12', {});
    open();
    await step;
    expect(r.fakes.started).toEqual([]);
    expect((await r.run())?.state).toBe('stopped');
  });

  test('stop and a revoked approval while the first of two commands runs: the second never launches', async () => {
    const two = SPEC.replace('- check: lint (proves G2)', '- run: bun test packages/y (proves G2)');
    const r = await rig(CONFIG, f => {
      f.task = facts({ specMarkdown: two });
    });
    await r.ticks(2);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_A };
    let release: () => void = () => undefined;
    r.fakes.commandGate = new Promise(resolve => {
      release = resolve;
    });
    const step = r.ticks(1);
    await new Promise(resolve => setTimeout(resolve, 5));
    r.fakes.task = facts({ specMarkdown: two, specApproved: false });
    await r.service().stop({ kind: 'owner' }, 'F12', {});
    release();
    await step;
    expect(r.fakes.ran).toEqual(['bun test packages/x']);
    expect((await r.round())?.state).toBe('closed');
  });

  test('a stop during the pass note cannot undo or double the stored decision: the lead is told what is stored', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    const note = r.fakes.board.note;
    r.fakes.board.note = async (...args) => {
      await r.service().stop({ kind: 'owner' }, 'F12', { reason: 'late' });
      await note(...args);
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('passed'); // the decision was stored first; a late stop finds a finished run
    expect(toLead(r).filter(message => message.includes('Rounds passed'))).toHaveLength(1);
  });
});

describe('GPT 4: a stopped round is never judged by the run that replaces it', () => {
  test('stop a judging round, start again: the new generation builds afresh and passes nothing from the old rows', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging, everything on A is green and READY
    await r.service().stop({ kind: 'owner' }, 'F12', { reason: 'enough' });
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: CONFIG,
      at: r.fakes.now,
    });
    await r.ticks(3);
    expect(r.fakes.moved).toEqual([]);
    expect((await r.run())?.state).toBe('active');
    expect((await r.round())?.n).toBe(2);
    expect((await r.round())?.generation).toBe(2);
    expect(r.fakes.started.at(-1)?.requestId).toBe('round:F12:2:builder'); // new work, not a pass
    expect((await r.round(1))?.state).toBe('closed');
  });

  test('a crash between the run ending and the round closing leaves nothing open: the restart closes it in its own transaction', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1);
    // the run row says stopped; the round was never closed (the crash)
    await r.w.db.exec("UPDATE round_runs SET state = 'stopped', ended_at = 1 WHERE task = 'F12'");
    expect((await r.round())?.state).toBe('judging');
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: CONFIG,
      at: r.fakes.now,
    });
    expect((await r.round(1))?.state).toBe('closed');
    await r.ticks(2);
    expect(r.fakes.moved).toEqual([]);
  });
});

describe('GPT 5: a lost start receipt never moves the worker’s baseline', () => {
  test('the builder commits A and finishes before its start is recorded: the replay keeps baseline 0 and the round is built', async () => {
    const r = await rig();
    await r.ticks(1); // opens round 1
    const launched = r.ledger.launched.bind(r.ledger);
    let lost = true;
    r.ledger.launched = async (...args) => {
      if (lost) {
        lost = false;
        throw new Error('the answer was lost before the role was recorded');
      }
      return await launched(...args);
    };
    await r.ticks(1); // the start went through; recording it failed
    expect(r.fakes.started).toHaveLength(1);
    expect(await r.rounds.roles('F12', 1)).toEqual([]);
    const ferret = r.fakes.ferretOf(1, 'builder');
    r.fakes.end(ferret); // it committed A and finished meanwhile
    r.fakes.head = { ok: true, value: HEAD_A };
    const fresh = r.build(); // a new runner, as after a restart
    await r.ticks(1, fresh); // replays the SAVED intent: the same ferret, the same baseline
    expect(r.fakes.started).toHaveLength(1);
    expect((await r.ledger.starts('F12', 1))[0]?.baseSha).toBe(HEAD_0);
    await r.ticks(1, fresh); // the worker ended with a head that is not its baseline
    expect((await r.round())?.missed).toBe(false);
    expect((await r.round())?.state).toBe('reviewing');
    expect((await r.round())?.headSha).toBe(HEAD_A);
  });

  test('a fixer is held to the same rule', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'blocked', [
      { lens: 'rules', severity: 'high', text: 'x', evidence: [{ kind: 'test', detail: 't' }], outsideDiff: false },
    ]);
    r.fakes.checks = green(HEAD_A);
    await r.ticks(2);
    r.fakes.head = { ok: true, value: HEAD_B }; // the lead pushed B before the fixer started
    await r.ticks(1);
    expect((await r.ledger.starts('F12', 2))[0]?.baseSha).toBe(HEAD_B);
    r.fakes.head = { ok: true, value: HEAD_A };
    await r.ticks(2); // nothing re-reads the baseline
    expect((await r.ledger.starts('F12', 2))[0]?.baseSha).toBe(HEAD_B);
  });
});

describe('GPT 10 and Opus 1: the wait notice and the re-review wake are stored, and a push after the verdicts is reviewed', () => {
  test('every pre-CI head read answers A and every post-CI read fails: the lead is told once, with a note', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    let reads = 0;
    r.fakes.git.head = async () => {
      reads += 1;
      return reads % 2 === 1 ? { ok: true, value: HEAD_A } : { ok: false, error: 'index.lock exists' };
    };
    await r.ticks(5);
    expect((await r.run())?.state).toBe('active');
    expect(toLead(r).filter(message => message.includes('cannot be read'))).toHaveLength(1);
    expect(r.fakes.notes.filter(note => note.includes('cannot be read'))).toHaveLength(1);
  });

  test('a one-time refusal of the A-to-B wake is retried until the reviewer has it', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.wakeRefusals = 1;
    await r.ticks(1); // moves the head and tries the wake: refused
    expect(r.fakes.sent.filter(each => each.ferret === reviewer)).toEqual([]);
    await r.ticks(1);
    expect(r.fakes.sent.filter(each => each.ferret === reviewer)).toHaveLength(1);
    expect(r.fakes.sent.find(each => each.ferret === reviewer)?.message).toContain(HEAD_B);
  });

  test('a push after the only reviewer finished: a fresh reviewer is started for the new head, the round is not missed', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.end(reviewer); // `fy signal done` after its verdict
    r.fakes.checks = { kind: 'read', checks: [] };
    r.fakes.required = { kind: 'required', names: ['lint'] };
    await r.ticks(1); // judging, CI pending
    r.fakes.head = { ok: true, value: HEAD_B }; // a rebase or a lead's one-line fix
    await r.ticks(1); // re-checkpointed on B
    expect((await r.round())?.state).toBe('reviewing');
    await r.ticks(1); // the slot is re-staffed
    expect((await r.round())?.missed).toBe(false);
    const fresh = r.fakes.started.find(each => each.requestId === 'round:F12:1:reviewer-0:v2');
    expect(fresh?.prompt).toContain(HEAD_B);
    expect((await r.rounds.roles('F12', 1)).filter(role => role.role === 'reviewer')).toHaveLength(2);
    // the fresh reviewer speaks and the round passes on B
    const second = r.fakes.ferretOf(1, 'reviewer-0:v2');
    await review(r, second, 1, HEAD_B, 'ready');
    r.fakes.checks = green(HEAD_B);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.moved).toEqual([{ task: 'F12', sha: HEAD_B }]);
  });

  test('the same in round 2 is not a second missed round: the run does not trip on work every reviewer passed', async () => {
    const r = await rig();
    const first = await toReviewing(r, HEAD_A);
    await review(r, first, 1, HEAD_A, 'ready');
    r.fakes.end(first);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(3);
    expect((await r.round())?.missed).toBe(false);
    r.fakes.end(r.fakes.ferretOf(1, 'reviewer-0:v2'));
    // the second reviewer never spoke: that IS silent
    await r.ticks(1);
    expect((await r.round())?.missed).toBe(true);
    expect((await r.run())?.state).toBe('active'); // one missed round only
  });

  test('two reviewers, one has ended after speaking: only its seat is re-staffed, and the other keeps its place', async () => {
    const r = await rig(TWO, f => {
      f.task = facts(HIGH);
    });
    await toReviewing(r, HEAD_A);
    await r.ticks(1); // reviewer 2 starts
    const one = r.fakes.ferretOf(1, 'reviewer-0');
    const two = r.fakes.ferretOf(1, 'reviewer-1');
    await review(r, one, 1, HEAD_A, 'ready');
    r.fakes.end(one);
    r.fakes.head = { ok: true, value: HEAD_B };
    await r.ticks(2); // moved to B, then seat 0 is re-staffed
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:1:reviewer-0:v2')).toBe(true);
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:1:reviewer-1:v2')).toBe(false);
    expect((await r.round())?.missed).toBe(false);
    expect(r.fakes.standings.get(two)).toBe('live'); // seat 1's reviewer was woken, not replaced
  });
});

describe('GPT 8: a reviewer’s timeout runs from its own start, and a capacity wait is told', () => {
  test('one slot, two reviewers: the first one’s timeout is checked while the second cannot start, and the lead was told why', async () => {
    const r = await rig(TWO, f => {
      f.task = facts(HIGH);
      f.ceiling = { machine: 1, project: 1 };
    });
    await toReviewing(r, HEAD_A);
    const first = r.fakes.ferretOf(1, 'reviewer-0');
    await r.ticks(2);
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:1:reviewer-1')).toBe(false);
    expect(toLead(r).filter(message => message.includes('waits to start'))).toHaveLength(1); // told once, not every tick
    r.fakes.advance(61 * 60_000);
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(first);
    expect((await r.round())?.missed).toBe(true);
    expect(r.fakes.notes.join('\n')).toContain('did not send a verdict in time');
  });

  test('four eight-minute checks do not use up the reviewer’s time: it is timed from its own start', async () => {
    const four = SPEC.replace(
      '- check: lint (proves G2)',
      '- run: bun test packages/b (proves G2)\n- run: bun test packages/c\n- run: bun test packages/d\n- check: lint',
    );
    const r = await rig(CONFIG, f => {
      f.task = facts({ specMarkdown: four });
      f.commandTakes = 8 * 60_000;
    });
    const reviewer = await toReviewing(r, HEAD_A);
    expect(r.fakes.ran).toHaveLength(4);
    await r.ticks(2); // the next ticks must not stop the reviewer it just started
    expect(r.fakes.stopped).not.toContain(reviewer);
    expect((await r.round())?.missed).toBe(false);
  });
});

describe('GPT 7: valid command output cannot trap a round before review', () => {
  const many = (count: number): string => {
    const goals = '- G1: a blank name writes no row';
    const commands = Array.from({ length: count }, (_, at) => `- run: check-${String(at)} (proves G1)`).join('\n');
    return `# Make spec\n\n## Done when\n\n${goals}\n\n## Built check\n\n${commands}\n`;
  };

  test('a tail of one emoji and 2,499 ASCII characters is cut on a code point, never inside a pair', async () => {
    const r = await rig(CONFIG, f => {
      f.task = facts({ specMarkdown: many(1) });
      f.commandResults.set('check-0', { exitCode: 1, timedOut: false, tail: `${'\u{1F600}'}${'x'.repeat(2499)}` });
    });
    await toReviewing(r, HEAD_A);
    const checkpoint = (await r.round())?.checkpoint as { commands: { tail: string }[] };
    const tail = checkpoint.commands[0]?.tail ?? '';
    expect(tail.isWellFormed()).toBe(true);
    expect(Array.from(tail)).toHaveLength(2500);
    expect(tail.startsWith('\u{1F600}')).toBe(true);
  });

  test('thirty accepted checks of 2,500 backslashes each: every result and its status is kept, the round reaches review', async () => {
    const r = await rig(CONFIG, f => {
      f.task = facts({ specMarkdown: many(30) });
      for (let at = 0; at < 30; at += 1)
        f.commandResults.set(`check-${String(at)}`, {
          exitCode: at === 7 ? 1 : 0,
          timedOut: false,
          tail: '\\'.repeat(2500),
        });
    });
    await toReviewing(r, HEAD_A);
    const round = await r.round();
    expect(round?.state).toBe('reviewing');
    const checkpoint = round?.checkpoint as { commands: { name: string; status: string; tail: string }[] };
    expect(checkpoint.commands).toHaveLength(30);
    expect(checkpoint.commands.map(command => command.status)).toEqual(
      Array.from({ length: 30 }, (_, at) => (at === 7 ? 'fail' : 'pass')),
    );
    expect(Buffer.byteLength(JSON.stringify(checkpoint), 'utf8')).toBeLessThan(128 * 1024);
    const kept = new Set(checkpoint.commands.map(command => command.tail.length));
    expect(kept.size).toBe(1); // trimmed evenly
    expect([...kept][0]).toBeGreaterThan(0);
  });

  test('a long list of open issues is let go of from the oldest, and the results still all stay', async () => {
    const r = await rig(CONFIG, f => {
      f.task = facts({ specMarkdown: many(30) });
      for (let at = 0; at < 30; at += 1)
        f.commandResults.set(`check-${String(at)}`, { exitCode: 0, timedOut: false, tail: '\\'.repeat(2500) });
    });
    const real = r.rounds.issues.bind(r.rounds);
    r.rounds.issues = async task => [
      ...(await real(task)),
      ...Array.from({ length: 20_000 }, (_, at) => ({ id: `iss-${String(at + 1)}`, firstRound: 1 })),
    ];
    await toReviewing(r, HEAD_A);
    const checkpoint = (await r.round())?.checkpoint as { commands: unknown[]; openIssues: string[] };
    expect(checkpoint.commands).toHaveLength(30);
    expect(checkpoint.openIssues.length).toBeLessThan(20_000);
    expect(checkpoint.openIssues.at(-1)).toBe('iss-20000'); // the newest are the ones kept
  });
});

describe('the outbox: what is told, and when it is no longer worth telling', () => {
  const entry = (over: Partial<Parameters<Rig['ledger']['enqueue']>[1]> = {}) => ({
    round: 1,
    visit: 1,
    kind: 'x',
    terminal: false,
    recipient: 'fy-lead',
    message: { type: 'text' as const, text: 'hello', note: true, wake: true },
    ...over,
  });

  test('a line about a head that is gone is never written, and one about a closed round is voided', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    const run = (await r.run()) as NonNullable<Awaited<ReturnType<Rig['run']>>>;
    await r.ledger.enqueue(run, entry({ visit: 5, kind: 'wrong-visit' }), 1);
    expect((await r.ledger.outboxOf('F12')).map(row => row.kind)).not.toContain('wrong-visit');
    await r.ledger.enqueue(run, entry({ kind: 'right-visit' }), 1);
    expect((await r.ledger.outboxOf('F12')).map(row => row.kind)).toContain('right-visit');
  });

  test('a wait whose visit moved on before it was delivered is voided, and so is one whose run is over', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    const run = (await r.run()) as NonNullable<Awaited<ReturnType<Rig['run']>>>;
    await r.ledger.enqueue(run, entry({ kind: 'old-visit' }), r.fakes.now);
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.wakeRefusals = 0;
    await r.ticks(1); // the head moves (visit 2) and the old line is delivered or voided in the same tick
    const rows = await r.ledger.outboxOf('F12');
    expect(rows.find(row => row.kind === 'old-visit')?.voided).toContain('moved on');
    await r.ledger.enqueue(run, entry({ kind: 'last-line', visit: 2 }), r.fakes.now);
    await r.service().stop({ kind: 'owner' }, 'F12', {});
    await r.ticks(1);
    expect((await r.ledger.outboxOf('F12')).find(row => row.kind === 'last-line')?.voided).toContain('is over');
  });

  test('a stored decision is told whatever the run does next, and to a lead that is gone it is voided', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.wakeRefusals = 1000;
    await r.ticks(2); // passed; the wake is refused, the note is out
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.notes.filter(note => note.includes('Rounds passed'))).toHaveLength(1);
    expect(toLead(r)).toEqual([]);
    r.fakes.leads.clear(); // the lead is gone
    await r.ticks(1);
    const pass = (await r.ledger.outboxOf('F12')).find(row => row.kind === 'pass');
    expect(pass?.voided).toContain('fy-lead is gone');
    expect(r.fakes.notes.filter(note => note.includes('Rounds passed'))).toHaveLength(1); // the note is not doubled
  });

  test('a lead that is NOT KNOWN YET (the records are still loading) keeps its run and its waiting delivery; once the roster is complete it is told once', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.wakeRefusals = 1000;
    await r.ticks(2); // passed; the wake is refused, the decision waits in the outbox
    expect((await r.run())?.state).toBe('passed');
    // a restart: the lead is not found, and the roster is not complete
    r.fakes.leads.clear();
    r.fakes.rosterComplete = false;
    await r.ticks(3);
    const waiting = (await r.ledger.outboxOf('F12')).find(row => row.kind === 'pass');
    expect(waiting?.voided).toBeNull();
    expect(waiting?.done).toBe(false);
    expect(toLead(r)).toEqual([]);
    // the records are loaded and the lead is there: the same delivery goes
    r.fakes.leads.add('fy-lead');
    r.fakes.rosterComplete = true;
    r.fakes.wakeRefusals = 0;
    await r.ticks(2);
    expect((await r.ledger.outboxOf('F12')).find(row => row.kind === 'pass')?.done).toBe(true);
  });

  test('a run whose lead is not known yet is neither stopped nor stepped; once the lead is known it goes on', async () => {
    const r = await rig();
    await r.ticks(1);
    r.fakes.leads.clear();
    r.fakes.rosterComplete = false;
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    r.fakes.leads.add('fy-lead');
    r.fakes.rosterComplete = true;
    await r.ticks(1);
    expect((await r.run())?.state).toBe('active');
  });

  test('a wake to a reviewer that has ended is voided, and a delivery that throws is warned about and retried', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready'); // it spoke, so a replacement is staffed when it ends
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.wakeRefusals = 1000;
    await r.ticks(1);
    r.fakes.end(reviewer);
    await r.ticks(1);
    expect((await r.ledger.outboxOf('F12')).find(row => row.kind.startsWith('moved:'))?.voided).toContain('is gone');
  });

  test('a delivery that throws is warned about and tried again next tick', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    const run = (await r.run()) as NonNullable<Awaited<ReturnType<Rig['run']>>>;
    await r.ledger.enqueue(
      run,
      {
        round: 1,
        visit: 1,
        kind: 'x',
        terminal: false,
        recipient: 'fy-lead',
        message: { type: 'text', text: 'hi', note: true, wake: false },
      },
      r.fakes.now,
    );
    const note = r.fakes.board.note;
    r.fakes.board.note = async () => {
      throw new Error('the board is off');
    };
    await r.ticks(1);
    expect(r.fakes.warnings.some(warning => warning.includes('could not be delivered'))).toBe(true);
    r.fakes.board.note = note;
    await r.ticks(1);
    expect(r.fakes.notes).toContain('hi');
  });

  test('a refused start is told once, not every tick', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'no such runtime';
    await r.ticks(5);
    expect(r.fakes.notes.filter(note => note.includes('could not start'))).toHaveLength(1);
    expect(toLead(r).filter(message => message.includes('no such runtime'))).toHaveLength(1);
  });
});

describe('a refused start is told by its kind and scope, never by its words (g4)', () => {
  test('the same kind with other words is one line; another kind with nearly the same words is a second line', async () => {
    const r = await rig();
    r.fakes.startRefusal = {
      kind: 'needs-yes',
      scope: 'run',
      sentence: 'Used $2.80. The limit for one run is $3.00. Could not check this run’s money.',
    };
    await r.ticks(3);
    r.fakes.startRefusal = {
      kind: 'needs-yes',
      scope: 'run',
      sentence: 'Used $2.90. The limit for one run is $3.00. Could not check this run’s money.',
    };
    await r.ticks(3);
    expect(toLead(r).filter(message => message.includes('could not start'))).toHaveLength(1);
    r.fakes.startRefusal = {
      kind: 'later',
      scope: 'project-day',
      sentence: 'Today this project used $9.00 of $10.00. Could not check this run’s money.',
    };
    await r.ticks(3);
    expect(toLead(r).filter(message => message.includes('could not start'))).toHaveLength(2);
  });
});

describe('the ledger’s guard, in the transaction', () => {
  const epochOf = async (r: Rig) => {
    const round = await r.round();
    return { task: 'F12', generation: 1, n: round?.n ?? 0, rev: round?.rev ?? 0, spec: round?.specDigest ?? '' };
  };

  test('holds says yes only for the live identity: its rev, its generation, its spec and an active run', async () => {
    const r = await rig();
    await r.ticks(1);
    const epoch = await epochOf(r);
    expect(await r.ledger.holds(epoch)).toBe(true);
    expect(await r.ledger.holds({ ...epoch, rev: epoch.rev + 1 })).toBe(false);
    expect(await r.ledger.holds({ ...epoch, generation: 2 })).toBe(false);
    expect(await r.ledger.holds({ ...epoch, spec: 'another' })).toBe(false);
    await r.service().stop({ kind: 'owner' }, 'F12', {});
    expect(await r.ledger.holds(epoch)).toBe(false);
  });

  test('a decision that is not the run’s to make stores nothing: no end, no close, no outbox row', async () => {
    const r = await rig();
    await r.ticks(1);
    const epoch = await epochOf(r);
    const told = {
      round: 1,
      visit: 0,
      kind: 'pass',
      terminal: true,
      recipient: 'fy-lead',
      message: { type: 'pass' as const, sha: HEAD_A, spec: epoch.spec, unverified: 0, pr: null },
    };
    const outcome = { state: 'passed' as const, reason: 'x', at: 1 };
    // the identity moved (a rev that is not the round's): refused whole
    expect(await r.ledger.decide({ task: 'F12', generation: 1 }, { ...epoch, rev: 9 }, outcome, [told])).toBe(false);
    expect((await r.run())?.state).toBe('active');
    expect(await r.ledger.outboxOf('F12')).toEqual([]);
    // another generation's run is not this one
    expect(await r.ledger.decide({ task: 'F12', generation: 2 }, undefined, outcome, [told])).toBe(false);
    // the right identity decides once; the same decision again is a replay and is not ours
    expect(await r.ledger.decide({ task: 'F12', generation: 1 }, epoch, outcome, [told])).toBe(true);
    expect(await r.ledger.decide({ task: 'F12', generation: 1 }, epoch, outcome, [told])).toBe(false);
    expect((await r.round())?.state).toBe('closed');
    expect(await r.ledger.outboxOf('F12')).toHaveLength(1);
  });

  test('advance closes this round and opens the next in one transaction, only for the live identity', async () => {
    const r = await rig();
    await r.ticks(1);
    const epoch = await epochOf(r);
    expect(await r.ledger.advance({ ...epoch, rev: 7 }, 5)).toBe(false);
    expect(await r.rounds.round('F12', 2)).toBeUndefined();
    expect(await r.ledger.advance(epoch, 5)).toBe(true);
    expect((await r.round(1))?.state).toBe('closed');
    expect((await r.round(2))?.specDigest).toBe(epoch.spec);
  });

  test('a launch that lands after the round closed is refused whole, so the caller stops the ferret', async () => {
    const r = await rig();
    await r.ticks(1);
    const epoch = await epochOf(r);
    const intent = {
      slot: 'worker',
      visit: 1,
      role: 'builder' as const,
      requestId: 'round:F12:1:builder',
      runtime: 'claude-build',
      title: 't',
      prompt: 'p',
      baseSha: HEAD_0,
    };
    expect(await r.ledger.intend({ ...epoch, rev: 4 }, intent, 1)).toBe(false);
    expect(await r.ledger.intend(epoch, intent, 1)).toBe(true);
    await r.service().stop({ kind: 'owner' }, 'F12', {});
    const saved = (await r.ledger.starts('F12', 1))[0];
    if (saved === undefined) throw new Error('the intent was not saved');
    expect(await r.ledger.launched(saved, 'fy-late', 'fy-lead', 2)).toBe(false);
    expect(await r.rounds.roles('F12', 1)).toEqual([]);
  });
});
