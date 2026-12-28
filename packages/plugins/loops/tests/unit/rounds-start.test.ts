import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { FIXER_VERIFIER_GONE, RoundStartRequestSchema } from '../../contract/index.ts';
import { factsOf } from '../../daemon/lib/rounds/adapters.ts';
import { CONFIG, rig } from '../support/rounds-rig.ts';
import { facts } from '../support/rounds-facts.ts';

const REQUEST = { folder: '/work/lead', runtimes: CONFIG.runtimes, repo: CONFIG.repo, branch: CONFIG.branch };
const refusal = async (work: Promise<unknown>): Promise<ApiError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('putting a task on rounds', () => {
  test('the lead that holds a make task in work with an approved spec starts it, and the runner is kicked', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    const kicks: string[] = [];
    const row = await r.service(kicks).start({ kind: 'ferret', ferret: 'fy-lead' }, 'start-2', 'F12', REQUEST as never);
    expect(row.state).toBe('active');
    expect(row.lead).toBe('fy-lead');
    expect(kicks).toEqual(['kick']);
  });

  test('another ferret, a task it does not hold, or a lead named by a ferret is refused', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    r.fakes.leads.add('fy-other');
    expect(
      (await refusal(r.service().start({ kind: 'ferret', ferret: 'fy-other' }, 'a', 'F12', REQUEST as never))).status,
    ).toBe(403);
    expect(
      (
        await refusal(
          r
            .service()
            .start({ kind: 'ferret', ferret: 'fy-lead' }, 'b', 'F12', { ...REQUEST, lead: 'fy-other' } as never),
        )
      ).status,
    ).toBe(403);
    expect((await refusal(r.service().start({ kind: 'owner' }, 'c', 'F12', REQUEST as never))).message).toContain(
      '--lead',
    );
  });

  test('the owner names the lead and it must exist', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    expect(
      (await refusal(r.service().start({ kind: 'owner' }, 'a', 'F12', { ...REQUEST, lead: 'fy-ghost' } as never)))
        .status,
    ).toBe(422);
    const row = await r.service().start({ kind: 'owner' }, 'b', 'F12', { ...REQUEST, lead: 'fy-lead' } as never);
    expect(row.lead).toBe('fy-lead');
  });

  test.each([
    ['a task that is not a make task', { kind: 'act' }, 'rounds are for make tasks'],
    ['a task not in work', { stage: 'spec' }, 'rounds run in the work stage'],
    ['a spec with no approval', { specApproved: false }, 'check commands are run only for an approved spec'],
    ['a task with no triage', { size: undefined }, 'triage it before rounds'],
    ['a spec that cannot be read', { specMarkdown: '# nothing' }, 'Done when'],
  ])('%s is refused with the sentence that fixes it', async (_name, over, sentence) => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    r.fakes.task = facts(over as never);
    const refused = await refusal(
      r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'a', 'F12', REQUEST as never),
    );
    expect(refused.status).toBe(422);
    expect(refused.message).toContain(sentence);
  });

  test('rounds that run already are left alone, and a task with none starts', async () => {
    const r = await rig();
    const again = await r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'x', 'F12', REQUEST as never);
    expect(again.state).toBe('active');
    await r.w.db.exec('DELETE FROM round_runs');
    const kicks: string[] = [];
    const row = await r.service(kicks).start({ kind: 'ferret', ferret: 'fy-lead' }, 'z', 'F12', REQUEST as never);
    expect(row.state).toBe('active');
    expect(kicks).toEqual(['kick']);
  });

  test('the owner said "no loop" in their own words: a ferret starts no rounds, nothing is stored and nobody is woken; the owner may', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    const kicks: string[] = [];
    const lead = { kind: 'ferret', ferret: 'fy-lead' } as const;
    for (const [words, said] of [
      ['no loop for this one', ' (their words: "no loop for this one")'],
      ['', ''],
    ] as const) {
      r.fakes.noLoop = { words };
      const refused = await refusal(r.service(kicks).start(lead, 'a', 'F12', REQUEST as never));
      expect(refused.status).toBe(422);
      expect(refused.message).toBe(
        `the owner said no loop for F12${said}, so no rounds start: build it, run its checks and report. Only the owner starts one here`,
      );
    }
    expect(await r.run()).toBeUndefined();
    expect(kicks).toEqual([]);
    expect(r.fakes.started).toEqual([]);

    const row = await r.service(kicks).start({ kind: 'owner' }, 'b', 'F12', { ...REQUEST, lead: 'fy-lead' } as never);
    expect(row.state).toBe('active');
    expect(kicks).toEqual(['kick']);
    // Rounds that run already are left alone, whoever says it again.
    expect((await r.service().start(lead, 'c', 'F12', REQUEST as never)).state).toBe('active');
  });

  test('a Board that cannot be asked for that word starts nothing', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    r.fakes.noLoop = 'throws';
    const lead = { kind: 'ferret', ferret: 'fy-lead' } as const;
    expect((await refusal(r.service().start(lead, 'y', 'F12', REQUEST as never))).status).toBe(503);
    expect(await r.run()).toBeUndefined();
    r.fakes.noLoop = undefined;
    expect((await r.service().start(lead, 'z', 'F12', REQUEST as never)).state).toBe('active');
  });

  test('a missing task is a 404, and a halt or a folder outside the lead is refused', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    r.fakes.task = undefined;
    expect(
      (await refusal(r.service().start({ kind: 'owner' }, 'a', 'F12', { ...REQUEST, lead: 'fy-lead' } as never)))
        .status,
    ).toBe(404);
    r.fakes.task = facts();
    r.fakes.gateRefusal = 'all loops are halted';
    expect(
      (await refusal(r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'b', 'F12', REQUEST as never))).status,
    ).toBe(409);
    r.fakes.gateRefusal = undefined;
    r.fakes.commands.reaches = () => false;
    expect(
      (await refusal(r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'c', 'F12', REQUEST as never))).message,
    ).toContain('work folder');
  });

  test('the number of reviewers must be the number the task needs, and a spec that names CI checks needs its repository', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    r.fakes.task = facts({ size: 'medium' });
    const one = await refusal(r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'a', 'F12', REQUEST as never));
    expect(one.message).toContain('needs 2 reviewer(s)');
    r.fakes.task = facts();
    const bare = await refusal(
      r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'b', 'F12', {
        folder: '/work/lead',
        runtimes: CONFIG.runtimes,
      } as never),
    );
    expect(bare.message).toContain('--repo');
  });

  test('a task already on rounds is not started twice, and a finished one starts again', async () => {
    const r = await rig();
    r.fakes.leads.add('fy-other');
    // the same lead asking again changes nothing (one driver); another lead is told who has it
    const same = await r.service().start({ kind: 'owner' }, 'x', 'F12', { ...REQUEST, lead: 'fy-lead' } as never);
    expect(same.state).toBe('active');
    expect((await r.runs.active()).length).toBe(1);
    const other = await refusal(
      r.service().start({ kind: 'owner' }, 'z', 'F12', { ...REQUEST, lead: 'fy-other' } as never),
    );
    expect(other.status).toBe(409);
    await r.runner.stopRun((await r.run()) as never, 'enough');
    expect((await r.run())?.state).toBe('stopped');
    const restarted = await r.service().start({ kind: 'owner' }, 'y', 'F12', { ...REQUEST, lead: 'fy-lead' } as never);
    expect(restarted.state).toBe('active');
  });

  test('only the run’s lead or the owner stops it, and a stop ends live roles', async () => {
    const r = await rig();
    await r.ticks(2);
    expect((await refusal(r.service().stop({ kind: 'ferret', ferret: 'fy-other' }, 'F12', {}))).status).toBe(403);
    const stopped = await r.service().stop({ kind: 'ferret', ferret: 'fy-lead' }, 'F12', { reason: 'wrong approach' });
    expect(stopped.state).toBe('stopped');
    expect(stopped.reason).toBe('wrong approach');
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'builder'));
    expect((await refusal(r.service().show('F99'))).status).toBe(404);
  });
});

describe('the request words', () => {
  test('the refusal of the builder as reviewer names that runtime and says what to do', () => {
    const refused = RoundStartRequestSchema.safeParse({
      folder: '/work/x',
      runtimes: { builder: 'claude-work', reviewers: ['claude-work'] },
    });
    expect(refused.success).toBe(false);
    const message = refused.success ? '' : refused.error.issues.map(issue => issue.message).join('; ');
    expect(message).toContain('reviewer claude-work is also the builder (claude-work)');
    expect(message).toContain(
      'give --reviewer another runtime. `fy runtime ls` shows every runtime that is set up here',
    );
    expect(message).toContain('take one that is ready (`fy recommend` may leave one out)');
    expect(message).toContain('Only if that list has a single one, the owner adds a second in Settings > Runtimes.');
    // The words of a fixer's and a verifier's runtime are gone: a start that still sends them is refused by one sentence, nothing is written.
    for (const gone of ['fixer', 'verifier']) {
      const old = RoundStartRequestSchema.safeParse({
        folder: '/work/x',
        runtimes: { builder: 'claude-work', reviewers: ['claude-review'], [gone]: 'claude-other' },
      });
      const said = old.success ? '' : old.error.issues.map(issue => issue.message).join('; ');
      expect(old.success).toBe(false);
      expect(said).toBe(FIXER_VERIFIER_GONE);
    }
  });

  test('two reviewers must be two runtimes, and none may be the builder’s', () => {
    const base = { folder: '/work/x', runtimes: { builder: 'a', reviewers: ['b', 'b'] } };
    expect(RoundStartRequestSchema.safeParse(base).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ ...base, runtimes: { builder: 'a', reviewers: ['a'] } }).success).toBe(
      false,
    );
    expect(
      RoundStartRequestSchema.safeParse({ ...base, runtimes: { builder: 'a', reviewers: ['b', 'c'] } }).success,
    ).toBe(true);
  });

  test('the folder is an absolute path with no `..`, and a repository needs its branch', () => {
    const runtimes = { builder: 'a', reviewers: ['b'] };
    expect(RoundStartRequestSchema.safeParse({ folder: 'relative', runtimes }).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ folder: '/a/../b', runtimes }).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ folder: '/a\nb', runtimes }).success).toBe(false);
    expect(RoundStartRequestSchema.safeParse({ folder: '/a', runtimes, repo: { owner: 'o', name: 'r' } }).success).toBe(
      false,
    );
    expect(RoundStartRequestSchema.safeParse({ folder: '/a', runtimes, extra: 1 }).success).toBe(false);
  });
});

describe('what the runner reads of a task', () => {
  test('factsOf flattens the work block and nothing else', () => {
    const view = {
      id: 'F12',
      projectId: 'unfiled',
      assignee: null,
      owner: 'fy-lead',
      links: { prs: [{ url: 'https://github.com/o/r/pull/1' }] },
      work: {
        kind: 'make',
        stage: 'work',
        deadline: '2026-12-20T00:00:00.000Z',
        spec: { version: 1, bytes: 3, markdown: 'abc', approved: { via: 'none', at: 'x' } },
        triage: {
          size: 'small',
          risk: { level: 'low', tags: ['security', 'money'] },
          performance: { params: ['latency'], mode: 'felt' },
        },
      },
    };
    const read = factsOf(view as never);
    expect(read).toMatchObject({
      task: 'F12',
      stage: 'work',
      kind: 'make',
      size: 'small',
      risk: 'low',
      holder: 'fy-lead',
      specApproved: true,
    });
    expect(read.reviewTags).toEqual(['security']);
    expect(read.deadlineMs).toBe(Date.parse('2026-12-20T00:00:00.000Z'));
    expect(read.performance).toEqual({ params: ['latency'], mode: 'felt' });
  });
});

describe('the pull requests the runner reads of a task', () => {
  const link = (url: string, over: object = {}) => ({
    url,
    repo: /github\.com\/([^/]+\/[^/]+)\//u.exec(url)?.[1],
    state: 'open',
    headRefName: 'work/x',
    mergedAt: null,
    ...over,
  });
  const view = (prs: object[]) => ({
    id: 'F12',
    projectId: 'unfiled',
    owner: 'fy-lead',
    links: { prs },
    work: { kind: 'make', stage: 'work', spec: { version: 2, bytes: 3, markdown: 'abc' } },
  });

  test('every live PR is handed over with its repository and branch, none is chosen here', () => {
    const read = factsOf(
      view([
        link('https://github.com/o/other/pull/8', { specVersion: 2 }),
        link('https://github.com/o/r/pull/9', { specVersion: 2, changesRevision: 'a'.repeat(40) }),
      ]) as never,
    );
    expect(read.prs).toEqual([
      {
        url: 'https://github.com/o/other/pull/8',
        repo: 'o/other',
        state: 'open',
        headRef: 'work/x',
        revision: undefined,
      },
      { url: 'https://github.com/o/r/pull/9', repo: 'o/r', state: 'open', headRef: 'work/x', revision: 'a'.repeat(40) },
    ]);
  });

  test('a PR of a replaced spec version is history, not one of them', () => {
    const read = factsOf(
      view([
        link('https://github.com/o/r/pull/3', { specVersion: 1 }),
        link('https://github.com/o/r/pull/9', { specVersion: 2 }),
      ]) as never,
    );
    expect(read.prs.map(each => each.url)).toEqual(['https://github.com/o/r/pull/9']);
  });

  test('the spec identity binds the Board version and the text: a same-text replacement is a different spec', () => {
    const view = (version: number, markdown: string) => ({
      id: 'F12',
      projectId: 'unfiled',
      links: { prs: [] },
      work: {
        kind: 'make',
        stage: 'work',
        spec: { version, bytes: markdown.length, markdown, approved: { via: 'none', at: 'x' } },
      },
    });
    const digest = (version: number, markdown: string) => factsOf(view(version, markdown) as never).specDigest;
    expect(digest(1, 'abc')).toBe(digest(1, 'abc'));
    expect(digest(2, 'abc')).not.toBe(digest(1, 'abc'));
    expect(digest(1, 'abd')).not.toBe(digest(1, 'abc'));
    expect(digest(1, 'abc')).toStartWith('1:');
    expect(
      factsOf({ id: 'F12', projectId: 'unfiled', links: { prs: [] }, work: undefined } as never).specDigest,
    ).toBeUndefined();
  });
});

describe('two reviewers are of different makers (GPT 12: the model’s maker rule)', () => {
  const high = { size: 'medium' as const, risk: 'high' as const };
  const start = async (reviewers: string[], setup?: (fakes: Awaited<ReturnType<typeof rig>>['fakes']) => void) => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts(high);
      setup?.(fakes);
    });
    await r.w.db.exec('DELETE FROM round_runs');
    return await r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'a', 'F12', {
      ...REQUEST,
      runtimes: { builder: 'claude-build', reviewers },
    } as never);
  };

  test('two distinct runtime names that both resolve to one maker are refused, naming the maker', async () => {
    const error = await refusal(start(['codex-review', 'codex-review-b']));
    expect(error.status).toBe(422);
    expect(error.message).toContain('different makers');
    expect(error.message).toContain('both made by openai');
  });

  test('runtimes of two makers start; a runtime nobody can name a maker for is refused', async () => {
    const row = await start(['codex-review', 'opus-review']);
    expect(row.state).toBe('active');
    const unknown = await refusal(start(['codex-review', 'mystery-runtime']));
    expect(unknown.message).toContain('mystery-runtime is not known');
  });
});
