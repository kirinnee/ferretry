/**
 * The GitHub watch and the board sweep: one builder that knows which port answers which question for the watcher, the
 * Unfiled refile and the stale-task nudges. `wiring.ts` calls it once and keeps only the two results.
 */
import { FerretIdSchema, type FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { milliseconds } from '@ferretry/std';
import type { ConversationMessages } from './adapters/messages.ts';
import type { FerretsHelpers, FerretsLiveness } from './adapters/ferrets.ts';
import { GhSpawnRunner, GitSpawnCopies } from './adapters/github.ts';
import type { KernelSweepMemory } from './adapters/store/sweep-memory.ts';
import { type BoardService, BoardSweep, type FerretRoster } from './lib/board/index.ts';
import type { ArchivedBoards } from './lib/board/archived.ts';
import { githubWatchJob, type GithubWatch } from './lib/github/index.ts';
import type { FerretBoardResolver } from './lib/projects/index.ts';
import type { StackKeeper } from './lib/work/index.ts';

export interface GithubWiring {
  readonly watch: GithubWatch;
  readonly sweep: BoardSweep;
}

export const buildGithubWatch = (input: {
  readonly kernel: KernelPorts;
  readonly ferrets: FerretsApi;
  readonly projects: () => ProjectsApi | undefined;
  readonly messages: ConversationMessages;
  readonly service: BoardService;
  readonly liveness: FerretsLiveness;
  readonly helpers: FerretsHelpers;
  readonly archived: ArchivedBoards;
  readonly boards: FerretBoardResolver;
  readonly stack: StackKeeper;
  readonly sweepMemory: KernelSweepMemory;
  readonly clock: { readonly now: () => string };
  readonly diagnostics: { readonly warn: (message: string) => void };
  readonly machineId: () => string | undefined;
}): GithubWiring => {
  const { kernel, ferrets, messages, service, liveness, helpers, archived, boards, stack, clock, diagnostics } = input;
  const { machineId } = input;
  let seed = kernel.clock.nowMs() % 2147483647 || 1;
  const random = (): number => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const roster = async (): Promise<FerretRoster> => await liveness.roster();
  // ONE working-copies instance for the refile and the watcher, so a refile inside a tick reuses that tick's answers.
  const workingCopies = new GitSpawnCopies(kernel.spawn, kernel.clock);
  const watch = githubWatchJob({
    alerts: {
      mode: async ferret => await messages.mode(ferret),
      send: async (ferret, message) => {
        await messages.send(ferret, message, `board-alert-${kernel.ids.mint('alert')}`);
      },
      remind: async (ferret, message, task) => {
        await messages.remind(ferret, message, task, kernel.ids.mint('reminder'));
      },
      withdraw: async (ferret, task) => await messages.withdraw(ferret, task),
      withheld: async (ferret, message) => await messages.withheld(ferret, message),
    },
    surface: {
      around: async id => await service.snapshotAround(id),
      note: async (task, text) => {
        await service.act(task, { action: 'note', text }, { kind: 'daemon' });
      },
      machineId,
    },
    roster,
    helpers,
    refiler: {
      archived,
      board: {
        snapshot: async scope => await service.snapshot(scope),
        act: async (id, request, caller) => await service.act(id, request, caller),
      },
      sessions: boards,
      projects: {
        projects: async () =>
          ((await input.projects()?.list()) ?? []).map(project => ({
            id: project.id,
            name: project.name,
            path: project.path,
          })),
      },
      copies: workingCopies,
      clock,
      diagnostics,
    },
    watcher: {
      archived,
      board: {
        snapshot: async scope => await service.snapshot(scope),
        recordPullRequests: async (...parameters) => await service.recordPullRequests(...parameters),
        batch: async work => await service.githubBatch(work),
        act: async (id, request, caller) => await service.act(id, request, caller),
      },
      gh: new GhSpawnRunner(kernel.spawn, kernel.clock),
      copies: workingCopies,
      sessions: {
        cwdOf: async ferret => {
          const id = FerretIdSchema.safeParse(ferret);
          return id.success ? ((await ferrets.get(id.data))?.folder ?? null) : null;
        },
      },
      projects: {
        projects: async () =>
          ((await input.projects()?.list()) ?? []).map(project => ({
            id: project.id,
            name: project.name,
            path: project.path,
          })),
      },
      transcripts: messages,
    },
    clock: { now: clock.now, random, yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)) },
    diagnostics,
  });

  const sweep = new BoardSweep({
    board: service,
    sessions: liveness,
    guard: liveness,
    stack,
    memory: input.sweepMemory,
    nudges: {
      // A stale task's nudge is a reminder (one per task, replacing the one still waiting); a go-ahead is said once.
      send: async (ferret, message, kind, task) => {
        if (kind === 'stale') await watch.alerts.remind(ferret, message, task);
        else await watch.alerts.send(ferret, message);
      },
      withdraw: async (ferret, task) => await watch.alerts.withdraw(ferret, task),
    },
    clock,
    diagnostics,
  });
  return { watch, sweep };
};
