import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, PrLink } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { GitHubWatcher, type GitHubWatcherPorts, UnfiledRefiler } from '../../../daemon/lib/github/index.ts';
import { boardTask, FakeLanes, lanes, NOW, PROJECT, world } from '../board/support.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { answer, prNode, prUrl, REPO } from './support.ts';

/** A board small enough that time is irrelevant; the perf tier holds the 3,600-card slice budget. */
const TASKS = 30;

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

describe('GitHubWatcher: one tick over many changed cards', () => {
  it(`writes every one of ${String(TASKS)} watched cards whose PRs all changed`, async () => {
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
    };
    // One repository answers for every PR, each now open (so every task moves), as one `gh` call would.
    const everyPr = Object.fromEntries(Array.from({ length: TASKS }, (_, at) => [at + 1, prNode(at + 1)]));
    const reply = answer({ prs: everyPr });
    const copies = { repositoryOf: async () => null, branchOf: async () => null };
    const projects = { projects: async () => [] };
    const diagnostics = { warn: () => undefined };
    const now = () => NOW;
    const watcher = new GitHubWatcher({
      board,
      gh: {
        run: async () => {
          await afterIo();
          return { kind: 'ok', stdout: reply };
        },
      },
      copies,
      sessions: { cwdOf: async () => null },
      projects,
      transcripts: { tail: async () => ({ kind: 'unresolved' }) },
      nudges: { send: async () => undefined },
      clock: { now, random: () => 0.5 },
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

    const report = await watcher.tick();

    should(report.written).have.length(TASKS);
  });
});
