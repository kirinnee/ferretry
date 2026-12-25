/**
 * A WHOLE LOOP WITH ITS REAL PARTS: real git, the real folder of the tries, the real clean copy with real commands, the real words, the
 * real book and rows, the real answer routes' rules and the real delivery. Only the model is made up: a script that sits in the seats.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { lstat, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootHandle } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import { REBUILD_BOOKS } from '../../contract/index.ts';
import type { CheckpointRequest, RedesignRequest } from '../../contract/index.ts';
import { buildOwnerItems } from '../../daemon/lib/items/wiring.ts';
import { takeCheckpoint, takeRedesign, takeWeighing } from '../../daemon/lib/rebuild/answers.ts';
import { buildRoundRecords } from '../../daemon/lib/round-records.ts';
import { boardAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { triesAdapter } from '../../daemon/adapters/rebuild/tries-adapter.ts';
import { buildRounds } from '../../daemon/lib/rounds/wiring.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { itemsRig } from '../support/items-rig.ts';
import { world } from '../support/world.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});
const PATH = process.env.PATH ?? '/usr/bin:/bin';

const git = (cwd: string, ...args: string[]): string => {
  const who = {
    GIT_AUTHOR_NAME: 'a',
    GIT_AUTHOR_EMAIL: 'a@example.invalid',
    GIT_COMMITTER_NAME: 'a',
    GIT_COMMITTER_EMAIL: 'a@example.invalid',
  };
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

/** What the two late checks say, in this order, one answer to a failed round. */
interface Think {
  readonly checkpoint: CheckpointRequest;
  readonly redesign?: RedesignRequest;
}

async function whole(isTold = false) {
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
    config: { file: () => undefined, collection: () => ({ get: () => undefined }) },
    jobs: {
      add: (job: { id: string; run: () => Promise<unknown> }) => void jobs.set(job.id, job.run),
      kick: () => undefined,
    },
    log: { warn: (what: string, detail: object) => void warnings.push(`${what} ${JSON.stringify(detail)}`) },
  };
  const warnings: string[] = [];
  const players: Player[] = [];
  const sent: string[] = [];
  const passed: { sha: string }[] = [];
  const trips: { stage: string; words: string; ask: string }[] = [];
  /** One readable line as it happens, so the log of the run shows the order. */
  const say = (line: string): void => {
    if (isTold) console.log(`LOOP ${line}`);
  };
  const results: { words: string }[] = [];
  const ferrets = {
    rosterComplete: async () => true,
    get: async (id: string) => {
      if (id === 'fy-lead') return { id, state: 'running' };
      const player = players.find(each => each.id === id);
      if (player === undefined) return undefined;
      // A builder or reviewer ends with its own done: that is the one cause that counts as finished.
      const ended =
        player.state === 'stopped' ? { cause: { kind: 'completed' }, stateAt: '2020-01-01T00:00:00.000Z' } : {};
      return { id, state: player.state, parent: 'fy-lead', ...ended };
    },
    children: () => [],
    // What the look at the ferrets of ended runs reads: everybody was started by the lead, long before any end.
    list: async () =>
      players
        .filter(each => each.state === 'running')
        .map(({ id, folder }) => ({ id, name: id, folder, birth: 'agent' })),
    mayTouch: (root: string, id: string) => root === id || root === 'fy-lead',
    causes: async () => ({
      kind: 'read',
      causes: [{ act: 'start', at: '2020-01-01T00:00:00Z', actor: { kind: 'ferret', id: 'fy-lead' } }],
    }),
    handle: async () => undefined,
    // What Ferrets holds for a request id: a ferret that was started for it, or nothing.
    reservationOf: async (requestId: string) =>
      players.some(each => each.id === `fy-${requestId.replaceAll(':', '-')}`)
        ? { requestId, state: 'launched' }
        : undefined,
    start: async (
      request: { folder: string; prompt: string },
      _origin: unknown,
      { requestId }: { requestId: string },
    ) => {
      const id = `fy-${requestId.replaceAll(':', '-')}`;
      const [, , , round, ...slot] = requestId.split(':');
      if (!players.some(each => each.id === id)) {
        say(`round ${String(round)}: ${slot.slice(0, -1).join(':')} starts`);
        players.push({
          id,
          slot: slot.slice(0, -1).join(':'),
          round: Number(round),
          folder: request.folder,
          prompts: [request.prompt],
          state: 'running',
        });
      }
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
        // As the Board holds a task whose loop stopped, until its owner decides.
        ...(trips[0] === undefined
          ? { stage: 'work' }
          : { stage: trips[0].stage, ownerHold: { ask: trips[0].ask, words: trips[0].words } }),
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
      roundTripped: async (_task: string, trip: (typeof trips)[number]) => {
        trips.push(trip);
        return ok({});
      },
      loopResult: async (_task: string, result: { words: string }) => {
        results.push(result);
        return ok({});
      },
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
    tries: triesAdapter,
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
              say(`the lead is told: ${message}`);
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
  /** The items the owner gets of a stopped loop, by Loops' own pass over what the Board holds. */
  const ownerItems = async () => {
    const rig = itemsRig();
    const { items } = buildOwnerItems({
      kernel: kernel as never,
      watches: { waiting: async () => [], facts: async () => undefined } as never,
      runs: wiring.runs,
      board: boardAdapter(() => board as never),
      ferrets: { leadStanding: async () => 'live' as const },
      asks: () => rig.port as never,
      conversation: () => undefined,
    });
    await items.reconcile();
    return JSON.stringify(rig.raised);
  };
  return { lead, wt, picture, wiring, records, players, sent, passed, results, trips, warnings, tick, say, ownerItems };
}
type Whole = Awaited<ReturnType<typeof whole>>;

/** The made-up model: what a ferret in each seat does with its folder and its verbs. `fault(round)`: the review finds one. */
type Fault = (round: number, greeting: string) => boolean;
const sit = async (w: Whole, build: (player: Player) => void, isFault: Fault, think?: Think): Promise<void> => {
  for (const player of w.players.filter(each => each.state === 'running')) {
    const caller = { kind: 'ferret' as const, ferret: player.id };
    const head = (await w.records.rounds.latestRound('F12'))?.headSha ?? '';
    if (player.slot === 'builder') build(player);
    else if (player.slot.startsWith('review:')) {
      expect(git(player.folder, 'cat-file', '-t', head)).toBe('commit');
      const { rounds } = w.records;
      const hasFault = isFault(player.round, git(player.folder, 'show', `${head}:greeting.txt`));
      const [before] = player.round === 1 ? [] : await rounds.findings('F12', player.round - 1);
      const closed = await rounds.closedNeeds('F12');
      const open = [...(await rounds.needView('F12')).open].filter(id => !closed.has(id));
      if (hasFault)
        await w.records.service.submitFindings(caller as never, `f-${player.id}`, 'F12', {
          sha: head,
          findings: [
            {
              lens: 'rules',
              severity: 'high',
              text: 'the greeting has no name',
              evidence: [{ kind: 'test', detail: 'greeting.test: names the reader' }],
              outsideDiff: false,
              // The same fault again is the same issue, as a reviewer is told to say it.
              ...(before === undefined ? {} : { issue: before.issue }),
            },
          ],
        } as never);
      await w.records.service.submitVerdict(caller as never, `v-${player.id}`, 'F12', {
        sha: head,
        verdict: hasFault ? 'blocked' : 'ready',
        ...(hasFault || open.length === 0
          ? {}
          : { addresses: open.map(finding => ({ finding, outcome: 'resolved' })) }),
      } as never);
      w.say(`round ${String(player.round)}: the review ${hasFault ? 'found a fault and proved it' : 'found nothing'}`);
    } else if (player.slot === 'checkpointer') {
      if (think === undefined) throw new Error('nobody expected a checkpointer');
      expect(await takeCheckpoint(w.wiring.rebuild.answers, caller, 'F12', think.checkpoint)).toMatchObject({
        ok: true,
      });
      w.say(`round ${String(player.round)}: the checkpointer says ${think.checkpoint.answer}: ${think.checkpoint.why}`);
    } else if (player.slot === 'redesign') {
      if (think?.redesign === undefined) throw new Error('nobody expected a redesign check');
      expect(await takeRedesign(w.wiring.rebuild.answers, caller, 'F12', think.redesign)).toMatchObject({ ok: true });
      w.say(`round ${String(player.round)}: the redesign check says ${think.redesign.answer}: ${think.redesign.why}`);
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

const play = async (
  w: Whole,
  build: (player: Player) => void,
  isFault: Fault,
  think?: Think,
  looks = 30,
): Promise<void> => {
  const before = w.picture();
  const { start } = w.wiring.rebuild;
  await start.start({ kind: 'ferret', ferret: 'fy-lead' } as never, 'go', 'F12', {
    folder: w.lead,
    runtimes: { builder: 'one', reviewers: ['two'] },
  });
  for (let look = 0; look < looks; look += 1) {
    await w.tick();
    expect(w.picture()).toEqual(before);
    if ((await w.wiring.runs.get('F12'))?.state !== 'active') break;
    await sit(w, build, isFault, think);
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
    expect(git(w.lead, 'ls-tree', '-r', '--name-only', commit).split('\n')).toEqual([
      'forgotten.txt',
      'greeting.txt',
      'read.me',
    ]);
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
    expect(
      git(w.lead, 'for-each-ref', '--format=%(refname)', 'refs/ferretry/loops/F12').split('\n').length,
    ).toBeGreaterThan(1);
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

  // ── three rounds that really fail, with the settings nobody touched ─────────────────────────────────────────────────

  const DESIGN = {
    answer: 'new',
    why: 'every build greets nobody in particular',
    page: 'The greeting takes the name of who reads it.',
  } as const;
  /** Builds from an empty folder every time, and names the reader only when a design told it to: so three rounds fail for one real reason. */
  const byTheDesign = (player: Player): void => {
    expect(existsSync(join(player.folder, 'greeting.txt'))).toBe(false);
    const isTold = player.prompts[0]?.includes(DESIGN.page) === true;
    writeFileSync(
      join(player.folder, 'greeting.txt'),
      isTold ? 'hello reader\n' : `hello, try ${String(player.round)}\n`,
    );
  };
  const namesNobody: Fault = (_round, greeting) => !greeting.includes('reader');
  const order = (w: Whole): readonly string[] => w.players.map(each => `${String(each.round)} ${each.slot}`);
  const FAILED = (round: number): readonly string[] =>
    ['builder', 'review:1:1', 'dampener'].map(slot => `${String(round)} ${slot}`);

  it('should ask the two late checks after the THIRD failed round and not before, and build round 4 by what they said', async () => {
    const w = await whole(true);
    const checkpoint = { answer: 'go-on', why: 'one word is missing, no more' } as const;

    await play(w, byTheDesign, namesNobody, { checkpoint, redesign: DESIGN }, 60);

    expect(order(w)).toEqual([
      ...FAILED(1),
      ...FAILED(2),
      ...FAILED(3),
      '3 checkpointer',
      '3 redesign',
      '4 builder',
      '4 review:1:1',
    ]);
    // Two ferrets, two different questions.
    const asked = (slot: string): string => w.players.find(each => each.slot === slot)?.prompts.join('\n') ?? '';
    expect(asked('checkpointer')).toContain('ONE question about the GOALS');
    expect(asked('checkpointer')).not.toContain('is the APPROACH wrong');
    expect(asked('redesign')).toContain('is the APPROACH wrong');
    expect(asked('redesign')).not.toContain('question about the GOALS');
    const fourth = w.players.find(each => each.round === 4 && each.slot === 'builder')?.prompts[0];
    expect(fourth).toContain(DESIGN.page);
    expect(fourth).toContain(checkpoint.why);
    expect(fourth).toContain('Must hold: the greeting names the reader');

    expect((await w.wiring.runs.get('F12'))?.state).toBe('passed');
    expect(git(w.lead, 'show', 'loop/F12:greeting.txt')).toBe('hello reader');
    expect(git(w.lead, 'rev-list', '--count', 'HEAD..loop/F12')).toBe('1');
    expect(w.warnings).toEqual([]);
  });

  it('should stop for good after the third failed round when it is not worth going on, and say the checkpointer’s own words everywhere', async () => {
    const w = await whole(true);
    const why = 'a better greeting changes nothing for anybody';

    await play(w, byTheDesign, namesNobody, { checkpoint: { answer: 'not-worth-it', why } }, 60);
    for (let look = 0; look < 4; look += 1) await w.tick();

    expect(order(w)).toEqual([...FAILED(1), ...FAILED(2), ...FAILED(3), '3 checkpointer']);
    const run = await w.wiring.runs.get('F12');
    if (run === undefined) throw new Error('no run');
    expect(run.state).toBe('tripped');
    expect(w.trips).toHaveLength(1);
    const said = {
      'the lead': w.sent.join('\n'),
      'the Board': w.trips[0]?.words ?? '',
      'the item of the owner': await w.ownerItems(),
      'fy round show': (await w.wiring.rebuild.stopWords(run)) ?? '',
    };
    for (const [who, words] of Object.entries(said)) {
      w.say(`${who}: ${words}`);
      expect(words, who).toContain(`It is not worth going on: ${why}`);
      expect(words, who).not.toMatch(/same (faults|needs)/iu);
      expect(words, who).not.toContain('..');
    }
    expect(said['the item of the owner']).toContain(`${why}. Nothing goes on until you choose.`);
    // What was built last is kept and named, and the loop's own folder is gone.
    const kept = /refs\/ferretry\/loops\/F12\/[^\s\x60.]+/u.exec(w.sent.join('\n'))?.[0] ?? '';
    expect(git(w.lead, 'show', `${kept}:greeting.txt`)).toBe('hello, try 3');
    expect(existsSync(join(w.wt, 'loops', 'F12-g1'))).toBe(false);
    expect(w.passed).toEqual([]);
  });

  it('should build an ordinary fresh round 4 when the design is right, and ask both again after every later failed round until the limit', async () => {
    const w = await whole(true);

    await play(
      w,
      byTheDesign,
      namesNobody,
      {
        checkpoint: { answer: 'go-on', why: 'one word is missing' },
        redesign: { answer: 'keep', why: 'the way is right' },
      },
      90,
    );

    // As DESIGN.md has it: "failed round 3 and each later one"; six failed rounds are the limit nobody changed, and then the owner is asked.
    const late = (round: number): readonly string[] => [
      ...FAILED(round),
      `${String(round)} checkpointer`,
      `${String(round)} redesign`,
    ];
    expect(order(w)).toEqual([...FAILED(1), ...FAILED(2), ...late(3), ...late(4), ...late(5), ...FAILED(6)]);
    const fourth = w.players.find(each => each.round === 4 && each.slot === 'builder')?.prompts[0];
    expect(fourth).toContain('The approach stays as the plan has it.');
    expect((await w.wiring.runs.get('F12'))?.state).toBe('tripped');
    expect(w.trips).toHaveLength(1);
    expect(w.trips[0]?.words).not.toMatch(/not worth|cannot be reached/iu);
    expect(w.sent.join('\n')).not.toContain('..');
  });
});
