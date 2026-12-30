import { describe, expect, test } from 'bun:test';
import { HEAD_A, HEAD_B, HEAD_C, facts } from '../support/rounds-facts.ts';
import { CONFIG, NEED, type Rig, review, rig } from '../support/rounds-rig.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';

/** Drives a fresh rig to round `n` reviewing on `head` with the builder (or fixer) finished. */
async function toReviewing(r: Rig, head = HEAD_A, n = 1): Promise<string> {
  await r.ticks(1); // opens the round (round 1 only)
  const slot = n === 1 ? 'builder' : 'fixer';
  await r.ticks(1); // starts the builder or fixer
  r.fakes.end(r.fakes.ferretOf(n, slot));
  r.fakes.head = { ok: true, value: head };
  await r.ticks(1); // checkpoint
  await r.ticks(1); // starts the reviewer
  return r.fakes.ferretOf(n, 'reviewer-0');
}

describe('one round, end to end', () => {
  test('build, checkpoint, review, judge: a clean round passes and tells the lead, never arming auto-merge', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    // the builder was started under the lead by the loop, with the spec's run command run on the head as the lead
    expect(r.fakes.started[0]?.lead).toBe('fy-lead');
    expect(r.fakes.started[0]?.requestId).toBe('round:F12:1:builder');
    expect(r.fakes.ran).toEqual(['bun test packages/x']);
    expect((await r.round())?.state).toBe('reviewing');
    expect((await r.round())?.headSha).toBe(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await r.ticks(1); // reviewing -> judging
    await r.ticks(1); // judged
    expect((await r.run())?.state).toBe('passed');
    expect((await r.round())?.state).toBe('closed');
    expect(r.fakes.passes).toEqual([{ task: 'F12', sha: HEAD_A }]);
    const told = r.fakes.sent.find(each => each.sendId === 'round:F12:g1:1:pass');
    expect(told?.ferret).toBe('fy-lead');
    expect(told?.message).toContain('Merge only this commit');
    expect(told?.message).toContain(HEAD_A.slice(0, 8));
  });

  test('every reviewer role is a row, started under the lead, so only it may speak in the round', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    const roles = await r.rounds.roles('F12', 1);
    expect(roles.map(role => [role.role, role.lead])).toEqual([
      ['builder', 'fy-lead'],
      ['reviewer', 'fy-lead'],
    ]);
    expect(roles[1]?.ferret).toBe(reviewer);
    expect(r.fakes.started[1]?.runtime).toBe('codex-review');
    expect(r.fakes.started[1]?.prompt).toContain(`fy round verdict F12 --ready --sha ${HEAD_A}`);
  });

  test('a need sends the task to another round with a FRESH fixer that is handed the open issue', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]); // a lone need blocks even with a ready verdict
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await r.ticks(2);
    expect((await r.run())?.state).toBe('active');
    expect((await r.round(1))?.state).toBe('closed');
    await r.ticks(1); // round 2 is open: the fixer starts
    const fixer = r.fakes.ferretOf(2, 'fixer');
    expect(fixer).not.toBe(r.fakes.ferretOf(1, 'builder'));
    const prompt = r.fakes.started.find(each => each.requestId === 'round:F12:2:fixer')?.prompt ?? '';
    expect(prompt).toContain('iss-1');
    expect(prompt).toContain('a blank name writes a row');
    expect((await r.rounds.roles('F12', 2))[0]?.role).toBe('fixer');
  });

  test('round two passes after the fix: its reviewer addresses the need by id, and the judge reads only the new head', async () => {
    const r = await rig();
    const first = await toReviewing(r);
    await review(r, first, 1, HEAD_A, 'blocked', [NEED]);
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await r.ticks(2);
    await r.ticks(1);
    r.fakes.end(r.fakes.ferretOf(2, 'fixer'));
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_B, status: 'pass' }] };
    await r.ticks(2);
    const second = r.fakes.ferretOf(2, 'reviewer-0');
    await review(r, second, 2, HEAD_B, 'ready', [], [{ finding: 'fnd-1', outcome: 'resolved' }]);
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.passes).toEqual([{ task: 'F12', sha: HEAD_B }]);
  });
});

describe('a push, a restart and the checks', () => {
  test('a push after a verdict re-checkpoints the new head and tells the reviewer; the old verdict does not pass it', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_B, status: 'pass' }] };
    await r.ticks(1);
    expect((await r.round())?.headSha).toBe(HEAD_B);
    expect((await r.round())?.state).toBe('reviewing');
    expect(r.fakes.ran.length).toBe(2); // the commands ran again, on the new head
    expect(r.fakes.sent.some(each => each.ferret === reviewer && each.message.includes(HEAD_B))).toBe(true);
    await r.ticks(2);
    expect((await r.run())?.state).toBe('active'); // still waiting for a verdict on the NEW head
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a push while judging sends the round back to reviewing instead of judging old verdicts', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    expect((await r.round())?.state).toBe('judging');
    r.fakes.head = { ok: true, value: HEAD_C };
    await r.ticks(1);
    expect((await r.round())?.state).toBe('reviewing');
  });

  test('a restart in the middle of a round resumes from rows and starts nothing twice', async () => {
    const r = await rig();
    await r.ticks(2); // the builder is started
    const before = r.fakes.started.length;
    const again = r.build(); // a new process: no memory, the same rows
    await r.ticks(3, again); // the builder is still live: nothing happens
    expect(r.fakes.started.length).toBe(before);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_A };
    await r.ticks(2, again);
    expect((await r.round())?.state).toBe('reviewing');
    await r.ticks(1, again);
    await r.ticks(4, r.build());
    expect(r.fakes.started.map(each => each.requestId)).toEqual(['round:F12:1:builder', 'round:F12:1:reviewer-0']);
  });

  test('a crash after the start and before the role row replays into the same ferret', async () => {
    const r = await rig();
    await r.ticks(1);
    // the ferret was started but its role row was never written: the next tick starts again with the SAME request id
    await r.fakes.ferrets.start({
      requestId: 'round:F12:1:builder',
      lead: 'fy-lead',
      folder: '/work/lead',
      runtime: 'claude-build',
      title: 't',
      prompt: 'p',
    });
    const startedBefore = r.fakes.started.length;
    await r.ticks(1);
    expect(r.fakes.started.length).toBe(startedBefore);
    expect((await r.rounds.roles('F12', 1))[0]?.ferret).toBe(r.fakes.ferretOf(1, 'builder'));
  });

  test('a required check that has not reported waits, and says which one after the grace, once', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(2); // judging, nothing from CI yet: waits
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.sent.length).toBe(0);
    r.fakes.advance(31 * 60_000);
    await r.ticks(1);
    await r.ticks(2);
    const said = r.fakes.sent.filter(each => each.message.includes('lint'));
    expect(said.length).toBe(1);
    expect(said[0]?.message).toContain('name a check that always runs');
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a protection read that did not answer means do not judge: no pass, no round used', async () => {
    const r = await rig();
    r.fakes.required = { kind: 'unknown', why: 'timed out' };
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(4);
    expect((await r.run())?.state).toBe('active');
    expect((await r.round())?.state).toBe('judging');
    expect(r.fakes.sent.some(each => each.message.includes('branch protection could not be read'))).toBe(true);
    r.fakes.required = { kind: 'required', names: ['lint'] };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a failed check command is red: the round is judged, not waited on', async () => {
    const r = await rig();
    r.fakes.commandResults.set('bun test packages/x', { exitCode: 1, timedOut: false, tail: '1 fail' });
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(2);
    expect((await r.run())?.state).toBe('active');
    expect((await r.round(1))?.state).toBe('closed');
    expect((await r.round(1))?.checkpoint).toMatchObject({
      commands: [{ status: 'fail', exitCode: 1, tail: '1 fail' }],
    });
  });
});

describe('missed rounds, the breaker and the end', () => {
  test('a fixer that leaves no new commit misses the round, and a missed round costs no round against the cap', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await review(r, reviewer, 1, HEAD_A, 'blocked', [NEED]);
    await r.ticks(3); // judged, round 2 opened, its fixer started
    r.fakes.end(r.fakes.ferretOf(2, 'fixer'));
    await r.ticks(1); // the head is still HEAD_A
    expect((await r.round(2))?.missed).toBe(true);
    expect((await r.round(2))?.state).toBe('closed');
    expect(r.fakes.notes.join(' ')).toContain('left no new commit');
    await r.ticks(1);
    expect((await r.round())?.n).toBe(3); // the next round opens: one miss does not trip
    expect((await r.run())?.state).toBe('active');
  });

  test('a worker that outlives its time is stopped and the round is missed; two misses trip the run', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.advance(91 * 60_000);
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'builder'));
    await r.ticks(2); // round 2 opens and starts a builder again (no head yet)
    expect(r.fakes.started.at(-1)?.requestId).toBe('round:F12:2:builder');
    r.fakes.advance(91 * 60_000);
    await r.ticks(1);
    await r.ticks(1);
    expect((await r.run())?.state).toBe('tripped');
    expect((await r.run())?.reason).toContain('Two rounds did not finish');
    expect(r.fakes.sent.at(-1)?.message).toContain('you decide (more rounds, a new plan, or drop it)');
  });

  test('a reviewer that ended without a verdict misses the round', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    r.fakes.end(reviewer);
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });

  test('the deadline passing stops the run, stops every live role and tells the lead', async () => {
    const r = await rig(CONFIG, f => {
      f.task = facts({ deadlineMs: 1_000_000 + 60_000 });
    });
    await r.ticks(2);
    r.fakes.advance(2 * 60_000);
    await r.ticks(1);
    expect((await r.run())?.state).toBe('tripped');
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'builder'));
    expect(r.fakes.sent.at(-1)?.message).toContain('The deadline has passed');
  });

  test('the same need three rounds running trips the breaker with every reason kept once', async () => {
    const r = await rig();
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    const heads = [HEAD_A, HEAD_B, HEAD_C];
    for (let n = 1; n <= 3; n += 1) {
      const head = heads[n - 1] as string;
      r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: head, status: 'pass' }] };
      const reviewer = await toReviewing(r, head, n);
      await review(r, reviewer, n, head, 'blocked', [n === 1 ? NEED : { ...NEED, issue: 'iss-1' }]);
      await r.ticks(2);
      if (n < 3) await r.ticks(0);
    }
    expect((await r.run())?.state).toBe('tripped');
    expect((await r.run())?.reason).toContain('same-needs-open');
  });

  test('a task that is no longer in work, or whose spec lost its approval, stops the run and its roles', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.task = facts({ stage: 'superseded' });
    await r.ticks(1);
    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'builder'));
    expect((await r.round())?.state).toBe('closed');
    const second = await rig();
    await second.ticks(2);
    second.fakes.task = facts({ specApproved: false });
    await second.ticks(1);
    expect((await second.run())?.reason).toContain('no approval');
    expect(second.fakes.ran).toEqual([]);
  });

  test('a task moved to built by someone else ends the run as COMPLETED from outside, never as a judged pass', async () => {
    const r = await rig();
    await r.ticks(1);
    r.fakes.task = facts({ stage: 'built' });
    await r.ticks(1);
    const run = await r.run();
    expect(run?.state).toBe('completed');
    expect(run?.reason).toContain('outside the rounds');
    // nothing was judged, so nothing was told to the Board and the judge's proof is no
    expect(r.fakes.passes).toEqual([]);
    expect(
      await judgePassedOn({ runs: r.runs, rounds: r.rounds, board: r.fakes.board, ledger: r.ledger })('F12', HEAD_A),
    ).toBe(false);
  });

  test('a lead that is gone stops the run', async () => {
    const r = await rig();
    r.fakes.leads.delete('fy-lead');
    await r.ticks(1);
    expect((await r.run())?.state).toBe('stopped');
  });
});

describe('what may start, and when', () => {
  test('a halt (or a broken settings file) starts nothing: the round waits with no role', async () => {
    const r = await rig(CONFIG, f => {
      f.gateRefusal = 'all loops are halted';
    });
    await r.ticks(4);
    expect(r.fakes.started).toEqual([]);
    r.fakes.gateRefusal = undefined;
    await r.ticks(1);
    expect(r.fakes.started.length).toBe(1);
  });

  test('the ceiling on live loop ferrets holds a start back until one ends', async () => {
    const r = await rig(CONFIG, f => {
      f.ceiling = { machine: 1, project: 1 };
    });
    await r.ticks(2); // builder is live: 1 of 1
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    await r.ticks(1); // checkpoint
    await r.ticks(2); // the reviewer starts: the builder has ended, so there is room
    expect(r.fakes.started.length).toBe(2);
    const full = await rig(CONFIG, f => {
      f.ceiling = { machine: 0, project: 0 };
    });
    await full.ticks(3);
    expect(full.fakes.started).toEqual([]);
  });

  test('a start that the ferrets refuse is said on the task and retried, never silently dropped', async () => {
    const r = await rig(CONFIG, f => {
      f.startRefusal = 'no such runtime';
    });
    await r.ticks(2);
    expect(r.fakes.notes.some(note => note.includes('could not start: no such runtime'))).toBe(true);
    expect(await r.rounds.roles('F12', 1)).toEqual([]);
  });

  test('two reviewers are started for a medium task, one after the other, each on its own runtime', async () => {
    const r = await rig({ ...CONFIG, runtimes: { builder: 'claude-build', reviewers: ['codex-a', 'glm-b'] } }, f => {
      f.task = facts({ size: 'medium' });
    });
    await toReviewing(r);
    await r.ticks(2);
    expect(r.fakes.started.map(each => each.runtime)).toEqual(['claude-build', 'codex-a', 'glm-b']);
  });

  test('a step that throws leaves the run where it is and does not stop the other runs', async () => {
    const r = await rig();
    r.fakes.board.facts = async () => {
      throw new Error('the Board is not running');
    };
    await r.ticks(1);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.warnings.join(' ')).toContain('the Board is not running');
  });
});
