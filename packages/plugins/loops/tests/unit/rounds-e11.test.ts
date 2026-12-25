import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { err } from '@ferretry/std';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { RunsService, type RunsServiceDeps } from '../../daemon/lib/rounds/runs-service.ts';
import { LoopsStoreError } from '../../daemon/lib/store.ts';
import { HEAD_A, HEAD_B, HEAD_C, SPEC, digestOf, facts } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const CODE_READING = {
  ...NEED,
  text: 'a blank name may write a row',
  evidence: [{ kind: 'code-reading', detail: 'looks off' }],
};
const green = (r: Rig, sha: string): void => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha, status: 'pass' }] };
};
const VERIFIER = 'verify-fnd-1';

/** The authority and the verbs a ferret reaches over HTTP, over the same store the runner reads. */
const verbs = (r: Rig) =>
  new RoundsService({
    nowMs: () => Date.now(),
    store: r.rounds,
    authority: new RoundAuthority({
      roleOf: (task, round, ferret) => r.rounds.roleOf(task, round, ferret),
      parentOf: async () => 'fy-lead',
      issueOf: (task, finding) => r.rounds.findingIssue(task, finding),
    }),
  });

const PROOF = {
  issue: 'iss-1',
  lens: 'rules' as const,
  severity: 'high' as const,
  text: 'a blank name writes a row',
  evidence: [{ kind: 'test' as const, detail: 'blank.test.ts: writes a row' }],
  outsideDiff: false,
};

/** A fresh rig on a code-reading finding with its verifier started and live. */
async function withVerifier(setup?: (r: Rig) => void) {
  const r = await rig();
  setup?.(r);
  green(r, HEAD_A);
  const reviewer = await toReviewing(r, HEAD_A);
  await review(r, reviewer, 1, HEAD_A, 'ready', [CODE_READING]);
  await r.ticks(1);
  return { r, reviewer };
}

describe('the verify queue', () => {
  test('a code-reading finding gets a fresh verifier on the first reviewer’s runtime, and nothing is judged while it runs', async () => {
    const { r } = await withVerifier();
    const started = r.fakes.started.at(-1);
    expect(started?.requestId).toBe('round:F12:1:verify-fnd-1');
    expect(started?.runtime).toBe('codex-review');
    expect(started?.prompt).toContain('--issue iss-1');
    expect((await r.rounds.roles('F12', 1)).map(role => role.role).sort()).toEqual(['builder', 'reviewer', 'verifier']);
    await r.ticks(3);
    expect((await r.round())?.state).toBe('reviewing');
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.started.filter(each => each.requestId.includes('verify'))).toHaveLength(1);
  });

  test('a verifier that proves it sends a finding on ITS issue; the need then blocks and the next round fixes it', async () => {
    const { r } = await withVerifier();
    const verifier = r.fakes.ferretOf(1, VERIFIER);
    const answer = await verbs(r).submitFindings({ kind: 'ferret', ferret: verifier }, 'req-1', 'F12', {
      sha: HEAD_A,
      findings: [PROOF],
    });
    expect(answer.findings).toHaveLength(1);
    r.fakes.end(verifier);
    await r.ticks(3); // judging, judged, the next round opens
    expect((await r.round(1))?.state).toBe('closed');
    expect((await r.run())?.state).toBe('active');
    await r.ticks(1);
    expect(r.fakes.started.at(-1)?.requestId).toBe('round:F12:2:fixer');
    expect(r.fakes.started.at(-1)?.prompt).toContain('a blank name writes a row');
  });

  test('a verifier that cannot prove it ends: the finding stays a note and the round passes, saying so', async () => {
    const { r } = await withVerifier();
    r.fakes.end(r.fakes.ferretOf(1, VERIFIER));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.sent.find(each => each.sendId === 'round:F12:g1:1:pass')?.message).toContain(
      '1 finding(s) were code reading only and a verifier could not turn them into a test or an input',
    );
  });

  test('a verifier past its time is asked to stop and counts as done', async () => {
    const { r } = await withVerifier();
    const verifier = r.fakes.ferretOf(1, VERIFIER);
    r.fakes.advance(31 * 60_000);
    await r.ticks(3);
    expect(r.fakes.stopped).toContain(verifier);
    expect((await r.run())?.state).toBe('passed');
  });

  test('with no limit named by the project a verifier has its own 45 minutes: alive at 44, stopped at 46', async () => {
    const { r } = await withVerifier(rg => {
      rg.fakes.roleMs = Number.POSITIVE_INFINITY;
    });
    const verifier = r.fakes.ferretOf(1, VERIFIER);
    r.fakes.advance(44 * 60_000);
    await r.ticks(1);
    expect(r.fakes.stopped).not.toContain(verifier);
    r.fakes.advance(2 * 60_000);
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(verifier);
  });

  test('a verifier that cannot start waits, the lead is told, and it is launched again as it was saved', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [CODE_READING]);
    r.fakes.startRefusal = 'no such runtime';
    await r.ticks(3);
    expect((await r.round())?.state).toBe('reviewing');
    expect(r.fakes.notes.join(' ')).toContain('the verifier could not start: no such runtime');
    r.fakes.startRefusal = undefined;
    await r.ticks(1);
    expect(r.fakes.ferretOf(1, VERIFIER)).toBeDefined();
    r.fakes.end(r.fakes.ferretOf(1, VERIFIER));
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('an unfinished verify met while judging is a pending review: the round waits, says so, and still passes once it is over', async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1);
    expect((await r.round())?.state).toBe('judging');
    await r.w.db.exec(
      `INSERT INTO round_starts (task, round, slot, visit, generation, role, request_id, runtime, title, prompt, base_sha, ferret, created_at)
         VALUES ('F12', 1, 'verify:fnd-9', 1, 1, 'verifier', 'x', 'rt', 't', 'p', ?, NULL, 1)`,
      [HEAD_A],
    );
    await r.ticks(2);
    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.notes.join(' ')).toContain('verification is not finished: verifier:fnd-9');
    await r.w.db.exec("UPDATE round_starts SET ferret = 'fy-gone' WHERE slot = 'verify:fnd-9'");
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a head that moved while a verifier ran is a new visit, and the finding is verified afresh on the new head', async () => {
    const { r, reviewer } = await withVerifier();
    r.fakes.head = { ok: true, value: HEAD_B };
    green(r, HEAD_B);
    await r.ticks(1); // moveHead: visit 2
    expect((await r.round())?.visit).toBe(2);
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(1);
    expect(r.fakes.started.at(-1)?.requestId).toBe('round:F12:1:verify-fnd-1:v2');
  });
});

describe('who may speak as a verifier', () => {
  test('only on the issue it was started for, and never a verdict', async () => {
    const { r } = await withVerifier();
    const verifier = { kind: 'ferret' as const, ferret: r.fakes.ferretOf(1, VERIFIER) };
    const service = verbs(r);
    const refusal = async (work: Promise<unknown>): Promise<number | undefined> =>
      await work.then(
        () => undefined,
        error => (error as ApiError).status,
      );
    expect(
      await refusal(
        service.submitFindings(verifier, 'a', 'F12', { sha: HEAD_A, findings: [{ ...PROOF, issue: 'iss-9' }] }),
      ),
    ).toBe(403);
    const { issue: _issue, ...noIssue } = PROOF;
    expect(await refusal(service.submitFindings(verifier, 'b', 'F12', { sha: HEAD_A, findings: [noIssue] }))).toBe(403);
    expect(await refusal(service.submitVerdict(verifier, 'c', 'F12', { sha: HEAD_A, verdict: 'ready' }))).toBe(403);
    expect(
      await refusal(
        service.submitFindings({ kind: 'ferret', ferret: 'fy-nobody' }, 'd', 'F12', { sha: HEAD_A, findings: [PROOF] }),
      ),
    ).toBe(403);
    expect(
      await refusal(service.submitFindings({ kind: 'owner' }, 'e', 'F12', { sha: HEAD_A, findings: [PROOF] })),
    ).toBe(403);
  });

  test('the authority needs a verifier role, its seat, the right lead and a finding that exists', async () => {
    const roles = new Map<string, Record<string, unknown>>();
    const role = (over: Record<string, unknown>) => ({
      task: 'F12',
      round: 1,
      ferret: 'fy-v',
      role: 'verifier',
      lead: 'fy-lead',
      startedAt: 1,
      slot: 'verify:fnd-1',
      ...over,
    });
    const parent = new Map([['fy-v', 'fy-lead']]);
    const authority = new RoundAuthority({
      roleOf: async (_task, _round, ferret) => roles.get(ferret) as never,
      parentOf: async ferret => parent.get(ferret),
      issueOf: async (_task, finding) => (finding === 'fnd-1' ? 'iss-1' : undefined),
    });
    const ask = async (ferret = 'fy-v') => await authority.mayVerify({ kind: 'ferret', ferret }, 'F12', 1);
    expect(await authority.mayVerify({ kind: 'owner' }, 'F12', 1)).toEqual({ allowed: false });
    expect(await ask()).toEqual({ allowed: false });
    roles.set('fy-v', role({}));
    expect(await ask()).toEqual({ allowed: true, issue: 'iss-1' });
    roles.set('fy-v', role({ role: 'reviewer' }));
    expect((await ask()).allowed).toBe(false);
    roles.set('fy-v', role({ slot: 'reviewer-0' }));
    expect((await ask()).allowed).toBe(false);
    roles.set('fy-v', role({ slot: undefined }));
    expect((await ask()).allowed).toBe(false);
    roles.set('fy-v', role({ lead: 'fy-other' }));
    expect((await ask()).allowed).toBe(false);
    roles.set('fy-v', role({ slot: 'verify:fnd-7' }));
    expect((await ask()).allowed).toBe(false);
  });

  test('the store reads a finding’s issue and the latest finding of an issue, for its own task only', async () => {
    const { r } = await withVerifier();
    expect(await r.rounds.findingIssue('F12', 'fnd-1')).toBe('iss-1');
    expect(await r.rounds.findingIssue('F99', 'fnd-1')).toBeUndefined();
    expect(await r.rounds.latestFindingOf('F12', 'iss-1')).toBe('fnd-1');
    expect(await r.rounds.latestFindingOf('F12', 'iss-8')).toBeUndefined();
  });
});

const QUICK_SPEC = `${SPEC}\n## Quick fix\n\n- run: bun run fmt\n`;
const withQuickFix = async (setup?: (r: Rig) => void) => {
  const r = await rig(undefined, fakes => {
    fakes.task = facts({ specMarkdown: QUICK_SPEC, specDigest: digestOf(QUICK_SPEC) });
    fakes.commandResults.set('bun test packages/x', { exitCode: 1, timedOut: false, tail: 'format' });
  });
  setup?.(r);
  green(r, HEAD_A);
  const reviewer = await toReviewing(r, HEAD_A);
  await review(r, reviewer, 1, HEAD_A, 'ready');
  return { r, reviewer };
};

describe('the quick fix', () => {
  test('a failed command with tools in the spec starts one fresh fixer, once, that runs only those tools', async () => {
    const { r } = await withQuickFix();
    await r.ticks(1);
    const started = r.fakes.started.at(-1);
    expect(started?.requestId).toBe('round:F12:1:quick-fix');
    expect(started?.runtime).toBe('claude-build');
    expect(started?.prompt).toContain('- bun run fmt');
    expect(started?.prompt).toContain('local:bun test packages/x');
    expect((await r.rounds.roles('F12', 1)).map(role => role.role).sort()).toEqual(['builder', 'fixer', 'reviewer']);
    await r.ticks(2);
    expect((await r.round())?.state).toBe('reviewing');
    expect(r.fakes.started.filter(each => each.requestId.endsWith('quick-fix'))).toHaveLength(1);
  });

  test('its push moves the head: verdicts are void, the checks run again, and it does not run a second time', async () => {
    const { r, reviewer } = await withQuickFix();
    await r.ticks(1);
    r.fakes.end(r.fakes.ferretOf(1, 'quick-fix'));
    r.fakes.head = { ok: true, value: HEAD_B };
    r.fakes.commandResults.clear();
    green(r, HEAD_B);
    await r.ticks(1); // the head moved
    expect((await r.round())?.headSha).toBe(HEAD_B);
    expect((await r.round())?.visit).toBe(2);
    expect(r.fakes.sent.some(each => each.ferret === reviewer && each.message.includes(HEAD_B))).toBe(true);
    await review(r, reviewer, 1, HEAD_B, 'ready');
    await r.ticks(3);
    expect(r.fakes.started.filter(each => each.requestId.endsWith('quick-fix'))).toHaveLength(1);
    expect((await r.run())?.state).toBe('passed');
  });

  test('a quick fix that changed nothing leaves the verdicts standing', async () => {
    const { r } = await withQuickFix();
    await r.ticks(1);
    r.fakes.end(r.fakes.ferretOf(1, 'quick-fix'));
    await r.ticks(1);
    expect((await r.round())?.state).toBe('judging');
  });

  test('one that outlives its time is asked to stop and the round goes on to the judge', async () => {
    const { r } = await withQuickFix();
    await r.ticks(1);
    r.fakes.advance(31 * 60_000);
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'quick-fix'));
    expect((await r.round())?.state).toBe('judging');
  });

  test('with no limit named by the project a quick fixer has its own 90 minutes: alive at 89, stopped at 91', async () => {
    const { r } = await withQuickFix(rg => {
      rg.fakes.roleMs = Number.POSITIVE_INFINITY;
    });
    await r.ticks(1);
    const fixer = r.fakes.ferretOf(1, 'quick-fix');
    r.fakes.advance(89 * 60_000);
    await r.ticks(1);
    expect(r.fakes.stopped).not.toContain(fixer);
    r.fakes.advance(2 * 60_000);
    await r.ticks(1);
    expect(r.fakes.stopped).toContain(fixer);
  });

  test('one that could not start is launched again as it was saved', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ specMarkdown: QUICK_SPEC, specDigest: digestOf(QUICK_SPEC) });
      fakes.commandResults.set('bun test packages/x', { exitCode: 1, timedOut: false, tail: '' });
    });
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    r.fakes.startRefusal = 'busy';
    await r.ticks(2);
    expect(r.fakes.notes.join(' ')).toContain('the fixer could not start: busy');
    r.fakes.startRefusal = undefined;
    await r.ticks(1);
    expect(r.fakes.ferretOf(1, 'quick-fix')).toBeDefined();
  });

  test('a spec with no tools, or nothing to fix, starts none', async () => {
    const plain = await rig(undefined, fakes => {
      fakes.commandResults.set('bun test packages/x', { exitCode: 1, timedOut: false, tail: '' });
    });
    green(plain, HEAD_A);
    const reviewer = await toReviewing(plain, HEAD_A);
    await review(plain, reviewer, 1, HEAD_A, 'ready');
    await plain.ticks(2);
    expect(plain.fakes.started.some(each => each.requestId.endsWith('quick-fix'))).toBe(false);
    const clean = await rig(undefined, fakes => {
      fakes.task = facts({ specMarkdown: QUICK_SPEC, specDigest: digestOf(QUICK_SPEC) });
    });
    green(clean, HEAD_A);
    const second = await toReviewing(clean, HEAD_A);
    await review(clean, second, 1, HEAD_A, 'ready');
    await clean.ticks(2);
    expect(clean.fakes.started.some(each => each.requestId.endsWith('quick-fix'))).toBe(false);
  });
});

/** Three rounds that each leave the same need open: the breaker trips on the third. */
async function tripped(over: (r: Rig) => void = () => undefined) {
  const r = await rig();
  over(r);
  const heads = [HEAD_A, HEAD_B, HEAD_C];
  for (let n = 1; n <= 3; n += 1) {
    const head = heads[n - 1] as string;
    green(r, head);
    const reviewer = await toReviewing(r, head, n);
    await review(r, reviewer, n, head, 'blocked', [n === 1 ? NEED : { ...NEED, issue: 'iss-1' }]);
    await r.ticks(2);
  }
  await r.ticks(2);
  return r;
}

describe('a breaker trip', () => {
  test('stalls the task, raises no Inbox item, tells the lead with the three choices, notes once; again is a no-op', async () => {
    const r = await tripped();
    expect((await r.run())?.state).toBe('tripped');
    expect(r.fakes.staged).toHaveLength(1);
    expect(r.fakes.staged[0]).toMatchObject({ task: 'F12', stage: 'stalled' });
    expect(r.fakes.staged[0]?.reason).toContain('same-needs-open');
    expect(r.fakes.staged.map(each => each.ask)).toEqual(['loops.trip:F12:g1:3']);
    const told = r.fakes.sent.find(each => each.sendId.endsWith(':trip'));
    expect(told?.message).toContain('F12 is now stalled');
    expect(told?.message).toContain('one item on his agenda with three choices (More rounds | New spec | Drop it)');
    expect(told?.message).not.toContain('split');
    expect(r.fakes.notes).toHaveLength(1);
    await r.ticks(3);
    expect(r.fakes.staged).toHaveLength(1);
    expect(r.fakes.notes).toHaveLength(1);
    expect(r.fakes.sent.filter(each => each.sendId.endsWith(':trip'))).toHaveLength(1);
  });

  test('a Board that cannot move the task is said, and the lead is told to move it', async () => {
    const r = await tripped(rig => {
      rig.fakes.stageResult = { moved: false, reason: 'the Board refused: its deadline has passed' };
    });
    expect(r.fakes.sent.find(each => each.sendId.endsWith(':trip'))?.message).toContain(
      'F12 was NOT moved to stalled (the Board refused: its deadline has passed): move it yourself',
    );
  });

  test('the deadline FAILS the task and the lead is told so', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ deadlineMs: 1_000_000 + 60_000 });
    });
    await r.ticks(2);
    r.fakes.advance(2 * 60_000);
    await r.ticks(2);
    expect((await r.run())?.state).toBe('tripped');
    expect(r.fakes.staged[0]).toMatchObject({ task: 'F12', stage: 'failed' });
    expect(r.fakes.staged[0]?.reason).toContain('deadline-passed');
    expect(r.fakes.staged[0]?.reason).toContain('The deadline has passed.');
    expect(r.fakes.sent.at(-1)?.message).toContain('F12 is now failed');
  });
});

describe('fy round rule', () => {
  const needed = async () => {
    const r = await rig();
    green(r, HEAD_A);
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [NEED]);
    return r;
  };
  const status = async (work: Promise<unknown>): Promise<number | undefined> =>
    await work.then(
      () => undefined,
      error => (error as ApiError).status,
    );

  test('the lead rules a disputed need: it is locked, no longer blocks, and the round passes', async () => {
    const r = await needed();
    const ruling = await r.service().rule({ kind: 'ferret', ferret: 'fy-lead' }, 'rule-1', 'F12', {
      issue: 'iss-1',
      reason: 'out of scope for this task',
      given: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
    });
    expect(ruling).toMatchObject({ round: 1, ruledBy: 'fy-lead', reason: 'out of scope for this task' });
    expect(ruling.finding.issue).toBe('iss-1');
    expect(await r.rounds.rulings('F12')).toHaveLength(1);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
  });

  test('the owner may rule too; a helper or another ferret never', async () => {
    const r = await needed();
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
    const r = await needed();
    const lead = { kind: 'ferret' as const, ferret: 'fy-lead' };
    expect(await status(r.service().rule(lead, 'a', 'F99', { issue: 'iss-1', reason: 'r' }))).toBe(404);
    expect(await status(r.service().rule(lead, 'b', 'F12', { issue: 'iss-8', reason: 'r' }))).toBe(404);
    await r.service().rule(lead, 'same', 'F12', { issue: 'iss-1', reason: 'first' });
    expect(await status(r.service().rule(lead, 'same', 'F12', { issue: 'iss-1', reason: 'second' }))).toBe(409);
  });

  test('a store that refuses, fails or has no round is told as it is', async () => {
    const r = await needed();
    const lead = { kind: 'ferret' as const, ferret: 'fy-lead' };
    const service = (stub: Partial<RunsServiceDeps['rounds']>) =>
      new RunsService({
        runs: r.runs,
        rounds: {
          addRuling: r.rounds.addRuling.bind(r.rounds),
          latestFindingOf: r.rounds.latestFindingOf.bind(r.rounds),
          latestRoundMeta: r.rounds.latestRoundMeta.bind(r.rounds),
          ...stub,
        },
        board: r.fakes.board,
        ferrets: r.fakes.ferrets,
        limits: r.fakes.limits,
        commands: r.fakes.commands,
        makers: r.fakes.makers,
        runner: r.runner,
        nowMs: () => r.fakes.now,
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
    const { world } = await import('../support/world.ts');
    const w = await world();
    expect(
      (await w.host.request('POST', '/v1/rounds/F12/rule', { body: { issue: 'iss-1', reason: 'r' } })).status,
    ).toBe(404);
    expect(
      (await w.host.request('POST', '/v1/rounds/F12/rule', { body: { issue: 'iss-1', reason: 'r', extra: 1 } })).status,
    ).toBe(400);
    expect((await w.host.request('POST', '/v1/rounds/F12/rule', { body: { issue: 'iss-1' } })).status).toBe(400);
    await w.host.stop();
  });
});
