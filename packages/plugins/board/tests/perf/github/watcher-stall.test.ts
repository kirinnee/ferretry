import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { BoardService, type PrBatch } from '../../../daemon/lib/board/index.ts';
import {
  GitHubWatcher,
  MAX_PRS_PER_QUERY,
  MAX_REPOSITORIES_PER_TICK,
  UnfiledRefiler,
} from '../../../daemon/lib/github/index.ts';
import { boardTask, FakeLanes, ferretActor, lanes, NOW, PROJECT, world } from '../../unit/board/support.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { answer, askedNumbers, prNode, prUrl } from '../../unit/github/support.ts';
import { GapTally } from '@ferretry/std/testing/gaps';

/**
 * The stall family (a live board of ~3,600 tasks answered /healthz over 250 ms while the watcher wrote tasks): the
 * daemon is one thread, so what matters is the longest stretch the tick runs WITHOUT giving the event loop back.
 * The tasks are stored by the real `SqliteTaskStore` (a worker thread over a real sqlite file) (its schema parse and per-card serial sections included) and every
 * stub below yields to the loop once per call, as the real file, `gh` and Asks calls do, so a gap the sampler sees is
 * one synchronous slice of the tick's own work, measured as the CPU it burned (see the sampler).
 */
const MAX_SLICE_MS = 100;
const TASKS = 3_600;
const REPOSITORIES = 8;
const HISTORY = 30;

/** The CPU time this process has used so far (user + system), in ms: what a stretch of work cost, not how long a busy host took to run it. */
const cpuMs = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
const yieldToLoop = async (): Promise<void> => {
  await new Promise<void>(resolve => setImmediate(resolve));
};

const repositoryOf = (index: number): string => `owner/repo${String(index % REPOSITORIES)}`;
const numberOf = (index: number): number => Math.floor(index / REPOSITORIES) + 1;

const stored = (index: number) => {
  const id = `F${String(index + 1)}`;
  const repo = repositoryOf(index);
  const number = numberOf(index);
  return boardTask({
    id,
    laneId: 'implement',
    workflow: 'quick',
    history: Array.from({ length: HISTORY }, (_, seq) =>
      seq === 0
        ? { seq: 1, at: NOW, actor: ferretActor('lead'), type: 'created' as const, laneId: 'implement' }
        : {
            seq: seq + 1,
            at: NOW,
            actor: ferretActor('lead'),
            type: 'note' as const,
            text: `note ${String(seq)} on ${id}`,
          },
    ),
    links: {
      prs: [
        {
          url: prUrl(number, repo),
          number,
          repo,
          state: 'unknown',
          draft: false,
          checks: 'none',
          mergedAt: null,
          mergeSha: null,
          releasedIn: null,
          polledAt: null,
        },
      ],
      branch: null,
      commits: [],
      docs: [],
    },
  });
};

/**
 * GitHub's answer for one repository: the PRs the query names (at most MAX_PRS_PER_QUERY of them), each open, which the task's
 * `unknown` link learns from, so every task asked about writes.
 */
const answerTo = (repo: string, args: readonly string[]): string =>
  answer({ prs: Object.fromEntries(askedNumbers(args).map(number => [number, prNode(number, { repo })])) });

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const rigged = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

describe('the watcher tick on a 3,600-card board', () => {
  it('should never run one synchronous slice of 100 ms or more while it writes every card its poll covered', async () => {
    const store = (await rigged()).store;
    for (let index = 0; index < TASKS; index += 1) {
      const task = stored(index);
      await store.write(task.id, async () => ({ task, result: null }));
    }
    const boardLanes = new FakeLanes(new Map([[PROJECT, lanes(PROJECT)]]));
    const service = new BoardService(world({ store: store as never, lanes: boardLanes }));
    const board = {
      snapshot: async () => {
        await yieldToLoop();
        return await service.snapshot();
      },
      recordPullRequests: async (...args: Parameters<BoardService['recordPullRequests']>) => {
        await yieldToLoop();
        return await service.recordPullRequests(...args);
      },
      batch: async <T>(work: (batch: PrBatch) => Promise<T>): Promise<T> =>
        await service.githubBatch(
          async batch =>
            await work({
              recordPullRequests: async (...args) => {
                await yieldToLoop();
                return await batch.recordPullRequests(...args);
              },
              settle: batch.settle,
            }),
        ),
      act: async (...args: Parameters<BoardService['act']>) => await service.act(...args),
    };
    const gh = {
      run: async (args: readonly string[]) => {
        await yieldToLoop();
        const owner = args.find(arg => arg.startsWith('owner='))?.slice('owner='.length);
        const name = args.find(arg => arg.startsWith('name='))?.slice('name='.length);
        return { kind: 'ok' as const, stdout: answerTo(`${String(owner)}/${String(name)}`, args) };
      },
    };
    const copies = { repositoryOf: async () => null, branchOf: async () => null };
    const projects = { projects: async () => [] };
    const diagnostics = { warn: () => undefined };
    const now = () => NOW;
    const watcher = new GitHubWatcher({
      board: board as never,
      gh,
      copies,
      sessions: { cwdOf: async () => null },
      projects,
      transcripts: { tail: async () => ({ kind: 'unresolved' }) },
      nudges: { send: async () => undefined },
      clock: { now, random: () => 0.5, yieldToLoop },
      diagnostics,
      unfiled: new UnfiledRefiler({
        board: board as never,
        sessions: { boardOf: async () => null },
        lanes: { laneSet: async project => await boardLanes.laneSet(project), propose: async () => null },
        projects,
        copies,
        clock: { now },
        diagnostics,
      }),
      version: '4.114.0',
    });

    // The perf tier runs every file in ONE bun process (the sibling `watcher-slices.test.ts` runs just before this one),
    // so the heap holds what earlier files left. A major garbage collection is a stop-the-world pause proportional to
    // that heap, and one that falls inside the tick is charged to the tick although the tick did not cause it (CI,
    // run 43902827736: 150 ms against the 100 ms bound; here, a heap freshly grown by 2.5 M small objects: 179-426 ms
    // for the same tick, 25-35 ms once collected first). Collect first, outside the measured window, so the window
    // holds only the tick's own synchronous work. A tick that really holds the loop still fails: see the commit.
    Bun.gc(true);

    // A slice is measured in CPU time, not wall time: the tick's own work is what the code controls, and wall time also
    // counts every moment a loaded shared runner took the CPU away (here, 96 busy processes on 32 cores stretched a
    // ~30 ms slice to 136 ms with the same code). A slice that really holds the loop burns CPU for the whole gap, so it
    // still fails; a preempted one does not.
    const slices = new GapTally(1); // millions of turns: only the 1 ms+ ones are kept, the rest are counted
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const from = cpuMs();
        await yieldToLoop();
        slices.add(cpuMs() - from);
      }
    })();
    const report = await watcher.tick();
    sampling = false;
    await sampler;

    // One tick polls at most MAX_REPOSITORIES_PER_TICK repositories, each for at most MAX_PRS_PER_QUERY PRs (the rest wait for their next poll).
    should(report.written.length).equal(MAX_REPOSITORIES_PER_TICK * MAX_PRS_PER_QUERY);
    console.log(`watcher-stall: ${slices.describe(MAX_SLICE_MS)} (CPU ms)`);
    should(slices.problems(MAX_SLICE_MS)).eql([]);
  }, 120_000);
});
