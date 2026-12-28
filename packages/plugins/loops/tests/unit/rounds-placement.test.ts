/**
 * WHERE THE PASSED WORK LIVES. The real wish told the owner "on the local main branch, nothing pushed" while the work lay pushed on its
 * branch: the lead was told only "Rounds passed ... on <sha>" and guessed with `git log`. Now the pass names the branch the builder
 * linked, says whether a remote holds the commit and says when the main branch does not have it yet; whatever git cannot answer is left
 * out. `fy round show` says the same.
 */
import { describe, expect, test } from 'bun:test';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { HEAD_A, facts, pr } from '../support/rounds-facts.ts';
import { CONFIG, review, rig, toReviewing, type Rig } from '../support/rounds-rig.ts';
import { renderRound } from '../../../rounds/cli/lib/round-render.ts';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { readPlacement } from '../../daemon/lib/rounds/placement.ts';
import { gitAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { LEAD_MESSAGE_MAX, forLead, passWords, placementWords } from '../../daemon/lib/rounds/lead-words.ts';
import type { RoundsAnswer } from '../../contract/index.ts';

const SHA = '3c9d7e5a1b2f4096a8d7c6b5e4f3a2910b8c7d6e';
const BRANCH = 'cache-warmup-reader';

const green = (head: string) => ({
  kind: 'read' as const,
  checks: [{ name: 'lint', sha: head, status: 'pass' as const }],
});
const toLead = (r: Rig): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);

describe('the words about where the work lives', () => {
  test('the branch, pushed or not, and main: only what git said', () => {
    expect(placementWords({ branch: BRANCH, pushed: true, mainHas: false })).toBe(
      `On branch ${BRANCH} (pushed). Main does not have it yet.`,
    );
    expect(placementWords({ branch: BRANCH, pushed: false, mainHas: false })).toBe(
      `On branch ${BRANCH} (not pushed from here). Main does not have it yet.`,
    );
    expect(placementWords({ branch: BRANCH, pushed: true, mainHas: true })).toBe(
      `On branch ${BRANCH} (pushed). Main has it.`,
    );
    expect(placementWords({ pushed: true, mainHas: false })).toBe('The commit is pushed. Main does not have it yet.');
  });

  test('a fact git could not answer is not said: nothing known says nothing', () => {
    expect(placementWords(undefined)).toBe('');
    expect(placementWords({})).toBe('');
    expect(placementWords({ branch: BRANCH })).toBe(`On branch ${BRANCH}.`);
    expect(placementWords({ branch: BRANCH, mainHas: false })).toBe(`On branch ${BRANCH}. Main does not have it yet.`);
    expect(placementWords({ branch: BRANCH, pushed: undefined, mainHas: undefined })).not.toMatch(/pushed|Main/u);
  });

  test('a branch name too long to tell whole is left out, never cut', () => {
    const long = `feature/${'a-very-long-name-'.repeat(8)}end`;
    const words = placementWords({ branch: long, pushed: true, mainHas: false });
    expect(words).not.toContain('feature');
    expect(words).toBe('The commit is pushed. Main does not have it yet.');
    expect(placementWords({ branch: long, pushed: true, mainHas: false }, true)).toBe(words);
  });

  test('the passed message tells the lead where the work is, and stays within 300 characters', () => {
    const text = forLead(
      'F1',
      passWords({
        task: 'F1',
        sha: SHA,
        moved: true,
        pr: null,
        prLinks: 0,
        notes: 0,
        placed: { branch: BRANCH, pushed: true, mainHas: false },
      }),
    );
    expect(text).toContain(`On branch ${BRANCH} (pushed). Main does not have it yet.`);
    expect(text).toContain('No pull request is linked.');
    expect(text).toContain('Merge only this commit');
    expect(text.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
  });

  test('the longest case (long task, long reason, long branch, notes, a pull request) is at most 300 characters and the address is whole', () => {
    const task = 'F123456789';
    const pr = 'https://github.com/an-organisation-with-a-long-name/a-repository-with-an-even-longer-name/pull/12345';
    for (const branch of [BRANCH, 'x'.repeat(60), 'x'.repeat(61), undefined]) {
      for (const link of [pr, null]) {
        const text = forLead(
          task,
          passWords({
            task,
            sha: SHA,
            moved: false,
            reason: 'a reason that goes on and on '.repeat(10),
            pr: link,
            prLinks: link === null ? 3 : 1,
            notes: 99,
            placed: { branch, pushed: false, mainHas: false },
          }),
        );
        expect(text.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
        // What the lead must not guess survives every squeeze: the commit is not pushed and main has none of it.
        expect(text).toContain('not pushed from here');
        expect(text).toContain('Main does not have it yet.');
        if (link !== null) expect(text.includes(pr) || text.includes(`fy round show ${task}`)).toBe(true);
        expect(text.includes('github.com') ? text.includes(pr) : true).toBe(true);
      }
    }
  });

  test('with no placement the message is the one it always was', () => {
    const base = { task: 'F1', sha: SHA, moved: true, pr: null, prLinks: 0, notes: 2 } as const;
    expect(passWords({ ...base, placed: undefined })).toBe(passWords(base));
    expect(passWords({ ...base, placed: {} })).toBe(passWords(base));
  });
});

describe('the pass reads where the work lives from git when it is told', () => {
  const passRig = async (placed: { pushed?: boolean; mainHas?: boolean } | undefined, branch: string | undefined) => {
    const r = await rig();
    r.fakes.task = facts({ branch });
    // The runner holds the fake git object itself: its method is replaced, not the object.
    if (placed !== undefined) r.fakes.git.placed = async () => placed;
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    return r;
  };

  test('the branch the builder linked, pushed, and main does not have it: the lead is told, and so is the task note', async () => {
    const r = await passRig({ pushed: true, mainHas: false }, BRANCH);
    expect((await r.run())?.state).toBe('passed');
    const told = toLead(r).filter(message => message.includes('Rounds passed'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`On branch ${BRANCH} (pushed). Main does not have it yet.`);
    expect(told[0]?.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    expect(r.fakes.notes.filter(note => note.includes(`On branch ${BRANCH}`))).toHaveLength(1);
  });

  test('a branch nobody linked falls back to the branch the run was started with', async () => {
    const r = await passRig({ pushed: false, mainHas: false }, undefined);
    const told = toLead(r).find(message => message.includes('Rounds passed')) ?? '';
    expect(told).toContain('On branch work/x (not pushed from here). Main does not have it yet.');
  });

  test('a git that cannot say (or none) leaves it out: nothing is guessed', async () => {
    const none = await passRig(undefined, undefined);
    const told = toLead(none).find(message => message.includes('Rounds passed')) ?? '';
    expect(told).toContain('On branch work/x.');
    expect(told).not.toMatch(/pushed|Main does not|Main has/u);
    const empty = await passRig({}, BRANCH);
    expect(toLead(empty).find(message => message.includes('Rounds passed'))).toContain(`On branch ${BRANCH}.`);
  });

  test('a git that throws never stops the pass', async () => {
    const r = await rig();
    r.fakes.git.placed = async () => {
      throw new Error('git is not here');
    };
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(toLead(r).filter(message => message.includes('Rounds passed'))).toHaveLength(1);
  });
});

describe('what git says of a commit', () => {
  const SHA40 = 'a'.repeat(40);
  const root = { resolve: (p: string) => ({ ok: true as const, value: p === '' ? '/work/lead' : `/work/lead/${p}` }) };
  /** A git that answers by its command: `answers` maps the first words of the command to its exit code and output. */
  const gitOf = (answers: Record<string, { exitCode: number; stdout?: string }>) => {
    const asked: string[] = [];
    const adapter = gitAdapter({
      spawn: {
        run: async (_program: string, args: readonly string[]) => {
          const key =
            args.slice(0, 2).join(' ') === 'rev-parse --verify' ? `rev-parse ${args.at(-1)}` : (args[0] ?? '');
          asked.push(args.join(' '));
          const answer = answers[key] ?? answers[args[0] ?? ''] ?? { exitCode: 128 };
          return { signal: null, stdout: answer.stdout ?? '', stderr: '', exitCode: answer.exitCode };
        },
      } as unknown as SpawnPort,
      work: () => root as never,
    });
    return { adapter, asked };
  };

  test('a remote branch holds the commit and main does not: pushed, and main does not have it', async () => {
    const { adapter } = gitOf({
      'for-each-ref': { exitCode: 0, stdout: 'refs/remotes/origin/cache-warmup-reader\n' },
      'rev-parse refs/remotes/origin/main^{commit}': { exitCode: 0 },
      'merge-base': { exitCode: 1 },
    });
    expect(await adapter.placed?.('fy-lead', '/work/lead', SHA40)).toEqual({ pushed: true, mainHas: false });
  });

  test('no remote branch holds it: not pushed; main holds it: main has it (local or remote, either one)', async () => {
    const { adapter } = gitOf({
      'for-each-ref': { exitCode: 0, stdout: '' },
      'rev-parse refs/heads/main^{commit}': { exitCode: 0 },
      'merge-base': { exitCode: 0 },
    });
    expect(await adapter.placed?.('fy-lead', '/work/lead', SHA40)).toEqual({ pushed: false, mainHas: true });
  });

  test('a read that fails leaves its fact out: no main branch to look in, no remote read', async () => {
    const { adapter } = gitOf({ 'for-each-ref': { exitCode: 128 } });
    expect(await adapter.placed?.('fy-lead', '/work/lead', SHA40)).toEqual({});
    const { adapter: unsure } = gitOf({
      'for-each-ref': { exitCode: 0, stdout: 'x\n' },
      'rev-parse refs/remotes/origin/main^{commit}': { exitCode: 0 },
      'merge-base': { exitCode: 128 },
    });
    expect(await unsure.placed?.('fy-lead', '/work/lead', SHA40)).toEqual({ pushed: true });
  });

  test('a folder outside the lead’s root, or a word that is no commit, asks git nothing', async () => {
    const { adapter, asked } = gitOf({});
    expect(await adapter.placed?.('fy-lead', '/etc', SHA40)).toEqual({});
    expect(await adapter.placed?.('fy-lead', '/work/lead', '--upload-pack=x')).toEqual({});
    expect(asked).toEqual([]);
  });
});

describe('fy round show says the same', () => {
  const answer = (placed: string | undefined): RoundsAnswer => ({
    task: 'F1',
    rounds: [1],
    round: {
      n: 1,
      headSha: SHA,
      state: 'closed',
      startedAt: 0,
      endedAt: 1,
      missed: false,
      checkpoint: null,
      roles: [],
      findings: [],
      verdicts: [],
    },
    issues: [],
    rulings: [],
    more: { findings: null, rulings: null },
    ...(placed === undefined ? {} : { placed }),
  });

  test('a passed run shows its place under the head; one without shows nothing new', () => {
    const words = `On branch ${BRANCH} (pushed). Main does not have it yet.`;
    const shown = renderRound(answer(words));
    expect(shown).toContain(`where    ${words}`);
    expect(shown.indexOf('head     ')).toBeLessThan(shown.indexOf('where    '));
    expect(renderRound(answer(undefined))).not.toContain('where');
  });

  test('the service answers it for the head it shows, and never lets a failed read stop the show', async () => {
    const r = await rig();
    const service = new RoundsService({
      nowMs: () => Date.now(),
      store: r.rounds,
      authority: new RoundAuthority({
        roleOf: (task, round, ferret) => r.rounds.roleOf(task, round, ferret),
        parentOf: async () => 'fy-lead',
        issueOf: (task, finding) => r.rounds.findingIssue(task, finding),
      }),
    });
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.checks = green(HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    const asked: string[] = [];
    service.bindPlaced(async (task, sha) => {
      asked.push(`${task}@${sha}`);
      return 'On branch work/x (pushed). Main does not have it yet.';
    });
    expect((await service.show('F12')).placed).toBe('On branch work/x (pushed). Main does not have it yet.');
    expect(asked).toEqual([`F12@${(await r.rounds.latestRound('F12'))?.headSha}`]);
    service.bindPlaced(async () => {
      throw new Error('git is not here');
    });
    expect((await service.show('F12')).placed).toBeUndefined();
  });
});

describe('"main does not have it yet" is said at the pass, and not for ever after a squash merge', () => {
  const PR = 'https://github.com/o/r/pull/7';
  const read = async (
    prs: ReturnType<typeof pr>[],
    placed: { pushed?: boolean; mainHas?: boolean },
    atPass: boolean,
  ) => {
    const r = await rig();
    return await readPlacement(
      {
        runs: r.runs,
        board: { facts: async () => facts({ branch: BRANCH, prs }) },
        git: { head: r.fakes.git.head, placed: async () => placed },
      },
      'F12',
      HEAD_A,
      atPass,
    );
  };

  test('at the pass the sentence stays, whatever the task’s pull request is', async () => {
    expect(await read([], { pushed: true, mainHas: false }, true)).toEqual({
      branch: BRANCH,
      pushed: true,
      mainHas: false,
    });
    expect(await read([pr(PR, { state: 'merged' })], { pushed: true, mainHas: false }, true)).toEqual({
      branch: BRANCH,
      pushed: true,
      mainHas: false,
    });
  });

  test('later (fy round show) a merged pull request of the task leaves the "not yet" out: a squash merge never puts the commit itself into main', async () => {
    const shown = await read([pr(PR, { state: 'merged' })], { pushed: true, mainHas: false }, false);
    expect(shown).toEqual({ branch: BRANCH, pushed: true });
    expect(placementWords(shown)).toBe(`On branch ${BRANCH} (pushed).`);
  });

  test('later, with no merged pull request the sentence stays; and main HAVING the commit is still said', async () => {
    expect(await read([pr(PR)], { pushed: true, mainHas: false }, false)).toEqual({
      branch: BRANCH,
      pushed: true,
      mainHas: false,
    });
    expect(await read([pr(PR, { state: 'merged' })], { pushed: true, mainHas: true }, false)).toEqual({
      branch: BRANCH,
      pushed: true,
      mainHas: true,
    });
  });

  test('a push from another clone is not known here: the words say "from here", never "not pushed"', () => {
    const words = placementWords({ branch: BRANCH, pushed: false, mainHas: false });
    expect(words).toContain('not pushed from here');
    expect(words).not.toContain('NOT pushed');
  });
});

describe('the branch a run was started with is told only when it is not the main one', () => {
  const readWith = async (started: string | undefined, linked: string | undefined) => {
    const { branch: _given, ...unnamed } = CONFIG;
    const r = await rig(started === undefined ? unnamed : { ...unnamed, branch: started });
    return await readPlacement(
      {
        runs: r.runs,
        board: { facts: async () => facts({ branch: linked }) },
        git: { head: r.fakes.git.head, placed: async () => ({ pushed: true, mainHas: false }) },
      },
      'F12',
      HEAD_A,
    );
  };

  test('nobody linked a branch and the run was given "main": no branch is told (it would say "On branch main ... Main does not have it")', async () => {
    for (const name of ['main', 'master']) {
      const placement = await readWith(name, undefined);
      expect(placement).toEqual({ pushed: true, mainHas: false });
      expect(placementWords(placement)).toBe('The commit is pushed. Main does not have it yet.');
    }
  });

  test('another branch the run was given is told; a linked branch always is', async () => {
    expect((await readWith('work/x', undefined))?.branch).toBe('work/x');
    expect((await readWith('main', 'cache-warmup-reader'))?.branch).toBe('cache-warmup-reader');
    expect((await readWith(undefined, undefined))?.branch).toBeUndefined();
  });
});
