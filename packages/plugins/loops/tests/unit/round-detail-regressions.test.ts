import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { RoundDetailService } from '../../daemon/lib/rounds/detail-service.ts';
import { HEAD_A, HEAD_B, HEAD_C, SPEC, facts } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const service = (r: Rig) =>
  new RoundDetailService({
    rounds: r.rounds,
    runs: r.runs,
    ledger: r.ledger,
    board: r.fakes.board,
    git: r.fakes.git,
    ci: r.fakes.ci,
    ferrets: r.fakes.ferrets,
    limits: r.fakes.limits,
    nowMs: () => r.fakes.now,
    watch: async () => {
      throw new ApiError(404, 'no watch', 'not-found');
    },
    ask: async () => null,
  });
const green = (r: Rig) => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
};

test('detail should not claim the judge passed during a live quick fix', async () => {
  const markdown = `${SPEC}\n## Quick fix\n\n- run: bun run fmt\n`;
  const r = await rig(undefined, fake => {
    fake.task = facts({ specMarkdown: markdown });
  });
  try {
    green(r);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [
      {
        ...NEED,
        severity: 'low',
        outsideDiff: true,
        evidence: [{ kind: 'code-reading', detail: 'formatting' }],
        text: 'formatting note',
      },
    ]);
    // The code-reading finding gets a verifier. Let it finish without proof, then the quick fix is launched.
    await r.ticks(1);
    const verifier = (await r.rounds.roles('F12', 1)).find(role => role.role === 'verifier');
    if (verifier !== undefined) r.fakes.end(verifier.ferret);
    await r.ticks(2);
    expect(r.fakes.started.some(each => each.requestId.endsWith('quick-fix'))).toBe(true);
    expect((await r.round())?.state).toBe('reviewing');
    expect((await r.run())?.state).toBe('active');
    const detail = await service(r).show('F12');
    expect(detail.judge?.outcome).toBe('waiting');
  } finally {
    await r.w.host.stop();
  }
});

test('detail should not announce another round while required CI is pending', async () => {
  const r = await rig();
  try {
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pending' }] };
    await r.ticks(2);
    expect((await r.round())?.state).toBe('judging');
    expect((await r.run())?.state).toBe('active');
    const detail = await service(r).show('F12');
    expect(detail.judge?.outcome).toBe('waiting');
  } finally {
    await r.w.host.stop();
  }
});

test('detail should retain a recorded pass after the work folder changes', async () => {
  const r = await rig();
  try {
    green(r);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    r.fakes.head = { ok: true, value: HEAD_B };
    const detail = await service(r).show('F12');
    expect(detail.judge?.outcome).toBe('pass');
  } finally {
    await r.w.host.stop();
  }
});

test('a finished verifier with no proof is a note, not a to-do', async () => {
  const r = await rig();
  try {
    green(r);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [
      { ...NEED, evidence: [{ kind: 'code-reading', detail: 'looks suspect' }] },
    ]);
    await r.ticks(1);
    const verifier = (await r.rounds.roles('F12', 1)).find(role => role.role === 'verifier');
    expect(verifier).toBeDefined();
    r.fakes.end(verifier!.ferret);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    const detail = await service(r).show('F12');
    expect(detail.verify).toHaveLength(0);
    expect(detail.notes).toHaveLength(1);
  } finally {
    await r.w.host.stop();
  }
});

test('a deadline trip before the restarted generation opens its first round has no breaker block and no ask', async () => {
  const r = await rig();
  try {
    await r.ticks(1);
    const original = (await r.run())!;
    await r.runner.stopRun(original, 'pause before restarting');
    await r.runs.start('fy-lead', 'start-2', {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      config: original.config,
      at: r.fakes.now,
    });
    r.fakes.task = facts({ deadlineMs: r.fakes.now });
    await r.ticks(2);
    expect((await r.run())?.state).toBe('tripped');
    const detail = await service(r).show('F12');
    // the task failed on its deadline: nothing is held, so no question is shown and none is looked up
    expect(detail.breaker).toBeNull();
    expect(detail.judge).toMatchObject({ outcome: 'stop' });
  } finally {
    await r.w.host.stop();
  }
});

test('a pushed head voids the displayed counting verdict even before the runner has re-checkpointed', async () => {
  const r = await rig();
  try {
    green(r);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.head = { ok: true, value: HEAD_B };
    const detail = await service(r).show('F12');
    expect(detail.verdicts).toHaveLength(0);
  } finally {
    await r.w.host.stop();
  }
});

test('lifecycle: active, waiting, passed, tripped, stopped, a moved head and an unreadable head each read from the runner’s own facts', async () => {
  // Active and waiting for a reviewer: the runner's own wait reason, no judgement, nothing counting yet.
  const active = await rig();
  try {
    await toReviewing(active, HEAD_A);
    const waiting = await service(active).show('F12');
    expect(waiting.run?.state).toBe('active');
    expect(waiting.judge?.outcome).toBe('waiting');
    expect(waiting.verdicts).toHaveLength(0);
    expect(waiting.headStatus).toContain(HEAD_A.slice(0, 7));
    // An unreadable head: nothing counts as current, and the panel says so.
    active.fakes.head = { ok: false, error: 'git is gone' };
    const unreadable = await service(active).show('F12');
    expect(unreadable.judge).toMatchObject({ outcome: 'waiting' });
    expect(unreadable.headStatus).toContain('cannot be read');
    // A moved head while reviewing: waiting for its next checkpoint.
    active.fakes.head = { ok: true, value: HEAD_B };
    const moved = await service(active).show('F12');
    expect(moved.judge).toMatchObject({ outcome: 'waiting' });
    expect(moved.headStatus).toContain(HEAD_B.slice(0, 7));
  } finally {
    await active.w.host.stop();
  }
  // Passed: the recorded pass stays pass, the head's validity is stated separately.
  const passed = await rig();
  try {
    green(passed);
    const reviewer = await toReviewing(passed, HEAD_A);
    await review(passed, reviewer, 1, HEAD_A, 'ready');
    await passed.ticks(3);
    const done = await service(passed).show('F12');
    expect(done.run?.state).toBe('passed');
    expect(done.judge).toEqual({ outcome: 'pass' });
    passed.fakes.head = { ok: false, error: 'git is gone' };
    const later = await service(passed).show('F12');
    expect(later.judge).toEqual({ outcome: 'pass' });
    expect(later.headStatus).toContain('Recorded history');
    expect(later.headStatus).toContain('cannot be read');
  } finally {
    await passed.w.host.stop();
  }
  // Tripped on the deadline: the recorded decision, with nothing offered to the owner.
  const tripped = await rig();
  try {
    await tripped.ticks(1);
    tripped.fakes.task = facts({ deadlineMs: tripped.fakes.now });
    await tripped.ticks(2);
    const stopped = await service(tripped).show('F12');
    expect(stopped.run?.state).toBe('tripped');
    expect(stopped.judge?.outcome).toBe('stop');
    // A deadline stop is FAILED, not stalled: the Board is not asked to hold it, so there is no item and no choices.
    expect(stopped.breaker).toBeNull();
  } finally {
    await tripped.w.host.stop();
  }
  // Stopped: the recorded reason, not a recomputed outcome.
  const ended = await rig();
  try {
    await ended.ticks(1);
    await ended.runner.stopRun((await ended.run())!, 'the lead stopped it');
    const gone = await service(ended).show('F12');
    expect(gone.run?.state).toBe('stopped');
    expect(gone.judge).toMatchObject({ outcome: 'stopped' });
    expect(gone.judge && 'reason' in gone.judge ? gone.judge.reason : '').toContain('the lead stopped it');
  } finally {
    await ended.w.host.stop();
  }
});

test('a stalled trip shows the owner’s item found by the real key loops.held:F12:g1:<round>, and no other', async () => {
  const r = await rig();
  try {
    const looked: string[] = [];
    const heads = [HEAD_A, HEAD_B, HEAD_C];
    for (let n = 1; n <= 3; n += 1) {
      const head = heads[n - 1] as string;
      r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: head, status: 'pass' }] };
      const reviewer = await toReviewing(r, head, n);
      await review(r, reviewer, n, head, 'blocked', [n === 1 ? NEED : { ...NEED, issue: 'iss-1' }]);
      await r.ticks(2);
    }
    await r.ticks(2);
    expect((await r.run())?.state).toBe('tripped');
    const detail = await new RoundDetailService({
      rounds: r.rounds,
      runs: r.runs,
      ledger: r.ledger,
      board: r.fakes.board,
      git: r.fakes.git,
      ci: r.fakes.ci,
      ferrets: r.fakes.ferrets,
      limits: r.fakes.limits,
      nowMs: () => r.fakes.now,
      watch: async () => {
        throw new ApiError(404, 'no watch', 'not-found');
      },
      ask: async key => {
        looked.push(key);
        return key === 'loops.held:F12:g1:3' ? '!17' : null;
      },
    }).show('F12');
    expect(detail.breaker?.askKey).toBe('loops.held:F12:g1:3');
    expect(detail.breaker?.askId).toBe('!17');
    expect(looked).toEqual(['loops.held:F12:g1:3']);
  } finally {
    await r.w.host.stop();
  }
});
