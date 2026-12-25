/**
 * A WHOLE LOOP WITH ITS REAL PARTS: real git, the real folder of the tries, the real clean copy with real commands, the real words, the
 * real book and rows, the real answer routes' rules and the real delivery. Only the model is made up: a script that sits in the seats.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootHandle } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import { REBUILD_BOOKS } from '../../contract/index.ts';
import { takeWeighing } from '../../daemon/lib/rebuild/answers.ts';
import { buildRoundRecords } from '../../daemon/lib/round-records.ts';
import { buildRounds } from '../../daemon/lib/rounds/wiring.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});
const PATH = process.env.PATH ?? '/usr/bin:/bin';

const git = (cwd: string, ...args: string[]): string => {
  const who = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.invalid' };
  const env = { PATH, HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...who };
  const answer = Bun.spawnSync(['git', ...args], { cwd, env });
  if (answer.exitCode !== 0) throw new Error(new TextDecoder().decode(answer.stderr));
  return new TextDecoder().decode(answer.stdout).trim();
};

/** A plain folder as a root, with the calls the loop makes. */
const rootOf = (folder: string): RootHandle =>
  ({
    resolve: (name: string) => (name.includes('..') ? err('outside') : ok(name === '' ? folder : join(folder, name))),
    stat: async (path: string) => await stat(path).catch(() => undefined),
    lstat: async (path: string) => await lstat(path).catch(() => undefined),
    list: async (path: string) => await readdir(path),
    writeText: async (path: string, text: string) => {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    },
    remove: async (path: string) => await rm(path, { recursive: true }),
  }) as unknown as RootHandle;

const PLAN = `# Make spec

## Goal

Say hello.

## Done when

- G1: greeting.txt says hello
- G2: the page is published

## Built check

- run: grep -q hello greeting.txt (proves G1)
- check: publish (proves G2)
`;

interface Player {
  readonly id: string;
  readonly slot: string;
  readonly round: number;
  readonly folder: string;
  readonly prompts: string[];
  state: 'running' | 'stopped';
}

async function whole() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fy-whole-')));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const lead = join(home, 'lead');
  const wt = join(home, 'wt');
  mkdirSync(lead);
  mkdirSync(wt);
  git(lead, 'init', '-q', '-b', 'main');
  writeFileSync(join(lead, 'read.me'), 'a project\n');
  git(lead, 'add', '.');
  git(lead, 'commit', '-q', '-m', 'base');
  // What the lead has not committed must neither get into the build nor be touched by it.
  writeFileSync(join(lead, 'mine.txt'), 'not committed\n');
  const picture = (): object => ({
    head: git(lead, 'rev-parse', 'HEAD'),
    branch: git(lead, 'branch', '--show-current'),
    status: git(lead, 'status', '--porcelain', '--untracked-files=all', '--ignored'),
    files: readdirSync(lead).toSorted(),
  });

  const { db } = await world();
  let now = 1_800_000_000_000;
  const jobs = new Map<string, () => Promise<unknown>>();
  const kernel = {
    clock: { ...systemClock(), nowMs: () => now },
    spawn: bunSpawn({ PATH, HOME: home }, () => undefined, {}, { PATH, HOME: home }),
    state: new MemoryStateFolder(() => now).port([REBUILD_BOOKS]),
    roots: { root: (name: string) => rootOf(name === 'work' ? lead : wt) },
    config: { file: () => ({ build: { engine: 'rebuild' } }), collection: () => ({ get: () => undefined }) },
    jobs: { add: (job: { id: string; run: () => Promise<unknown> }) => void jobs.set(job.id, job.run), kick: () => undefined },
    log: { warn: (what: string, detail: object) => void warnings.push(`${what} ${JSON.stringify(detail)}`) },
  };
  const warnings: string[] = [];
  const players: Player[] = [];
  const sent: string[] = [];
  const passed: { sha: string }[] = [];
  const results: { words: string }[] = [];
  const ferrets = {
    rosterComplete: async () => true,
    get: async (id: string) => {
      if (id === 'fy-lead') return { id, state: 'running' };
      const player = players.find(each => each.id === id);
      return player === undefined ? undefined : { id, state: player.state, parent: 'fy-lead' };
    },
    children: () => [],
    // What the look at the ferrets of ended runs reads: everybody was started by the lead, long before any end.
    list: async () => players.filter(each => each.state === 'running').map(({ id, folder }) => ({ id, name: id, folder, birth: 'agent' })),
    mayTouch: (root: string, id: string) => root === id || root === 'fy-lead',
    causes: async () => ({ kind: 'read', causes: [{ act: 'start', at: '2020-01-01T00:00:00Z', actor: { kind: 'ferret', id: 'fy-lead' } }] }),
    handle: async () => undefined,
    start: async (request: { folder: string; prompt: string }, _origin: unknown, { requestId }: { requestId: string }) => {
      const id = `fy-${requestId.replaceAll(':', '-')}`;
      const [, , , round, ...slot] = requestId.split(':');
      if (!players.some(each => each.id === id))
        players.push({ id, slot: slot.slice(0, -1).join(':'), round: Number(round), folder: request.folder, prompts: [request.prompt], state: 'running' });
      return ok(id);
    },
    resume: async (id: string, words: string) => {
      const player = players.find(each => each.id === id);
      if (player === undefined) return err({ code: 'refused', reason: 'gone' });
      player.prompts.push(words);
      player.state = 'running';
      return ok(id);
    },
    stop: async (id: string) => {
      const player = players.find(each => each.id === id);
      if (player !== undefined) player.state = 'stopped';
    },
  };
  const board = {
    card: async () => ({
      id: 'F12',
      title: 'Say hello',
      parent: null,
      projectId: 'unfiled',
      assignee: 'fy-lead',
      history: [],
      links: { prs: [] },
      work: {
        stage: 'work',
        kind: 'make',
        triage: { size: 'small', risk: { level: 'low', tags: [] } },
        spec: { markdown: PLAN, version: 1, approved: { at: now } },
      },
    }),
    act: async () => undefined,
    work: {
      roundPassed: async (_task: string, given: { sha: string }) => {
        passed.push(given);
        return ok({});
      },
      loopResult: async (_task: string, result: { words: string }) => {
        results.push(result);
        return ok({});
      },
      loopOf: async () => undefined,
    },
  };
  const store = new LoopsStore(db);
  const needs = { ferrets: ferrets as never };
  const records = buildRoundRecords({ db, store, ferrets: ferrets as never, nowMs: () => now });
  const placement = { place: async (_ferret: string, argv: readonly string[]) => ok(argv) };
  const off = { current: () => undefined };
  const wiring = buildRounds({
    kernel: kernel as never,
    db,
    store,
    rounds: records.rounds,
    needs,
    watch: { show: async () => undefined } as never,
    reconciler: { startGate: async () => ({ open: true }) } as never,
    uses: {
      board: { current: () => board as never },
      placement: { current: () => placement as never },
      asks: off,
      pulls: off,
      runtimes: off,
      usage: off,
      conversation: {
        current: () =>
          ({
            send: async (_to: string, _by: unknown, { message }: { message: string }) => {
              sent.push(message);
              return ok({});
            },
          }) as never,
      },
    },
  });

  const tick = async (): Promise<void> => {
    await jobs.get('loops-rebuild')?.();
    await wiring.rebuild.idle();
    await jobs.get('loops-rounds')?.();
    now += 15_000;
  };
  return { lead, wt, picture, wiring, records, players, sent, passed, results, warnings, tick };
}
type Whole = Awaited<ReturnType<typeof whole>>;

/** The made-up model: what a ferret in each seat does with its folder and its verbs. `fault(round)`: the review finds one. */
const sit = async (w: Whole, build: (player: Player) => void, fault: (round: number) => boolean): Promise<void> => {
  for (const player of w.players.filter(each => each.state === 'running')) {
    const caller = { kind: 'ferret' as const, ferret: player.id };
    const head = (await w.records.rounds.latestRound('F12'))?.headSha ?? '';
    if (player.slot === 'builder') build(player);
    else if (player.slot.startsWith('review:')) {
      expect(git(player.folder, 'cat-file', '-t', head)).toBe('commit');
      if (fault(player.round))
        await w.records.service.submitFindings(caller as never, `f-${player.id}`, 'F12', {
          sha: head,
          findings: [
            {
              lens: 'rules',
              severity: 'high',
              text: 'the greeting has no name',
              evidence: [{ kind: 'test', detail: 'greeting.test: names the reader' }],
              outsideDiff: false,
            },
          ],
        } as never);
      await w.records.service.submitVerdict(caller as never, `v-${player.id}`, 'F12', {
        sha: head,
        verdict: fault(player.round) ? 'blocked' : 'ready',
        ...(player.round > 1 ? { addresses: [{ finding: 'fnd-1', outcome: 'resolved' }] } : {}),
      } as never);
    } else {
      const seat = await w.wiring.rebuild.answers.seatOf('F12', player.id);
      expect(seat).toMatchObject({ role: 'dampener', open: true });
      const { findings } = await w.wiring.rebuild.answers.weighContext('F12', { generation: 1, round: player.round });
      const weighed = await takeWeighing(w.wiring.rebuild.answers, caller, 'F12', {
        sha: head,
        places: findings.map(each => ({
          place: 'need' as const,
          finding: each.id,
          why: 'nobody feels greeted',
          mustHold: 'the greeting names the reader',
        })),
        earlier: [],
        keep: ['the file ends with a new line'],
      });
      expect(weighed).toMatchObject({ ok: true });
    }
    player.state = 'stopped';
  }
};

const play = async (w: Whole, build: (player: Player) => void, fault: (round: number) => boolean): Promise<void> => {
  const before = w.picture();
  const { start } = w.wiring.rebuild;
  expect(await start.wanted('F12')).toBe(true);
  await start.start({ kind: 'ferret', ferret: 'fy-lead' } as never, 'go', 'F12', {
    folder: w.lead,
    runtimes: { builder: 'one', reviewers: ['two'] },
  });
  for (let look = 0; look < 30; look += 1) {
    await w.tick();
    expect(w.picture()).toEqual(before);
    if ((await w.wiring.runs.get('F12'))?.state !== 'active') break;
    await sit(w, build, fault);
    expect(w.picture()).toEqual(before);
  }
  await w.tick();
  await w.tick();
};

describe('a whole loop with its real parts', () => {
  it('should pass a plain build: one commit on the base, on its own branch, and nothing changed in the lead’s folder', async () => {
    const w = await whole();

    await play(
      w,
      player => {
        writeFileSync(join(player.folder, 'greeting.txt'), 'hello\n');
        git(player.folder, 'add', '.');
        git(player.folder, 'commit', '-q', '-m', 'first half');
        writeFileSync(join(player.folder, 'forgotten.txt'), 'never committed by the builder\n');
      },
      () => false,
    );

    expect(w.warnings).toEqual([]);
    expect((await w.wiring.runs.get('F12'))?.state).toBe('passed');
    const commit = git(w.lead, 'rev-parse', 'loop/F12');
    expect(git(w.lead, 'rev-parse', 'loop/F12^')).toBe(git(w.lead, 'rev-parse', 'HEAD'));
    expect(git(w.lead, 'ls-tree', '-r', '--name-only', commit).split('\n')).toEqual(['forgotten.txt', 'greeting.txt', 'read.me']);
    expect(w.passed).toEqual([{ sha: commit, specVersion: 1 }] as never);
    expect(w.results).toEqual([expect.objectContaining({ words: expect.stringContaining('one round'), notes: [] })]);
    expect(existsSync(join(w.wt, 'loops', 'F12-g1'))).toBe(false);
    const told = w.sent.join('\n');
    expect(told).toContain('1 file in your folder is not committed');
    expect(told).toContain(`git cherry-pick ${commit.slice(0, 12)}`);
    expect(told).toContain('loop/F12');
    // Cut at 300 letters (a taller message is never sent), so what the lead must do stands first.
    expect(told).toContain('git merge --ff-only loop/F12');
    expect(told).toContain('push ONCE');
    expect(told).toContain('Must be green on GitHub after the push: publish');
  });

  it('should fail a round, build everything again from the base with one review, and pass', async () => {
    const w = await whole();

    await play(
      w,
      player => {
        expect(existsSync(join(player.folder, 'greeting.txt'))).toBe(false);
        writeFileSync(join(player.folder, 'greeting.txt'), player.round === 1 ? 'hello\n' : 'hello reader\n');
      },
      round => round === 1,
    );

    expect(w.players.map(each => `${String(each.round)} ${each.slot}`)).toEqual([
      '1 builder',
      '1 review:1:1',
      '1 dampener',
      '2 builder',
      '2 review:1:1',
    ]);
    expect(w.players[3]?.prompts[0]).toContain('Must hold: the greeting names the reader');
    expect(git(w.lead, 'show', 'loop/F12:greeting.txt')).toBe('hello reader');
    expect(git(w.lead, 'rev-list', '--count', 'HEAD..loop/F12')).toBe('1');
    // The first build is kept, so nothing anybody made is lost.
    expect(git(w.lead, 'for-each-ref', '--format=%(refname)', 'refs/ferretry/loops/F12').split('\n').length).toBeGreaterThan(1);
    expect((await w.wiring.runs.get('F12'))?.state).toBe('passed');
  });

  it('should send the builder back into the same folder when its checks are red', async () => {
    const w = await whole();

    await play(
      w,
      player => {
        const file = join(player.folder, 'greeting.txt');
        writeFileSync(file, existsSync(file) ? `${readFileSync(file, 'utf8')}hello\n` : 'good day\n');
      },
      () => false,
    );

    expect(w.players.map(each => each.slot)).toEqual(['builder', 'review:1:1']);
    expect(w.players[0]?.prompts).toHaveLength(2);
    expect(git(w.lead, 'show', 'loop/F12:greeting.txt')).toBe('good day\nhello');
  });
});
