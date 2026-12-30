import { describe, it } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { milliseconds } from '@ferretry/std';
import should from 'should';
import { type Task, type PrLink, UNFILED_PROJECT_ID, workSpecOf } from '../../../contract/index.ts';
import { BoardService, type FerretRoster, NO_HELPERS } from '../../../daemon/lib/board/index.ts';
import {
  BOOT_REFILE_DELAY_MS,
  GITHUB_WATCH_JOB_ID,
  githubWatchJob,
  UNFILED_REFILE_JOB_ID,
  WATCH_FIRST_TICK_MS,
  WATCH_TICK_MS,
  type WatchSleep,
} from '../../../daemon/lib/github/index.ts';
import { boardTask, liveSession, MemoryBoardStore, NOW, PROJECT, world } from '../board/support.ts';
import { triage } from '../work/fixtures.ts';
import { answer, prNode, prUrl, REPO } from './support.ts';

const merged: PrLink = {
  url: prUrl(985),
  number: 985,
  repo: REPO,
  state: 'merged',
  draft: false,
  checks: 'passing',
  mergedAt: '2026-10-30T09:00:00Z',
  mergeSha: 'a'.repeat(40),
  releasedIn: null,
  polledAt: NOW,
};

/** Lets every pending promise chain run. */
const flush = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0));
};

interface RigOptions {
  readonly cards?: readonly Task[];
  readonly random?: () => number;
  /** Runs as each tick reads the board. */
  readonly onTick?: () => void;
  /** How the ferret an alert is routed to takes messages; absent is unreadable. */
  readonly mode?: 'auto' | 'interactive';
  /** The sessions alive; absent is none. */
  readonly roster?: FerretRoster;
  /** What `gh` answers a poll with. */
  readonly ghAnswer?: string;
  /** Makes the board read that surfaces a withheld alert fail. */
  readonly surfaceFails?: boolean;
}

/** The watch as `build()` makes it, over the kernel's driven clock; each tick is seen as the watcher's board read. */
const rig = (options: RigOptions = {}) => {
  const clock = fixedClock(NOW);
  const store = new MemoryBoardStore(options.cards ?? []);
  const service = new BoardService(world({ store }));
  const ticks: number[] = [];
  const hold: { until?: Promise<void> } = {};
  const warnings: string[] = [];
  const sent: { ferret: string; message: string }[] = [];
  const withheld: string[] = [];
  const news: string[][] = [];
  const projects = { projects: async () => [{ id: PROJECT, name: 'Ferretry', path: '/p' }] as never };
  const copies = {
    repositoryOf: async (path: string) => (path === '/p' ? REPO : null),
    branchOf: async () => null,
  };
  const diagnostics = { warn: (message: string) => warnings.push(message) };
  const now = () => clock.now() as string;
  const watch = githubWatchJob({
    alerts: {
      mode: async () => options.mode,
      send: async (ferret, message) => {
        sent.push({ ferret, message });
      },
      remind: async (ferret, message) => {
        sent.push({ ferret, message });
      },
      withdraw: async () => undefined,
      withheld: async (ferret, message) => {
        withheld.push(`${ferret}: ${message}`);
      },
    },
    surface: {
      around: async id => {
        if (options.surfaceFails === true) throw new Error('the board is unreadable');
        return await service.snapshotAround(id);
      },
      note: async () => undefined,
      machineId: () => 'm',
    },
    news: async (task, key, line) => void news.push([task.id, key, line]),
    roster: async () => options.roster ?? { held: new Set(), sessions: new Map() },
    helpers: NO_HELPERS,
    refiler: {
      board: service,
      sessions: { boardOf: async () => null },
      projects,
      copies,
      clock: { now },
      diagnostics,
    },
    watcher: {
      board: {
        snapshot: async () => {
          ticks.push(clock.nowMs());
          options.onTick?.();
          if (hold.until !== undefined) await hold.until;
          return await service.snapshot();
        },
        recordPullRequests: async (id, update) => await service.recordPullRequests(id, update),
        act: async (id, request, caller) => await service.act(id, request, caller),
      },
      gh: { run: async () => ({ kind: 'ok', stdout: options.ghAnswer ?? '{}' }) },
      copies,
      sessions: { cwdOf: async () => null },
      projects,
      transcripts: { tail: async () => ({ kind: 'unresolved' }) },
    },
    clock: { now, random: options.random ?? (() => 0.5) },
    diagnostics,
  });
  const sleeps: number[] = [];
  let slept: (() => void) | undefined;
  /** The kernel clock's sleep, as `build()` hands it over, noting each wait as it starts. */
  const sleep: WatchSleep = async (ms, signal) => {
    sleeps.push(ms);
    slept?.();
    await clock.sleep(milliseconds(ms), signal);
  };
  const nextSleep = async (): Promise<void> =>
    await new Promise<void>(resolve => {
      slept = resolve;
    });
  return {
    clock,
    store,
    watch,
    jobs: watch.jobs(sleep),
    ticks,
    hold,
    sleeps,
    nextSleep,
    warnings,
    sent,
    withheld,
    news,
  };
};

describe('the GitHub watch job: its cadence', () => {
  it('J-0231 should tick first 20 s after start, then 30 s after each tick FINISHES, and stop when aborted', async () => {
    // Arrange
    const subject = rig();
    const start = subject.clock.nowMs();
    const controller = new AbortController();
    let waiting = subject.nextSleep();

    // Act / Assert: the first look waits WATCH_FIRST_TICK_MS.
    const running = subject.jobs.watch.run(controller.signal);
    await waiting;
    should(subject.sleeps).deepEqual([WATCH_FIRST_TICK_MS]);
    await subject.clock.advance(WATCH_FIRST_TICK_MS - 1);
    await flush();
    should(subject.ticks).be.empty();
    waiting = subject.nextSleep();
    await subject.clock.advance(1);
    await waiting;
    should(subject.ticks).deepEqual([start + 20_000]);
    should(subject.sleeps).deepEqual([20_000, 30_000]);

    // A slow tick: no wait starts, and no tick overlaps it, until it has finished.
    let release: () => void = () => undefined;
    subject.hold.until = new Promise<void>(resolve => {
      release = resolve;
    });
    await subject.clock.advance(WATCH_TICK_MS);
    await flush();
    should(subject.ticks).deepEqual([start + 20_000, start + 50_000]);
    await subject.clock.advance(45_000);
    await flush();
    should(subject.ticks).have.length(2);
    should(subject.sleeps).have.length(2);
    delete subject.hold.until;
    waiting = subject.nextSleep();
    release();
    await waiting;
    should(subject.sleeps).deepEqual([20_000, 30_000, 30_000]);
    await subject.clock.advance(WATCH_TICK_MS - 1);
    await flush();
    should(subject.ticks).have.length(2);
    waiting = subject.nextSleep();
    await subject.clock.advance(1);
    await waiting;
    should(subject.ticks.at(-1)).equal(start + 50_000 + 45_000 + 30_000);

    // Stopping ends the run while it waits; nothing ticks after.
    controller.abort();
    await running;
    await subject.clock.advance(10 * WATCH_TICK_MS);
    await flush();
    should(subject.ticks).have.length(3);
  });

  it('J-0231 should move each wait by at most 10% either way', async () => {
    // Arrange: the lowest and the highest draw, alternately.
    const draws = [0, 0.999_999_9, 0, 0.999_999_9];
    const subject = rig({ random: () => draws.shift() ?? 0.5 });
    const controller = new AbortController();
    const seen: number[] = [];
    const sleep: WatchSleep = async ms => {
      seen.push(ms);
      if (seen.length === 3) controller.abort();
    };

    // Act
    await subject.watch.jobs(sleep).watch.run(controller.signal);

    // Assert
    should(seen).deepEqual([18_000, 33_000, 27_000]);
    should(subject.ticks).have.length(2);
  });

  it('J-0231 should end the run when stopped mid-tick, starting no wait after it', async () => {
    // Arrange
    const controller = new AbortController();
    const subject = rig({ onTick: () => controller.abort() });
    const seen: number[] = [];
    const sleep: WatchSleep = async ms => {
      seen.push(ms);
    };

    // Act
    await subject.watch.jobs(sleep).watch.run(controller.signal);

    // Assert
    should(subject.ticks).have.length(1);
    should(seen).deepEqual([WATCH_FIRST_TICK_MS]);
  });

  it('J-0231 should fail the run when its wait fails while still running, so the kernel restarts it', async () => {
    const subject = rig();
    const sleep: WatchSleep = async () => {
      throw new Error('clock gone');
    };
    await should(subject.watch.jobs(sleep).watch.run(new AbortController().signal)).be.rejectedWith('clock gone');
  });

  it('J-0231 should be one long run the kernel starts once, the cadence being its own', () => {
    const { jobs } = rig();
    should(jobs.watch.id).equal(GITHUB_WATCH_JOB_ID);
    should(jobs.watch.schedule).deepEqual({ onceAfterStart: true });
  });
});

describe('the GitHub watch job: the Unfiled refile at start', () => {
  it('J-0080 should run once, a second after start, and refile an Unfiled card whose PR a project owns', async () => {
    // Arrange
    const subject = rig({
      cards: [
        boardTask({
          projectId: UNFILED_PROJECT_ID,
          laneId: 'doing',
          links: { prs: [merged], branch: null, commits: [], docs: [] },
        }),
      ],
    });
    should(subject.jobs.refile.id).equal(UNFILED_REFILE_JOB_ID);
    should(subject.jobs.refile.schedule).deepEqual({ onceAfterStart: true, delay: BOOT_REFILE_DELAY_MS });
    should(BOOT_REFILE_DELAY_MS).equal(1_000);

    // Act
    await subject.jobs.refile.run(new AbortController().signal);

    // Assert: refiled without a tick of the watch.
    should(subject.store.cards.get('F1' as never)?.projectId).equal(PROJECT);
    should(subject.ticks).be.empty();
  });
});

describe('the GitHub watch job: where an alert goes', () => {
  const closedUnmerged = (): Task =>
    boardTask({
      laneId: 'review',
      owner: 'lead',
      assignee: 'worker',
      links: {
        prs: [
          { ...merged, number: 940, url: prUrl(940), state: 'open', mergedAt: null, mergeSha: null, polledAt: NOW },
        ],
        branch: null,
        commits: [],
        docs: [],
      },
    });
  const ghAnswer = answer({ prs: { 940: prNode(940, { state: 'CLOSED' }) } });

  it('should send a PR alert to the live ferret the card answers to', async () => {
    const roster = { held: new Set(['worker']), sessions: new Map([['worker', liveSession('worker')]]) };
    const subject = rig({ cards: [closedUnmerged()], roster, ghAnswer, mode: 'auto' });

    await subject.watch.watcher.tick();

    should(subject.sent.map(each => each.ferret)).deepEqual(['worker']);
  });

  it('should fall back to the ferret the alert was for, or its lead, when nobody on the card is alive', async () => {
    const subject = rig({ cards: [closedUnmerged()], ghAnswer, mode: 'auto' });

    await subject.watch.watcher.tick();

    should(subject.sent.map(each => each.ferret)).deepEqual(['lead']);
  });

  it('should send nobody a message for a merge: it is a line for the lead', async () => {
    const plan = workSpecOf({ version: 1, markdown: '## Built check\n\n- run: the suite\n' });
    const atWork = {
      ...closedUnmerged(),
      work: { kind: 'make', stage: 'work', triage: triage(), spec: plan },
    } as Task;
    const green = answer({ prs: { 940: prNode(940, { state: 'MERGED', rollup: 'SUCCESS' }) } });
    const subject = rig({ cards: [atWork], ghAnswer: green, mode: 'auto' });

    await subject.watch.watcher.tick();

    should(subject.sent).be.empty();
    should(subject.news).deepEqual([
      ['F1', 'merged', '&F1 merged (next: run the check its plan names, then fy task stage F1 built).'],
    ]);
  });

  it('should hold the alert back from an interactive ferret, and warn when the board cannot show it', async () => {
    const subject = rig({ cards: [closedUnmerged()], ghAnswer, mode: 'interactive', surfaceFails: true });

    await subject.watch.watcher.tick();

    should(subject.sent).be.empty();
    should(subject.withheld).have.length(1);
    should(subject.warnings.some(warning => warning.includes('could not surface a withheld alert on'))).be.true();
  });
});
