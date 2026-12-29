import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskView } from '../../../contract/index.ts';
import {
  BoardService,
  BoardSweep,
  EMPTY_SWEEP_MEMORY,
  HELPER_ENDED_GRACE_MS,
  nearestLiveLead,
  planSweep,
  type BoardSweepPorts,
  type FerretLiveness,
  type SweepBoard,
  type SweepMemory,
  type SweepMemoryStore,
} from '../../../daemon/lib/board/index.ts';
import { lineageThrough } from '../../../daemon/lib/board/return-to-lead.ts';
import { boardTask, FakeSessions, liveSession, MemoryBoardStore, NOW, rosterOf, withLane, world } from './support.ts';
import { triage } from '../work/fixtures.ts';

/**
 * A FINISHED HELPER'S TASK GOES BACK TO ITS LEAD: the lead above an ended ferret, the lineage a return rests on, the
 * sweep that plans and carries the return out, and the write that decides it again.
 */
const gone = new Date(Date.parse(NOW) - HELPER_ENDED_GRACE_MS - 1000).toISOString();
const ended = (id: string, lead?: string): FerretLiveness =>
  liveSession(id, { status: 'stopped', ...(lead === undefined ? {} : { lead }) });
const alive = (id: string, lead?: string): FerretLiveness => liveSession(id, lead === undefined ? {} : { lead });

/** `lead` (alive) > `child` (ended) > `grandchild` (ended). */
const chain = rosterOf([alive('lead'), ended('child', 'lead'), ended('grandchild', 'child')]);

const openPr = {
  url: 'https://github.com/kirinnee/ferretry/pull/950',
  number: 950,
  repo: 'kirinnee/ferretry',
  state: 'open' as const,
  draft: false,
  checks: 'none' as const,
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: NOW,
};

/** A sub-card `lead` handed to `grandchild` with a PR open: neither closed nor shipped, so it is returned. */
const helperWithPr = (overrides: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F2',
    parent: { id: 'F1' },
    owner: 'lead',
    assignee: 'grandchild',
    laneId: 'doing',
    links: { prs: [openPr], branch: null, commits: [], docs: [] },
    ...overrides,
  });

const idle = (stored: Task): TaskView => ({
  ...withLane(stored),
  lastTouchedAt: gone,
  touchedBy: null,
  activity: 'idle',
  rollup: {
    children: 0,
    byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
    active: 0,
    lastTouchedAt: null,
  },
  openAsks: [],
  blockedBy: [],
  blocks: [],
  shippedIn: null,
});

describe('the live lead above an ended ferret', () => {
  it('should skip an ended lead and walk up to the lead above it', () => {
    should(nearestLiveLead(chain, 'grandchild')).equal('lead');
  });

  it('should be nobody when the lead above is missing, the chain loops or every one has ended', () => {
    const loop = rosterOf([ended('a', 'b'), ended('b', 'a')]);
    should(nearestLiveLead(loop, 'a')).be.null();
    should(nearestLiveLead(chain, 'lead')).be.null();
    should(nearestLiveLead(rosterOf([ended('lone')]), 'lone')).be.null();
  });

  it('should stop walking past the lineage depth cap', () => {
    // Arrange — ended ferrets one longer than any cap, with a live lead beyond them
    const sessions = Array.from({ length: 200 }, (_, depth) =>
      ended(`s${depth}`, depth === 199 ? 'live' : `s${depth + 1}`),
    );

    // Act / Assert
    should(nearestLiveLead(rosterOf([alive('live'), ...sessions]), 's0')).be.null();
  });
});

describe('the lineage a return rests on', () => {
  it('should run from the ferret up to the lead, both included', () => {
    should(lineageThrough(chain, 'grandchild', 'lead')).eql(['grandchild', 'child', 'lead']);
    should(lineageThrough(chain, 'grandchild', 'child')).eql(['grandchild', 'child']);
  });

  it('should be null when the lead is not above the ferret, the chain loops or it runs past the cap', () => {
    const loop = rosterOf([ended('a', 'b'), ended('b', 'a')]);
    const long = rosterOf(Array.from({ length: 200 }, (_, depth) => ended(`s${depth}`, `s${depth + 1}`)));
    should(lineageThrough(chain, 'lead', 'grandchild')).be.null();
    should(lineageThrough(loop, 'a', 'zed')).be.null();
    should(lineageThrough(long, 's0', 'nobody')).be.null();
  });
});

describe('the sweep returning an ended ferret’s task', () => {
  const swept = (...views: TaskView[]): SweepBoard => ({ views });

  it('should plan to return a helper’s task with a PR to the live lead above the ended ferrets', () => {
    const plan = planSweep(EMPTY_SWEEP_MEMORY, swept(idle(helperWithPr())), chain, NOW);
    should(plan.returns).eql([{ id: 'F2', lead: 'lead', from: 'grandchild' }]);
  });

  it('should leave a triaged task nobody has begun where it is, and return one the ended ferret was on', () => {
    const work = { kind: 'make', stage: 'spec', triage: triage() } as const;
    const returns = (assignee: string | null) =>
      planSweep(EMPTY_SWEEP_MEMORY, swept(idle(boardTask({ id: 'F2', owner: 'child', assignee, work }))), chain, NOW)
        .returns;
    should(returns(null)).eql([]);
    should(returns('child')).eql([{ id: 'F2', lead: 'lead', from: 'child' }]);
  });

  it('should not return a sub-card the ferret holds for itself', () => {
    const own = idle(helperWithPr({ owner: 'grandchild' }));
    should(planSweep(EMPTY_SWEEP_MEMORY, swept(own), chain, NOW).returns).be.empty();
  });

  class Memory implements SweepMemoryStore {
    async read(): Promise<SweepMemory> {
      return EMPTY_SWEEP_MEMORY;
    }

    async write(): Promise<void> {}
  }

  const tick = (returned: (id: string) => Promise<boolean>, roster = chain) => {
    const warnings: string[] = [];
    const calls: { id: string; lead: string; from: string; held: readonly string[] }[] = [];
    const sessions = new FakeSessions(roster);
    const ports: BoardSweepPorts = {
      board: {
        sweepBoard: async () => swept(idle(helperWithPr())),
        returnToLead: async (id, plan, settle) => {
          await settle(async () => undefined);
          calls.push({ id, ...plan, held: sessions.holds.at(-1) ?? [] });
          return await returned(id);
        },
      },
      sessions,
      guard: sessions,
      memory: new Memory(),
      nudges: { send: async () => undefined },
      clock: { now: () => NOW },
      diagnostics: { warn: message => warnings.push(message) },
    };
    return { sweep: new BoardSweep(ports), warnings, calls };
  };

  it('should hand the task over holding the whole lineage, and report it returned', async () => {
    const { sweep, calls } = tick(async () => true);
    const report = await sweep.tick();
    should(report.returned).eql(['F2']);
    should(calls).eql([{ id: 'F2', lead: 'lead', from: 'grandchild', held: ['grandchild', 'child', 'lead'] }]);
  });

  it('should leave a task whose return did not land out of the report', async () => {
    const { sweep } = tick(async () => false);
    should((await sweep.tick()).returned).be.empty();
  });

  it('should say so and carry on when a return fails', async () => {
    const { sweep, warnings } = tick(async () => {
      throw new Error('store busy');
    });
    should((await sweep.tick()).returned).be.empty();
    should(warnings).eql(['could not return &F2 to lead: store busy']);
  });
});

describe('the write that returns a task', () => {
  const roster = chain;
  const settle = async <T>(work: (fresh: typeof roster) => Promise<T>) => await work(roster);

  it('should assign the task to the lead above the ended ferret', async () => {
    const ports = world({ store: new MemoryBoardStore([helperWithPr()]) });
    should(await new BoardService(ports).returnToLead('F2', { lead: 'lead', from: 'grandchild' }, settle)).be.true();
    should(ports.store.cards.get('F2')?.assignee).equal('lead');
  });

  it('should leave a task alone whose ferret changed since the sweep planned', async () => {
    const ports = world({ store: new MemoryBoardStore([helperWithPr({ assignee: 'stranger' })]) });
    should(await new BoardService(ports).returnToLead('F2', { lead: 'lead', from: 'grandchild' }, settle)).be.false();
    should(ports.store.writes).be.empty();
  });
});
