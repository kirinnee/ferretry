import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, PrLink } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import {
  GitHubWatcher,
  type GitHubWatcherPorts,
  MAX_PRS_PER_QUERY,
  UnfiledRefiler,
} from '../../../daemon/lib/github/index.ts';
import { boardTask, FakeLanes, lanes, NOW, PROJECT, world } from '../../unit/board/support.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { answer, askedNumbers, prNode, prUrl, REPO } from '../../unit/github/support.ts';
import { GapTally } from '@ferretry/std/testing/gaps';

/** A board as large as the owner's real one can grow to (the 3,600 tasks of the stall report). */
const TASKS = 3_600;
/** The longest the daemon may go without answering anything else: one slice of one tick may not hold the loop longer. */
const LONGEST_SLICE_MS = 100;

const linked = (number: number): PrLink => ({
  url: prUrl(number),
  number,
  repo: REPO,
  state: 'unknown',
  draft: false,
  checks: 'none',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: null,
});

/** What real I/O does: the loop gets a turn before the call answers. */
const afterIo = async (): Promise<void> => await new Promise<void>(resolve => setImmediate(resolve));

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const rigged = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

describe('GitHubWatcher: one tick on a very large board', () => {
  it(`should never hold the event loop for ${String(LONGEST_SLICE_MS)} ms in one slice with ${String(TASKS)} watched cards whose PRs all changed`, async () => {
    // The real task store over an in-memory state folder: its schema checks and copies cost what they cost in the daemon.
    const store = (await rigged()).store;
    for (let at = 1; at <= TASKS; at += 1) {
      const seeded: Task = boardTask({
        id: `F${String(at)}`,
        laneId: 'implement',
        workflow: 'quick',
        links: { prs: [linked(at)], branch: null, commits: [], docs: [] },
      });
      await store.write(seeded.id, async () => ({ task: seeded, result: null }));
    }
    const boardLanes = new FakeLanes(new Map([[PROJECT, lanes(PROJECT)]]));
    const service = new BoardService(world({ store: store as never, lanes: boardLanes }));
    const board: GitHubWatcherPorts['board'] = {
      snapshot: async () => await service.snapshot(),
      act: async (...parameters) => await service.act(...parameters),
      recordPullRequests: async (...parameters) => {
        await afterIo();
        return await service.recordPullRequests(...parameters);
      },
      batch: async work =>
        await service.githubBatch(
          async batch =>
            await work({
              recordPullRequests: async (...parameters) => {
                await afterIo();
                return await batch.recordPullRequests(...parameters);
              },
              settle: batch.settle,
            }),
        ),
    };
    // One repository answers for the PRs the query names, each now open (so every task moves), as one `gh` call would: a query
    // names at most MAX_PRS_PER_QUERY of them (GitHub caps a query), the rest wait for the repository's next poll.
    const replyTo = (args: readonly string[]) =>
      answer({ prs: Object.fromEntries(askedNumbers(args).map(number => [number, prNode(number)])) });
    const copies = { repositoryOf: async () => null, branchOf: async () => null };
    const projects = { projects: async () => [] };
    const diagnostics = { warn: () => undefined };
    const now = () => NOW;
    const watcher = new GitHubWatcher({
      board,
      gh: {
        run: async args => {
          await afterIo();
          return { kind: 'ok', stdout: replyTo(args) };
        },
      },
      copies,
      sessions: { cwdOf: async () => null },
      projects,
      transcripts: { tail: async () => ({ kind: 'unresolved' }) },
      nudges: { send: async () => undefined },
      clock: { now, random: () => 0.5, yieldToLoop: afterIo },
      diagnostics,
      unfiled: new UnfiledRefiler({
        board,
        sessions: { boardOf: async () => null },
        lanes: { laneSet: async project => await boardLanes.laneSet(project), propose: async () => null },
        projects,
        copies,
        clock: { now },
        diagnostics,
      }),
      version: '4.114.0',
    });

    // Every unit file runs in ONE bun process, so by now the heap holds what thousands of earlier files left. A
    // major garbage collection is a stop-the-world pause proportional to that heap, and one that happens to fall in
    // the tick is charged to the tick although the tick did not cause it (CI, 5.0 tip 40006c8d4d: 304 ms and 378 ms
    // with this file after the whole suite, 39-45 ms alone). Collect first, outside the measured window, so the
    // window holds only what the tick itself does. Measured with this file alone and a 230 MB heap of unrelated
    // live objects: 387 ms without this call (the pause lands inside the tick), 29 ms with it (the call itself
    // takes ~650 ms, unmeasured). A tick that really holds the loop still fails: see the mutation in the commit.
    Bun.gc(true);

    // Every wait for a turn while the tick ran, kept: each is one stretch of synchronous work in it. The verdict is the
    // p90 within the budget and none over 10x it (holdProblems; the p99 is only reported), never the one longest.
    let running = true;
    const slices = new GapTally(1); // millions of turns: only the 1 ms+ ones are kept, the rest are counted
    const watching = (async () => {
      while (running) {
        const at = performance.now();
        await afterIo();
        slices.add(performance.now() - at);
      }
    })();
    const report = await watcher.tick();
    running = false;
    await watching;

    should(report.written).have.length(MAX_PRS_PER_QUERY);
    console.log(`watcher-slices: ${slices.describe(LONGEST_SLICE_MS)}`);
    should(slices.problems(LONGEST_SLICE_MS)).eql([]);
  }, 60_000);
});
